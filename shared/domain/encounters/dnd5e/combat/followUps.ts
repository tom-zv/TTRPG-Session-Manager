import type { DnD5eEntityState } from "../entity.js";
import type { SpellCast } from "../../../dnd5e/spellCast.js";
import type { EffectsState, FollowUp } from "./effectsState.js";

/** Whether the table has something to do once this spell has ended on a creature. */
const follows = ({ steps, effect }: SpellCast, tempHp: number) => !!effect?.afterwards || (!!effect?.losesTempHp && tempHp > 0) ||
  steps.some(({ when }) => when?.includes("ends"));

/** Whether that is still to do when the creature itself has left play: something the table does, or an area it only stood for. */
export const outlastsHolder = ({ steps, effect }: SpellCast) => !!effect?.afterwards || steps.some(({ when, targets: { who } }) =>
  when?.includes("ends") && who !== "affected" && who !== "self");

/** Whether an effect has to keep its cast for that, beside what the spell does while it lasts. */
export const endsWithMore = ({ effect }: SpellCast) => !!(effect?.afterwards || effect?.losesTempHp || effect?.endsWithoutTempHp);

/**
 * Adds a notice for every creature that a spell ended on, however it ended, when its spell says that something follows.
 * The app only says so. `members` are the board's as they are now. A creature that left play stays on it where `outlastsHolder`,
 * for the GM alone.
 */
export function withFollowUps(before: EffectsState, after: EffectsState, members: readonly Pick<DnD5eEntityState, "instanceId" | "inGrave" | "tempHp">[]): EffectsState {
  let { nextId } = after;
  const added = before.applications.flatMap(({ id, active, source, formerSources, recipients }): FollowUp[] => {
    if (!active) return [];
    const kept = after.applications.find(app => app.id === id)?.recipients ?? [];
    const { cast } = active.spell;
    const instanceIds = recipients.filter(row => !row.dormant && !kept.some(other => other.id === row.id)).map(row => row.instanceId)
      .filter(instanceId => outlastsHolder(cast) || members.some(row => row.instanceId === instanceId && !row.inGrave && follows(cast, row.tempHp)));
    return instanceIds.length ? [{ id: nextId++, source, ...(formerSources && { formerSources }), active, instanceIds }] : [];
  });
  return added.length ? { ...after, nextId, followUps: [...after.followUps ?? [], ...added] } : after;
}

/** Takes these creatures off a notice, or without a list all of it. An empty notice goes. */
export function settleFollowUp(state: EffectsState, id: number, done?: readonly number[]) {
  const followUps = state.followUps?.flatMap(row => {
    if (row.id !== id) return [row];
    const instanceIds = row.instanceIds.filter(member => done && !done.includes(member));
    return instanceIds.length ? [{ ...row, instanceIds }] : [];
  });
  if (followUps?.length) state.followUps = followUps;
  else delete state.followUps;
}

/** What a later step belongs to: the effect that keeps the spell going, or the notice that it ended. */
export const castBehind = (effects: EffectsState | undefined, { applicationId, moment }: { applicationId: number; moment: string }) =>
  moment === "ends" ? effects?.followUps?.find(row => row.id === applicationId) : effects?.applications.find(app => app.id === applicationId);
