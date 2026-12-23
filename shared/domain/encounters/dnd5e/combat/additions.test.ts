import { expect, test } from "vitest";
import { applyRosterChange } from "./roster.js";
import type { PrepPick } from "./rosterRequest.js";
import type { ResolvedRosterChange } from "./rosterRequest.js";
import type { RosterState } from "./rosterTypes.js";
import { diceRolls, previewAdditions, resolveAdditions, type AdditionTemplates } from "./additions.js";
import { insertTarget } from "./reserves.js";
import { advance, ELARA, elara, HOUND, orin, reserveFacts, reserveFight, reservePrep, ROOK, SCOUT } from "./testing/reserveBoard.js";
import { currentSlot, turnSlots, turnStatus } from "./turnSlots.js";

const templates: AdditionTemplates = new Map([...reserveFacts].map(([id, { role, name, dexterity }]) =>
  [id, { role, name, dexterity, hp: 9, hpFormula: "2d6 + 2", partyMember: role === "pc" }]));
const scouts = (extra: Partial<PrepPick> = {}): PrepPick =>
  ({ templateId: SCOUT, quantity: 2, group: { kind: "new", name: "Arrivals" }, ...extra });
const add = (board: RosterState, picks: PrepPick[], die = () => 3) => {
  const result = previewAdditions(board, picks, templates, reserveFacts, diceRolls(die));
  if ("refused" in result) throw new Error(result.refused);
  return result;
};
const refused = (board: RosterState, picks: PrepPick[]) => {
  const result = previewAdditions(board, picks, templates, reserveFacts, diceRolls(() => 3));
  return "refused" in result ? result.refused : undefined;
};
const sequence = (board: RosterState) => [currentSlot(board)!.id, ...board.roster.schedule.actNext, ...board.roster.schedule.remaining];
const target = (board: RosterState) => insertTarget(board)!.id;

test("a shared turn that arrives next acts once behind the queue, then by its own score", () => {
  const before = reserveFight({ riders: true });
  const { board, ids: [ids] } = add(before, [scouts({ initiative: "roll", actNext: target(before) })]);
  const mine = turnSlots(board).find(slot => slot.memberIds.includes(ids[0]))!;
  expect([mine.memberIds, mine.initiative]).toEqual([ids, 5]);
  expect(sequence(board)).toEqual([`actor:${elara}`, "group:2", mine.id, `actor:${orin}`]);
  let later = advance(advance(advance(board)));
  expect([currentSlot(later)?.id, turnStatus(later, mine.id)]).toEqual([`actor:${orin}`, "spent"]);
  while (later.currentRound < 4 || currentSlot(later)?.id !== `actor:${orin}`) later = advance(later);
  expect(sequence(later)).toEqual([`actor:${orin}`, mine.id]);
});

test("one creature arrives next with its own add, and every recorded change replays to the same board", () => {
  const before = reserveFight();
  const changes: ResolvedRosterChange[] = [];
  const draft = { ...before };
  resolveAdditions({ draft, opening: before, templates, facts: templates, rolls: diceRolls(() => 3), apply: change => {
    changes.push(change);
    Object.assign(draft, applyRosterChange(draft, change));
  }, picks: [{ templateId: HOUND, initiative: 18, actNext: target(before) }, { templateId: HOUND, quantity: 2, inReserve: true }] });
  expect(changes.map(change => change.type)).toEqual(["add", "add", "add"]);
  expect(sequence(draft)).toEqual([`actor:${elara}`, `actor:${before.nextInstanceId}`, `actor:${orin}`]);
  expect(changes.reduce((board, change) => applyRosterChange(board, change)!, before)).toEqual(draft);
});

test("without the priority 18 has passed and 8 still acts this round, each before Orin at 6", () => {
  const at = (initiative: number) => sequence(add(reserveFight(), [scouts({ initiative })]).board);
  expect(at(18)).toEqual([`actor:${elara}`, `actor:${orin}`]);
  expect(at(8)).toEqual([`actor:${elara}`, expect.stringMatching(/^group:/), `actor:${orin}`]);
});

test("only one new creature turn with a score can act next, after the turn it was reviewed behind", () => {
  const board = reserveFight();
  const actNext = target(board);
  expect(refused(board, [scouts({ initiative: 0, actNext })])).toBeUndefined();
  const picks: PrepPick[][] = [
    [scouts({ actNext })],
    [scouts({ initiative: 8, actNext, inReserve: true })],
    [{ templateId: SCOUT, quantity: 2, initiative: 8, actNext }],
    [scouts({ initiative: 8, actNext }), { templateId: HOUND, initiative: 8, actNext }],
    [{ templateId: SCOUT, actNext, group: { kind: "existing", groupId: 1 } }],
    [scouts({ initiative: 8, actNext: `actor:${orin}` })],
  ];
  for (const batch of picks) expect(refused(board, batch)).toEqual(expect.any(String));
  expect(refused(reservePrep(), [scouts({ initiative: 8, actNext })])).toMatch(/turn order changed/i);
});

test("a player character already in play, in reserve or in the grave is never added again, and a new one is never doubled", () => {
  const board = reserveFight();
  const buried = applyRosterChange(board, { type: "bury", instanceId: orin })!;
  for (const [state, templateId] of [[board, ELARA], [board, ROOK], [buried, 101]] as const) {
    expect(refused(state, [{ templateId: SCOUT }, { templateId }])).toMatch(/already/);
  }
  const free = { ...board, entityStates: board.entityStates.filter(member => member.templateId !== ROOK) };
  expect(refused(free, [{ templateId: ROOK }])).toBeUndefined();
  expect(refused(free, [{ templateId: ROOK, quantity: 2 }])).toMatch(/already/);
  expect(refused(free, [{ templateId: ROOK }, { templateId: ROOK }])).toMatch(/already/);
  expect(refused(free, [{ templateId: ROOK, hp: 20 }])).toMatch(/carried/);
});

test("a preview without dice keeps the rolled turn blank and changes nothing it was given", () => {
  const board = reserveFight();
  const before = structuredClone(board);
  const result = previewAdditions(board, [scouts({ initiative: "roll", actNext: target(board) })], templates, reserveFacts,
    { hp: template => template.hp, initiative: () => undefined });
  if (!("board" in result)) throw new Error(result.refused);
  expect(result.board.entityStates.at(-1)).toMatchObject({ initiativeEntered: false, maxHp: 9 });
  expect(sequence(result.board)[1]).toMatch(/^group:/);
  expect(board).toEqual(before);
});

test("several creatures added where nobody is left to act start one turn together, from how far the round came", () => {
  // Elara reached 10 before everyone left, so 18 has passed this round and 8 has not.
  const board = reserveFight();
  const leaving = [...board.entityStates].sort((a, b) => Number(a.instanceId === elara) - Number(b.instanceId === elara));
  const empty = leaving.reduce((state, { instanceId }) => applyRosterChange(state, { type: "bury", instanceId }) ?? state, board);
  expect(currentSlot(empty)).toBeUndefined();
  const first = empty.nextInstanceId;
  const hounds = (...totals: number[]) => add(empty, totals.map(initiative => ({ templateId: HOUND, initiative, privateLabel: "Pack" }))).board;
  const passed = hounds(4, 18, 8);
  expect([passed.currentRound, sequence(passed)]).toEqual([empty.currentRound, [`actor:${first + 2}`, `actor:${first}`]]);
  expect(passed.turnGeneration).toBe(empty.turnGeneration + 1);
  // With everyone's place passed, the next round opens with the highest and owes the others.
  const next = hounds(12, 18);
  expect([next.currentRound, sequence(next)]).toEqual([empty.currentRound + 1, [`actor:${first + 1}`, `actor:${first}`]]);
  const shared = add(empty, [{ templateId: HOUND, initiative: 4 }, scouts({ initiative: 8 }), { templateId: HOUND, inReserve: true }]).board;
  expect([currentSlot(shared)!.memberIds, shared.roster.schedule.remaining]).toEqual([[first + 1, first + 2], [`actor:${first}`]]);
});
