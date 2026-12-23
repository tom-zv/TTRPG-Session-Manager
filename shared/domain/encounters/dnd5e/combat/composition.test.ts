import { expect, test } from "vitest";
import type { CompositionMember } from "shared/DTO/encounterLibrary.js";
import { additionArrived, leaveOut, omissionsOf, rosterParts, type CompositionParts } from "./composition.js";
import { rosterState } from "./rosterReplay.js";
import { entity, state } from "../testSupport.js";

const scout = (key: string, more: Partial<CompositionMember> = {}): CompositionMember =>
  ({ key, templateId: 1, templateName: "Scout", role: "creature", ...more });
const hero = (key: string, more: Partial<CompositionMember> = {}) => scout(key, { templateId: 9, templateName: "Elara", role: "pc", ...more });
const plan = { text: "Bring them in", round: 3, repeat: false, count: null, side: "start" } as const;

// Two scouts, two "Patrol" groups and two reminders that read the same.
const parts: CompositionParts = {
  members: [scout("a", { groupKey: "g" }), hero("b", { groupKey: "g" }), scout("c", { groupKey: "h" }), scout("d", { groupKey: "h" }), scout("e")],
  groups: [{ key: "g", name: "Patrol", rollerKey: "b", initiative: 12 }, { key: "h", name: "Patrol", rollerKey: "c", initiative: 0 }],
  effects: [
    { type: "manual", name: "Bless", source: { key: "b" }, targets: [{ key: "a" }, { key: "e" }] },
    { type: "manual", name: "Bless", source: { key: "e" }, targets: [{ key: "a" }, { key: "b" }] },
    { type: "manual", name: "Bless", source: "manual", targets: [{ key: "c" }] },
  ],
  reminders: [{ ...plan, link: ["b"] }, { ...plan, link: ["c", "d"] }],
};

test("leaving a member out names every shared turn, effect and reminder of theirs, and nothing of a namesake", () => {
  const omissions = omissionsOf(parts, new Set(["b"]));
  expect(omissions.map(({ id, leaving, staying }) => [id, leaving, staying])).toEqual([
    ["turn:g", ["b"], ["a"]], ["effect:0", ["b"], ["a", "e"]], ["effect:1", ["b"], ["a"]], ["reminder:0", ["b"], []],
  ]);
  expect(omissionsOf(parts, new Set())).toEqual([]);
  // Leaving a whole shared turn out splits nothing.
  expect(omissionsOf(parts, new Set(["c", "d"])).map(({ id }) => id)).toEqual(["effect:2", "reminder:1"]);
});

test("nothing is left out while one of them has no answer that fits", () => {
  const answers = { "turn:g": "apart", "effect:0": "keep", "effect:1": "drop", "reminder:0": "keep" } as const;
  for (const id of Object.keys(answers)) expect(leaveOut(parts, new Set(["b"]), { ...answers, [id]: undefined })).toBeNull();
  expect(leaveOut(parts, new Set(["b"]), { ...answers, "turn:g": { rollerKey: "b" } })).toBeNull();
  expect(leaveOut(parts, new Set(["b"]), { ...answers, "turn:g": { rollerKey: "c" } })).toBeNull();
  // An effect with nobody left to have it cannot stay.
  expect(leaveOut(parts, new Set(["c"]), { "turn:h": "apart", "effect:2": "keep", "reminder:1": "drop" })).toBeNull();
  expect(leaveOut(parts, new Set(["b"]), answers)).toEqual({
    members: [scout("a", { initiative: 12 }), ...parts.members.slice(2)],
    groups: [parts.groups![1]],
    effects: [{ ...parts.effects![0], source: "manual" }, parts.effects![2]],
    reminders: [plan, parts.reminders![1]],
  });
});

test("a shared turn can go on under another roller and keeps its total, and a reminder keeps those who stay", () => {
  const shared = leaveOut(parts, new Set(["c"]), { "turn:h": { rollerKey: "d" }, "effect:2": "drop", "reminder:1": "keep" })!;
  expect(shared.groups).toEqual([parts.groups![0], { ...parts.groups![1], rollerKey: "d" }]);
  expect(shared.reminders).toEqual([parts.reminders![0], { ...plan, link: ["d"] }]);
});

test("a board gives both positions of a combatant, totals only by choice and never one for a player character", () => {
  const board = rosterState({ ...state(0), phase: "setup", entityStates: [
    entity({ instanceId: 4, templateId: 1, initiative: 22, initiativeEntered: true }),
    entity({ instanceId: 5, templateId: 9, initiative: 15, initiativeEntered: true }),
    entity({ instanceId: 6, templateId: 1, inGrave: true }),
  ] } as Parameters<typeof rosterState>[0]);
  board.roster.extraTurns = [{ instanceId: 4, initiative: 0, initiativeEntered: true }, { instanceId: 5, initiative: 9, initiativeEntered: true }];
  const templateOf = (id: number) => id === 9 ? { templateName: "Elara", role: "pc" as const } : { templateName: "Scout", role: "creature" as const };
  const read = (includeInitiative: boolean) => rosterParts(board, templateOf, { keys: new Map([[4, "x"]]), includeInitiative });
  expect(read(true).leftOut).toEqual(new Set(["out:5"]));
  expect(read(true).parts.members).toMatchObject([{ key: "x", initiative: 22, extraTurn: { initiative: 0 } }, { extraTurn: {} }]);
  expect(read(true).parts.members[1].initiative).toBeUndefined();
  expect(read(false).parts.members.map(({ initiative, extraTurn }) => [initiative, extraTurn])).toEqual([[undefined, {}], [undefined, {}]]);
});

test.each([
  ["left out", { inGrave: false }, "pc"], ["in the Grave", { inGrave: true }, "pc"], ["in the Grave with a template that is gone", { inGrave: true }, undefined],
] as const)("a total entered for a player character %s never passes to the creatures of that turn", (_, place, role) => {
  const board = rosterState({ ...state(0), phase: "setup", entityStates: [
    entity({ instanceId: 1, templateId: 9, ...place }), entity({ instanceId: 2, templateId: 1 }), entity({ instanceId: 3, templateId: 1 }), entity({ instanceId: 4, templateId: 1 }),
  ] });
  const turn = { initiative: 18, initiativeEntered: true };
  board.roster.groups = [{ id: 1, name: "Escort", rollerId: 1, memberIds: [1, 2, 3], ...turn }, { id: 2, name: "Scouts", rollerId: 4, memberIds: [4], ...turn }];
  const { parts: read, leftOut } = rosterParts(board, id => id === 1 ? { templateName: "Scout", role: "creature" } : role && { templateName: "Elara", role },
    { keys: new Map([[2, "a"], [3, "b"], [4, "c"]]), includeInitiative: true });
  expect(leaveOut(read, leftOut, { "turn:g1": "apart" })!.members.map(member => member.initiative)).toEqual([undefined, undefined, undefined]);
  expect(leaveOut(read, leftOut, { "turn:g1": { rollerKey: "a" } })!.groups).toEqual([
    { key: "g1", name: "Escort", rollerKey: "a" }, { key: "g2", name: "Scouts", rollerKey: "c", initiative: 18 }]);
});

test("an addition without an answer is judged only by who is new since it was sent", () => {
  const board = (...rows: [number, number][]) => rows.map(([instanceId, templateId]) => ({ instanceId, templateId }));
  // One scout already stood here, and two scouts and Elara were sent.
  const arrived = (...rows: [number, number][]) => additionArrived([scout("a"), hero("p"), scout("b")], new Set([0, 3]), board(...rows));
  expect(arrived([0, 1], [3, 9])).toBe(false);
  expect(arrived([3, 9])).toBe(false);
  expect(arrived([0, 1], [5, 1], [6, 1], [4, 9])).toBe(true);
  expect(arrived([0, 1], [5, 1], [4, 9])).toBeNull();
  expect(arrived([0, 1], [5, 1], [6, 9], [4, 9])).toBeNull();
  expect(arrived([0, 1], [5, 1], [6, 1], [4, 9], [7, 2])).toBeNull();
});
