import type { DnD5eEncounterState } from "../encounter.js";
import type { DnD5eEntityDetails, DnD5eEntityState } from "../entity.js";
import { ownReactions } from "../settings.js";
import { recipientEffect } from "./applications.js";
import type { RosterState } from "./rosterTypes.js";
import { turnOccurrence } from "./turnSlots.js";

/** The three that a turn gives and that can be marked by hand. */
export const TURN_KINDS = ["action", "bonus", "reaction"] as const;
export type TurnKind = (typeof TURN_KINDS)[number];

/** A cast that spent a spell slot, under the turn being played. The 2024 rules allow one a turn. */
export const TURN_SLOT = "slot";

/**
 * What a creature has used of its stat block: a slot, a use per day. It is kept beside the turn's marks and is the GM's alone. The
 * first kind lasts for the whole fight, so it is filed under no turn. The second is back when the creature's own turn starts.
 */
const FIGHT_COUNTER = "fight:", TURN_COUNTER = "turn:";
export const counterKind = (name: string, eachTurn = false) => (eachTurn ? TURN_COUNTER : FIGHT_COUNTER) + name;
export const isCounter = (kind: string) => kind.startsWith(FIGHT_COUNTER) || kind.startsWith(TURN_COUNTER);

const LABELS: Record<TurnKind | typeof TURN_SLOT, string> = { action: "Action", bonus: "Bonus action", reaction: "Reaction", [TURN_SLOT]: "Spell slot of this turn" };
/** A kind is any key, so a limit or a counter with a name of its own reads as that name. */
export const spendLabel = (kind: string): string => LABELS[kind as keyof typeof LABELS] ?? (isCounter(kind) ? kind.slice(kind.indexOf(":") + 1) : kind);

/** The same of a turn that is over. */
export const earlierSpendLabel = (kind: string) => `${kind === TURN_SLOT ? "Spell slot" : spendLabel(kind)} (earlier turn)`;
/** Whether it is filed under the turn being played, whoever's that is. The others go by the turns of whoever spends them. */
export const isOfPlayedTurn = (kind: string) => kind !== EXTRA_ACTION && !isCounter(kind) && !(TURN_KINDS as readonly string[]).includes(kind);

const TIMINGS = new Map<string | undefined, TurnKind>([["action", "action"], ["bonus action", "bonus"], ["bonusAction", "bonus"], ["reaction", "reaction"]]);
/** What something with this timing takes: a feature's own, the section of a stat block or the moment of a later step. Anything else takes nothing. */
export const timingSpends = (timing: string | undefined): TurnKind | null => TIMINGS.get(timing) ?? null;

export interface Spend {
  /** The turn being played when a spell of level 1+ took this action, including slotless casts. */
  spellTurn?: number;
  /** What it was spent on. Absent on a mark by hand, and for someone players cannot see. */
  on?: string;
}

/** What was spent, by `member:start:kind:number`. It is filed under the turn that gave it, or for a limit of
 * once per turn the one being played, so a new turn clears nothing. */
export type Spends = Record<string, Spend>;

/** What a sender saw. A new turn or another spend makes it out of date. */
export interface SpendSeen {
  start: number;
  count: number;
}

/** What a use marks as spent, and what its sender saw of it. */
export interface SpendChoice {
  kind: TurnKind;
  seen: SpendSeen;
  /** How many there were then. An effect that ended or a use that was undone since changes it. */
  allowance: number;
}

/** What a use gave on a turn is filed like a spend, under a kind that nobody marks by hand. */
export const EXTRA_ACTION = "extraAction";

type Board = Pick<DnD5eEncounterState, "spends" | "effects">;
/** A creature's own number of reactions comes with its `settings`. Without them it has one. */
export type SpendMember = Pick<DnD5eEntityState, "instanceId" | "lastStart"> & Partial<Pick<DnD5eEntityDetails, "role" | "settings">>;

/** The effects that give this combatant one more action now. Two of the same name give one. */
const givingEffects = ({ effects }: Board, { instanceId }: SpendMember) => new Set(effects?.applications.flatMap(app =>
  app.recipients.some(row => row.instanceId === instanceId && !row.dormant && recipientEffect(app, row).extraAction) ? [app.snapshot.name] : []));

/**
 * How many of a kind a combatant has from one start of their turn to the next: what they have by themselves, what an
 * effect gives while it runs, and what was given on this turn. The only place that knows.
 */
export function turnAllowance(state: Board, member: SpendMember, kind: string): number {
  if (kind === "reaction") return ownReactions(member);
  return kind === "action" ? 1 + givingEffects(state, member).size + taken(state, member, EXTRA_ACTION).length : 1;
}

/**
 * A combatant as the turn being played counts for them, whoever takes it: for what is limited to once per turn. Every function
 * here takes it in place of the member, with any kind, such as the name of a use.
 */
export const inThisTurn = (state: RosterState, { instanceId }: Pick<SpendMember, "instanceId">): SpendMember => ({ instanceId, lastStart: turnOccurrence(state)?.id ?? 0 });

export interface SpendStatus extends SpendSeen {
  allowance: number;
  spent: boolean;
}

/** The start it is filed under. Zero is before the first turn and, for a counter of the fight, the whole of it. */
const startOf = ({ lastStart }: SpendMember, kind: string) => kind.startsWith(FIGHT_COUNTER) ? 0 : lastStart;
const keyOf = (member: SpendMember, kind: string, number: number) => `${member.instanceId}:${startOf(member, kind)}:${kind}:${number}`;

/** The kind can be a name with a colon of its own. */
export function spendParts(key: string) {
  const [, instanceId, start, kind, number] = /^(\d+):(\d+):(.*):(\d+)$/s.exec(key)!;
  return { instanceId: Number(instanceId), start: Number(start), kind, number: Number(number) };
}

/** The numbers taken, lowest first. An undone one leaves a gap. */
const taken = ({ spends = {} }: Board, member: SpendMember, kind: string) => Object.keys(spends).flatMap(key => {
  const parts = spendParts(key);
  return parts.instanceId === member.instanceId && parts.start === startOf(member, kind) && parts.kind === kind ? [parts.number] : [];
}).sort((a, b) => a - b);

export function spendStatus(state: Board, member: SpendMember, kind: string, allowance = turnAllowance(state, member, kind)): SpendStatus {
  const { length: count } = taken(state, member, kind);
  return { start: startOf(member, kind), count, allowance, spent: count >= allowance };
}

export const isSpent = (state: Board, member: SpendMember, kind: string) => spendStatus(state, member, kind).spent;

/** What a sender is shown now. */
export function spendSeen(state: Board, member: SpendMember, kind: string): SpendSeen {
  const { start, count } = spendStatus(state, member, kind);
  return { start, count };
}

/** What a sender spends, on the board they look at. */
export const spendChoice = (state: Board, member: SpendMember, kind: TurnKind): SpendChoice =>
  ({ kind, seen: spendSeen(state, member, kind), allowance: turnAllowance(state, member, kind) });

/** What the marks of a kind went on, by name. Undefined for one that has none. */
export const spentOn = (state: Board, member: SpendMember, kind: string) => taken(state, member, kind).map(number => state.spends?.[keyOf(member, kind, number)].on);

/** "Bonus action already used: Healing Word", after everything the marks went on. Nothing while there is one left. A mark by hand has no name. */
export function spentText(state: Board, member: SpendMember, kind: string): string | undefined {
  if (!isSpent(state, member, kind)) return undefined;
  const label = spendLabel(kind), names = new Set(spentOn(state, member, kind).filter(name => name !== undefined));
  names.delete(label);
  return `${label} already used${names.size ? `: ${[...names].join(", ")}` : ""}`;
}

/** Takes the lowest free number, also past the allowance, so every spend is a record of its own. */
export function spend(state: Board, member: SpendMember, kind: string, on?: string, spellTurn?: number): Spends {
  const used = taken(state, member, kind);
  let number = 1;
  while (used.includes(number)) number++;
  return { ...state.spends, [keyOf(member, kind, number)]: { ...(on !== undefined && { on }), ...(spellTurn !== undefined && { spellTurn }) } };
}

/** An action marked on somebody else's turn still belongs to that turn for Quickened Spell. */
export const QUICKENED = "Quickened Spell";
export const LEVELLED_CAST = "met:spell";
export function spellTurn(state: Board, turn: SpendMember) {
  const levelled = isSpent(state, turn, TURN_SLOT) || isSpent(state, turn, LEVELLED_CAST)
    || Object.entries(state.spends ?? {}).some(([key, mark]) => mark.spellTurn === turn.lastStart && spendParts(key).instanceId === turn.instanceId);
  return { levelled, quickened: isSpent(state, turn, QUICKENED) };
}

export function quickenedWarning(turn: ReturnType<typeof spellTurn> | undefined, level: number, quickened: boolean) {
  if (turn?.levelled && quickened) return "A spell of level 1 or higher was already cast this turn. Check Quickened Spell.";
  if (turn?.quickened && level > 0) return "Quickened Spell was used this turn. Check before casting another spell of level 1 or higher.";
}

/** Gives the highest number back. */
export function unspend(state: Board, member: SpendMember, kind: string): Spends {
  const spends = { ...state.spends };
  const last = taken(state, member, kind).at(-1);
  if (last !== undefined) delete spends[keyOf(member, kind, last)];
  return spends;
}

/** The kind under which a later step of an effect, at whichever moment, remembers whom it met this turn. Only for a note, so nobody is told of it as a spend. */
export const metKind = (applicationId: number, step: number, targetId: number) => `met:${applicationId}:${step}:${targetId}`;
export const isMetKind = (kind: string) => kind.startsWith("met:");

/** The mark of a cast that spent a slot, whoever's turn it is. Nobody is told what a hidden combatant cast. */
export const slotMark = ({ instanceId, hidden }: Pick<DnD5eEntityState, "instanceId" | "hidden">, name: string) =>
  ({ type: "setSpend", values: { targetId: instanceId, kind: TURN_SLOT, used: true, thisTurn: true, ...(!hidden && { on: name }) } }) as const;

/** The counters of a combatant with something used, and how much. */
export function usedCounters({ spends = {} }: Board, member: SpendMember): { kind: string; count: number }[] {
  const kinds = new Set(Object.keys(spends).map(spendParts).filter(({ instanceId, kind }) => instanceId === member.instanceId && isCounter(kind)).map(({ kind }) => kind));
  return [...kinds].map(kind => ({ kind, count: taken({ spends }, member, kind).length })).filter(({ count }) => count > 0);
}

/** One mark by hand, with what its sender saw. */
export interface SpendMark {
  targetId: number;
  kind: string;
  used: boolean;
  seen: SpendSeen;
}

/** The other state of what is shown. It names that state, so a late or repeated press never flips it back. */
export function flipSpend(state: Board, member: SpendMember, kind: string): SpendMark {
  const { start, count, spent } = spendStatus(state, member, kind);
  return { targetId: member.instanceId, kind, used: !spent, seen: { start, count } };
}
