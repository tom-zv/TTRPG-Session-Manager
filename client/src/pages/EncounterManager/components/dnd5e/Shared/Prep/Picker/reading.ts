import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import { previewAdditions, repeatedPlayer, type AdditionRolls } from "shared/domain/encounters/dnd5e/combat/additions.js";
import { rollNpcInitiative, rollPrepHp } from "shared/domain/encounters/dnd5e/combat/prep.js";
import { insertTarget } from "shared/domain/encounters/dnd5e/combat/reserves.js";
import type { PrepPick } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { RosterState, SlotId, TurnGroup, TurnSlot } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { firstTurn, type TurnStart } from "shared/domain/encounters/dnd5e/combat/turnForecast.js";
import { turnOccurrence, turnSlots } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { labelIn, placed, tieOf, whyThen } from "../../../LiveEncounter/Console/placement.js";
import { blankPlayer, changeTexts, listed, possessive, turnTerms, type SharingBoard, type TurnTerms } from "../../Menus/sharedTurns.js";
import { shownScore } from "../../turnText.js";
import { isPc, methodOf, problemOf, toPicks, turnsIn, type Draft, type Entry } from "./draft.js";

export type Templates = ReadonlyMap<number, EncounterPrepTemplate>;
/** The board an addition is read on, with everything this campaign may add then. */
export type PickerBoard = SharingBoard & { templates: Templates };
export interface Arrival { title: string; why: string }

/** A combatant or turn that is on the board keeps its ID. One that would arrive is named by its entry and copy,
 * because every other addition shifts the ID it would get. */
type Who = number | `${number}/${number}`;
type Turn = SlotId | Who;

interface ArrivingTurn {
  /** The shared turn it joins, or its first member. */
  turn: Turn;
  members: Who[];
  score: number | null | "roll";
  roller?: Who;
  /** `roll` until the dice on Add decide, `acting` in the turn being taken. */
  when: "opening" | "reserve" | "roll" | "acting" | TurnStart["when"];
  tied?: { side: "after" | "before"; turn: Turn };
}
interface SharedTurn extends TurnTerms { members: Who[]; score: number | null; roller: Who }

/**
 * What the whole batch does on one board, as plain data. Everything the picker says about an addition is worded
 * from it, and a newer board on which it is equal needs no second look. A fact that the GM decides by belongs here.
 */
export interface Consequence {
  live: boolean;
  round?: number;
  /** The turn being taken, by its occurrence: the same members may act twice. */
  acting?: { occurrence: number; slot: SlotId };
  /** The turn that Act next comes after. */
  follows?: SlotId;
  /** The count the round has reached, above which a roll waits. */
  reached?: number;
  refused?: string;
  entries: { id: number; problem?: string; facts: Pick<EncounterPrepTemplate, "role"> & Partial<Pick<EncounterPrepTemplate, "hp" | "hpFormula" | "dexterity" | "printedInitiative">>; turns: ArrivingTurn[] }[];
  /** The shared turns on the board that it changes. */
  joined: { id: number; before: SharedTurn; after: SharedTurn }[];
}

export interface Reading {
  picks: PrepPick[];
  /** Why each entry cannot be added yet, by entry. */
  problems: Map<number, string>;
  /** Why the board would refuse them all together. */
  refused?: string;
  consequence: Consequence;
  /** When each entry first acts. Only in a running fight. */
  arrivals: Map<number, Arrival>;
  /** What the batch does to each shared turn it joins, by group. */
  notices: Map<number, string[]>;
  /** Whom an entry that may act next would follow. */
  after?: { id: SlotId; name: string };
}

/** Where a character of this template already is on the board. */
export function standing({ state }: SharingBoard, templateId: number) {
  const member = state.entityStates.find(row => row.templateId === templateId);
  return member && { instanceId: member.instanceId, place: member.inGrave ? "grave" as const : member.inReserve ? "reserve" as const : "roster" as const };
}
export type Standing = NonNullable<ReturnType<typeof standing>>;
export const standingText: Record<Standing["place"], string> = { grave: "in the grave", reserve: "in reserves", roster: "on the roster" };

/** Only the single creature turn that arrives now can take the priority, once it has a score to return to. */
export function mayActNext(board: SharingBoard, { entries }: Draft, entry: Entry): boolean {
  return board.state.phase === "running" && !!insertTarget(board.state) && !entry.reserve && !isPc(entry) && entry.join === undefined &&
    turnsIn(entry) === 1 && entries.filter(other => !other.reserve).length === 1 && methodOf(entry, true) !== "blank";
}

// Nothing is rolled before the GM adds: hit points stay average and a rolled turn blank.
const unrolled: AdditionRolls = { hp: template => rollPrepHp(template, () => 1) && template.hp, initiative: template => rollNpcInitiative(template, () => 1) === null ? null : undefined };

/** What this draft does on a board, by the change the server would record there. */
export function readDraft(board: PickerBoard, draft: Draft): Reading {
  const { state, templates } = board;
  const live = state.phase === "running";
  const { groups } = state.roster;
  const problems = new Map<number, string>();
  for (const entry of draft.entries) {
    const here = isPc(entry) ? standing(board, entry.template.templateId) : undefined;
    const problem = !templates.has(entry.template.templateId) ? "This campaign no longer offers this entry. Remove it to add the others."
      : here ? `${entry.template.name} is already ${standingText[here.place]}.` : problemOf(entry, live, groups);
    if (problem) problems.set(entry.id, problem);
  }
  const target = insertTarget(state);
  const eligible = target && draft.entries.find(entry => mayActNext(board, draft, entry) && !problems.has(entry.id));
  const after = eligible ? { id: target.id, name: labelIn(board, state, target) } : undefined;
  const picks = toPicks(draft, live, groups, after?.id);
  // An entry that waits for an answer is left out, so the others still show when they act.
  const settled = draft.entries.filter(entry => !problems.has(entry.id));
  const result = settled.length ? previewAdditions(state, problems.size ? toPicks({ ...draft, entries: settled }, live, groups, after?.id) : picks,
    templates, board.facts, unrolled) : undefined;
  const refused = result && "refused" in result ? result.refused : undefined;
  const made = result && "board" in result ? result : undefined;
  const consequence = consequenceOf(board, draft, settled, problems, made, after?.id);
  const reading: Reading = { picks, problems, after, refused, consequence: { ...consequence, refused }, arrivals: new Map(), notices: new Map() };
  if (!made) return reading;
  for (const change of consequence.joined) {
    const { name } = groups.find(group => group.id === change.id)!;
    reading.notices.set(change.id, joinText(name, change, settled.filter(entry => entry.join === change.id && isPc(entry)).map(entry => entry.template.name)));
  }
  if (!live) return reading;
  const added = made.board.entityStates.slice(state.entityStates.length).map(row => ({ ...row, name: templates.get(row.templateId)!.name }) as unknown as DnD5eEntity);
  const named = { ...board, encounter: { ...board.encounter, entities: [...board.encounter.entities, ...added] } };
  const slots = turnSlots(made.board);
  let first = 0;
  for (const entry of settled) {
    const [[id]] = made.ids.slice(first, first += entry.count);
    const { turns } = consequence.entries.find(item => item.id === entry.id)!;
    const slot = slots.find(item => item.memberIds.includes(id));
    reading.arrivals.set(entry.id, arrivalText(consequence, turns, {
      joins: groups.find(group => group.id === entry.join)?.name,
      follows: entry.id === draft.insert ? after?.name : undefined,
      place: when => slot ? whyThen(named, made.board, { slot, when }) : "",
    }));
  }
  return reading;
}

function consequenceOf(board: PickerBoard, draft: Draft, settled: readonly Entry[], problems: ReadonlyMap<number, string>,
  made: { board: RosterState; ids: number[][] } | undefined, target?: SlotId): Consequence {
  const { state } = board;
  const live = state.phase === "running";
  const now = turnOccurrence(state);
  const facts = new Map([...board.templates, ...board.facts]);
  const arriving = new Map<number, Who>();
  let first = 0;
  const copies = new Map(settled.map(entry => {
    const ids = made?.ids.slice(first, first += entry.count).flat() ?? [];
    ids.forEach((id, copy) => arriving.set(id, `${entry.id}/${copy}`));
    return [entry.id, ids];
  }));
  const who = (id: number): Who => arriving.get(id) ?? id;
  // Who is in a turn matters, not the order they came in.
  const inOrder = (ids: readonly number[]) => [...ids].sort((left, right) => left - right).map(who);
  const here = (id: SlotId) => state.roster.groups.some(group => id === `group:${group.id}`);
  const turnOf = ({ id, memberIds }: Pick<TurnSlot, "id" | "memberIds">): Turn => here(id) ? id : arriving.get(memberIds[0]) ?? id;
  // Two turns of which one still rolls cannot say yet which of them opens the round.
  const open = live && !now && !!made && turnSlots(made.board).length > 1 && settled.some(entry => !entry.reserve && methodOf(entry, true) === "roll");

  function turnsOf(entry: Entry, after: RosterState): ArrivingTurn[] {
    const inserted = target !== undefined && entry.id === draft.insert;
    const rolled = methodOf(entry, live) === "roll";
    const turns = new Map<SlotId, ArrivingTurn>();
    for (const id of copies.get(entry.id)!) {
      const row = after.entityStates.find(member => member.instanceId === id)!;
      const group = after.roster.groups.find(item => item.memberIds.includes(id));
      const slotId: SlotId = group ? `group:${group.id}` : `actor:${id}`;
      if (turns.has(slotId)) continue;
      const memberIds = group?.memberIds ?? [id];
      const { initiative, initiativeEntered } = group ?? row;
      const start = row.inReserve || !live ? null : firstTurn(state, after, [slotId]);
      const when = row.inReserve ? "reserve" : !start ? "opening" : now?.slot.id === slotId ? "acting"
        : open || rolled && !inserted && start.when !== "now" ? "roll" : start.when;
      const tie = start && (when === "thisRound" || when === "nextRound") && !inserted && turnsIn(entry) === 1 ? tieOf(after, start.slot) : undefined;
      turns.set(slotId, { turn: turnOf({ id: slotId, memberIds }), members: inOrder(memberIds), score: rolled ? "roll" : initiativeEntered ? initiative : null,
        ...(group && { roller: who(group.rollerId) }), when, ...(tie && { tied: { side: tie.side, turn: turnOf(tie.slot) } }) });
    }
    return [...turns.values()];
  }
  function shared(at: RosterState, group: TurnGroup): SharedTurn {
    const { rolls, pooled } = turnTerms(at, group, facts);
    return { members: inOrder(group.memberIds), score: group.initiativeEntered ? group.initiative : null, roller: who(group.rollerId),
      rolls, pooled };
  }

  const entries = draft.entries.map(({ id, template: { role, hp, hpFormula, dexterity, printedInitiative } }) => {
    const entry = settled.find(item => item.id === id);
    return { id, problem: problems.get(id), facts: role === "pc" ? { role } : { role, hp, hpFormula, dexterity, printedInitiative }, turns: entry && made ? turnsOf(entry, made.board) : [] };
  });
  return {
    live, entries,
    ...(live && { round: state.currentRound }),
    ...(now && { acting: { occurrence: now.id ?? state.turnGeneration, slot: now.slot.id } }),
    ...(target !== undefined && draft.insert !== undefined && { follows: target }),
    ...(now && now.reached !== null && entries.some(({ turns }) => turns.some(turn => turn.when === "roll")) && { reached: now.reached }),
    joined: made ? state.roster.groups.flatMap(group => {
      const next = made.board.roster.groups.find(item => item.id === group.id)!;
      const [before, after] = [shared(state, group), shared(made.board, next)];
      return JSON.stringify(before) === JSON.stringify(after) ? [] : [{ id: group.id, before, after }];
    }) : [],
  };
}

/** What the whole batch does to one shared turn. */
function joinText(name: string, { before, after }: Consequence["joined"][number], players: string[]): string[] {
  const first = before.score !== null && after.score === null ? blankPlayer(listed(players), `${possessive(name)} ${before.score} is cleared`)
    : after.score === null ? `${name} stays blank until its total is entered.` : `Everyone in ${name} has Initiative ${after.score}.`;
  return [first, ...changeTexts(name, before, after)];
}

function arrivalText({ round = 0, acting, reached }: Consequence, turns: readonly ArrivingTurn[],
  { joins, follows, place }: { joins?: string; follows?: string; place: (when: TurnStart["when"]) => string }): Arrival {
  const [{ when, score }] = turns;
  const next = `round ${round + 1}`;
  if (when === "reserve") return { title: "Waiting in reserves", why: "Off the player board and out of the turn order until deployed." };
  if (when === "roll" && !acting) return { title: "One turn starts now", why: "Nobody else is acting. The rolls on Add decide which turn starts." };
  if (joins !== undefined && when !== "now") {
    return { title: `Joins ${joins}`, why: when === "acting" ? "That turn is being taken now."
      : when === "nextRound" ? `That turn has passed. First turn in ${next}.` : "That turn is still ahead this round." };
  }
  if (follows) return { title: `Next after ${follows}`, why: "Once only. Normal initiative resumes next round." };
  if (turns.some(turn => turn.when === "now")) {
    return { title: "Starts its turn now", why: `Nobody else is acting.${score === "roll" ? " Rolls once on Add for its place in the order." : ""}` };
  }
  if (when === "roll") {
    return { title: "First turn depends on the roll", why: `${turns.length === 1 ? "Rolls once on Add." : `Rolls separately for all ${turns.length} turns on Add.`}${
      reached === undefined ? "" : ` Totals above ${shownScore(reached)} wait until ${next}.`}` };
  }
  const later = turns.filter(turn => turn.when === "nextRound").length;
  if (turns.length > 1) {
    return { title: !later ? `All ${turns.length} turns this round` : later === turns.length ? `All ${turns.length} turns in ${next}`
      : `${turns.length - later} this round · ${later} in ${next}`,
    why: score === null ? "Initiative blank. Enter the table results on the roster." : "Each combatant acts on its own initiative." };
  }
  return { title: later ? `First turn in ${next}` : "First turn this round", why: place(later ? "nextRound" : "thisRound") };
}

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
/** Whether another turn is being taken. */
export const turnPassed = (before: Consequence, now: Consequence) => !same(before.acting, now.acting);

type Read = Reading & { board: PickerBoard };

/** What the GM has not read yet, line by line. A passed turn has its own heading. Every difference between two
 * consequences is said here, or the review would ask for a look at nothing. */
export function differences(seen: Read, { board, consequence, arrivals, notices, problems }: Read, draft: Draft): string[] {
  const before = seen.consequence;
  const lines = consequence.entries.flatMap(({ id, facts, problem, turns }) => {
    const old = before.entries.find(entry => entry.id === id);
    if (!old || problem && problem !== old.problem) return problem ? [problems.get(id)!] : [];
    const { name } = draft.entries.find(entry => entry.id === id)!.template;
    const arrival = arrivals.get(id);
    const parts = [
      facts.role !== "pc" && facts.hp !== old.facts.hp && `${facts.hp} HP`,
      facts.role !== "pc" && facts.hpFormula !== old.facts.hpFormula && (facts.hpFormula ? `Hit dice ${facts.hpFormula}` : "No hit dice"),
      facts.role !== "pc" && facts.printedInitiative !== old.facts.printedInitiative && `Initiative ${facts.printedInitiative ?? "by Dexterity"}`,
      facts.role !== "pc" && facts.dexterity !== old.facts.dexterity && `Dexterity ${facts.dexterity ?? "unknown"}`,
      facts.role !== old.facts.role && (facts.role === "pc" ? "Now a player character" : "No longer the same kind of combatant"),
      old.problem && !problem && "Can be added again",
      arrival && (!same(turns, old.turns) || consequence.reached !== before.reached && turns.some(turn => turn.when === "roll")) && `${arrival.title}. ${arrival.why}`,
    ].filter(Boolean);
    return parts.length ? [`${name}: ${parts.join(" · ")}`] : [];
  });
  // Those who left the board since are only on the one that was seen.
  const nameOf = (id: Who) => {
    const at = [board, seen.board].find(({ members }) => members.has(Number(id)))!;
    return at.nameOf(at.members.get(Number(id))!);
  };
  const joined = consequence.joined.flatMap(change => {
    const old = before.joined.find(item => item.id === change.id);
    if (same(change, old)) return [];
    const texts = notices.get(change.id)!;
    if (!old) return texts;
    const { name } = board.state.roster.groups.find(group => group.id === change.id)!;
    const [was, is] = [old.before, change.before];
    const left = was.members.filter(id => !is.members.includes(id)), came = is.members.filter(id => !was.members.includes(id));
    const news = [
      left.length > 0 && `${listed(left.map(nameOf))} left ${name}.`,
      came.length > 0 && `${listed(came.map(nameOf))} joined ${name}.`,
      is.roller !== was.roller && `${nameOf(is.roller)} rolls for ${name} now.`,
      ...texts.filter(text => !seen.notices.get(change.id)?.includes(text)),
    ].filter(text => text !== false);
    return news.length ? news : texts;
  });
  return [...lines, ...joined];
}

/** What was sent, with the board it was reviewed on. */
export interface Addition { picks: PrepPick[]; reviewed: PickerBoard }

/** Whether the board shows exactly what this addition leaves on the board it was reviewed on: the same new
 * combatants in the same places, with totals and hit points its dice could have given. */
export function additionHolds({ state }: SharingBoard, { picks, reviewed }: Addition): boolean {
  const { templates } = reviewed;
  if (repeatedPlayer(reviewed.state, picks, templates) !== undefined) return false;
  const row = (id: number) => state.entityStates.find(member => member.instanceId === id);
  const within = (value: number | undefined, low: number | null, high: number | null) =>
    value !== undefined && low !== null && high !== null && value >= low && value <= high ? value : null;
  const result = previewAdditions(reviewed.state, picks, templates, reviewed.facts, {
    hp: (template, id) => within(row(id)?.maxHp, rollPrepHp(template, () => 1), rollPrepHp(template, sides => sides)),
    initiative: (template, id) => row(id)?.initiativeEntered
      ? within(row(id)!.initiative, rollNpcInitiative(template, () => 1), rollNpcInitiative(template, sides => sides)) : null,
  });
  if ("refused" in result) return false;
  const ids = result.ids.flat();
  return placed(state, ids) === placed(result.board, ids) && identities(state) === identities(result.board);

  function identities(board: RosterState) {
    return JSON.stringify(board.entityStates.filter(member => ids.includes(member.instanceId)).map(member => [
      member.instanceId, member.templateId, member.copyNumber, member.displayName, member.privateLabel, member.affiliation,
      member.publicIdentity?.disguised, member.publicIdentity?.icon, templates.get(member.templateId)?.role !== "pc" && member.maxHp]));
  }
}
