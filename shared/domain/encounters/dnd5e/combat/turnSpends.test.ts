import { expect, test } from "vitest";
import { entity, state } from "../testSupport.js";
import { rosterState } from "./rosterReplay.js";
import { inThisTurn, spend, spendParts, spendStatus, spentText, unspend } from "./turnSpends.js";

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

test("the warning names everything it went on, once each, and says nothing while one is left", () => {
  const board = state(0);
  expect(spentText(board, member, "bonus")).toBeUndefined();
  board.spends = spend(board, member, "bonus");
  expect(spentText(board, member, "bonus")).toBe("Bonus action already used");
  for (const name of ["Lay on Hands", "Healing Word", "Lay on Hands"]) board.spends = spend(board, member, "bonus", name);
  expect(spentText(board, member, "bonus")).toBe("Bonus action already used: Lay on Hands, Healing Word");
  expect(spentText(board, member, "action")).toBeUndefined();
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
