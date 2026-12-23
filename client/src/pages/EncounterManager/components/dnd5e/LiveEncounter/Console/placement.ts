import type { PlacementRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { RosterState, SlotId, TurnSlot } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { insertRefusal, insertTarget, placementRefusalText, positionsOf, resolvePlacement, type ReserveEntry } from "shared/domain/encounters/dnd5e/combat/reserves.js";
import { firstTurn, positionForecast, type TurnStart } from "shared/domain/encounters/dnd5e/combat/turnForecast.js";
import { currentSlot, slotEntered, slotRank, turnSlots, turnStatus } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { SharingBoard } from "../../Shared/Menus/sharedTurns.js";
import type { Doubt } from "../../Shared/useBoardDraft.js";
import { parseScore } from "../../Shared/Prep/ScoreInput.js";
import { countOf, secondTurnReturn, shownScore, turnLabel } from "../../Shared/turnText.js";

export type Method = "enter" | "roll" | "blank";
export type Visibility = "keep" | "show" | "hide";
/** What the GM has chosen for one waiting turn. Nothing of it is saved before it is sent. Until a method is
 * chosen, the members who arrive decide it. */
export interface ArrivalDraft { ids: number[]; visibility: Visibility; method?: Method; text: string; insert: boolean }

export type Deploy = Extract<PlacementRequest, { type: "deploy" }>;

export interface ArrivalReading {
  /** Null while something is missing. */
  command: Deploy | null;
  title: string;
  why: string;
  /** The turn an insert would come after, when the choices allow one. */
  after?: string;
  shown: string;
  /** How many of the turn stay behind. */
  stays?: number;
  rest: string;
}

const hasPlayer = ({ members }: SharingBoard, ids: readonly number[]) => ids.some(id => members.get(id)?.role === "pc");

const deployRoll = (board: SharingBoard, memberIds: number[]) =>
  "board" in resolvePlacement(board.state, { type: "deploy", memberIds, timing: "normal", initiative: "roll" }, board.facts);

/** How the chosen members can get a score. A player character’s is never rolled, and two saved scores stay as they are. */
export function methodsFor(board: SharingBoard, entry: ReserveEntry, ids: readonly number[]): Method[] {
  const two = entry.scores.length > 1;
  if (two && !entry.scores.includes(null)) return [];
  const roll: Method[] = deployRoll(board, ids.length ? [...ids] : entry.members.map(row => row.instanceId)) ? ["roll"] : [];
  return two ? [...roll, "blank"] : ["enter", ...roll, "blank"];
}

/** The GM’s choice while these members allow it, else what they open with. */
export function methodOf(board: SharingBoard, entry: ReserveEntry, { ids, method }: Pick<ArrivalDraft, "ids" | "method">): Method {
  const methods = methodsFor(board, entry, ids);
  if (method && methods.includes(method)) return method;
  return !entry.scores.includes(null) ? "enter" : board.state.phase === "running" && methods.includes("roll") ? "roll" : "blank";
}

/** `picks` are the members an earlier draft had chosen. Whoever joined since is never chosen for the GM. */
export function openingDraft(entry: ReserveEntry, picks?: readonly number[]): ArrivalDraft {
  const [score] = entry.scores;
  return { ids: entry.members.map(row => row.instanceId).filter(id => !picks || picks.includes(id)), visibility: "keep", insert: false,
    text: score === null ? "" : String(score) };
}

/** What a draft was made from. When any of it changes the draft starts over. */
export interface Source { live: boolean; id: SlotId; scores: (number | null)[]; members: { id: number; hidden: boolean }[] }

export const sourceOf = (state: RosterState, { id, scores, members }: Pick<ReserveEntry, "id" | "scores" | "members">): Source =>
  ({ live: state.phase === "running", id, scores, members: members.map(row => ({ id: row.instanceId, hidden: !!row.hidden })) });

export const sameSource = (left: Source, right: Source | undefined) => JSON.stringify(left) === JSON.stringify(right);

/** Why a draft of `picks` starts over on this board, in one line. */
export function sourceChange(before: Source, now: Source, picks: readonly number[]): string {
  const has = ({ members }: Source, id: number) => members.some(member => member.id === id);
  if (picks.some(id => !has(now, id))) return "Someone you chose is no longer here. Check who is left and choose again.";
  if (now.members.some(({ id }) => !has(before, id))) return "Someone joined this turn on the board. They are not chosen. Check it and choose again.";
  if (before.members.length !== now.members.length) return "Someone left this turn on the board. Check it and choose again.";
  if (JSON.stringify(before.scores) !== JSON.stringify(now.scores)) return "The saved initiative of this turn changed on the board. Check it and choose again.";
  return "This turn changed on the board. Check it and choose again.";
}

export const labelIn = (board: SharingBoard, state: RosterState, slot: Pick<TurnSlot, "id" | "memberIds">) =>
  turnLabel(state.roster.groups, board.encounter.entities, slot.id, slot.memberIds);

export const visibilityText = (total: number, hidden: number) =>
  !hidden ? `${total} visible` : hidden === total ? `${total} hidden` : `${total - hidden} visible · ${hidden} hidden`;

export const staysHidden = (visibility: Visibility, member: Pick<DnD5eEntity, "hidden">) =>
  visibility === "keep" ? !!member.hidden : visibility === "hide";

/** What this draft does on a board, from the change the server would record there. */
export function readArrival(board: SharingBoard, entry: ReserveEntry, draft: ArrivalDraft): ArrivalReading {
  const { state, facts } = board;
  const live = state.phase === "running";
  const two = entry.scores.length > 1;
  const members = entry.members.filter(row => draft.ids.includes(row.instanceId)).flatMap(row => board.members.get(row.instanceId) ?? []);
  const ids = members.map(member => member.instanceId);
  const left = entry.members.length - ids.length;
  const parsed = parseScore(draft.text);
  const nothing = { command: null, shown: "None selected", rest: "" };
  if (!ids.length) return { ...nothing, title: "Choose who arrives", why: "Everyone is still in reserve." };

  const shown = visibilityText(ids.length, members.filter(member => staysHidden(draft.visibility, member)).length);
  const method = methodOf(board, entry, draft);
  const typed = !two && method === "enter";
  if (typed && (!parsed.ok || parsed.value === null)) {
    return { command: null, shown, rest: "", title: "Enter an initiative total", why: "Zero is a valid result." };
  }
  const rolls = method === "roll";
  const target = insertRefusal(state, ids, facts, method !== "blank") === null ? insertTarget(state) : null;
  const after = target ? labelIn(board, state, target) : undefined;
  const command: Deploy = { type: "deploy", memberIds: ids, timing: draft.insert && target ? "actNext" : "normal",
    ...(draft.visibility !== "keep" && { hidden: draft.visibility === "hide" }),
    ...(rolls ? { initiative: "roll" as const } : two ? {} : { initiative: typed && parsed.ok ? parsed.value : null }) };
  const resolved = resolvePlacement(state, command, facts);
  if ("refusal" in resolved) {
    return { command: null, shown, rest: "", title: "Cannot arrive this way", why: placementRefusalText(resolved.refusal, members.map(member => board.nameOf(member)).join(", ")) };
  }
  const group = ids.length > 1 ? resolved.board.roster.groups.find(item => item.memberIds.includes(ids[0])) : undefined;
  const rest = [
    group && (left > 0 ? `One shared turn, ${group.name}` : "One shared turn"),
    hasPlayer(board, ids) && "PC · Keeps sheet HP",
  ].filter(Boolean).join(" · ");
  return { command, after, shown, stays: left, rest, ...(!live ? prepWords(entry, method, two) : timing()) };

  function timing(): { title: string; why: string } {
    const next = resolved as Extract<typeof resolved, { board: RosterState }>;
    if (two) {
      const both = secondTurnReturn(state, next.board, ids[0]);
      return { title: rolls ? "First turn depends on the roll" : both?.first ?? "",
        why: `${rolls ? "Rolls each missing score once." : both?.why ?? ""} Deploy once with both scores. Act next is unavailable for two turns.`.trim() };
    }
    const start = firstTurn(state, next.board, positionsOf(next.board, ids));
    if (!start) return { title: "", why: "" };
    if (start.when === "now") return { title: "Starts its turn now", why: rolls ? "Nobody else is acting. Rolls once for its place in the order." : "Nobody else is acting." };
    if (command.timing === "actNext") return { title: `After ${after} · Round ${state.currentRound}`,
      why: rolls ? "Once only. Rolls once for its place from next round." : "Once only. Uses its initiative from next round." };
    if (rolls) return { title: "First turn depends on the roll", why: `Rolls once for ${ids.length === 1 ? "this creature" : "this group"}.` };
    return { title: start.when === "thisRound" ? "First turn this round" : `First turn in round ${state.currentRound + 1}`,
      why: whyThen(board, next.board, start) };
  }
}

function prepWords(entry: ReserveEntry, method: Method, two: boolean) {
  if (method === "roll") return { title: "Roll once for the opening roster", why: "The result is kept until combat starts." };
  if (two && !entry.scores.includes(null)) return { title: "Opening roster", why: "Both turns keep their scores for the start of combat." };
  return { title: "Opening roster", why: method === "blank" ? "Initiative can wait until the table." : "This initiative is kept for the start of combat." };
}

/** Whether the count has passed, and who is beside this turn where a total is shared or missing. */
export function whyThen(board: SharingBoard, after: RosterState, { slot, when }: TurnStart): string {
  if (!slotEntered(after, slot)) {
    const last = when === "thisRound" ? "Comes after every score, negative ones too." : "Turns without a score have passed this round.";
    return `Initiative blank. ${last} Enter the table result on the roster.`;
  }
  const score = shownScore(slot.initiative);
  const passed = when === "thisRound" ? `Initiative ${score} is still ahead.` : `Initiative ${score} has passed this round.`;
  const tie = tieOf(after, slot);
  return tie ? `${passed} Tied, ${tie.side} ${labelIn(board, after, tie.slot)}.` : passed;
}

/** The turn of the same total that this one stands beside. */
export function tieOf(state: RosterState, slot: TurnSlot): { side: "after" | "before"; slot: TurnSlot } | undefined {
  if (!slotEntered(state, slot)) return undefined;
  const slots = turnSlots(state);
  const index = slots.findIndex(other => other.id === slot.id);
  const tied = (other: TurnSlot | undefined) => !!other && other.initiative === slot.initiative && slotEntered(state, other);
  const [before, after] = [slots[index - 1], slots[index + 1]];
  return tied(before) ? { side: "after", slot: before } : tied(after) ? { side: "before", slot: after } : undefined;
}

/** A move as it is sent, with the board it was reviewed on. */
export interface Placement { command: PlacementRequest; reviewed: SharingBoard }

/** What the board shows of these members, and where their turns stand. An insert also belongs to the turn it interrupts. */
export function placed(state: RosterState, ids: readonly number[]): string {
  const { entityStates, phase, currentRound, roster } = state;
  const groups = roster.groups.filter(group => group.memberIds.some(id => ids.includes(id)));
  const slots = turnSlots(state);
  const { actNext, occurrence } = roster.schedule;
  return JSON.stringify([
    entityStates.filter(row => ids.includes(row.instanceId)).map(row => {
      const second = roster.extraTurns?.find(turn => turn.instanceId === row.instanceId);
      return [row.instanceId, !!row.inReserve, !!row.inGrave, !!row.hidden,
        ...[row, second].map(turn => turn && [turn.initiativeEntered, turn.initiativeEntered && turn.initiative])];
    }),
    groups.map(group => [group.id, group.memberIds]),
    phase === "running" && slots.filter(slot => slot.memberIds.some(id => ids.includes(id))).map(slot => actNext.includes(slot.id)
      ? [currentRound, currentSlot(state)?.id, occurrence?.id, actNext.slice(0, actNext.indexOf(slot.id) + 1)]
      : [turnStatus(state, slot.id), slots.slice(0, slots.indexOf(slot)).filter(other => slotRank(state, other) === slotRank(state, slot)).map(other => other.id)]),
  ]);
}

/** Null when the board would refuse the move. */
export const placement = (board: SharingBoard, command: PlacementRequest): Placement | null =>
  "board" in resolvePlacement(board.state, command, board.facts) ? { command, reviewed: board } : null;

/** The dice behind the totals this board shows for the turns the move rolls. Null when no roll of them gives one. */
function diceBehind({ roster, entityStates }: RosterState, { command, reviewed }: Placement): number[] | null {
  if (command.type !== "deploy" || command.initiative !== "roll") return [];
  const lowest = resolvePlacement(reviewed.state, command, reviewed.facts, () => 1);
  if ("refusal" in lowest) return null;
  const dice = lowest.changes.flatMap(change => {
    if (change.type !== "initiative") return [];
    const { instanceId, extra, initiative } = change;
    const turn = extra ? roster.extraTurns?.find(other => other.instanceId === instanceId)
      : roster.groups.find(group => group.memberIds.includes(instanceId)) ?? entityStates.find(row => row.instanceId === instanceId);
    return [turn?.initiativeEntered ? turn.initiative - initiative! + 1 : NaN];
  });
  return dice.every(die => Number.isInteger(die) && die >= 1 && die <= 20) ? dice : null;
}

/** Whether the board shows exactly what this move leaves on the board it was reviewed on, by the server’s own
 * transition. Members in play some other way are no answer, and neither is a total the roll could not give. */
export const placementHolds = ({ state }: SharingBoard, sent: readonly Placement[]) => sent.every(move => {
  const { command, reviewed } = move;
  const dice = diceBehind(state, move);
  const result = dice && resolvePlacement(reviewed.state, command, reviewed.facts, () => dice.shift()!);
  return !!result && "board" in result && placed(state, command.memberIds) === placed(result.board, command.memberIds);
});

/** Where these members are on the board now, for a move that could not be confirmed. */
function whereabouts(board: SharingBoard, ids: readonly number[]): string {
  const rows = ids.flatMap(id => board.members.get(id) ?? []);
  const active = rows.filter(row => !row.inReserve && !row.inGrave);
  const waiting = rows.filter(row => row.inReserve && !row.inGrave);
  const dead = rows.filter(row => row.inGrave).length;
  const lost = ids.length - rows.length;
  return [
    active.length > 0 && `${active.length} in ${board.state.phase === "running" ? "play" : "the opening roster"} · ${visibilityText(active.length, active.filter(row => row.hidden).length)} · ${arrivedText(board, active.map(row => row.instanceId), false)}`,
    waiting.length > 0 && `${waiting.length} in reserve`,
    dead > 0 && `${dead} in the grave`,
    lost > 0 && `${lost} removed`,
  ].filter(Boolean).join(". ");
}

/** Why a draft ended, with the chosen members as the board shows them now. */
export function doubtText(board: SharingBoard, doubt: Doubt, ids: readonly number[], change?: string): string {
  const now = ids.length ? `On the board now: ${whereabouts(board, ids)}.` : "";
  return doubt === "unanswered" ? `No answer came, and the board differs from what you sent. ${now} Check it and choose again.`
    : doubt === "disconnected" ? "The board may have changed while it was disconnected. Start again from what it shows now."
    : change ?? `This turn changed on the board. ${now}`.trim();
}

/** Where an arrived turn stands on the board now. */
export function arrivedText(board: SharingBoard, memberIds: readonly number[], rolled: boolean): string {
  const { state } = board;
  const slots = turnSlots(state).filter(slot => (positionsOf(state, memberIds) as SlotId[]).includes(slot.id));
  const scores = slots.map(slot => countOf(state, slot));
  const score = scores.every(text => text === "no score") ? "Initiative blank" : `${rolled ? "Rolled" : "Initiative"} ${scores.join(" and ")}`;
  if (state.phase !== "running" || !currentSlot(state)) return score;
  const places = slots.flatMap(slot => positionForecast(state, slot.id)?.thisRound ?? []);
  const queued = slots.some(slot => state.roster.schedule.actNext.includes(slot.id));
  const place = places.find(item => item.status !== "spent");
  return `${score} · ${!place ? `First turn in round ${state.currentRound + 1}` : place.status === "current" ? "Its turn has started"
    : queued ? `Acts after ${labelIn(board, state, place.status === "after" ? place.slot : currentSlot(state)!)}` : "First turn this round"}`;
}
