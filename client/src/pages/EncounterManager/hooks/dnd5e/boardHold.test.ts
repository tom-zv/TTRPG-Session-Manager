import { expect, test } from "vitest";
import type { DnD5eEncounter, DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails, DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { resolveEncounterSettings } from "shared/domain/encounters/dnd5e/settings.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { takesAway, type TemplateMap } from "./boardHold.js";

const PC = 1, CHEST = 2, GOBLIN = 3;
const template = (templateId: number, name: string, role: DnD5eEntityDetails["role"], controllerUserIds: number[] = []) =>
  ({ templateId, name, role, controllerUserIds }) as DnD5eEntityDetails;
const templates: TemplateMap = { 10: template(10, "Seren", "pc", [2]), 20: template(20, "Mimic", "creature"), 30: template(30, "Goblin", "creature") };
const settings = (monsterHp: "hidden" | "status" | "exact") => resolveEncounterSettings({ visibility: { monsterHp } });
const shown = state(3, { turnGeneration: 4, settings: settings("status"), entityStates: [
  entity({ instanceId: PC, templateId: 10 }),
  entity({ instanceId: CHEST, templateId: 20, displayName: "Chest", displayNameSource: "explicit", publicIdentity: { disguised: true, icon: "GiChest" } }),
  entity({ instanceId: GOBLIN, templateId: 30, copyNumber: 1 }),
] });
const member = (id: number, patch: Partial<DnD5eEntityState>): Partial<DnD5eEncounterState> =>
  ({ entityStates: shown.entityStates.map(row => row.instanceId === id ? { ...row, ...patch } : row) });
const without = (id: number) => ({ entityStates: shown.entityStates.filter(row => row.instanceId !== id) });
const ends = (change: Partial<DnD5eEncounterState>, latest = templates, isGm = false) => takesAway(
  { scope: "", state: shown, templates, encounter: {} as DnD5eEncounter }, { ...shown, ...change }, latest, { userId: isGm ? 1 : 2, isGm });

test.each<[string, Partial<DnD5eEncounterState>]>([
  ["less HP is shown", { settings: settings("hidden") }],
  ["a disguise has another name", member(CHEST, { displayName: "Barrel" })],
  ["a disguise has another icon", member(CHEST, { publicIdentity: { disguised: true, icon: "GiBarrel" } })],
  ["a disguise goes back to the plain token", member(CHEST, { publicIdentity: { disguised: true } })],
  ["a creature is disguised", member(GOBLIN, { displayName: "Pilgrim", displayNameSource: "explicit" })],
  ["a creature is hidden", member(GOBLIN, { hidden: true })],
  ["the player's own combatant is removed", without(PC)],
  ["the turn count starts over", { turnGeneration: 1 }],
  ["the phase is another", { phase: "ended" }],
])("a player's board is not kept when %s", (_, change) => expect(ends(change)).toBe(true));

test("a player's board is not kept once they no longer control their combatant", () => {
  expect(ends({}, { ...templates, 10: template(10, "Seren", "pc") })).toBe(true);
});

test.each<[string, Partial<DnD5eEncounterState>]>([
  ["nothing but a newcomer changed", { entityStates: [...shown.entityStates, entity({ instanceId: 9, templateId: 90, hidden: true })] }],
  ["another creature is removed", without(GOBLIN)],
  ["a creature is buried", member(GOBLIN, { inGrave: true })],
  ["a copy has another number", member(GOBLIN, { copyNumber: 2 })],
  ["more HP is shown", { settings: settings("exact") }],
  ["a disguise is lifted", member(CHEST, { publicIdentity: { disguised: false } })],
  ["the turn moves on", { turnGeneration: 5 }],
])("a player's board is kept when %s", (_, change) => expect(ends(change)).toBe(false));

test("the GM's board is kept through a hidden creature, and not through another phase or run", () => {
  expect(ends(member(GOBLIN, { hidden: true }), templates, true)).toBe(false);
  expect(ends({ phase: "ended" }, templates, true)).toBe(true);
  expect(ends({ turnGeneration: 1 }, templates, true)).toBe(true);
});
