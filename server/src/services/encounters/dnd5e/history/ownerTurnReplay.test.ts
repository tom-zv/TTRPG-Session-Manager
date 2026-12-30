import { expect, test } from "vitest";
import type { PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { BeastTurn, PrimalBeast } from "shared/DTO/pcSheets/ranger.js";
import type { PcClassId, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { knight, PALADIN_ID } from "shared/domain/encounters/dnd5e/pcPaladin/fixtures.testSupport.js";
import type { ActionRecord } from "./actionRecord.js";
import { FieldReplay } from "./fieldReplay.js";
import { checkOwnerTurn } from "./ownerTurnReplay.js";

type Claims = Pick<PaladinState, "turn" | "turnRevision" | "attacks">;
type Step = { pet?: [BeastTurn | undefined, BeastTurn | undefined]; holy?: [Claims, Claims]; advance?: true };
const beast: PrimalBeast = { hp: 20, stamp: 1, form: "land", classId: "hunter" as PcClassId, featureId: "pet" as PcFeatureId };
const { build, play } = knight(1);

/** Whether Redo of `steps` finds every cost, from a sheet whose two records stand at `pet` and `holy`. */
const redo = (pet: BeastTurn, holy: Claims, ...steps: Step[]) => redoFrom(undefined, pet, holy, ...steps);

/** The same after a correction that recorded what it left. */
function redoFrom(left: { pet?: BeastTurn; holy?: Claims } | undefined, pet: BeastTurn, holy: Claims, ...steps: Step[]) {
  const owner = { build, play: { ...play, primalBeast: { ...beast, turn: pet }, paladin: { owner: PALADIN_ID, ...holy } } };
  const body = (turn?: BeastTurn) => ({ vanished: false, beast: { ...beast, turn } });
  const shared = { entityId: 1, instanceId: 0, buildRevision: 1 };
  const ordered = steps.map((step, index) => ({ operationId: String(index),
    appliedEvents: step.advance ? [{ type: "nextTurn", values: {} }] : [],
    ...(step.pet && { beasts: [{ ...shared, before: body(step.pet[0]), after: body(step.pet[1]), pools: [] }] }),
    ...(step.holy && { paladin: [{ ...shared, owner: PALADIN_ID, use: "druid", before: step.holy[0], after: step.holy[1] }] }) }) as unknown as ActionRecord);
  const replay = new FieldReplay("redo", left && { kind: "rewind", targets: [], turns: [{ entityId: 1, companion: left.pet, paladin: left.holy }] });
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
    { advance: true, holy: [{ turn: bonus }, { turn: {} }] }, { pet: [{}, { order: "help", cost: "bonus", bonus: true }] }]],
])("Redo of %s: %s", (_, allowed, input) => {
  expect(redo(...input)).toBe(allowed);
});

const help = { order: "help", cost: "bonus", bonus: true } as const;
const strike = { order: "strike", cost: "attack", attacks: 1 } as const;
const later = { turn: bonus, turnRevision: 2 };
const early = { turn: {}, turnRevision: 1 };
const fresh = { turn: {}, turnRevision: 2 };
const twice = { turn: mace.turn, turnRevision: 2, attacks: { count: 2 } };
const untracked = (revision: number) => ({ attacks: { count: 1, revision } });
const next = (pet: BeastTurn, holy: Claims = early): Step => ({ advance: true, pet: [pet, undefined], holy: [holy, fresh] });

test.each<[string, boolean, Parameters<typeof redoFrom>]>([
  ["an order before a later turn's Bonus Action", true, [{ holy: later }, {}, later, { pet: [{}, help] }, next(help)]],
  ["a trade before a later turn's two attacks", true, [{ holy: twice }, {}, twice, { pet: [{}, strike] }, next(strike)]],
  ["orders on both turns, the second beside its own payment", true,
    [{ holy: later }, {}, later, { pet: [{}, help] }, next(help), { pet: [{}, strike] }]],
  ["an order before a later payment, over one made since by new tracking", false,
    [{ holy: later }, {}, { turn: bonus, turnRevision: 9 }, { pet: [{}, help] }, next(help)]],
  ["a trade before a later payment, over an attack made since", false,
    [{ holy: later }, {}, { ...later, turn: { ...bonus, ...mace.turn }, attacks: { count: 1 } }, { pet: [{}, strike] }, next(strike)]],
  ["a trade beside the attack its own turn had already made, over another since", false,
    [{ holy: { turnRevision: 2, turn: {} } }, {}, { turnRevision: 2, ...mace }, { pet: [{}, strike] }, next(strike, { ...early, ...mace })]],
  ["a Paladin's Bonus Action before a later order", true,
    [{ pet: help, holy: early }, help, early, { holy: [early, { ...early, turn: bonus }] }, { advance: true, holy: [{ ...early, turn: bonus }, fresh] }]],
  ["a Paladin's Bonus Action over an order given since", false,
    [{ holy: early }, help, early, { holy: [early, { ...early, turn: bonus }] }, { advance: true, holy: [{ ...early, turn: bonus }, fresh] }]],
  ["a revival beside an attack counted when tracking began", true,
    [{ holy: { attacks: { count: 1 } } }, {}, { turn: { action: "Attack" }, attacks: { count: 1 } }, { pet: [{}, { action: "magic" }] }]],
  ["a trade over an attack made after tracking restarted, with the later turn's untracked count", false,
    [{ holy: untracked(5) }, {}, { turn: mace.turn, turnRevision: 9, ...untracked(8) }, { pet: [{}, strike] }, next(strike)]],
  ["a trade over an untracked attack that replaced the later one before tracking", false,
    [{ holy: untracked(5) }, {}, { turn: { action: "Attack" }, turnRevision: 9, ...untracked(8) }, { pet: [{}, strike] }, next(strike)]],
  ["a trade when tracking only found the later turn's attack", true,
    [{ holy: untracked(5) }, {}, { turn: { action: "Attack" }, turnRevision: 9, ...untracked(5) }, { pet: [{}, strike] }, next(strike)]],
  ["a trade over another action taken after tracking restarted", false,
    [{ holy: untracked(5) }, {}, { turn: { action: "Abjure Foes" }, turnRevision: 9 }, { pet: [{}, strike] }, next(strike)]],
  ["a trade whose later attack ended with its turn", true,
    [{ holy: { ...twice, ...untracked(5) } }, {}, { turn: mace.turn, turnRevision: 2 }, { pet: [{}, strike] }, next(strike)]],
  ["a trade beside untracked attacks while tracking stays off", true, [{ holy: untracked(5) }, {}, untracked(8), { pet: [{}, strike] }, next(strike)]],
  ["an order when tracking first began after the correction", false, [{}, {}, later, { pet: [{}, help] }, next(help)]],
  ["an order when a later turn's tracking stopped since", true, [{ holy: later }, {}, {}, { pet: [{}, help] }, next(help)]],
])("Redo after a correction, of %s: %s", (_, allowed, input) => {
  expect(redoFrom(...input)).toBe(allowed);
});
