import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import { printedBonus } from "./rollsNow.js";
import { PC_LIMITS } from "../pcSheet.js";
import { applyRosterChange } from "./roster.js";
import type { ResolvedRosterChange, RosterRequest } from "./rosterRequest.js";
import type { RosterMember, RosterState, SlotId, TurnGroup, TurnSlot } from "./rosterTypes.js";
import { regroupedPlace, turnSlots, turnStatus } from "./turnSlots.js";

/** Who is a player character. That decides whose score counts and who may roll. */
export type Roles = ReadonlyMap<number, Pick<EncounterPrepTemplate, "role">>;
/** Roles, and who could roll. An absent Dexterity is an unknown one. */
export type RollFacts = ReadonlyMap<number, Pick<EncounterPrepTemplate, "role"> & Partial<Pick<EncounterPrepTemplate, "name" | "dexterity" | "printedInitiative">>>;
export type SharingFacts = ReadonlyMap<number, Pick<EncounterPrepTemplate, "role" | "name" | "source" | "dexterity" | "printedInitiative">>;
export type MembershipRequest = Extract<RosterRequest, { type: "group" | "join" | "split" }>;

/** The total a shared turn opens with. `choices` lists entered totals that disagree: the GM then picks
 * one or leaves the turn blank. `reason` names a rule about player characters that decided it. */
export interface SharedScore {
  initiative: number | null;
  choices?: number[];
  reason?: "pcBlank" | "pcKept";
}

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
  return !!fact && fact.role !== "pc" && printedBonus(fact.printedInitiative, fact.dexterity, true) !== undefined;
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
    const origin = before.roster.groups.find(old => old.id === group.id);
    if (!origin || group.memberIds.includes(origin.rollerId)) return [];
    const members = membersOf(after, group.memberIds);
    const next = members.find(member => member.templateId === templates.get(origin.rollerId)) ??
      members.find(member => canRoll(facts, member));
    return next && next.instanceId !== group.rollerId ? [{ type: "editGroup" as const, groupId: group.id, rollerId: next.instanceId }] : [];
  });
}

/** Why the turns that a change of membership touches cannot change now: one is being taken, one is
 * queued ahead of the order, or some still wait while others have finished. */
export type TimingConflict = { kind: "acting" | "queued"; turn: TurnSlot } | { kind: "mixed"; acted: TurnSlot[]; waiting: TurnSlot[] };

/** In a running fight a turn can only change hands between turns that all still wait or have all finished.
 * Members out of play have no turn to lose. Replay never asks, so older merges still apply. */
export function timingConflict(state: RosterState, change: Pick<MembershipRequest, "type" | "memberIds"> & { groupId?: number }): TimingConflict | null {
  if (state.phase !== "running") return null;
  // Leaving a group of one changes the name of the turn and nothing else.
  if (change.type === "split" && change.memberIds.every(id => groupOf(state, id)?.memberIds.length === 1)) return null;
  const turns = turnSlots(state).filter(slot => slot.id === `group:${change.groupId}` || slot.memberIds.some(id => change.memberIds.includes(id)));
  const having = (status: ReturnType<typeof turnStatus>) => turns.filter(slot => turnStatus(state, slot.id) === status);
  const [acting] = having("current");
  if (acting) return { kind: "acting", turn: acting };
  const [queued] = having("queued");
  if (queued) return { kind: "queued", turn: queued };
  const acted = having("spent"), waiting = having("waiting");
  return acted.length && waiting.length ? { kind: "mixed", acted, waiting } : null;
}

/** The group of a turn that somebody else belongs to as well, the dead included. The last member of a group
 * keeps its stored position and is otherwise a combatant like any other. */
export const sharedTurn = (groups: readonly TurnGroup[], id: SlotId) => {
  const group = groups.find(entry => id === `group:${entry.id}`);
  return group && group.memberIds.length > 1 ? group : undefined;
};

const listed = (names: readonly string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

export const possessive = (name: string) => `${name}’${/s$/i.test(name) ? "" : "s"}`;

/** The refusal in the GM's words, the same in the preview and from the server. A shared turn goes by its name. */
export function conflictText(state: RosterState, conflict: TimingConflict, nameOf: (instanceId: number) => string): { title: string; reason: string } {
  const name = (slot: TurnSlot) => sharedTurn(state.roster.groups, slot.id)?.name ?? nameOf(slot.memberIds[0]);
  if (conflict.kind === "mixed") {
    const acted = conflict.acted.map(name), waiting = conflict.waiting.map(name);
    const many = waiting.length > 1;
    return { title: `${listed(acted)} ${acted.length > 1 ? "have" : "has"} acted and ${listed(waiting)} ${many ? "are" : "is"} waiting`,
      reason: `Changing who shares these turns now would cost ${listed(waiting)} a turn. Try again after ${listed(waiting)} ${many ? "act" : "acts"}.` };
  }
  const turn = name(conflict.turn);
  return conflict.kind === "acting"
    ? { title: `${turn} is acting now`, reason: `Finish ${possessive(turn)} turn before changing who shares it.` }
    : { title: `${turn} is queued to act next`, reason: `Try again after ${turn} acts.` };
}

/** Where the turns of a running fight stand once members changed hands. A turn that survives keeps its
 * place, whoever joined it. A new one stands right after the turn it came from, or in its place. */
function regroupedOrder(before: RosterState, after: RosterState): SlotId[] | null {
  const slots = turnSlots(after);
  const old = turnSlots(before);
  const kept = new Set(old.map(slot => slot.id));
  const origin = (slot: TurnSlot) => {
    const id = after.roster.groups.find(group => slot.id === `group:${group.id}`)?.rollerId ?? slot.memberIds[0];
    return old.find(entry => entry.memberIds.includes(id))?.id;
  };
  const fresh = slots.filter(slot => !kept.has(slot.id));
  const positions = old.flatMap(({ id, memberIds }) => {
    const rank = (slot: TurnSlot) => Math.min(...slot.memberIds.map(member => memberIds.indexOf(member)).filter(at => at >= 0));
    return [...slots.filter(slot => slot.id === id), ...fresh.filter(slot => origin(slot) === id).sort((a, b) => rank(a) - rank(b))];
  }).map(slot => slot.id);
  return positions.length === slots.length && slots.some((slot, index) => slot.id !== positions[index]) ? positions : null;
}

export type MembershipRefusal = "unavailable" | "chooseScore" | "score";

/**
 * Resolves one change of membership into the ordinary changes that record it. The server runs it on the
 * locked board and the GM's preview runs it on the board shown, so both follow one rule. The score is
 * recorded as its own change: a plain join, group or split keeps the meaning it always had. In a running
 * fight no score changes: a join takes the destination's total, a new turn the one of its representative.
 */
export function resolveMembership(state: RosterState, request: MembershipRequest, roles: RollFacts):
  { changes: ResolvedRosterChange[]; board: RosterState } | { refusal: MembershipRefusal } | { refusal: "timing"; conflict: TimingConflict } {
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
  const conflict = timingConflict(state, request);
  if (conflict) return { refusal: "timing", conflict };
  const live = state.phase === "running";
  // The change that moves the members also records whose turn the round is measured from.
  const regroup = (change: ResolvedRosterChange) => {
    const next = applyRosterChange(state, change);
    const reachedBy = next && regroupedPlace(state, next, request.memberIds);
    return add({ ...change, ...(reachedBy && { reachedBy }) });
  };

  if (request.type === "split") {
    if (!request.memberIds.every(id => groupOf(state, id)) || !regroup({ type: "split", memberIds: request.memberIds })) return { refusal: "unavailable" };
    if (!live) for (const member of membersOf(state, request.memberIds)) {
      // Leaving a turn of one is no new turn, and a player keeps the result they entered.
      if (groupOf(state, member.instanceId)!.memberIds.length > 1 && !isPc(roles, member)) score(member.instanceId, null);
    }
  } else {
    const destination = request.type === "join" ? state.roster.groups.find(group => group.id === request.groupId) : undefined;
    const rule = sharedScore(state, request.memberIds, destination, roles);
    const { initiative: chosen, ...change } = request;
    if (live && chosen !== undefined) return { refusal: "score" };
    if (!live && chosen === undefined && rule.choices) return { refusal: "chooseScore" };
    if (chosen !== undefined && chosen !== rule.initiative && !rule.choices?.includes(chosen!)) return { refusal: "score" };
    const origin = request.type === "group" ? leaving(state, request.memberIds) : undefined;
    const groupId = destination?.id ?? state.roster.nextGroupId;
    if (!regroup(change) || !live && !score(request.memberIds[0], chosen === undefined ? rule.initiative : chosen)) return { refusal: "unavailable" };
    // Part of a group keeps the GM's choice for its credit.
    if (origin?.credit) add({ type: "editGroup", groupId, credit: origin.credit });
  }
  const positions = live && regroupedOrder(state, board);
  if (positions) add({ type: "order", positions });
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
    const modifier = printedBonus(fact?.printedInitiative, fact?.dexterity, true);
    if (!fact || modifier === undefined || options.has(templateId)) continue;
    options.set(templateId, { templateId, name: fact.name, from: fact.source, modifier, rollerId: instanceId });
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
  return lettered(groups, name, name);
}

/** `free` while no turn has this name or a letter behind it, else the name with the next letter. */
function lettered(groups: readonly Pick<TurnGroup, "name">[], name: string, free?: string): string {
  // The plain name stands for the first letter.
  const pattern = new RegExp(`^${escape(name)}(?: ([A-Z]{1,2}))?$`);
  const used = groups.flatMap(group => {
    const match = pattern.exec(group.name);
    return match ? [match[1] ? fromLetters(match[1]) : 0] : [];
  });
  return used.length || free === undefined ? `${name} ${toLetters(Math.max(0, ...used) + 1)}` : free;
}

/** A name of its own for the part that leaves a shared turn: the next letter after the ones in use. */
export const partName = (groups: readonly Pick<TurnGroup, "name">[], name: string) =>
  lettered(groups, name.replace(/ [A-Z]{1,2}$/, "").slice(0, PC_LIMITS.label - 3).trimEnd() || name);
