import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import { applyRosterChange } from "./roster.js";
import type { ResolvedRosterChange, RosterRequest } from "./rosterRequest.js";
import type { RosterMember, RosterState, TurnGroup } from "./rosterTypes.js";

/** Who is a player character. That decides whose score counts and who may roll. */
export type Roles = ReadonlyMap<number, Pick<EncounterPrepTemplate, "role">>;
/** Roles, and who could roll. An absent Dexterity is an unknown one. */
export type RollFacts = ReadonlyMap<number, Pick<EncounterPrepTemplate, "role"> & Partial<Pick<EncounterPrepTemplate, "dexterity">>>;
export type SharingFacts = ReadonlyMap<number, Pick<EncounterPrepTemplate, "role" | "name" | "source" | "dexterity">>;
export type MembershipRequest = Extract<RosterRequest, { type: "group" | "join" | "split" }>;

/** The total a shared turn opens with. `choices` lists entered totals that disagree: the GM then picks
 * one or leaves the turn blank. `reason` names a rule about player characters that decided it. */
export interface SharedScore {
  initiative: number | null;
  choices?: number[];
  reason?: "pcBlank" | "pcKept";
}

export const abilityModifier = (score: number) => Math.floor((score - 10) / 2);

type Grouped = { roster: { groups: readonly TurnGroup[] } };
const groupOf = (state: Grouped, id: number) => state.roster.groups.find(group => group.memberIds.includes(id));
type Members<M> = { entityStates: readonly M[] };
type Scored = Pick<RosterMember, "instanceId" | "templateId" | "initiative" | "initiativeEntered">;
const membersOf = <M extends { instanceId: number }>(state: Members<M>, ids: readonly number[]) =>
  state.entityStates.filter(member => ids.includes(member.instanceId));
const entered = ({ initiativeEntered, initiative }: Pick<RosterMember, "initiativeEntered" | "initiative">) =>
  initiativeEntered ? initiative : null;
const canRoll = (facts: RollFacts, { templateId }: { templateId: number }) => {
  const fact = facts.get(templateId);
  return !!fact && fact.role !== "pc" && typeof fact.dexterity === "number";
};
const isPc = (roles: Roles, member: { templateId: number }) => roles.get(member.templateId)?.role === "pc";
const distinct = (values: readonly (number | null | undefined)[]) =>
  [...new Set(values.filter(total => typeof total === "number"))].sort((left, right) => left - right);
const settle = (values: number[]): SharedScore =>
  values.length > 1 ? { initiative: null, choices: values } : { initiative: values[0] ?? null };

/** The group these members leave behind, when they are only part of it. */
function leaving(state: Grouped, memberIds: readonly number[]) {
  const group = groupOf(state, memberIds[0]);
  return group && memberIds.length < group.memberIds.length && memberIds.every(id => group.memberIds.includes(id)) ? group : undefined;
}

/**
 * The total these members share in preparation, before any choice of the GM. A result a player entered
 * outranks the companions' rolls, wherever that player stands. Two players' results that differ are the
 * GM's choice, and players without any leave the turn blank for the table. Otherwise a destination keeps its total, and members split off together start blank.
 */
export function sharedScore(state: Members<Scored> & Grouped, memberIds: readonly number[], destination: TurnGroup | undefined, roles: Roles): SharedScore {
  const members = membersOf(state, memberIds);
  const pcs = members.filter(member => isPc(roles, member));
  const target = destination && entered(destination);
  const hosts = destination && membersOf(state, destination.memberIds).some(member => isPc(roles, member));
  if (hosts || pcs.length) {
    const score = settle(distinct([...(hosts ? [target] : []), ...pcs.map(entered)]));
    const others = [...(destination ? [target ?? null] : []), ...members.map(entered)];
    if (score.choices) return score;
    if (!others.some(total => total !== null && total !== score.initiative)) return score;
    return { ...score, reason: score.initiative === null ? "pcBlank" : "pcKept" };
  }
  if (destination) return { initiative: target ?? null };
  return leaving(state, memberIds) ? { initiative: null } : settle(distinct(members.map(entered)));
}

/** One combatant added in preparation, and what its arrival changes for the turn it joins. It has no total
 * yet, so the rule of a join decides whether the turn keeps the one it had. */
export function additionChanges(state: RosterState, add: Extract<ResolvedRosterChange, { type: "add" }>, roles: Roles): ResolvedRosterChange[] {
  const group = state.phase === "setup" ? state.roster.groups.find(entry => entry.id === add.groupId) : undefined;
  if (!group?.initiativeEntered) return [add];
  const instanceId = state.nextInstanceId;
  const arrival: Scored = { instanceId, templateId: add.member.templateId, initiative: 0, initiativeEntered: false };
  const { initiative } = sharedScore({ entityStates: [...state.entityStates, arrival], roster: state.roster }, [instanceId], group, roles);
  return initiative === group.initiative ? [add] : [add, { type: "initiative", instanceId, initiative }];
}

/** Another representative for each group that lost the one it rolled with: first a copy of the same
 * template, then a creature with a known Dexterity. With neither, nothing is recorded for it. An ordinary
 * group edit records it, so older splits replay unchanged. */
export function replaceRepresentatives(before: RosterState, after: RosterState, facts: RollFacts): Extract<ResolvedRosterChange, { type: "editGroup" }>[] {
  const templates = new Map(before.entityStates.map(member => [member.instanceId, member.templateId]));
  return after.roster.groups.flatMap(group => {
    // A deployed or parked part of a group is new, and starts from the group it came from.
    const origin = before.roster.groups.find(old => old.id === group.id) ??
      before.roster.groups.find(old => old.name === group.name && group.memberIds.every(id => old.memberIds.includes(id)));
    if (!origin || group.memberIds.includes(origin.rollerId)) return [];
    const members = membersOf(after, group.memberIds);
    const next = members.find(member => member.templateId === templates.get(origin.rollerId)) ??
      members.find(member => canRoll(facts, member));
    return next && next.instanceId !== group.rollerId ? [{ type: "editGroup" as const, groupId: group.id, rollerId: next.instanceId }] : [];
  });
}

export type MembershipRefusal = "unavailable" | "chooseScore" | "score";

/**
 * Resolves one change of membership in preparation into the ordinary changes that record it. The server
 * runs it on the locked board and the GM's preview runs it on the board shown, so both follow one rule.
 * The score is recorded as its own change: a plain join, group or split keeps the meaning it always had.
 */
export function resolveMembership(state: RosterState, request: MembershipRequest, roles: RollFacts):
  { changes: ResolvedRosterChange[]; board: RosterState } | { refusal: MembershipRefusal } {
  const changes: ResolvedRosterChange[] = [];
  let board = state;
  const add = (change: ResolvedRosterChange) => {
    const next = applyRosterChange(board, change);
    if (!next) return false;
    changes.push(change);
    board = next;
    return true;
  };
  const score = (instanceId: number, initiative: number | null) => {
    const slot = groupOf(board, instanceId) ?? board.entityStates.find(member => member.instanceId === instanceId)!;
    return entered(slot) === initiative || add({ type: "initiative", instanceId, initiative });
  };
  if (!request.memberIds.length) return { refusal: "unavailable" };

  if (request.type === "split") {
    if (!request.memberIds.every(id => groupOf(state, id)) || !add({ type: "split", memberIds: request.memberIds })) return { refusal: "unavailable" };
    for (const member of membersOf(state, request.memberIds)) {
      // Leaving a turn of one is no new turn, and a player keeps the result they entered.
      if (groupOf(state, member.instanceId)!.memberIds.length > 1 && !isPc(roles, member)) score(member.instanceId, null);
    }
  } else {
    const destination = request.type === "join" ? state.roster.groups.find(group => group.id === request.groupId) : undefined;
    const rule = sharedScore(state, request.memberIds, destination, roles);
    const { initiative: chosen, ...change } = request;
    if (chosen === undefined && rule.choices) return { refusal: "chooseScore" };
    if (chosen !== undefined && chosen !== rule.initiative && !rule.choices?.includes(chosen!)) return { refusal: "score" };
    const origin = request.type === "group" ? leaving(state, request.memberIds) : undefined;
    const groupId = destination?.id ?? state.roster.nextGroupId;
    if (!add(change) || !score(request.memberIds[0], chosen === undefined ? rule.initiative : chosen)) return { refusal: "unavailable" };
    // Part of a group keeps the GM's choice for its credit.
    if (origin?.credit) add({ type: "editGroup", groupId, credit: origin.credit });
  }
  // A new group keeps the representative it was asked for.
  for (const change of replaceRepresentatives(state, board, roles)) if (change.groupId < state.roster.nextGroupId) add(change);
  return { changes, board };
}

/** One way a turn can be rolled: the bonus of one template, through its first member in roster order. */
export interface ModifierOption {
  templateId: number;
  name: string;
  /** Only where another option has the same name. */
  source?: string;
  modifier: number;
  rollerId: number;
}

/** Who could roll for these members, one entry per template. Nobody rolls for a turn with a player character. */
export function modifierOptions(state: Members<{ instanceId: number; templateId: number }>, memberIds: readonly number[], facts: SharingFacts): ModifierOption[] {
  const members = membersOf(state, memberIds);
  if (members.some(member => isPc(facts, member))) return [];
  const options = new Map<number, ModifierOption & { from: string }>();
  for (const { templateId, instanceId } of members) {
    const fact = facts.get(templateId);
    if (!fact || fact.dexterity === null || options.has(templateId)) continue;
    options.set(templateId, { templateId, name: fact.name, from: fact.source, modifier: abilityModifier(fact.dexterity), rollerId: instanceId });
  }
  const all = [...options.values()];
  return all.map(({ from, ...option }) =>
    all.some(other => other.templateId !== option.templateId && other.name === option.name) ? { ...option, source: from } : option);
}

/** Who stands for the turn when nobody rolls for it now: a creature that could, else any creature. */
export function standingRoller(state: Members<{ instanceId: number; templateId: number }>, memberIds: readonly number[], facts: RollFacts): number {
  const members = membersOf(state, memberIds);
  return (members.find(member => canRoll(facts, member)) ?? members.find(member => !isPc(facts, member)))?.instanceId ?? memberIds[0];
}

/** The choice matters only while the bonuses differ. */
export const modifiersDiffer = (options: readonly ModifierOption[]) => new Set(options.map(option => option.modifier)).size > 1;

/** The bonus the group's next roll uses, or undefined when its members enter the total. */
export function rollingModifier(state: RosterState, group: TurnGroup, facts: SharingFacts): ModifierOption | undefined {
  const templateId = state.entityStates.find(member => member.instanceId === group.rollerId)?.templateId;
  return modifierOptions(state, group.memberIds, facts).find(option => option.templateId === templateId);
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const toLetters = (index: number): string => index < 26 ? String.fromCharCode(65 + index)
  : toLetters(Math.floor(index / 26) - 1) + toLetters(index % 26);
const fromLetters = (letters: string) => [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;

/**
 * The GM's name for a new shared turn, when none is typed. Copies of one template take its name, and later
 * turns of that template the next letter, so no existing turn is renamed. Mixed members take a number.
 */
export function defaultGroupName(groups: readonly Pick<TurnGroup, "name">[], templateIds: readonly number[], names: ReadonlyMap<number, { name: string }>): string {
  const name = new Set(templateIds).size === 1 ? names.get(templateIds[0])?.name : undefined;
  if (!name) {
    const used = groups.map(group => Number(/^Group (\d{1,6})$/.exec(group.name)?.[1] ?? 0));
    return `Group ${Math.max(0, ...used) + 1}`;
  }
  // The plain name stands for the first letter.
  const pattern = new RegExp(`^${escape(name)}(?: ([A-Z]{1,2}))?$`);
  const used = groups.flatMap(group => {
    const match = pattern.exec(group.name);
    return match ? [match[1] ? fromLetters(match[1]) : 0] : [];
  });
  return used.length ? `${name} ${toLetters(Math.max(...used) + 1)}` : name;
}
