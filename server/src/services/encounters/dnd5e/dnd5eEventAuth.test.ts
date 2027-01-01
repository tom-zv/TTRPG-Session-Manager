import type { StatChange } from "shared/domain/dnd5e/statChange.js";
import { expect, test } from "vitest";
import type { EffectAnchor, EffectOverrides, EffectRules } from "shared/DTO/effects/types.js";
import type { ApplicationReplay, GraphReplay } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { changeEffects, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { ApplicationSource, EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { encounterEntity, encounterState, turnRequest } from "../../../../tests/fixtures/encounters.js";
import { EncounterAuthorizationError } from "../EncounterAuthorizationError.js";
import type { ActiveUse } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { authorizeDnD5eEvent, type DnD5eAuthContext } from "./dnd5eEventAuth.js";
import { effectDelta, effectReplay } from "./dnd5eRequestExecutor.js";

/** The player runs 0. 1 is a visible ally, 2 a hidden lurker, 3 waits in reserve and 4 is buried. */
function context(overrides: Partial<DnD5eAuthContext> = {}): DnD5eAuthContext {
  return {
    state: normalizeDnD5eEncounterState(encounterState([
      encounterEntity(0), encounterEntity(1), encounterEntity(2, { hidden: true }),
      encounterEntity(3, { inReserve: true }), encounterEntity(4, { inGrave: true }),
    ])),
    isGm: false, controls: id => id === 0, hpDisplay: () => "exact", ...overrides,
  };
}

function allowed(auth: DnD5eAuthContext, event: DnD5eEncounterEvent) {
  try {
    authorizeDnD5eEvent(auth, event);
    return true;
  } catch (error) {
    if (error instanceof EncounterAuthorizationError && error.message === `Not authorized to perform event: ${event.type}`) return false;
    throw error;
  }
}

const command = (values: EffectChange) => ({ type: "effect", values }) as DnD5eEncounterEvent;
const remove = command({ type: "remove", applicationId: 1, revision: 1 });
const nothing: GraphReplay = {
  kind: "manual", nextId: 1, affectedIds: [0], references: [],
  keys: { applications: [], legacy: [], pending: [], manualConcentration: [], fallenProne: [] },
  resolved: { applications: [], legacy: [], pending: [], manualConcentration: [], fallenProne: [] },
};

test("A change needs every affected recipient in play, but not a source referenced only for replay", () => {
  for (const references of [[2], [3], [4]]) {
    expect(allowed(context({ effect: { ...nothing, references } }), remove)).toBe(true);
  }
  for (const id of [2, 3, 4, 99]) {
    expect(allowed(context({ effect: { ...nothing, affectedIds: [0, id] } }), remove)).toBe(false);
  }
});

test("Changing an effect needs a running fight, a combatant of one's own and something resolved to check", () => {
  expect(allowed(context(), remove)).toBe(false);
  expect(allowed(context({ effect: nothing, controls: () => false }), remove)).toBe(false);
  // A hidden combatant of one's own does not count.
  expect(allowed(context({ effect: nothing, controls: id => id === 2 }), remove)).toBe(false);
  const ended = context({ effect: nothing });
  ended.state.phase = "ended";
  expect(allowed(ended, remove)).toBe(false);
  expect(allowed(context(), command({ type: "stand", instanceId: 0 }))).toBe(false);
});

test("A player cannot name a hidden source or anchor, nor end a hidden caster's concentration", () => {
  const preset = { name: "Ward" };
  const anchored = (instanceId: number) => ({ duration: { kind: "nextTurn", anchor: { instanceId }, boundary: "end" } }) as const;
  const base = context();
  const board = rosterState(base.state);
  const none = board.effects!;
  function attempt(change: EffectChange, before = none, serverEffect = false) {
    const next = changeEffects(before, board, change)!;
    const { keys, after, nextId } = effectDelta(before, next)!;
    base.state.effects = before;
    return allowed({ ...base, serverEffect, effect: { kind: "manual", keys, resolved: after, nextId, affectedIds: [0], references: [2] } }, command(change));
  }
  const targets = [{ instanceId: 0 }];
  expect(attempt({ type: "apply", source: 1, preset, targets })).toBe(true);
  expect(attempt({ type: "apply", source: 2, preset, targets })).toBe(false);
  expect(attempt({ type: "apply", source: 1, preset, overrides: anchored(2), targets })).toBe(false);
  expect(attempt({ type: "apply", source: 1, preset, targets: [{ instanceId: 0, overrides: anchored(2) }] })).toBe(false);

  // What an effect changes about a creature comes from a saved preset or a use, never from a player's own words.
  const changes: StatChange[] = [{ kind: "defense", mode: "immune", value: "fire" }];
  for (const given of [{ changes }, { extraAction: true }]) {
    expect(attempt({ type: "apply", source: 1, preset: { ...preset, ...given }, targets })).toBe(false);
    expect(attempt({ type: "apply", source: 1, preset, overrides: given, targets })).toBe(false);
    expect(attempt({ type: "apply", source: 1, preset, targets: [{ instanceId: 0, overrides: given }] })).toBe(false);
  }
  // The server's own effect for a cast, such as the die of Hunter's Mark, may. Who is named in it is still judged.
  expect(attempt({ type: "apply", source: 1, preset: { ...preset, changes }, targets }, none, true)).toBe(true);
  expect(attempt({ type: "apply", source: 2, preset: { ...preset, changes }, targets }, none, true)).toBe(false);

  const curse = changeEffects(none, board, {
    type: "apply", source: 2, preset: { ...preset, ...anchored(2), concentration: true }, targets,
  })!;
  const { id: applicationId, revision, recipients: [recipient] } = curse.applications[0];
  const edit = { type: "edit", applicationId, revision } as const;
  expect(attempt({ ...edit, overrides: { reference: "Reviewed" } }, curse)).toBe(true);
  expect(attempt({ ...edit, source: 1 }, curse)).toBe(true);
  expect(attempt({ type: "remove", applicationId, revision, recipientId: recipient.id }, curse)).toBe(true);
  expect(attempt({ type: "endConcentration", instanceId: 2 }, curse)).toBe(false);

  const open = changeEffects(none, board, { type: "apply", source: 1, preset, targets })!;
  expect(attempt({ ...edit, source: 2 }, open)).toBe(false);
  expect(attempt({ type: "recipient", applicationId, revision, recipientId: open.applications[0].recipients[0].id,
    overrides: anchored(2) }, open)).toBe(false);
});

test("The end of a spell is settled by who controls its caster, or else every creature taken off, whoever else stays on the notice", () => {
  const base = context();
  const { effects } = rosterState(base.state);
  const before: EffectsState = { ...effects!, followUps: [{ id: 5, source: 1, instanceIds: [0, 1, 2], active: { owner: { name: "Fly" } } as ActiveUse }] };
  base.state.effects = before;
  const attempt = (controls: number[], instanceIds?: number[], isGm = false) => {
    const change: EffectChange = { type: "followed", followUpId: 5, ...(instanceIds && { instanceIds }) };
    const effect = effectReplay(before, changeEffects(before, rosterState(base.state), change)!, change)!;
    return [allowed({ ...base, isGm, controls: id => controls.includes(id), effect }, command(change)), effect.affectedIds];
  };
  // The hidden creature stays, so it is no part of the change.
  expect(attempt([0], [0])).toEqual([true, [0]]);
  expect(attempt([0], [0, 1])).toEqual([false, [0, 1]]);
  expect(attempt([0])[0]).toBe(false);
  expect(attempt([1])).toEqual([true, [0, 1, 2]]);
  expect(attempt([3], [0])[0]).toBe(false);
  expect(attempt([], undefined, true)[0]).toBe(true);
});

test("Only the GM sets conditions directly or changes exhaustion", () => {
  const conditions: DnD5eEncounterEvent = { type: "setConditions", values: { targetId: 0, conditions: [] } };
  const effect: ApplicationReplay = { kind: "exhaustion", affectedIds: [0], references: [], level: 1 };
  const exhaustion = { type: "effect", values: { type: "exhaustion", instanceId: 0, level: 1 } } as const;
  for (const [event, auth] of [[conditions, {}], [exhaustion, { effect }]] as const) {
    expect(allowed(context(auth), event)).toBe(false);
    expect(allowed(context({ ...auth, isGm: true }), event)).toBe(true);
  }
});

test("A save result needs control of the actor who rolled it, not only of some combatant", () => {
  const result = (instanceId: number) => ({ pendingId: 9, revision: 1, outcome: "failure", prompt: {
    id: 9, occurrenceId: 8, revision: 1, applicationId: 1, recipientId: 2, instanceId, reason: "repeat", status: "due",
    save: { anchor: "target", boundary: "end", ability: "wis", dc: 12, onSuccess: "endRecipient", onFailure: "continue" },
  } }) as const;
  const resolve = { type: "effect", values: { type: "resolve", pendingId: 9, revision: 1, outcome: "failure" } } as const;
  const turn = turnRequest(context().state);
  for (const [id, expected] of [[0, true], [1, false]] as const) {
    const results = [result(id)];
    expect(allowed(context({ effect: { ...nothing, affectedIds: [id], references: [2], kind: "resolution", results } }), resolve)).toBe(expected);
    expect(allowed(context({ mayEndTurn: true, effect: {
      ...nothing, affectedIds: [id, 2], references: [2], kind: "turn", results, explicitIds: [id],
    } }), turn)).toBe(expected);
  }
  // An older journal has no explicit scope, so a hidden reference still refuses it.
  expect(allowed(context({ mayEndTurn: true, effect: { ...nothing, references: [2], kind: "turn", results: [] } }), turn)).toBe(false);
});

test("A turn ends only on a proven grant, never on a missing one", () => {
  const turn = turnRequest(context().state);
  expect([true, false, undefined].map(mayEndTurn => allowed(context({ mayEndTurn }), turn))).toEqual([true, false, false]);
  expect(allowed(context({ isGm: true }), turn)).toBe(true);
});

test("A player's current HP stops at the maximum, which only the GM may raise", () => {
  const hp = (value: number): DnD5eEncounterEvent => ({ type: "setCurrentHp", values: { targetId: 0, hp: value } });
  expect([10, 11].map(value => allowed(context(), hp(value)))).toEqual([true, false]);
  expect(allowed(context({ isGm: true }), hp(11))).toBe(true);
  expect(allowed(context({ hpDisplay: () => "status" }), hp(10))).toBe(false);
});

test("Initiative of a shared roll needs control of every member, and correcting history never includes a player's rewind", () => {
  const roll: DnD5eEncounterEvent = { type: "setInitiative", values: { targetId: 0, initiative: 12 } };
  expect(allowed(context(), roll)).toBe(true);
  const pair = context();
  pair.state.roster!.groups = [{ id: 1, name: "Pair", memberIds: [0, 1], rollerId: 0, initiative: 20, initiativeEntered: true }];
  expect(allowed(pair, roll)).toBe(false);
  expect(allowed({ ...pair, controls: id => id < 2 }, roll)).toBe(true);
  const history = (kind: "undo" | "rewind"): DnD5eEncounterEvent => ({ type: "history", values: {
    kind, encounterId: 12, runId: "run", version: 0, anchorOperationId: "hit", targets: [],
  } });
  expect([history("undo"), history("rewind")].map(event => allowed(context(), event))).toEqual([true, false]);
  expect(allowed(context({ isGm: true }), history("rewind"))).toBe(true);
});

/** What the server would resolve from this command, checked as the player's request. The source and
 * anchors are always listed as references, as the executor does. */
function attempt(setup: (change: (command: EffectChange) => EffectsState) => EffectsState,
  command: (effects: EffectsState) => EffectChange, affectedIds = [0]) {
  const auth = context();
  const board = rosterState(auth.state);
  let effects = board.effects!;
  effects = setup(change => effects = changeEffects(effects, board, change)!);
  const request = command(effects);
  const next = changeEffects(effects, board, request);
  if (!next) throw new Error("The domain refused the command, so this proves nothing about the player");
  const { keys, after, nextId } = effectDelta(effects, next)!;
  auth.state.effects = effects;
  return allowed({ ...auth, effect: { kind: "manual", keys, resolved: after, nextId, affectedIds, references: [2] } }, remove);
}
const on = { instanceId: 0 };
const hiddenTurn = { duration: { kind: "nextTurn", anchor: { instanceId: 2 }, boundary: "end" } } satisfies EffectOverrides;
const sourceTurn = { duration: { kind: "rounds", count: 2, anchor: "source", boundary: "end" } } satisfies EffectOverrides;
const save = (anchor: EffectAnchor, ability: "dex" | "wis" | "str" = "wis") =>
  ({ anchor, boundary: "end", ability, dc: { kind: "fixed", value: 12 }, onSuccess: "endRecipient", onFailure: "continue" }) as const;
/** The first save follows its target; the others follow the hidden source, so dropping it shifts them. */
const threeSaves = [save("target", "dex"), save("source"), save("source", "str")];
const ward = (source: ApplicationSource, rules: EffectRules = {}, overrides?: EffectOverrides): EffectChange =>
  ({ type: "apply", source, preset: { name: "Ward", ...rules }, targets: [{ ...on, overrides }] });
const edit = ({ applications }: EffectsState, values: object): EffectChange =>
  ({ type: "edit", applicationId: applications[0].id, revision: applications[0].revision, ...values });
const single = ({ applications }: EffectsState, overrides: EffectOverrides): EffectChange => ({
  type: "recipient", applicationId: applications[0].id, revision: applications[0].revision,
  recipientId: applications[0].recipients[0].id, overrides,
});

test.each<[string, EffectChange, (effects: EffectsState) => EffectChange]>([
  ["promote a hidden anchor to source", ward(1, hiddenTurn), effects => edit(effects, { source: 2, overrides: { concentration: true } })],
  ["anchor a target's clock to the hidden source", ward(2), effects => single(effects, hiddenTurn)],
  ["anchor the whole effect to the hidden source", ward(2), effects => edit(effects, { overrides: hiddenTurn })],
  ["time a target by the hidden source's turn", ward(2), effects => single(effects, sourceTurn)],
  ["time the whole effect by the hidden source's turn", ward(2), effects => edit(effects, { overrides: sourceTurn })],
  ["turn a hidden clock into a save as well", ward(1, hiddenTurn), effects => edit(effects, { overrides: { saves: [save({ instanceId: 2 })] } })],
  ["add a second save on a hidden turn", ward(1, { saves: [save({ instanceId: 2 })] }),
    effects => single(effects, { saves: [save({ instanceId: 2 }), save({ instanceId: 2 }, "str")] })],
  ["move a hidden anchor to another save", ward(1, { saves: [save({ instanceId: 2 }), save("target", "str")] }),
    effects => edit(effects, { overrides: { saves: [save("target"), save({ instanceId: 2 }, "str")] } })],
  ["duplicate a save on a hidden turn while dropping another", ward(2, { saves: threeSaves }),
    effects => edit(effects, { overrides: { saves: [save("source"), save("source"), save("source", "str")] } })],
  ["duplicate one target's save on a hidden turn", ward(2, { saves: threeSaves }),
    effects => single(effects, { saves: [...threeSaves, save("source", "str")] })],
])("A player may not %s", (_, before, command) => {
  expect(attempt(change => change(before), command)).toBe(false);
});

test.each<[string, EffectChange, (effects: EffectsState) => EffectChange]>([
  ["shorten a hidden clock", ward(2, sourceTurn), effects => edit(effects, { overrides: { duration: { ...sourceTurn.duration, count: 1 } } })],
  // The editor sends the complete list when one save changes, also for a target that inherited it.
  ["correct one target's DC", ward(2, { saves: [save("source"), save({ instanceId: 2 }, "str")] }),
    effects => single(effects, { saves: [save("source"), { ...save({ instanceId: 2 }, "str"), dc: { kind: "fixed", value: 9 } }] })],
  ["drop an earlier save", ward(2, { saves: [save("target", "str"), save("source")] }), effects => edit(effects, { overrides: { saves: [save("source")] } })],
  ["drop the first of three saves", ward(2, { saves: threeSaves }), effects => edit(effects, { overrides: { saves: threeSaves.slice(1) } })],
  ["drop the first of three saves for one target", ward(2, { saves: threeSaves }), effects => single(effects, { saves: threeSaves.slice(1) })],
  ["put a save back before two others", ward(2, { saves: threeSaves.slice(1) }), effects => edit(effects, { overrides: { saves: threeSaves } })],
  ["change the ability of two saves in place", ward(2, { saves: threeSaves.slice(1) }),
    effects => edit(effects, { overrides: { saves: [save("source", "str"), save("source", "dex")] } })],
  ["reorder saves", ward(2, { saves: [save("source"), save("source", "str"), save("target", "dex")] }),
    effects => edit(effects, { overrides: { saves: [save("source", "str"), save("target", "dex"), save("source")] } })],
  ["take over the effect", ward(2, hiddenTurn), effects => edit(effects, { source: 1 })],
  ["annotate a hidden caster's concentration", ward(2, { concentration: true }), effects => single(effects, { reference: "Seen" })],
  ["drop a hidden caster's concentration", ward(2, { concentration: true }), effects => edit(effects, { concentration: "without" })],
])("A player may %s through a link that was already there", (_, before, command) => {
  expect(attempt(change => change(before), command)).toBe(true);
});

test("A player cannot make a hidden creature concentrate, whether it was free or holding another effect", () => {
  const concentration = { overrides: { concentration: true } };
  expect(attempt(change => change(ward(2)), effects => edit(effects, concentration))).toBe(false);
  expect(attempt(change => change(ward(2)), effects => single(effects, { concentration: true }))).toBe(false);
  // Only visible combatants are affected when Focus gives way, so affected IDs cannot refuse this.
  const focus: EffectChange = { type: "apply", source: 2, preset: { name: "Focus", concentration: true }, targets: [{ instanceId: 1 }] };
  const both = (change: (command: EffectChange) => EffectsState) => {
    change(ward(2));
    return change(focus);
  };
  expect(attempt(both, effects => edit(effects, { ...concentration, concentration: "replace" }), [0, 1])).toBe(false);
  // A visible caster may.
  expect(attempt(change => change(ward(1)), effects => edit(effects, concentration))).toBe(true);
});

test("A mark needs control of that member in play, not exact HP, and never follows a shared turn", () => {
  const mark = (targetId: number, used = true): DnD5eEncounterEvent => ({ type: "setSpend", values: { targetId, kind: "action", used, seen: { start: 0, count: used ? 0 : 1 } } });
  expect(allowed(context(), mark(0))).toBe(true);
  expect(allowed(context({ hpDisplay: () => "hidden" }), mark(0, false))).toBe(true);
  // A visible teammate, a hidden, reserve or buried member and an unknown id grant nothing.
  for (const id of [1, 2, 3, 4, 99]) expect(allowed(context(), mark(id))).toBe(false);
  // Only the group member the player runs is theirs to mark.
  const grouped = context({ controls: id => id === 0 });
  grouped.state.roster = { ...grouped.state.roster!, groups: [{ id: 1, name: "Pair", memberIds: [0, 1], initiative: 0, initiativeEntered: false, rollerId: 0 }] };
  expect(allowed(grouped, mark(0))).toBe(true);
  expect(allowed(grouped, mark(1))).toBe(false);
  const ended = context();
  ended.state.phase = "ended";
  expect(allowed(ended, mark(0))).toBe(false);
  expect(allowed(context({ isGm: true, controls: () => true }), mark(1))).toBe(true);
});

test.each<[string, DnD5eEncounterEvent]>([
  ["an Armor Class", { type: "setArmorClass", values: { targetId: 0, ac: 19 } }],
  ["an own maximum", { type: "setMaxHp", values: { targetId: 0, hp: 68 } }],
])("Only the GM types %s, and only while the fight runs", (_, typed) => {
  expect(allowed(context(), typed)).toBe(false);
  expect(allowed(context({ isGm: true }), typed)).toBe(true);
  const ended = context({ isGm: true });
  ended.state.phase = "ended";
  expect(allowed(ended, typed)).toBe(false);
});
