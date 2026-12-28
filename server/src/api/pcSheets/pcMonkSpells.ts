import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PoolConnection } from "mysql2/promise";
import type { PcBuild, PcBuildSave, PcSpell, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { pcCastingListIds } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { classCasting } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { mysticList } from "shared/domain/encounters/dnd5e/pcMonk/mysticSpells.js";
import { pcSpellMark } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { readEligibilityLinks } from "../compendium/pcCatalog/pcCatalogModel.js";

export async function monkStyleSources(connection: PoolConnection, campaignId: number, build: PcBuild) {
  const ids = build.classes.flatMap(entry => [entry.origin.catalogId, entry.subclass?.catalogId]).filter(id => id !== undefined);
  const classes = await readEligibilityLinks(connection, campaignId, ids);
  const sorcerers = new Set([...classes.values()].filter(row => row.origin === "imported" && /^class:sorcerer\|(phb|xphb|wow)$/.test(row.import_key ?? ""))
    .map(row => row.id));
  const sorcererSubclasses = new Set<number>();
  for (const entry of build.classes) {
    if (!entry.origin.catalogId || !sorcerers.has(entry.origin.catalogId) || !entry.subclass?.catalogId) continue;
    const subclass = classes.get(entry.subclass.catalogId);
    if (subclass?.origin === "imported" && subclass.parent_id === entry.origin.catalogId
      && /^subclass:[^|]+\|sorcerer\|(phb|xphb|wow)\|(phb|xphb|wow|xge|tce|dsotdq|frhof|rhw)$/.test(subclass.import_key ?? "")) {
      sorcererSubclasses.add(subclass.id);
    }
  }
  return { sorcerers, sorcererSubclasses };
}

type ReadSpell = (id: number, listId: number) => Promise<Omit<PcSpell, "id" | "availability"> | undefined>;
const refused = (message: string) => new ValidationError("Invalid character build.", [{ path: "mysticReplacements", message }]);

/** Award the replacements only after the normal level picks have spent their places.
 * The server chooses the local IDs. A repeated save may replay, never rewrite, earlier exchanges. */
export async function changeMysticSpells(
  previous: PcBuild | null | undefined, build: PcBuild, picks: PcBuildSave["mysticReplacements"], read: ReadSpell,
): Promise<PcBuild> {
  for (const level of build.levels ?? []) {
    const held = previous?.levels?.find(row => row.level === level.level && row.classId === level.classId);
    if (!isDeepStrictEqual(held?.mysticChanges, level.mysticChanges)) throw refused("A saved Mystic Arts exchange cannot be edited.");
  }
  if (!picks?.length) return build;
  const before = previous && mysticList(previous);
  const current = mysticList(build);
  const last = build.levels?.at(-1);
  if (!before || !current || !last || last.classId !== current.entry.id || last.level !== pcTotalLevel(previous!) + 1
    || before.entry.id !== current.entry.id || before.entry.level + 1 !== current.entry.level
    || before.source.id !== current.source.id || before.entry.subclass?.catalogId !== current.entry.subclass?.catalogId) {
    throw refused("Change spells only when gaining a Mystic Arts Monk level.");
  }
  const { entry, source } = current;
  const [listId] = pcCastingListIds({ classes: [entry] });
  if (!listId) throw refused("This Monk’s spell list is unavailable.");
  const ranks = new Set<boolean>();
  const added: PcSpell[] = [];
  const changes: NonNullable<typeof last.mysticChanges> = [];
  for (const { from, spellId } of picks) {
    const held = before.active.find(spell => spell.id === from);
    if (!held || !current.active.some(spell => spell.id === from) || ranks.has(held.level === 0)) {
      throw refused("Replace at most one held cantrip and one prepared spell.");
    }
    ranks.add(held.level === 0);
    const spell = await read(spellId, listId);
    if (!spell || (held.level === 0) !== (spell.level === 0) || spell.level > classCasting(entry).maxSpellLevel
      || source.spells.some(row => !current.inactive.has(row.id)
        && (row.spellId === spellId || row.name.toLowerCase() === spell.name.toLowerCase()))) {
      throw refused("Choose a different eligible Sorcerer spell of the same kind.");
    }
    const existing = current.awarded.find(row => row.spellId === spellId && current.inactive.has(row.id));
    const to = existing?.id ?? randomUUID() as PcSpellId;
    if (!existing) added.push({ ...spell, id: to, availability: spell.level === 0 ? "learned" : "preparable" });
    changes.push({ from, to });
  }
  const marks = added.map(spell => pcSpellMark(spell.id, "level", entry.level, "classLevel"));
  return {
    ...build,
    levels: build.levels!.map(row => row === last
      ? { ...row, mysticChanges: changes, spells: [...row.spells, ...added.map(spell => spell.spellId!)] } : row),
    classes: build.classes.map(row => row === entry
      ? { ...row, origin: { ...entry.origin, applied: [...entry.origin.applied ?? [], ...marks] } } : row),
    spellSources: build.spellSources.map(row => row === source ? { ...row, spells: [...row.spells, ...added] } : row),
  };
}
