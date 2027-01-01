import { expect, test } from "vitest";
import { exhaustionRolls, rollNumber, withCalls, type RollReason } from "./rollNumbers.js";
import { validStatChanges, type RollChange } from "./statChange.js";

const aura = (source: string, amount: number, when?: string): RollReason => ({ source, id: "protection",
  rows: [{ kind: "add", to: "save", reach: 10, amount, when }] });

test("only a stronger nearby aura replaces the bearer's own, for this roll", () => {
  const card = rollNumber(4, { to: "save", ability: "wis" }, [aura("My aura", 3), aura("Xavier", 2, "within 10 ft of Xavier"), aura("Yara", 5, "within 10 ft of Yara")]);
  expect(card.total).toBe(7);
  expect(withCalls(card, card.calls.map(call => call.key)).total).toBe(9);
  expect(withCalls(card, [card.calls[0].key]).total).toBe(7);
  expect(card.total).toBe(7);
});

test("a group still chooses just one row, even within one reason", () => {
  const card = rollNumber(1, { to: "save", ability: "dex" }, [{ source: "Wall", id: "wall", rows: [
    { kind: "add", to: "save", group: "cover", amount: 2 },
    { kind: "add", to: "save", group: "cover", amount: 5, when: "three-quarters" },
  ] }]);
  expect(card.total).toBe(3);
  expect(withCalls(card, [card.calls[0].key]).total).toBe(6);
});

test("checks, initiative, death and concentration each hear only their own rows", () => {
  const rows: RollChange[] = [
    { kind: "add", to: "check", amount: { count: 1, sides: 4 }, only: { skills: ["stealth"] } },
    { kind: "add", to: "save", amount: { count: -1, sides: 6 }, only: { purpose: "concentration" } },
    { kind: "add", to: "initiative", amount: { of: "proficiency" }, reach: 10 },
    { kind: "add", to: "save", amount: 1, only: { purpose: "death" } },
  ];
  expect(validStatChanges(rows)).toBe(true);
  const reasons = [{ source: "Features", rows }, ...exhaustionRolls(2)];
  expect(rollNumber(5, { to: "initiative", ability: "dex" }, reasons, () => 3)).toMatchObject({ total: 4, dice: [] });
  expect(rollNumber(5, { to: "check", skill: "stealth" }, reasons)).toMatchObject({ total: 1, dice: [{ count: 1, sides: 4 }] });
  expect(rollNumber(5, { to: "check", skill: "arcana" }, reasons).dice).toEqual([]);
  expect(rollNumber(0, { to: "save", purpose: "death" }, reasons)).toMatchObject({ total: -3, dice: [] });
  expect(rollNumber(0, { to: "save", purpose: "concentration" }, reasons)).toMatchObject({ total: -4, dice: [{ count: -1, sides: 6 }] });
  expect(rollNumber(14, { to: "dc" }, reasons).total).toBe(14);
});

test("a DC cannot have dice and a skill has to exist", () => {
  expect(validStatChanges([{ kind: "add", to: "dc", amount: { count: 1, sides: 4 } }])).toBe(false);
  expect(validStatChanges([{ kind: "add", to: "check", amount: 1, only: { skills: ["luck"] } }])).toBe(false);
});
