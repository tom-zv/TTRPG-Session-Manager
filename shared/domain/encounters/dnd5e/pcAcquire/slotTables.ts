import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireEntity, PcAcquireLine, PcBuild, PcOriginRef, PcSpell } from "shared/DTO/pcSheets/types.js";
import { pcHeldFeatSpellSlot, pcHidesSlotFeat, pcWithFeatSpellSlot } from "../pcFeatSpellSlot.js";
import { pcTotalLevel } from "../pcLevels.js";
import { applyAcquireLines } from "./apply.js";
import { dragonmarkAbility, ownSource, pcCastsSpells, pcHeldFeatSources, pcSlotFeats, pcSlotFeatSpells } from "./casting.js";
import { pcWithoutOldSlotTable } from "./grants.js";
import { pcOriginAt, pcTrainingOwners, updateOwnerOrigin } from "./origins.js";
import { resolveAcquirePlan } from "./plan.js";

// ─── The table of a feat whose slot pays for another feat's spells ────────────
// Potent Dragonmark holds the spells its mark adds to a class list always prepared. A save that takes, changes or drops the
// mark settles them, and the client's preview runs the same steps to name what goes and comes.

export interface PcSlotTableChange {
  ref: PcOriginRef;
  option: PcCatalogOptionDetail;
  /** The build with the slot paying for the feats held now, and without the table of the one that went. */
  build: PcBuild;
  /** The spells of that table, by name. */
  goes: string[];
  /** The tables of the feats taken since. One whose spells the option still holds, from a mark lost and taken again, adds none:
   * what is missing the player deleted. */
  lines: PcAcquireLine[];
}

/** The option an origin's slot is of (`featSpellSlot`), where the sheet names it. */
const slotOf = (build: PcBuild, ref: PcOriginRef) => {
  const origin = pcOriginAt(build, ref);
  return origin && origin.applied?.flatMap(mark => pcHeldFeatSpellSlot(mark, origin) ?? []).find(slot => !slot.local);
};

/** Every owner with such a slot, with its option's ID. */
export const pcSlotOwners = (build: PcBuild): { ref: PcOriginRef; optionId: number }[] =>
  pcTrainingOwners(build).flatMap(({ ref }) => {
    const slot = slotOf(build, ref);
    return slot ? [{ ref, optionId: slot.catalogIds[0] }] : [];
  });

/**
 * What the feats held now change for the owner's slot; undefined while they are those of the last save, or one of them
 * cannot be read. With no such feat held the table stays (`pcWithoutOldSlotTable`). `options`: the held feats.
 */
export function pcSlotTableChange(build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail, options: ReadonlyMap<number, PcCatalogOptionDetail>): PcSlotTableChange | undefined {
  const slot = slotOf(build, ref);
  if (!slot || !option.metadata.featSpellSlot || !pcHeldFeatSources(option, build).every(id => options.has(id))) return undefined;
  const characterLevel = Math.max(1, pcTotalLevel(build));
  const feats = pcSlotFeats(option, { build, options, characterLevel }).map(feat => feat.id);
  const paid = slot.catalogIds.slice(1);
  if (feats.length === paid.length && feats.every(id => paid.includes(id))) return undefined;
  const next = pcWithoutOldSlotTable(updateOwnerOrigin(build, ref, origin => pcWithFeatSpellSlot(origin, slot.resourceKey, feats)), ref, option, options);
  const left = new Set(next.spellSources.flatMap(source => source.spells.map(spell => spell.id)));
  const goes = build.spellSources.flatMap(source => source.spells.filter(spell => !left.has(spell.id)).map(spell => spell.name));

  const owner = pcTrainingOwners(next).find(entry => entry.ref === ref)!;
  const spells = resolveAcquirePlan(option, { build: next, ...owner, characterLevel, answered: true, options }).lines.filter(({ apply }) => apply?.kind === "spell");
  const lines = feats.filter(id => !paid.includes(id)).flatMap(id => {
    const own = new Set(pcSlotFeatSpells(option, { build: next, options: new Map([[id, options.get(id)!]]), characterLevel }).map(({ detail }) => `${option.id}:spell:${detail}`));
    const table = spells.filter(line => own.has(line.key));
    return table.some(line => line.alreadyPresent) ? [] : table;
  });
  // The spells cast with the mark's ability, so a list kept from another mark takes the new one's.
  const ability = dragonmarkAbility({ build: next, options, characterLevel });
  const own = ownSource(option, ref);
  return { ref, option, goes, lines, build: ability && lines.length
    ? { ...next, spellSources: next.spellSources.map(source => own(source) && source.ability !== ability ? { ...source, ability } : source) } : next };
}

/** The build with the lines of a change whose spells were found. */
export function pcWithSlotTable(
  { build, ref, option, lines }: PcSlotTableChange, entity: PcAcquireEntity, options: ReadonlyMap<number, PcCatalogOptionDetail>,
  spells: ReadonlyMap<string, Omit<PcSpell, "id" | "availability">>, newId: (prefix: string) => string,
): PcBuild {
  const found = lines.filter(line => spells.has(line.key));
  if (!found.length) return build;
  const owner = pcTrainingOwners(build).find(entry => entry.ref === ref)!;
  return applyAcquireLines(option, { build, entity, ...owner, characterLevel: Math.max(1, pcTotalLevel(build)), options }, found,
    { options, spells, newId, stored: build, recordAwards: true }).build;
}

/**
 * Whether a feat taken since `before` may change the table of a slot whose feat, or the one it pays for, the viewer's sheet
 * hides: it brings a table of its own, or stands in place of a feat the slot paid for. Which one, only the save can tell.
 */
export function pcMayChangeHiddenTable(before: PcBuild, after: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>): boolean {
  if (!pcCastsSpells(after)) return false;
  const paid = new Set(after.features.flatMap(({ source }) => (source.applied ?? []).flatMap(mark => pcHeldFeatSpellSlot(mark, source)?.local?.spellIds ?? [])));
  if (!after.features.some(({ source }) => pcHidesSlotFeat(source))) return false;
  const gone = before.features.filter(({ id }) => !after.features.some(held => held.id === id));
  const replaced = before.spellSources.some(source => gone.some(({ id }) => id === source.featureId) && source.spells.some(spell => paid.has(spell.id)));
  return after.features.some(({ id, category, source }) => {
    const option = category !== "feat" || before.features.some(held => held.id === id && held.source.catalogId === source.catalogId) || source.catalogId === undefined
      ? undefined : options.get(source.catalogId);
    return !!option?.families?.length && (replaced || (option.metadata.spellSuggestions ?? []).some(spell => spell.mode === "expanded"));
  });
}
