import { expect, test } from "vitest";
import { entity, state } from "../testSupport.js";
import { rosterState } from "./rosterReplay.js";
import { counterKind, EXTRA_ACTION, flipSpend, inThisTurn, spend, spendParts, spendStatus, spentText, unspend, usedCounters } from "./turnSpends.js";
import { seesSpend } from "../view.js";

const member = entity({ instanceId: 4, lastStart: 6 });

test("with two of a kind the first spend leaves one, the second none, and a third is still a record of its own", () => {
  const board = state(0);
  const counts = [0, 1, 2, 3].map(() => {
    const { count, spent } = spendStatus(board, member, "action", 2);
    board.spends = spend(board, member, "action");
    return [count, spent];
  });
  expect(counts).toEqual([[0, false], [1, false], [2, true], [3, true]]);
  expect(spendStatus(board, member, "bonus").spent).toBe(false);
  expect(spendStatus(board, { ...member, lastStart: 7 }, "action").count).toBe(0);
  expect(spendStatus(board, { ...member, instanceId: 40 }, "action").count).toBe(0);
});

test("clearing gives one back at a time, and clearing nothing changes nothing", () => {
  const board = state(0);
  board.spends = spend(board, member, "action", "Shove");
  const one = board.spends;
  board.spends = spend(board, member, "action");
  board.spends = unspend(board, member, "action");
  expect(board.spends).toEqual(one);
  board.spends = unspend(board, member, "action");
  expect(unspend(board, member, "action")).toEqual({});
});

test("the warning names what each of them went on, and says nothing while one is left", () => {
  const board = state(0);
  expect(spentText(board, member, "bonus")).toBeUndefined();
  board.spends = spend(board, member, "bonus");
  expect(spentText(board, member, "bonus")).toBe("Bonus action already used");
  for (const name of ["Lay on Hands", "Healing Word"]) board.spends = spend(board, member, "bonus", name);
  expect(spentText(board, member, "bonus")).toBe("Bonus action already used: Lay on Hands, Healing Word");
  expect(spentText(board, member, "action")).toBeUndefined();
  // The last one went on what took the place of an undone one.
  delete board.spends["4:6:bonus:2"];
  board.spends = spend(board, member, "bonus", "Step");
  expect(spentText(board, member, "bonus")).toBe("Bonus action already used: Step, Healing Word");
});

test("what a turn allows once counts on anybody's turn, and is free again on the next one without the member's own beginning", () => {
  const board = rosterState(state(2));
  const during = (id: number | null) => ({ ...board, roster: { ...board.roster, schedule: { ...board.roster.schedule, occurrence: id === null ? undefined : { id, position: "member:1", reached: 10 } } } }) as typeof board;
  const [now, next] = [during(8), during(9)];
  const spends = spend({}, inThisTurn(now, member), "Blow: hard", "Blow: hard");
  expect(Object.keys(spends).map(spendParts)).toEqual([{ instanceId: 4, start: 8, kind: "Blow: hard", number: 1 }]);
  expect(spentText({ spends }, inThisTurn(now, member), "Blow: hard")).toBe("Blow: hard already used");
  expect([inThisTurn(next, member), inThisTurn(now, { instanceId: 5 }), member].map(who => spendStatus({ spends }, who, "Blow: hard").count)).toEqual([0, 0, 0]);
  expect(spendStatus({ spends }, inThisTurn(now, member), "Blow").count).toBe(0);
});

test("a creature's own number counts for its reactions alone, and a player character has one", () => {
  const board = state(0);
  const settings = { combat: { reactions: 3 } };
  const has = (role: "creature" | "pc", kind: string) => spendStatus(board, { ...member, role, settings }, kind).allowance;
  expect([has("creature", "reaction"), has("creature", "action"), has("creature", "bonus"), has("pc", "reaction")]).toEqual([3, 1, 1, 1]);
  // A tap takes the next one until none is left, and then gives one back.
  const creature = { ...member, role: "creature" as const, settings };
  const taps = [1, 2, 3, 4].map(() => {
    const { used } = flipSpend(board, creature, "reaction");
    board.spends = used ? spend(board, creature, "reaction") : unspend(board, creature, "reaction");
    return used;
  });
  expect(taps).toEqual([true, true, true, false]);
});

test("an action given on a turn counts on that turn alone", () => {
  const board = state(0);
  board.spends = spend(board, member, EXTRA_ACTION);
  expect(spendStatus(board, member, "action")).toMatchObject({ allowance: 2, count: 0, spent: false });
  expect(spendStatus(board, { ...member, lastStart: 7 }, "action").allowance).toBe(1);
  expect(spendStatus(board, member, "reaction").allowance).toBe(1);
});

test("what a creature used of its stat block lasts through its turns, a legendary one until its own next turn, and only the GM sees either", () => {
  const board = state(0), slot = counterKind("Spellcasting · Level 3 slot"), legendary = counterKind("Spellcasting · Legendary action", true);
  for (const kind of [slot, slot, legendary]) board.spends = spend(board, member, kind);
  const later = { ...member, lastStart: 7 };
  expect([spendStatus(board, member, slot, 2), spendStatus(board, later, slot, 2)].map(({ count, spent }) => [count, spent])).toEqual([[2, true], [2, true]]);
  expect([usedCounters(board, member), usedCounters(board, later)]).toEqual([[{ kind: slot, count: 2 }, { kind: legendary, count: 1 }], [{ kind: slot, count: 2 }]]);
  board.spends = unspend(board, later, slot);
  expect(usedCounters(board, later)).toEqual([{ kind: slot, count: 1 }]);
  const controller = { isGm: false, userId: 5 }, profile = { role: "creature" as const, controllerUserIds: [5] };
  expect([seesSpend(controller, slot, profile), seesSpend(controller, "action", profile), seesSpend({ isGm: true, userId: 1 }, slot, profile)]).toEqual([false, true, true]);
});
