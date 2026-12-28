import type { PoolConnection } from "mysql2/promise";
import { wizardVolumeBuild } from "shared/domain/encounters/dnd5e/pcWizard/volumes.js";
import type { PcPlayState, PcSheet } from "shared/DTO/pcSheets/types.js";
import { readVisibleSpellPrintings } from "src/api/compendium/spells/spellModel.js";

/** An earlier printing can be chosen instead. Two printings cannot occupy two places in one allowance.
 * Replaying a previously saved pair changes nothing, even after the available editions change. */
export async function repeatedPrinting(
  connection: PoolConnection, campaignId: number | null, held: readonly number[], additions: readonly number[],
): Promise<number | undefined> {
  if (!additions.length || held.length + additions.length < 2) return;
  const names = await readVisibleSpellPrintings(connection, [...new Set([...held, ...additions])], campaignId);
  const taken = new Set(held.map(id => names.get(id)));
  for (const id of additions) {
    const name = names.get(id);
    if (name === undefined) continue;
    if (taken.has(name)) return id;
    taken.add(name);
  }
}

/** Only newly prepared ordinary spells compete with the other preparations on their own source. */
export async function repeatedPreparation(connection: PoolConnection, sheet: PcSheet, after: PcPlayState) {
  const ids = (play: PcPlayState) => [...play.preparedSpellIds, ...play.wizards?.flatMap(state => state.grimoire?.spells ?? []) ?? []];
  const before = new Set(ids(sheet.play));
  const selected = ids(after);
  if (!selected.some(id => !before.has(id))) return false;
  for (const source of wizardVolumeBuild(sheet.build, sheet.inventory.items).spellSources) {
    if (!source.classId || source.featureId) continue;
    const held: number[] = [];
    const added: number[] = [];
    for (const spell of source.spells) {
      if (spell.binding || spell.availability !== "preparable" || spell.spellId === undefined || !selected.includes(spell.id)) continue;
      (before.has(spell.id) ? held : added).push(spell.spellId);
    }
    if (await repeatedPrinting(connection, sheet.context.campaignId, held, added) !== undefined) return true;
  }
  return false;
}
