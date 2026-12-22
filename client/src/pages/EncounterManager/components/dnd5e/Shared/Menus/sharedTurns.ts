import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import { groupAt } from "shared/domain/encounters/dnd5e/combat/credit.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { additionChanges, conflictText, possessive, resolveMembership, rollingModifier, sharedTurn, type MembershipRefusal, type MembershipRequest, type ModifierOption, type SharingFacts } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import { applyRosterChange } from "shared/domain/encounters/dnd5e/combat/roster.js";
import { firstTurn } from "shared/domain/encounters/dnd5e/combat/turnForecast.js";
import { slotEntered, turnSlots, turnStatus } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { RosterState, TurnGroup, TurnSlot } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { tellApart } from "../turnText.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { makeEntityStateful } from "shared/domain/encounters/dnd5e/events/modules/global.js";

/** What a roster asks to review. Nothing is sent before the GM confirms it. */
export type SharedTurnRequest =
  /** Give these combatants one turn, or add them to `groupId`. `pick` asks for the other turn first. */
  | { kind: "share"; memberIds: number[]; groupId?: number; pick?: boolean }
  /** Move some members of one shared turn elsewhere. */
  | { kind: "move"; groupId: number; memberIds: number[] };

export type PrepFacts = ReadonlyMap<number, Pick<EncounterPrepTemplate, "dexterity">>;

/** One turn of the board: a shared one or a combatant on its own. */
export interface PrepTurn { key: string; group?: TurnGroup; members: DnD5eEntity[]; score: number | null }

/** The score a creature rolls with. One this campaign is no longer offered still has its own sheet, as on the server. */
export const dexterityOf = (member: DnD5eEntity, prep: PrepFacts | undefined): number | null =>
  (prep?.has(member.templateId) ? prep.get(member.templateId)?.dexterity : member.abilityScores?.dex) ?? null;

/** What the board itself knows of each creature, as the server places a tie and picks a representative by. */
export const boardFacts = (entities: readonly DnD5eEntity[]) =>
  new Map(entities.map(member => [member.templateId, { role: member.role, dexterity: dexterityOf(member, undefined) }]));

/** Adds a second turn. The last member of a turn that was shared leaves it in the same request, with its
 * score and place. Null while anyone else is in it, the dead included. */
export function secondTurnCommands(groups: readonly TurnGroup[], instanceId: number, initiative: number | null) {
  const group = groups.find(entry => entry.memberIds.includes(instanceId));
  if (group && group.memberIds.length > 1) return null;
  return [...(group ? [{ type: "split" as const, memberIds: [instanceId] }] : []), { type: "addTurn" as const, instanceId, initiative }];
}

/** The creature, with its stable number while the board holds another copy, and its source beside another creature of
 * that name and number. Neither a public name nor a GM label replaces it. */
export function copyNames(entities: readonly DnD5eEntity[]) {
  const copies = new Map<number, number>();
  for (const { templateId } of entities) copies.set(templateId, (copies.get(templateId) ?? 0) + 1);
  const numberOf = (member: DnD5eEntity) => (copies.get(member.templateId) ?? 0) > 1 ? `#${member.copyNumber}` : "";
  const byId = new Map(entities.map(member => [member.instanceId, member]));
  const names = tellApart([...byId.keys()], id => byId.get(id)!.name, id => numberOf(byId.get(id)!), id => `(${byId.get(id)!.source})`);
  return { numberOf, nameOf: (member: DnD5eEntity) => names.get(member.instanceId) ?? member.name };
}

/** What else the GM knows this combatant by. An automatic name only repeats the copy number. */
export function extraLabel(member: DnD5eEntity): string | undefined {
  const label = member.privateLabel || (member.displayNameSource === "automatic" ? undefined : member.displayName);
  return label === member.name ? undefined : label || undefined;
}

/** Selected combatants as the roster names them: "Captain, Scout #2, #7", or a label with its number. */
export function selectedNames(ids: readonly number[], entities: readonly DnD5eEntity[], limit = 6): string {
  const { numberOf } = copyNames(entities);
  const members = ids.flatMap(id => entities.find(member => member.instanceId === id) ?? []);
  const names = new Map<string, string>();
  for (const member of members.slice(0, limit)) {
    const label = extraLabel(member);
    const key = label ? `member:${member.instanceId}` : `template:${member.templateId}`;
    names.set(key, names.has(key) ? `${names.get(key)}, ${numberOf(member)}` : `${label ?? member.name} ${numberOf(member)}`.trim());
  }
  return [...names.values()].join(", ") + (members.length > limit ? ` and ${members.length - limit} more` : "");
}

/** The board a review was opened on, with the names, roles and Dexterity its rules read. Combatants who left the
 * reviewed placement since are not `members`. */
export function readBoard(encounter: DnD5eEncounter, prep: PrepFacts | undefined, gone: ReadonlySet<number> = new Set()) {
  const state = rosterState({ ...encounter, entityStates: encounter.entities });
  const facts: SharingFacts = new Map(encounter.entities.map(member =>
    [member.templateId, { role: member.role, name: member.name, source: member.source, dexterity: dexterityOf(member, prep) }]));
  return { encounter, version: encounter.version, state, facts, ...copyNames(encounter.entities),
    members: new Map(encounter.entities.filter(member => !gone.has(member.instanceId)).map(member => [member.instanceId, member])) };
}
export type SharingBoard = ReturnType<typeof readBoard>;

export function turnsOf({ members }: SharingBoard, state: RosterState): PrepTurn[] {
  const turns = new Map<string, PrepTurn>();
  for (const row of state.entityStates) {
    const member = members.get(row.instanceId);
    if (!member || row.inGrave) continue;
    const group = state.roster.groups.find(item => item.memberIds.includes(row.instanceId));
    const key = group ? `group:${group.id}` : `actor:${row.instanceId}`;
    const { initiative, initiativeEntered } = group ?? row;
    const turn = turns.get(key) ?? { key, group, members: [], score: initiativeEntered ? initiative : null };
    turn.members.push(member);
    turns.set(key, turn);
  }
  return [...turns.values()];
}

export const gmName = (member: DnD5eEntity) => member.privateLabel || member.displayName || member.name;
/** Whether somebody else belongs to this turn as well, the dead included. */
export const isShared = ({ group }: Pick<PrepTurn, "group">) => !!group && !!sharedTurn([group], `group:${group.id}`);
/** A turn of one is shown as its combatant, whatever group it once belonged to. */
export const turnName = (turn: Pick<PrepTurn, "group" | "members">) => isShared(turn) ? turn.group!.name : gmName(turn.members[0]);
export const showScore = (score: number | null) => score === null ? "—" : String(score);
export const alike = (members: readonly DnD5eEntity[]) => members.every(member => member.templateId === members[0].templateId);
export { possessive };
export const signed = (value: number) => value < 0 ? `−${-value}` : `+${value}`;
export const modifierName = ({ name, source, modifier }: ModifierOption) => `${name}${source ? ` (${source})` : ""} ${signed(modifier)}`;

/** Whether statistics would credit this turn's damage to the group. */
export const poolsCredit = (state: RosterState, instanceId: number, facts: SharingFacts) =>
  !!groupAt({ members: state.entityStates, groups: state.roster.groups }, instanceId, facts)?.pooled;

/** What changes for a turn that stays, besides its members and total. A turn of one still rolls and earns credit
 * as its group, although the roster shows only its combatant. */
export function turnChanges(from: SharingBoard, after: RosterState, group: TurnGroup): string[] {
  const next = after.roster.groups.find(item => item.id === group.id);
  if (!next?.memberIds.length || !group.memberIds.length) return [];
  const last = next.memberIds.length === 1 ? from.members.get(next.memberIds[0]) : undefined;
  const name = last ? `${from.nameOf(last)}, the last in ${group.name},` : group.name;
  const changes: string[] = [];
  const [old, now] = [rollingModifier(from.state, group, from.facts), rollingModifier(after, next, from.facts)];
  if (old && now && old.modifier !== now.modifier) changes.push(`Future rolls for ${name} use ${modifierName(now)} instead of ${modifierName(old)}.`);
  const pooled = [poolsCredit(from.state, group.memberIds[0], from.facts), poolsCredit(after, next.memberIds[0], from.facts)];
  if (pooled[0] !== pooled[1]) changes.push(`Damage credit for ${name} will change from ${pooled[0] ? "group to individual" : "individual to group"}.`);
  return changes;
}

/** Every turn these members are part of once the change is made: the new or joined one and what is left of the others. */
export const turnsAfter = (board: SharingBoard, after: RosterState, before: readonly PrepTurn[]) => {
  const ids = new Set(before.flatMap(turn => turn.members.map(member => member.instanceId)));
  const place = (turn: PrepTurn) => { const at = before.findIndex(other => other.key === turn.key); return at < 0 ? before.length : at; };
  return turnsOf(board, after).filter(turn => turn.members.some(member => ids.has(member.instanceId))).sort((left, right) => place(left) - place(right));
};

export const blankPlayer = (names: string, cleared: string) =>
  `${names} has no initiative yet, so the turn stays blank${cleared ? ` and ${cleared}` : ""}. Enter the player’s total when they roll.`;

/** What adding these templates to a shared turn does to it in preparation, under the rule the server applies. */
export function reviewAddition(board: SharingBoard, group: TurnGroup, templates: readonly { templateId: number; name: string; role: DnD5eEntity["role"] }[]) {
  const inReserve = board.state.entityStates.find(member => group.memberIds.includes(member.instanceId))?.inReserve;
  let after: RosterState | null = board.state;
  for (const { templateId, name } of templates) {
    const add = { type: "add" as const, member: makeEntityStateful(templateId, after.nextInstanceId, 1), name, partyMember: false, inReserve, groupId: group.id };
    for (const change of additionChanges(after, add, board.facts)) {
      after = applyRosterChange(after, change);
      if (!after) return undefined;
    }
  }
  const score = totalOf(after, group.id);
  const players = templates.filter(template => template.role === "pc").map(template => template.name);
  const cleared = group.initiativeEntered && score === null;
  return {
    notices: [
      ...(cleared ? [] : [score === null ? `${group.name} stays blank until its total is entered.` : `Everyone in ${group.name} has Initiative ${score}.`]),
      ...(cleared ? [blankPlayer(listed(players), `${possessive(group.name)} ${group.initiative} is cleared`)] : []),
      ...turnChanges(board, after, group),
    ],
  };
}

const totalOf = (state: RosterState, id: number) => {
  const group = state.roster.groups.find(item => item.id === id);
  return group?.initiativeEntered ? group.initiative : null;
};

export const listed = (names: string[]) => names.length < 3 ? names.join(" and ") : `${names.length} combatants`;

export const refusals: Record<MembershipRefusal, string> = {
  unavailable: "These combatants cannot share a turn. Someone may be in reserve, in the grave or hold a second turn.",
  chooseScore: "Choose a total",
  score: "Choose a total",
};

export type MembershipResult = ReturnType<typeof resolveMembership>;

/** What a change in a running fight does to the round, or why it cannot be made now. */
export interface TurnTiming { blocked: boolean; title: string; reason: string }

/** Read from the change the server would record, for the members who move and the turn they end up in. */
export function turnTiming({ state, encounter }: SharingBoard, result: MembershipResult, request: MembershipRequest): TurnTiming | undefined {
  if (state.phase !== "running") return undefined;
  const name = (id: number) => { const member = encounter.entities.find(row => row.instanceId === id); return member ? gmName(member) : `#${id}`; };
  if ("conflict" in result) return { blocked: true, ...conflictText(state, result.conflict, name) };
  if (!("board" in result)) return undefined;
  const { board } = result;
  const touches = (slot: { memberIds: number[] }) => slot.memberIds.some(id => request.memberIds.includes(id));
  const slots = turnSlots(board);
  const mine = slots.filter(touches);
  const start = firstTurn(state, board, mine.map(slot => slot.id));
  const source = turnSlots(state).find(touches);
  if (!start || !source) return undefined;
  const label = (slot: TurnSlot, groups: readonly TurnGroup[]) => sharedTurn(groups, slot.id)?.name ?? name(slot.memberIds[0]);
  const at = slotEntered(board, start.slot) ? `at initiative ${start.slot.initiative}` : "after every score";
  const waiting = turnStatus(state, source.id) === "waiting";
  const title = `${mine.length > 1 ? `${mine.length} separate turns` : label(start.slot, board.roster.groups)} · Round ${board.currentRound + (start.when === "nextRound" ? 1 : 0)} ${at}`;
  if (request.type !== "split" && turnSlots(state).filter(slot => touches(slot) || slot.id === start.slot.id).length > 1) {
    return { blocked: false, title, reason: waiting ? "These turns are waiting. Everyone in them still acts once this round."
      : "These turns have finished. Nobody acts again this round." };
  }
  const index = slots.indexOf(mine[0]);
  const stays = slots[index - 1] && slots[index - 1].memberIds.some(id => source.memberIds.includes(id)) ? slots[index - 1] : undefined;
  const place = stays ? `right after ${label(stays, board.roster.groups)}` : `in ${possessive(label(source, state.roster.groups))} place`;
  return { blocked: false, title, reason: `${label(source, state.roster.groups)} ${waiting ? "is waiting" : "has acted"}. ${mine.length > 1 ? "The new turns keep" : "The new turn keeps"} ${slotEntered(board, start.slot) ? start.slot.initiative : "no score"}, ${place}.` };
}

/** Whether the board already has the turns a request asked for. */
export function sharingHolds({ state: { roster: { groups } } }: SharingBoard, requests: readonly MembershipRequest[]) {
  return requests.every(request => {
    const ids = request.memberIds;
    if (request.type === "join") return groups.some(group => group.id === request.groupId && ids.every(id => group.memberIds.includes(id)));
    if (request.type === "split") return !groups.some(group => group.memberIds.some(id => ids.includes(id)));
    return groups.some(group => group.name === request.name && group.memberIds.length === ids.length && ids.every(id => group.memberIds.includes(id)));
  });
}

/** What the GM reads in a review, to tell whether a newer board says something else. */
export const reviewed = (board: SharingBoard, result: MembershipResult | undefined, request: MembershipRequest) => result && [
  turnTiming(board, result, request),
  "board" in result && turnsOf(board, result.board).filter(turn => turn.members.some(member => request.memberIds.includes(member.instanceId)))
    .map(turn => [turn.key, turn.group?.name, turn.score, turn.members.map(member => member.instanceId)]),
];
