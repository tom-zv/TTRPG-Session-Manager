import type { EffectPreset } from "shared/DTO/effects/types.js";
import type { PcBuild, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { HeldConcentration } from "./combat/applications.js";
import type { EffectApplication, EffectsState } from "./combat/effectsState.js";
import type { DnD5eEntityState } from "./entity.js";
import { isInPlay } from "./view.js";

export type MarkPrinting = NonNullable<EffectApplication["cast"]>["printing"];
type MarkCopy = NonNullable<PcSheet["huntersMarks"]>[number];

/** The build's copies of an official Hunter's Mark, from any source. Match on the build before its links are hidden. */
export function markCopies(build: PcBuild, printed: ReadonlyMap<number, MarkPrinting>): MarkCopy[] {
  return build.spellSources.flatMap(source => source.spells.flatMap(spell => {
    const printing = spell.spellId === undefined ? undefined : printed.get(spell.spellId);
    return printing ? [{ sourceId: source.id, spellId: spell.id, printing }] : [];
  }));
}

export const markCopy = (copies: readonly MarkCopy[] | undefined, { sourceId, spellId }: Pick<MarkCopy, "sourceId" | "spellId">) =>
  copies?.find(row => row.sourceId === sourceId && row.spellId === spellId);

/** Whom Hunter's Mark can be put on. Range and sight stay at the table. */
export const canBeQuarry = (member: Pick<DnD5eEntityState, "instanceId" | "hidden" | "inGrave" | "inReserve">, casterId: number) =>
  member.instanceId !== casterId && !member.hidden && isInPlay(member);

/** Whether what this caster holds is a mark that a cast put on the board. A GM's effect of the same name is not one. */
export const holdsMark = (effects: EffectsState | undefined, held: HeldConcentration) =>
  !!effects?.applications.some(app => app.cast?.name === "huntersMark" && held.applications.some(row => row.id === app.id));

/** The effects without this caster's marks on creatures out of play. A new cast may end those unseen.
 * Everything else that goes with them keeps its place, also what stands on the same creature. */
export function withoutLostMarks(effects: EffectsState, casterId: number, members: readonly DnD5eEntityState[]): EffectsState {
  const lost = new Set(effects.applications.filter(app => app.cast?.name === "huntersMark" && app.source === casterId)
    .flatMap(app => app.recipients).filter(row => !members.some(member => member.instanceId === row.instanceId && isInPlay(member))).map(row => row.id));
  if (!lost.size) return effects;
  return {
    ...effects,
    applications: effects.applications.map(app => ({ ...app, recipients: app.recipients.filter(row => !lost.has(row.id)) })).filter(app => app.recipients.length),
    pending: effects.pending.filter(row => row.recipientId === null || !lost.has(row.recipientId)),
  };
}

const reminders = {
  revised: "The caster's attack hits add 1d6 Force. Advantage on Perception and Survival checks to find the target. If it drops to 0 HP, a Bonus Action can move the mark.",
  older: "The caster's weapon hits add 1d6 damage. Advantage on Perception and Survival checks to find the target. If it drops to 0 HP, a Bonus Action on a later turn can move the mark.",
};

/** Both printings last longer from a level 3 and a level 5 slot. */
export function markEffect(castLevel: number, printing: MarkPrinting): EffectPreset {
  return {
    name: "Hunter's Mark", concentration: true,
    duration: { kind: "minutes", count: castLevel >= 5 ? 1440 : castLevel >= 3 ? 480 : 60, anchor: "source", boundary: "start" },
    reminders: [{ context: "active", text: reminders[printing] }],
  };
}
