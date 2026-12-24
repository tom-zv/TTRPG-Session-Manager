import type { PoolConnection } from "mysql2/promise";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { buildSpellLookup, resolveSpell, spellKey } from "shared/domain/dnd5e/spell.js";
import { castsWithClass, ownSource, pcClassSpellSources, spellLine } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { pcOriginAt, pcTrainingOwners } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { pcSpellMarks, type PcGrantSpell } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { readPcCatalogOption } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import { fetchSpellById, fetchSpellRefIndex, type SpellWithTags } from "src/api/compendium/spells/spellModel.js";

/** The compendium spell an option's grant names, read by the players' rule: null when the campaign cannot use it. */
export async function findGrantSpell(
  connection: PoolConnection, campaignId: number | null, option: PcCatalogOptionDetail, spell: PcGrantSpell,
): Promise<SpellWithTags | null> {
  const read = (id: number) => fetchSpellById(connection, id, { isGm: false, campaignId });
  if (spell.spellId !== undefined) return read(spell.spellId);
  const name = spell.name.trim();
  const lookup = buildSpellLookup(await fetchSpellRefIndex(connection, [name]));
  const exact = resolveSpell(lookup, spell);
  // The index includes hidden and out-of-campaign spells. A match must pass its own visibility check.
  if (exact) return read(exact.id);
  if (option.origin !== "imported" || spell.choice !== undefined || spell.source?.trim().toLowerCase() !== "phb") return null;

  // Only a live canonical name qualifies, never an alias or a former name. Verify its immutable import identity too.
  const candidates = lookup.byName.get(name.toLowerCase())?.filter(row => row.source.trim().toLowerCase() === "xphb");
  if (candidates?.length !== 1) return null;
  const found = await read(candidates[0].id);
  return found?.spell.import_key === spellKey(name, "XPHB") ? found : null;
}

/** The held feats whose spells a feat-spell-slot option gives, which its plan reads. */
async function slotFeats(connection: PoolConnection, campaignId: number | null, build: PcBuild, option: PcCatalogOptionDetail) {
  const feats = new Map<number, PcCatalogOptionDetail>();
  if (!option.metadata.featSpellSlot) return feats;
  for (const optionId of new Set(build.features.flatMap(feature => feature.source.catalogId ?? []))) {
    const feat = await readPcCatalogOption({ campaignId, optionId, includeHidden: true }, connection);
    if (feat) feats.set(optionId, feat);
  }
  return feats;
}

/**
 * The spells an option grants an owner at the levels `build` reaches, with no choice to make: each with the key its
 * spell mark carries once taken. Held spells are listed too.
 */
export async function originSpellLines(
  connection: PoolConnection, campaignId: number | null, build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail,
): Promise<{ line: string; spell: PcGrantSpell }[]> {
  if (!option.metadata.spellSuggestions?.length && !option.metadata.featSpellSlot) return [];
  const owner = pcTrainingOwners(build).find(entry => entry.ref === ref);
  if (!owner) return [];
  const { lines } = resolveAcquirePlan(option, {
    build, ...owner, characterLevel: Math.max(1, pcTotalLevel(build)), answered: true,
    options: await slotFeats(connection, campaignId, build, option),
  });
  return lines.flatMap(({ key, apply, unticked }) => apply?.kind === "spell" && apply.spell.choice === undefined && !unticked
    ? [{ line: spellLine(key, apply.spell), spell: apply.spell }] : []);
}

/** The spell lines an owner has taken, the spell of one since deleted by hand too: its mark stays. */
export const takenSpellLines = (build: PcBuild, ref: PcOriginRef): Set<string> =>
  new Set(pcSpellMarks(pcOriginAt(build, ref)).map(mark => mark.line));

/** Whether the spell list an owner's grants go to already holds the spell, linked to it or written by its name. */
export function originHoldsSpell(build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail, { spell: held }: SpellWithTags): boolean {
  const same = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();
  const classId = pcTrainingOwners(build).find(entry => entry.ref === ref)?.classId;
  const entry = build.classes.find(candidate => candidate.id === classId);
  const sources = castsWithClass(option, entry) ? pcClassSpellSources(build, entry) : build.spellSources.filter(ownSource(option, ref));
  return sources.some(source => source.spells.some(spell => spell.spellId === held.id
    || (spell.spellId === undefined && same(spell.name, held.name) && (!spell.source || same(spell.source, held.source)))));
}
