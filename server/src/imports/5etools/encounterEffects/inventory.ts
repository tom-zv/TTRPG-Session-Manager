import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { monsterCopyProfile, resolveCopies, TEMPLATE_COPY_PROFILE, walkStrings, type CopyProfile, type UpstreamRecord } from "../convert/copy.js";
import { createSpecific, familyRecord, matchesVariant } from "../convert/item-variants.js";
import { editionOf } from "../convert/pcChoicePools.js";
import { asArray, asString, isRecord } from "../convert/primitives.js";
import { childIdentity, copyKey, coreSources, recordName, recordSource, sourceIdentity } from "./sourceIdentity.js";

export interface Candidate {
  id: string;
  parentId?: string;
  origin: string;
  name: string;
  source: string;
  edition: string;
  path: string;
  record: UpstreamRecord;
}

export interface InventoryFile {
  path: string;
  data: UpstreamRecord;
}

const sections = ["trait", "action", "bonus", "reaction", "legendary", "mythic", "spellcasting", "variant",
  "entries", "entriesHigherLevel", "items", "options", "entriesTemplate", "additionalSpells",
  "optionalfeatureProgression", "featProgression"];
const origins = ["monster", "spell", "class", "subclass", "classFeature", "subclassFeature", "optionalfeature",
  "feat", "background", "race", "subrace", "baseitem", "item", "itemGroup", "itemProperty", "itemType",
  "itemEntry", "itemMastery", "magicvariant"];

function records(value: unknown, path: string) {
  if (!Array.isArray(value) || !value.every(isRecord)) throw new Error(`Invalid records at ${path}`);
  return value;
}

const templateKey = (row: UpstreamRecord) => `${String(row.name)}|${String(row.source)}`.toLowerCase();

function* versions(base: UpstreamRecord) {
  for (const [index, version] of asArray(base._versions).entries()) {
    if (!isRecord(version)) throw new Error("Malformed version");
    if (!isRecord(version._abstract)) {
      yield { version, suffix: String(index) };
      continue;
    }
    for (const [choice, implementation] of records(version._implementations, "_implementations").entries()) {
      const variables = isRecord(implementation._variables) ? implementation._variables : {};
      const expanded = walkStrings(version._abstract, text =>
        text.replace(/\{\{([^}]+)\}\}/g, (match: string, key: string) => asString(variables[key]) ?? match));
      if (isRecord(expanded)) yield { version: { ...expanded, ...implementation }, suffix: `${index}/_implementations/${choice}` };
    }
  }
}

function materializeVersion(parent: Candidate, version: UpstreamRecord, profile?: CopyProfile) {
  const base = { ...parent.record };
  delete base._versions;
  const { _mod, _preserve, _templates, ...fields } = structuredClone(version);
  // The summon variants rename surviving actions after removing other forms.
  // The shared copy engine handles the removals and replacements.
  const renames: [string, UpstreamRecord][] = [];
  if (isRecord(_mod)) {
    for (const [section, operations] of Object.entries(_mod)) {
      _mod[section] = asArray(operations).filter(op => {
        if (!isRecord(op) || op.mode !== "renameArr") return true;
        for (const rename of asArray(op.renames)) {
          if (!isRecord(rename)) throw new Error("Malformed rename");
          renames.push([section, rename]);
        }
        return false;
      });
    }
  }
  const copy = { ...fields, source: fields.source ?? parent.source,
    _copy: { name: base.name, _mod, _templates, _preserve: _preserve ?? { "*": true } } };
  const result = resolveCopies([base, copy], row => row === copy ? "version" : "base", profile);
  const record = result.records[1];
  if (!record) throw new Error(result.failures[0].error);
  for (const [section, rename] of renames) {
    const matches = asArray(record[section]).filter(isRecord).filter(entry => entry.name === rename.rename);
    if (matches.length !== 1 || typeof rename.with !== "string") throw new Error(`Unresolved rename in ${section}`);
    matches[0].name = rename.with;
  }
  return record;
}

export function enumerateInventory(files: InventoryFile[]) {
  const candidates: Candidate[] = [];
  const losses: string[] = [];
  const missingSources = new Set<string>();
  const legendaryGroups = new Set(files.flatMap(({ path, data }) =>
    records(data.legendaryGroup ?? [], path).map(templateKey)));
  const ids = new Set<string>();
  const counts = new Map<string, number>();
  const bases: Candidate[] = [];
  const templates = resolveCopies(files.flatMap(({ path, data }) =>
    records(data.monsterTemplate ?? [], path)), templateKey, TEMPLATE_COPY_PROFILE);
  losses.push(...templates.failures.map(failure => failure.error));
  const profile = monsterCopyProfile(new Map(templates.records.filter(isRecord).map(row => [templateKey(row), row])));

  function add(candidate: Candidate) {
    if (ids.has(candidate.id)) losses.push(`Ambiguous identity at ${candidate.path}: ${candidate.id}`);
    ids.add(candidate.id);
    candidates.push(candidate);
    const key = `${candidate.source}/${candidate.origin}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    for (const section of sections) visit(candidate, candidate.record[section], section, candidate.path + "/" + section);
  }

  function visit(parent: Candidate, value: unknown, origin: string, path: string) {
    if (Array.isArray(value)) {
      value.forEach((child, index) => visit(parent, child, origin, path + "/" + index));
    } else if (isRecord(value)) {
      const name = asString(value.name)?.trim();
      if (name) {
        add({ ...parent, parentId: parent.id, id: childIdentity(parent.id, origin, name), origin, path, name, record: value });
      } else {
        for (const key of sections) visit(parent, value[key], origin, path + "/" + key);
      }
    }
  }

  for (const origin of origins) {
    const rows = files.flatMap(({ path, data }) => records(data[origin] ?? [], path).map((record, index) =>
      ({ record, path: `${path}#/${origin}/${index}` })));
    const copyProfile = origin === "monster" ? profile : undefined;
    const resolved = resolveCopies(rows.map(row => row.record), row => copyKey(origin, row), copyProfile);
    rows.forEach(({ path, record: raw }, index) => {
      const source = recordSource(raw);
      if (!source) throw new Error(`Missing source at ${path}`);
      if (!coreSources.includes(source)) return;
      const row = resolved.records[index];
      if (!row) {
        losses.push(`${path}: ${resolved.failures.find(f => f.index === index)?.error}`);
        return;
      }
      const warnings: string[] = [];
      const record = origin === "magicvariant" ? familyRecord(row, warnings) : row;
      const name = recordName(origin, record);
      if (!name) throw new Error(`Missing identity at ${path}`);
      const candidate = { id: sourceIdentity(origin, record), origin, source, path, name, record,
        edition: editionOf(record, source) ?? "2024" };
      add(candidate);
      if (origin === "monster" && isRecord(record.legendaryGroup)) {
        const key = templateKey(record.legendaryGroup);
        if (!legendaryGroups.has(key)) missingSources.add("legendaryGroup:" + key);
      }
      if (origin === "baseitem") bases.push(candidate);
      for (const { version, suffix } of versions(record)) {
        const versionSource = asString(version.source) ?? source;
        if (!coreSources.includes(versionSource)) continue;
        const label = asString(version.name);
        if (!label) throw new Error(`Unnamed version at ${path}`);
        try {
          add({ ...candidate, origin: "version", source: versionSource, name: label, parentId: candidate.id,
            id: childIdentity(candidate.id, "version", versionSource + "|" + label),
            path: path + "/_versions/" + suffix, record: materializeVersion(candidate, version, copyProfile) });
        } catch (error) {
          losses.push(`${path} ${label}: ${String(error)}`);
        }
      }
      if (origin === "magicvariant") {
        for (const base of bases) {
          if (!matchesVariant(base.record, row)) continue;
          const specific = createSpecific(base.record, row, warnings);
          add({ ...candidate, origin: "specific", parentId: candidate.id, name: String(specific.name),
            path: `${path}/specific/${base.path}`, id: childIdentity(candidate.id, "specific", base.id), record: specific });
        }
      }
      losses.push(...warnings.map(message => `${path}: ${message}`));
    });
  }
  candidates.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const idDigest = createHash("sha256").update(JSON.stringify(candidates.map(row => row.id))).digest("hex");
  return { candidates, idDigest, counts: Object.fromEntries([...counts].sort()), missingSources: [...missingSources].sort(), losses: losses.sort() };
}

const classes = ["barbarian", "bard", "cleric", "druid", "fighter", "monk", "paladin", "ranger", "rogue", "sorcerer", "warlock", "wizard"];
const manifest: Record<string, string[]> = {
  "spells/spells-xphb.json": ["spell"],
  "bestiary/template.json": ["monsterTemplate"],
  ...Object.fromEntries(coreSources.map(book => [`bestiary/bestiary-${book.toLowerCase()}.json`, ["monster"]])),
  ...Object.fromEntries(classes.map(name => [`class/class-${name}.json`, ["class", "subclass", "classFeature", "subclassFeature"]])),
  "backgrounds.json": ["background"], "feats.json": ["feat"], "optionalfeatures.json": ["optionalfeature"],
  "races.json": ["race"], "items.json": ["item", "itemGroup"], "magicvariants.json": ["magicvariant"],
  "items-base.json": ["baseitem", "itemEntry", "itemProperty", "itemType", "itemMastery"],
};

export async function scanInventory(cache = process.env.CATALOG_CACHE, ref = process.env.CATALOG_REF) {
  if (!cache || !ref || !/^[a-f0-9]{40}$/i.test(ref)) throw new Error("Set CATALOG_CACHE and a full CATALOG_REF commit SHA");
  const digest = createHash("sha256");
  const files: InventoryFile[] = [];
  for (const [path, required] of Object.entries(manifest)) {
    const bytes = await readFile(join(cache, ref, "data", path));
    digest.update(path).update("\0").update(bytes).update("\0");
    let data: unknown;
    try {
      data = JSON.parse(bytes.toString("utf8"));
    } catch (cause) {
      throw new SyntaxError(`Invalid JSON at ${path}`, { cause });
    }
    if (!isRecord(data)) throw new Error(`Invalid input at ${path}`);
    for (const key of required) {
      if (!records(data[key], path + "/" + key).length) throw new Error(`Empty input at ${path}/${key}`);
    }
    files.push({ path, data });
  }
  return { ref, inputDigest: digest.digest("hex"), ...enumerateInventory(files) };
}
