import type { DnD5eEntityState } from "../entity.js";
import type { UseRules } from "../../../dnd5e/useRules.js";
import { useOf, type ActiveUse, type EffectApplication, type EffectsState, type FollowUp } from "./effectsState.js";

/** Whether the table has something to do once this effect has ended on a creature. */
const follows = ({ steps, effect }: UseRules, tempHp: number) => !!effect?.afterwards || (!!effect?.losesTempHp && tempHp > 0) ||
  steps.some(({ when }) => when?.includes("ends"));

/** Whether it says something only while some of its temporary HP are left. */
export const asksOfTempHp = ({ rules }: ActiveUse) => follows(rules, 1) && !follows(rules, 0);

/** Whether that is still to do when the creature itself has left play: something the table does, or an area it only stood for. */
export const outlastsHolder = ({ steps, effect }: UseRules) => !!effect?.afterwards || steps.some(({ when, targets: { who } }) =>
  when?.includes("ends") && who !== "affected" && who !== "self");

/** Whether an effect has to keep its use for that, beside what it does while it lasts. */
export const endsWithMore = ({ effect }: UseRules) => !!(effect?.afterwards || effect?.losesTempHp || effect?.endsWithoutTempHp);

/** Whether its user holds an effect that only keeps the use going, as an area around them does. */
export const keptGoing = ({ rules }: ActiveUse) => rules.steps.some(({ targets, results }) => targets.who === "self" && results.some(({ kind }) => kind === "effect"));
/** Whether an effect keeps the later steps of its whole use, which one of them does. */
const keepsCommon = ({ rules }: ActiveUse) => rules.steps.some(({ when, part }) => part === undefined && when?.some(moment => moment !== "cast"));

/** What one part of a use shares with the others of it, and with no other use. Nothing for an effect that is no part. */
export const partOf = ({ id, useId, source, snapshot }: EffectApplication) => snapshot.variant && `${source}:${useOf({ id, useId })}`;

/** The parts that kept the later steps of their whole use and are gone with them, as no part was left to take them over. */
export const lastKeepers = (before: EffectsState, after: EffectsState) => before.applications.filter(app => app.active && partOf(app) && keepsCommon(app.active) &&
  !keptGoing(app.active) && !after.applications.some(other => other.id === app.id || partOf(other) === partOf(app)));

/** The later steps of a whole use go on with another part of it once the part that kept them is gone. */
export function withCommonSteps(before: EffectsState, after: EffectsState): EffectsState {
  let { applications } = after;
  for (const { id, active, source, snapshot, useId } of before.applications) {
    if (!active || !snapshot.variant || !keepsCommon(active) || keptGoing(active) || applications.some(app => app.id === id && app.active)) continue;
    const use = applications.filter(app => useOf(app) === useOf({ id, useId }) && app.source === source && app.snapshot.variant);
    const [heir] = use;
    if (!heir || use.some(app => app.active && keepsCommon(app.active))) continue;
    const steps = [...active.rules.steps.filter(({ part }) => part === undefined), ...(heir.active?.rules.steps ?? []).filter(({ part }) => part !== undefined)];
    applications = applications.map(app => app === heir ? { ...app, active: { ...active, rules: { ...active.rules, steps } } } : app);
  }
  return applications === after.applications ? after : { ...after, applications };
}

/**
 * Adds a notice for every creature that an effect ended on, however it ended, when its use says that something follows.
 * The app only says so. `members` are the board's as they are now. A creature that left play stays on it where `outlastsHolder`,
 * for the GM alone.
 */
export function withFollowUps(before: EffectsState, after: EffectsState, members: readonly Pick<DnD5eEntityState, "instanceId" | "inGrave" | "tempHp">[]): EffectsState {
  let { nextId } = after;
  const added = before.applications.flatMap(({ id, active, source, formerSources, recipients }): FollowUp[] => {
    if (!active) return [];
    const kept = after.applications.find(app => app.id === id)?.recipients ?? [];
    const { rules } = active;
    const instanceIds = recipients.filter(row => !row.dormant && !kept.some(other => other.id === row.id)).map(row => row.instanceId)
      .filter(instanceId => outlastsHolder(rules) || members.some(row => row.instanceId === instanceId && !row.inGrave && follows(rules, row.tempHp)));
    return instanceIds.length ? [{ id: nextId++, source, ...(formerSources && { formerSources }), active, instanceIds }] : [];
  });
  const state = withoutSettled(after);
  return added.length ? { ...state, nextId, followUps: [...state.followUps ?? [], ...added] } : state;
}

/** Nothing follows a failed save any more once the effect is gone from whoever failed it. */
function withoutSettled(state: EffectsState): EffectsState {
  const gone = (state.followUps ?? []).flatMap(({ id, applicationId, instanceIds }) => {
    if (applicationId === undefined) return [];
    const held = state.applications.find(app => app.id === applicationId)?.recipients ?? [];
    const over = instanceIds.filter(member => !held.some(row => row.instanceId === member));
    return over.length ? [{ id, over }] : [];
  });
  if (!gone.length) return state;
  const draft = { ...state };
  for (const { id, over } of gone) settleFollowUp(draft, id, over);
  return draft;
}

/** Notes on the draft that a creature failed the save of an effect again, where its use says what that leads to. */
export function noteFailure(draft: EffectsState, applicationId: number, instanceId: number) {
  const { active, source, formerSources } = draft.applications.find(app => app.id === applicationId) ?? {};
  if (!active || source === undefined || !active.rules.steps.some(({ when }) => when?.includes("saveFails"))) return;
  const noted = draft.followUps?.find(row => row.applicationId === applicationId);
  if (noted) noted.instanceIds = [...new Set([...noted.instanceIds, instanceId])];
  else draft.followUps = [...draft.followUps ?? [], { id: draft.nextId++, applicationId, source, ...(formerSources && { formerSources }), active, instanceIds: [instanceId] }];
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

interface LaterSource { applicationId: number; moment: string; noticeId?: number }
/** The notice that a later step was opened from. */
export const noticeOf = ({ applicationId, moment, noticeId }: LaterSource) => moment === "ends" ? applicationId : noticeId;
/** What a later step belongs to: the notice it was opened from, or the effect that keeps it going. */
export const ownerBehind = (effects: EffectsState | undefined, source: LaterSource) => {
  const notice = noticeOf(source), { applicationId, moment } = source;
  return notice === undefined ? effects?.applications.find(app => app.id === applicationId)
    : effects?.followUps?.find(row => row.id === notice && row.applicationId === (moment === "ends" ? undefined : applicationId));
};
