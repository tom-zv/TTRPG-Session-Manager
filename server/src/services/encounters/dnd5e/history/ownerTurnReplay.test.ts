import { expect, test } from "vitest";
import type { PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { BeastTurn, PrimalBeast } from "shared/DTO/pcSheets/ranger.js";
import type { PcClassId, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { knight, PALADIN_ID } from "shared/domain/encounters/dnd5e/pcPaladin/fixtures.testSupport.js";
import type { ActionRecord } from "./actionRecord.js";
import { FieldReplay } from "./fieldReplay.js";
import { checkOwnerTurn } from "./ownerTurnReplay.js";

type Claims = Pick<PaladinState, "turn" | "attacks">;
type Step = { pet?: [BeastTurn, BeastTurn]; holy?: [Claims, Claims] };
const beast: PrimalBeast = { hp: 20, stamp: 1, form: "land", classId: "hunter" as PcClassId, featureId: "pet" as PcFeatureId };
const { build, play } = knight(1);

/** Whether Redo of `steps` finds every cost, from a sheet whose two records stand at `pet` and `holy`. */
function redo(pet: BeastTurn, holy: Claims, ...steps: Step[]) {
  const owner = { build, play: { ...play, primalBeast: { ...beast, turn: pet }, paladin: { owner: PALADIN_ID, ...holy } } };
  const body = (turn: BeastTurn) => ({ vanished: false, beast: { ...beast, turn } });
  const shared = { entityId: 1, instanceId: 0, buildRevision: 1 };
  const ordered = steps.map((step, index) => ({ operationId: String(index),
    ...(step.pet && { beasts: [{ ...shared, before: body(step.pet[0]), after: body(step.pet[1]), pools: [] }] }),
    ...(step.holy && { paladin: [{ ...shared, owner: PALADIN_ID, use: "druid", before: step.holy[0], after: step.holy[1] }] }) }) as unknown as ActionRecord);
  const replay = new FieldReplay("redo");
  checkOwnerTurn({ beasts: new Map([[1, { buildRevision: 1, owner }]]), paladins: undefined }, ordered, replay);
  return replay.resolve();
}
const mace = { turn: { action: "Mace" }, attacks: { count: 1 } };
const bonus = { "bonus action": "Lay on Hands" };

test.each<[string, boolean, Parameters<typeof redo>]>([
  ["an order over a spent Bonus Action", false, [{}, { turn: bonus }, { pet: [{}, { order: "help", cost: "bonus", bonus: true }] }]],
  ["a trade beside a spent Bonus Action", true, [{}, { turn: bonus }, { pet: [{}, { order: "strike", cost: "attack", attacks: 1 }] }]],
  ["a trade of the attack made since", false, [{}, { turn: { action: "Mace" }, attacks: { count: 1 } }, { pet: [{}, { order: "strike", cost: "attack", attacks: 1 }] }]],
  ["a trade over another action", false, [{}, { turn: { action: "Bless" } }, { pet: [{}, { order: "strike", cost: "attack", attacks: 1 }] }]],
  ["a revival over the Attack action", false, [{}, { turn: { action: "Mace" }, attacks: { count: 1 } }, { pet: [{}, { action: "magic" }] }]],
  ["a Paladin's Bonus Action over an order", false, [{ bonus: true }, { turn: {} }, { holy: [{ turn: {} }, { turn: { "bonus action": "Druid spell" } }] }]],
  ["a Paladin's action over a traded attack", false, [{ attacks: 1 }, { turn: {} }, { holy: [{ turn: {} }, { turn: { action: "Druid spell" } }] }]],
  ["a turn's end, which drops the attack count beside a traded attack", true, [{ attacks: 1 }, mace, { holy: [mace, { turn: mace.turn }] }]],
  ["an attack over the companion's action", false, [{ action: "magic" }, {}, { holy: [{ turn: {} }, mace] }]],
  ["a trade after both attacks were made", false, [{}, { turn: mace.turn, attacks: { count: 2 } }, { pet: [{}, { order: "strike", cost: "attack", attacks: 1 }] }]],
  ["one cast that both records counted", true, [{}, { turn: {} }, { pet: [{}, { bonus: true }], holy: [{ turn: {} }, { turn: { "bonus action": "Healing Word" } }] }]],
  ["an order while nothing is tracked", true, [{}, { attacks: { count: 1 } }, { pet: [{}, { bonus: true }] }]],
  ["the next turn, whose order finds a fresh Bonus Action", true, [{}, { turn: bonus },
    { holy: [{ turn: bonus }, { turn: {} }] }, { pet: [{}, { order: "help", cost: "bonus", bonus: true }] }]],
])("Redo of %s: %s", (_, allowed, input) => {
  expect(redo(...input)).toBe(allowed);
});
