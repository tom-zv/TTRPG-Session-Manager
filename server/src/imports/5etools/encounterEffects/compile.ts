import { createHash } from "node:crypto";
import type { EffectSourceKind } from "shared/DTO/effects/library.js";
import type { EffectPreset, EffectRules, EffectSource } from "shared/DTO/effects/types.js";
import { itemImportKey, itemUid } from "shared/domain/dnd5e/item.js";
import { spellKey } from "shared/domain/dnd5e/spell.js";
import { validateEffectPreset } from "shared/domain/dnd5e/effects/spec.js";
import { entityImportKey } from "../5eToolsEntityImportModel.js";
import type { Candidate } from "./inventory.js";
import type { EffectPack, Family, Inventory } from "./packTypes.js";

const itemOrigins = new Set(["baseitem", "item", "itemGroup", "magicvariant", "itemProperty", "itemType", "itemEntry", "itemMastery"]);

export function familyOf(root: Candidate): Family {
  if (root.origin === "monster") return "monsters";
  if (root.origin === "spell") return "spells";
  return itemOrigins.has(root.origin) ? "items" : "features";
}

// Inventory sorts parent IDs before their descendants. A missing parent is a broken
// inventory, never a reason to infer an owner from a name or an array position.
export function indexInventory(candidates: Candidate[]) {
  const roots = new Map<string, Candidate>();
  const owners = new Map<string, Candidate>();
  for (const candidate of candidates) {
    const root = candidate.parentId ? roots.get(candidate.parentId) : candidate;
    const parent = candidate.parentId ? owners.get(candidate.parentId) : candidate;
    if (!root || !parent) throw new Error(`Missing parent for ${candidate.id}`);
    roots.set(candidate.id, root);
    // PC versions and generated items have their own catalog rows. A monster's
    // alternate forms (and their actions) belong to the imported monster.
    const separate = candidate.origin === "specific" || (candidate.origin === "version" && familyOf(root) === "features");
    owners.set(candidate.id, separate ? candidate : parent);
  }
  return { roots, owners };
}

export interface SourceKey {
  kind: EffectSourceKind;
  importKey: string;
}

// Match identityOf/keyOf in pc-catalog-converter, including its two shared features.
function optionKey(root: Candidate, owner: Candidate) {
  const { name, source, record } = owner;
  const key = (kind: string, ...parts: unknown[]) => {
    if (parts.some(value => value === undefined || value === null || !String(value).trim())) return undefined;
    const fields = parts.map(value => String(value).trim().replace(/\s+/g, " ").toLowerCase().replace(/%/g, "%25").replace(/\|/g, "%7C"));
    return kind + ":" + fields.join("|");
  };
  switch (root.origin) {
    case "race": return owner === root ? key("species", name, source) : key("lineage", name, root.name, root.source, source);
    case "subrace": return key("lineage", name, record.raceName, record.raceSource, source);
    case "optionalfeature": return key("optionalFeature", name, source);
    case "subclass": return key("subclass", record.shortName, record.className, record.classSource, source);
    case "classFeature":
      return /^(ability score improvement|epic boon)$/i.test(name) ? key("classFeature", name, source)
        : key("classFeature", name, record.className, record.classSource, record.level, source);
    case "subclassFeature":
      return key("subclassFeature", name, record.className, record.classSource, record.subclassShortName,
        record.subclassSource, record.level, source);
    case "class": case "background": case "feat": return key(root.origin, name, source);
  }
}

export function sourceKey(root: Candidate, owner: Candidate): SourceKey | undefined {
  const { name, source } = root;
  switch (root.origin) {
    case "spell": return { kind: "spell", importKey: spellKey(name, source) };
    case "monster": return { kind: "entity", importKey: entityImportKey(name, source) };
    case "item": case "itemGroup": case "baseitem": case "magicvariant": {
      const uid = itemUid(name, source);
      if (owner.origin === "specific") {
        const baseUid = owner.record.baseItem;
        if (typeof baseUid !== "string") return undefined;
        return { kind: "item", importKey: itemImportKey({ kind: "specific", familyUid: uid, baseUid }) };
      }
      const kind = { item: "named", itemGroup: "group", baseitem: "base", magicvariant: "family" } as const;
      return { kind: "item", importKey: itemImportKey({ kind: kind[root.origin], uid }) };
    }
    default: {
      const importKey = optionKey(root, owner);
      return importKey ? { kind: "option", importKey } : undefined;
    }
  }
}

// One installed row may own many nested sources, but two independent owners
// must not silently claim the same import key (even across editions).
function catalogKeys(roots: Map<string, Candidate>, owners: Map<string, Candidate>, errors: string[], family?: Family) {
  const keys = new Map<string, SourceKey>();
  const claimed = new Map<string, Candidate>();
  for (const owner of new Set(owners.values())) {
    const root = roots.get(owner.id)!;
    const binding = sourceKey(root, owner);
    if (!binding) continue;
    const key = JSON.stringify(binding);
    const other = claimed.get(key);
    const shared = /^classFeature:(ability score improvement|epic boon)\|/.test(binding.importKey);
    if (other && (!shared || other.edition !== owner.edition) && (!family || familyOf(root) === family)) {
      errors.push(`Ambiguous import key ${key}: ${other.id}, ${owner.id}`);
    }
    claimed.set(key, owner);
    if (root.edition === "2024" && owner.edition === "2024") keys.set(owner.id, binding);
  }
  return keys;
}

function needsGuidance(preset: EffectPreset, rules: EffectRules) {
  const manual = (!rules.duration || rules.duration.kind === "manual") || rules.saves?.some(save =>
    save.dc.kind === "manual" || save.onSuccess === "manual" || save.onFailure === "manual");
  return manual && !preset.description && !rules.reminders?.length;
}

const linkKey = (source: EffectSource) => JSON.stringify([source.candidateId, source.disambiguator]);
const byKey = (a: { key: string }, b: { key: string }) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0;

export function compilePacks(inventory: Inventory, packs: EffectPack[], family?: Family) {
  const { roots, owners } = indexInventory(inventory.candidates);
  const errors = [...inventory.losses];
  const keys = new Map<string, SourceKey>();
  const catalog = catalogKeys(roots, owners, errors, family);
  const scope = inventory.candidates.filter(row => !family || familyOf(roots.get(row.id)!) === family);
  const unseen = new Set(scope.map(row => row.id));
  const seen = new Set<Family>();
  const entries: { importKey: string; importRevision: string; preset: EffectPreset }[] = [];
  const reports = [];

  for (const pack of packs) {
    const domain = pack.family;
    if (seen.has(domain) || (family && domain !== family)) errors.push(`Unexpected or duplicate family: ${domain}`);
    seen.add(domain);
    if (pack.inputDigest !== inventory.inputDigest) errors.push(`${domain}: stale input digest ${pack.inputDigest}`);
    const effects = [...pack.effects].sort(byKey);
    const reviews = [...pack.reviews].sort((a, b) => a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0);
    const revision = createHash("sha256").update(JSON.stringify({ domain, inputDigest: pack.inputDigest, reviews, effects })).digest("hex");
    const presets = new Map<string, EffectPreset>();
    const unreviewedLinks = new Map<string, Set<string>>();
    const unreviewed = new Set<string>();
    const unmapped = new Set<string>();
    for (const { key, preset } of effects) {
      const importKey = `core/${domain}/${key}`;
      if (!key.trim() || importKey.length > 512 || presets.has(key)) errors.push(`Invalid or duplicate effect key: ${importKey}`);
      const result = validateEffectPreset(preset);
      if (!result.ok) {
        errors.push(`${importKey}: ${JSON.stringify(result.issues)}`);
        continue;
      }
      presets.set(key, preset);
      unmapped.add(key);
      if (!preset.sources?.length) errors.push(`${importKey}: missing source`);
      const links = new Set<string>();
      unreviewedLinks.set(key, links);
      for (const source of preset.sources ?? []) {
        const id = source.candidateId;
        const link = linkKey(source);
        if (links.has(link)) errors.push(`${importKey}: duplicate source ${link}`);
        const root = roots.get(id);
        const owner = owners.get(id);
        const binding = owner && catalog.get(owner.id);
        if (!root || familyOf(root) !== domain || !binding) {
          errors.push(`${importKey}: invalid source or edition ${id}`);
          continue;
        }
        links.add(link);
        keys.set(id, binding);
      }
      if (needsGuidance(preset, preset)) errors.push(`${importKey}: missing manual guidance`);
      for (const variant of preset.variants ?? []) {
        unreviewed.add(JSON.stringify([key, variant.key]));
        if (needsGuidance(preset, { ...preset, ...variant.rules })) errors.push(`${importKey}/${variant.key}: missing manual guidance`);
      }
      entries.push({ importKey, importRevision: revision, preset });
    }

    let mapped = 0;
    const exclusions = [];
    for (const { candidateId, outcomes } of reviews) {
      const root = roots.get(candidateId);
      if (!root || familyOf(root) !== domain || !unseen.delete(candidateId)) {
        errors.push(`${domain}: duplicate or unknown candidate ${candidateId}`);
      }
      if (!outcomes.length) errors.push(`${candidateId}: no outcomes`);
      const reviewed = new Set<string>();
      for (const outcome of outcomes) {
        const label = `${candidateId} / ${outcome.key}`;
        if (!outcome.key.trim() || reviewed.has(outcome.key)) errors.push(`Invalid or duplicate outcome: ${label}`);
        reviewed.add(outcome.key);
        if ("excluded" in outcome) {
          if (!outcome.excluded.trim() || "effectKey" in outcome) errors.push(`Invalid exclusion: ${label}`);
          exclusions.push({ candidateId, ...outcome });
          continue;
        }
        const { effectKey, variantKey, disambiguator } = outcome;
        const preset = presets.get(effectKey);
        if (!preset?.sources?.some(s => s.candidateId === candidateId && s.disambiguator === disambiguator)) {
          errors.push(`${label}: missing effect or source link ${effectKey}`);
        } else {
          unreviewedLinks.get(effectKey)!.delete(linkKey({ candidateId, disambiguator }));
        }
        unmapped.delete(effectKey);
        if (variantKey !== undefined) {
          if (!preset?.variants?.some(v => v.key === variantKey)) errors.push(`${label}: missing variant ${variantKey}`);
          unreviewed.delete(JSON.stringify([effectKey, variantKey]));
        }
        mapped++;
      }
    }
    for (const [key, links] of unreviewedLinks) {
      for (const link of links) errors.push(`core/${domain}/${key}: unreviewed source ${link}`);
    }
    for (const key of unmapped) errors.push(`${domain}: unmapped effect ${key}`);
    for (const variant of unreviewed) errors.push(`${domain}: unreviewed variant ${variant}`);
    reports.push({ family: domain, revision, candidates: reviews.length, effects: effects.length, mapped, exclusions });
  }
  for (const id of unseen) errors.push(`Unclassified candidate: ${id}`);
  if (!scope.length) errors.push("Empty inventory partition");
  const { ref, inputDigest, idDigest, counts, missingSources } = inventory;
  const report = { ref, inputDigest, idDigest, counts, missingSources, total: scope.length, families: reports, errors };
  return { report, entries, keys };
}
