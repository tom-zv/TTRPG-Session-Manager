import type { PcBuild, PcClass, PcPlayState, PcSpellId, PcSpellSource } from "shared/DTO/pcSheets/types.js";
import { pcSpellMarks } from "../pcSpellGrants.js";
import { pcMonk } from "./grants.js";

/** An exchange follows its own Monk level. Retaining the older row lets Undo restore
 * it verbatim, including when its Compendium spell is no longer visible. */
export function inactiveMysticSpells(build: PcBuild, entry: PcClass) {
  const inactive = new Set<PcSpellId>();
  if (!entry.subclass || !build.levels?.some(level => level.mysticChanges?.length)
    || pcMonk(build)?.entry.id !== entry.id) return inactive;
  for (const level of build.levels) {
    if (level.classId !== entry.id) continue;
    for (const { from, to } of level.mysticChanges ?? []) {
      inactive.add(from);
      inactive.delete(to);
    }
  }
  return inactive;
}

/** AU pp11–12. Only level picks on this source belong to this list. Extra spells, a
 * second class and a manual copy of a cantrip do not buy another replacement. */
export function mysticList(build: PcBuild) {
  const monk = pcMonk(build);
  if (!monk?.has("casting")) return;
  const { entry } = monk;
  const own = (source: PcSpellSource) => source.classId === entry.id && !source.featureId;
  const [source, duplicate] = build.spellSources.filter(own);
  if (!source || duplicate) return;
  const ids = new Set(pcSpellMarks(entry.origin).filter(mark => mark.line === "level" && mark.level <= entry.level).map(mark => mark.id));
  const inactive = inactiveMysticSpells(build, entry);
  const awarded = source.spells.filter(spell => ids.has(spell.id) && !spell.binding && spell.withSlot !== false && spell.availability !== "alwaysPrepared");
  const active = awarded.filter(spell => !inactive.has(spell.id));
  return { entry, source, ids, active, inactive, awarded };
}

/** A Mystic Arts level pick is prepared until exchanged. Long rests only recover slots. */
export function mysticPreparations(build: PcBuild, prepared: readonly PcSpellId[]): readonly PcSpellId[] {
  const list = mysticList(build);
  if (!list) return prepared;
  const kept = prepared.filter(id => !list.inactive.has(id));
  const added = list.active.filter(spell => spell.level > 0 && spell.availability === "preparable" && !kept.includes(spell.id));
  if (!added.length && kept.length === prepared.length) return prepared;
  return [...kept, ...added.map(spell => spell.id)];
}

export function prepareMysticSpells(build: PcBuild, play: PcPlayState): PcPlayState {
  const prepared = mysticPreparations(build, play.preparedSpellIds);
  return prepared === play.preparedSpellIds ? play : { ...play, preparedSpellIds: [...prepared] };
}
