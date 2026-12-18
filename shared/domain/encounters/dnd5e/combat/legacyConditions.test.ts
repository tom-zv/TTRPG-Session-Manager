import { expect, test } from "vitest";
import type { PcCondition } from "shared/DTO/pcSheets/types.js";
import { state } from "../testSupport.js";
import { changeEffects, expireEffects, projectEffects } from "./applications.js";
import { normalizeEffects, seedEffectCarry } from "./legacyConditions.js";
import { normalizeRoster } from "./roster.js";
import { scheduledBoundaries } from "./timing.js";

test("a sheet reseed preserves temporary blindness and a custom lasting tag without duplicating the projection on reload", () => {
  const board = normalizeRoster(state(1, { phase: "setup" }));
  const custom: PcCondition = { id: "scar" as PcCondition["id"], name: "Moon scar", expiresOn: "long" };
  const blind: PcCondition = { id: "eyes" as PcCondition["id"], name: "Blinded" };
  const row = board.entityStates[0];
  row.exhaustion = 2;
  row.conditions = [{ name: custom.name, carry: custom, duration: null, startedOnRound: null }];
  const old = normalizeEffects(board);
  expect(changeEffects(old, board, { type: "removeLegacy", id: old.legacy[0].id })).toBeNull();
  const applied = changeEffects(old, board, {
    type: "apply", source: "manual", targets: [{ instanceId: 0 }],
    preset: { name: "Flash", conditions: [{ name: "blinded" }] },
  })!;
  const effects = seedEffectCarry(applied, 0, [custom, blind]);
  expect(seedEffectCarry(effects, 0, [custom, blind])).toEqual(effects);
  const projected = projectEffects(effects, 0);
  expect(projected.badges.get("blinded")).toHaveLength(2);
  expect(projected.conditions.filter(c => !c.carry).map(c => c.name)).toEqual(["blinded"]);
  expect(projected.conditions.flatMap(c => c.carry ?? [])).toEqual([custom, blind]);
  row.conditions = projected.conditions;
  const reloaded = normalizeEffects(JSON.parse(JSON.stringify({ ...board, effects })));
  expect(reloaded).toEqual(effects);
  const ended = changeEffects(reloaded, board, { type: "remove", applicationId: applied.applications[0].id, revision: 1 })!;
  expect(projectEffects(ended, 0).conditions.map(c => c.carry)).toEqual([custom, blind]);
});

test("only sound legacy timing counts down, without assigning an owner or firing past dependencies", () => {
  const board = normalizeRoster(state(1, { currentRound: 5 }));
  board.entityStates[0].conditions = [
    { name: "Mist", duration: 3, startedOnRound: 3 },
    { name: "Missing start", duration: 2, startedOnRound: null },
    { name: "Unknown", duration: null, startedOnRound: null },
    { name: "Unconscious", duration: 2, startedOnRound: 1 },
    { name: "Future", duration: 1, startedOnRound: 6 },
  ];
  const effects = normalizeEffects(board);
  expect(normalizeEffects(board)).toEqual(effects);
  const advanced = scheduledBoundaries(board, { type: "advance" }).reduce(expireEffects, effects);
  const projection = projectEffects(advanced, 0);
  expect(projection.conditions).toEqual(board.entityStates[0].conditions.slice(1));
  expect(projection.effects).toEqual([]);
  expect(projection.badges.has("prone")).toBe(false);
  expect(advanced.pending).toEqual([]);
});
