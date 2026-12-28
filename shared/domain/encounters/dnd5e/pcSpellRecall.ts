import { PC_EFFECT_MARK, type PcBuild, type PcPlayState, type PcPoolView, type PcSpellId, type PcSpellRecall } from "shared/DTO/pcSheets/types.js";
import { classCasting } from "./pcClassRules.js";

export const SPELL_RECALL_MARK = PC_EFFECT_MARK + "spellRecall=1";

/** XPHB p. 211 requires the Spellcasting feature. A caster subclass counts, Pact Magic
 * alone does not. Once qualified, a Pact slot is as eligible as a shared slot. */
export function pcSpellRecall(build: PcBuild): "active" | "unmet" | undefined {
  if (!build.features.some(row => row.category === "feat" && row.source.applied?.includes(SPELL_RECALL_MARK))) return;
  return build.classes.reduce((total, entry) => total + entry.level, 0) >= 19
    && build.classes.some(entry => classCasting(entry).ownSlots.some(count => count > 0)) ? "active" : "unmet";
}

export function pcReconcileRecall(build: PcBuild, play: PcPlayState): PcPlayState {
  if (!play.spellRecall || pcSpellRecall(build) === "active") return play;
  const next = { ...play };
  delete next.spellRecall;
  return next;
}

/** Resolve only a validated, successful cast. Put back exactly the paid slot, retaining any
 * other resources and effects. A preview has no die and never invents an outcome. */
export function pcResolveSpellRecall(
  build: PcBuild, before: PcPlayState, after: PcPlayState, pool: PcPoolView, revision: number,
  spell: PcSpellId | undefined, rollDie: ((sides: number) => number) | undefined,
): PcPlayState {
  const { slotLevel, id, legacyId } = pool;
  if (!rollDie || !slotLevel || slotLevel > 4 || pcSpellRecall(build) !== "active") return after;
  const roll = rollDie(4);
  const spellRecall: PcSpellRecall = { revision, slotLevel, roll, retained: roll === slotLevel, ...(spell && { spell }) };
  if (!spellRecall.retained) return { ...after, spellRecall };
  const spent = { ...after.spent };
  for (const key of legacyId ? [id, legacyId] : [id]) {
    if (before.spent[key] === undefined) delete spent[key];
    else spent[key] = before.spent[key];
  }
  return { ...after, spent, spellRecall };
}

export function pcRecallText({ slotLevel, roll, retained }: Pick<PcSpellRecall, "slotLevel" | "roll" | "retained">) {
  return `Spell Recall · d4 rolled ${roll} · level ${slotLevel} slot ${retained ? "kept" : "spent"}`;
}
