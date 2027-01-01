import { reactionMark } from "shared/domain/encounters/dnd5e/testSupport.js";
import type { HistoryOutcome } from "shared/DTO/encounterHistory.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { changeEffects, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { settleDamage, linkedRecipients } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { restoreCombat } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { counterKind, EXTRA_ACTION, TURN_SLOT } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { pendingForTurn, afterDamage, finishBoundary, resolveSaves, triggerBoundary } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { normalizeDnD5eEncounterState as normalize } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { describe, expect, test } from "vitest";
import { combatProfile, damage, encounterEntity, encounterState } from "../../../../../tests/fixtures/encounters.js";
import { prepareDamageRequest } from "../damageRequest.js";
import { effectReplay } from "../dnd5eRequestExecutor.js";
import type { ActionRecord } from "./actionRecord.js";
import { compareReversal } from "./compareReversal.js";
import { deriveAction } from "./deriveAction.js";
import { planReversal, previewReversal, type ReversalContext } from "./planReversal.js";

const NAMES = ["Rook", "Orin", "Goblin", "Goblin"];
const gm = { userId: 1, isGm: true, isCurrentMember: true };
const player = { userId: 7, isGm: false, isCurrentMember: true };

/** A running fight: Rook and Orin of the party, and two Goblins under their automatic names. */
function fight(overrides: Record<number, Partial<DnD5eEntityState>> = {}) {
  const profilesByTemplateId = new Map([
    [100, combatProfile(100, { name: "Rook", role: "pc", controllerUserIds: [7] })],
    [101, combatProfile(101, { name: "Orin", role: "pc" })], [102, combatProfile(102, { name: "Goblin" })],
  ]);
  const history: ActionRecord[] = [];
  const members = NAMES.map((_, id) => encounterEntity(id, {
    templateId: Math.min(100 + id, 102), displayName: undefined, displayNameSource: undefined,
    ...(id > 1 && { displayName: `Goblin ${id - 1}`, displayNameSource: "automatic" as const }), ...overrides[id] }));
  const context: ReversalContext = {
    runId: "run", encounterId: 12, state: normalize({ ...encounterState(members), phase: "setup", currentRound: 0 }), history,
    bindings: [], viewer: gm, profilesByTemplateId,
  };
  DnD5eEventProcessor.applyEvent(context.state, { type: "startCombat", values: { blanksLast: true } });

  function record(appliedEvents: DnD5eEncounterEvent[], reviewed?: ReturnType<typeof prepareDamageRequest>) {
    const { state, viewer } = context;
    const { action } = deriveAction(state, {
      appliedEvents, version: state.version + 1, operationId: crypto.randomUUID(), encounterId: 12, createdAt: new Date().toISOString(),
    }, { recordedBy: viewer, profilesByTemplateId, campaignId: 1, damage: reviewed ?? undefined });
    for (const event of appliedEvents) DnD5eEventProcessor.applyEvent(state, event);
    state.version++;
    const row: ActionRecord = { ...action, runId: "run", pcAuthority: [], isEffective: true, lastReversalId: null };
    history.push(row);
    return row;
  }
  const act = (...events: DnD5eEncounterEvent[]) => record(events);
  function effect(command: EffectChange) {
    const effects = context.state.effects!;
    return act({ type: "effectChange", values: effectReplay(effects, changeEffects(effects, rosterState(context.state), command)!, command)! });
  }
  const apply = (preset: Partial<EffectPreset>, source: number, ...targets: number[]) =>
    effect({ type: "apply", source, preset: { name: "Mark", ...preset }, targets: targets.map(instanceId => ({ instanceId })) });
  /** Ends the turn with the checks and damage it asks for. */
  function nextTurn() {
    const board = rosterState(context.state);
    const [end, start] = scheduledBoundaries(board, { type: "advance" });
    const due = pendingForTurn(board);
    const result = triggerBoundary(finishBoundary(board.effects!, end, due.map(p => String(p.id)), [], due.length > 0)!.state, start, start.board);
    const values = effectReplay(board.effects!, result);
    return act({ type: "nextTurn", values: {} },
      ...(values ? [{ type: "effectChange" as const, values: { ...values, kind: "turn" as const, results: [], explicitIds: [] } }] : []));
  }
  /** A reviewed hit, with a share for each recipient. */
  function hit(amount: number, ...shares: [number, "full" | "zero"][]) {
    const recipients = shares.map(([targetId, share]) => ({ share, facts: { targetId, status: "known" as const, defenses: [] },
      recipient: { instanceId: targetId, templateId: context.state.entityStates[targetId].templateId } }));
    const request: DamageRequest = { encounterId: 12, runId: null, source: null, actionSource: { kind: "unknown" },
      mode: "resolved", expression: String(amount), amount, recipients };
    const prepared = prepareDamageRequest(request, { encounterId: 12, runId: null, source: null, recipients })!;
    return record(prepared.hits.map(row => damage(row.targetId, row.amount)), prepared);
  }
  function compare(kind: "undo" | "redo" | "rewind", action: ActionRecord, viewer: typeof gm = gm) {
    const result = previewReversal({ ...context, viewer: gm }, kind, action.operationId);
    if (!result.ok) throw new Error(result.reason);
    return compareReversal({ before: context.state, after: result.restored, targets: result.targets, history, viewer,
      profiles: profilesByTemplateId, nameOf: member => member.privateLabel ?? member.displayName ?? profilesByTemplateId.get(member.templateId)!.name });
  }
  function commit(kind: "undo" | "redo" | "rewind", action: ActionRecord) {
    const result = previewReversal(context, kind, action.operationId);
    const plan = result.ok ? planReversal(context, result.preview) : result;
    if (!plan.ok) throw new Error(plan.reason);
    context.state = restoreCombat(context.state, plan.restore)!;
    const operationId = crypto.randomUUID();
    for (const row of plan.targets) Object.assign(row, { lastReversalId: operationId, isEffective: kind === "redo" });
    history.push({ ...history[0], operationId, version: ++context.state.version, kind, appliedEvents: [], changes: [],
      isEffective: true, lastReversalId: null, reversal: { kind, targets: plan.preview.targets } });
  }
  return { context, record, act, effect, apply, nextTurn, hit, compare, commit, profilesByTemplateId };
}

const line = ({ kind, name, subject, before, after }: HistoryOutcome) =>
  [kind, name, subject, `${before} → ${after}`].filter(Boolean).join(" · ");
const read = ({ review, outcomes }: ReturnType<typeof compareReversal>) => ({ review, lines: outcomes.map(line) });

const heal = (targetId: number, amount: number): DnD5eEncounterEvent => ({ type: "heal", values: { targetId, amount } });
const save: EffectPreset["saves"] = [{ anchor: "target", boundary: "end", ability: "wis", dc: { kind: "fixed", value: 14 },
  onSuccess: "endRecipient", onFailure: "continue" }];

type Fight = ReturnType<typeof fight>;
const simple: [string, (game: Fight) => ActionRecord, string[], string[]][] = [
  ["HP and temporary HP", game => { game.act({ type: "setTempHp", values: { targetId: 1, tempHp: 2 } }); return game.act(damage(1, 5)); },
    ["hp · Orin · 7 → 10", "tempHp · Orin · 0 → 2"], ["hp · Orin · 10 → 7", "tempHp · Orin · 2 → 0"]],
  ["a hit that was prevented", game => game.hit(6, [1, "zero"]), [], []],
  ["a reaction", game => game.act(reactionMark(game.context.state, 1)),
    ["spend · Orin · Reaction · true → false"], ["spend · Orin · Reaction · false → true"]],
  ["one plain effect", game => game.apply({ conditions: [{ name: "poisoned" }] }, 0, 1),
    ["effect · Orin · Mark · true → false"], ["effect · Orin · Mark · false → true"]],
  ["a private label", game => game.act({ type: "rosterChange", values: { type: "edit", instanceId: 2, privateLabel: "Boss" } }),
    ["label · Goblin 1 · Boss → null"], ["label · Boss · null → Boss"]],
];

test.each(simple)("%s of one recipient is put back at once, in both directions", (_, make, undone, redone) => {
  const game = fight();
  const action = make(game);
  expect(read(game.compare("undo", action))).toEqual({ review: false, lines: undone });
  game.commit("undo", action);
  expect(read(game.compare("redo", action))).toEqual({ review: false, lines: redone });
});

const looked: [string, (game: Fight) => ActionRecord, string[]][] = [
  ["two recipients", game => game.act(damage(1, 2), damage(2, 2)), ["hp · Orin · 8 → 10", "hp · Goblin 1 · 8 → 10"]],
  ["a second recipient who took nothing", game => game.hit(6, [1, "full"], [2, "zero"]), ["hp · Orin · 4 → 10"]],
  ["a drop to 0", game => game.act(damage(1, 10)), ["hp · Orin · 0 → 10", "life · Orin · down → up"]],
  ["a rise from 0", game => { game.act(damage(1, 10)); return game.act(heal(1, 3)); }, ["hp · Orin · 3 → 0", "life · Orin · up → down"]],
  ["a burial", game => game.act(damage(2, 10), { type: "moveToGrave", values: { targetId: 2 } }),
    ["hp · Goblin 1 · 0 → 10", "life · Goblin 1 · grave → up"]],
  ["a third failed death save", game => {
    game.act(damage(1, 10));
    return game.act({ type: "setDeathSaves", values: { targetId: 1, successes: 0, failures: 3 } });
  }, ["deathSaves · Orin · 0/3 → 0/0", "life · Orin · dead → down"]],
  ["a third successful death save", game => {
    game.act(damage(1, 10), { type: "setDeathSaves", values: { targetId: 1, successes: 2, failures: 1 } });
    return game.act({ type: "setDeathSaves", values: { targetId: 1, successes: 3, failures: 1 } }, { type: "stabilize", values: { targetId: 1 } });
  }, ["deathSaves · Orin · 0/0 → 2/1", "life · Orin · stable → down"]],
  ["maximum HP", game => game.act({ type: "setHp", values: { targetId: 1, hp: 14 } }), ["hp · Orin · 14 → 10", "maxHp · Orin · 14 → 10"]],
  ["a raised maximum", game => { game.act(damage(1, 4)); return game.apply({ name: "Aid", changes: [{ kind: "add", to: "hpMax", amount: 5, current: true }] }, 0, 1); },
    ["hp · Orin · 11 → 6", "maxHp · Orin · 15 → 10", "effect · Orin · Aid · true → false"]],
  ["an own maximum", game => game.act({ type: "setMaxHp", values: { targetId: 1, hp: 7 } }), ["hp · Orin · 7 → 10", "maxHp · Orin · 7 → 10"]],
  ["initiative", game => game.act({ type: "rosterChange", values: { type: "initiative", instanceId: 3, initiative: 25 } }),
    ["initiative · Goblin 2 · 25 → 17", "order · null → null"]],
  ["concentration", game => game.apply({ concentration: true }, 0, 1),
    ["concentration · Rook · true → false", "effect · Orin · Mark · true → false"]],
  ["an effect with a check", game => game.apply({ saves: save }, 0, 1), ["effect · Orin · Mark · true → false"]],
  ["an effect with a reminder", game => game.apply({ reminders: [{ context: "active", text: "Glows" }] }, 0, 1), ["effect · Orin · Mark · true → false"]],
  ["an effect that asks for damage", game => game.apply({ damageTiming: { anchor: "source", boundary: "end" } }, 0, 1),
    ["effect · Orin · Mark · true → false"]],
  ["one effect on two", game => game.apply({}, 0, 1, 2), ["effect · Orin · Mark · true → false", "effect · Goblin 1 · Mark · true → false"]],
  ["exhaustion", game => game.act({ type: "effectChange", values: { kind: "exhaustion", affectedIds: [1], references: [], level: 2 } }),
    ["exhaustion · Orin · 2 → 0"]],
  ["a combatant who arrived", game => game.act({ type: "addEntity", values: { templateId: 102, name: "Goblin", hp: 5 } }),
    ["combatant · Goblin 3 · play → null"]],
  ["what players see of HP", game => game.act({ type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "exact" } } } }),
    ["settings · Creature HP for players · exact → status"]],
  ["a reminder", game => game.act({ type: "schedule", values: { type: "create", id: 1, plan: { text: "Gate falls", round: 3, repeat: false, count: null, side: "start" } } }),
    ["reminder · Gate falls · scheduled → null"]],
  ["a hit and a heal in one", game => game.act(damage(1, 2), reactionMark(game.context.state, 1)),
    ["hp · Orin · 8 → 10", "spend · Orin · Reaction · true → false"]],
];

test.each(looked)("%s is reviewed, and the review says it", (_, make, lines) => {
  const game = fight();
  const undo = read(game.compare("undo", make(game)));
  expect(undo.review).toBe(true);
  expect(undo.lines).toEqual(lines);
});

test("Undo of Aid puts both numbers back and Redo gives them again, and a hit since then goes first", () => {
  const game = fight({ 1: { currentHp: 3 } });
  const orin = () => game.context.state.entityStates[1].currentHp;
  const aid = game.apply({ name: "Aid", changes: [{ kind: "add", to: "hpMax", amount: 5, current: true }] }, 0, 1);
  expect(orin()).toBe(8);
  game.commit("undo", aid);
  expect(orin()).toBe(3);
  game.commit("redo", aid);
  expect(orin()).toBe(8);
  const hit = game.act(damage(1, 2));
  expect(previewReversal(game.context, "undo", aid.operationId)).toMatchObject({ ok: false, reason: "dependency", blockerId: hit.operationId });
});

test("a hit that charges paid for is reviewed, and one without their figures is given none", () => {
  const game = fight(), hit = game.act(damage(1, 2));
  const item = { build: 1, charge: { rowId: "lamp", itemId: 7, before: { current: 6, max: 6 }, after: { current: 4, max: 6 } } };
  hit.sheetUse = { entityId: 100, instanceId: 0, pools: [], use: { name: "Lamp", spell: false, costs: [] }, artificer: item };
  // Judged as if they may not read the sheet: no line comes with it.
  game.context.mayReadCast = () => true;
  game.context.artificerOf = () => ({ buildRevision: 1, attunementLimit: 3, items: [{ rowId: "lamp", name: "Lamp", itemId: 7, quantity: 1, copy: { charges: item.charge.after } }] as never });
  for (const viewer of [gm, player]) {
    const { review, outcomes } = game.compare("undo", hit, viewer);
    expect([review, outcomes.map(({ kind }) => kind)]).toEqual([true, ["hp"]]);
  }
});

test("A turn is one outcome, with the round, who acts and the count, and the reaction it gave back", () => {
  const game = fight();
  game.act(reactionMark(game.context.state, 1));
  const turn = game.nextTurn();
  const undo = game.compare("undo", turn);
  expect(read(undo).lines.filter(text => !text.startsWith("turn"))).toEqual(["spend · Orin · Reaction · false → true"]);
  expect(undo.review).toBe(true);
  expect(undo.outcomes.at(-1)).toEqual({ kind: "turn", instanceId: null, name: "", subject: "Orin", turn: "Rook",
    before: "Round 1 · Orin · Initiative 19", after: "Round 1 · Rook · Initiative 20" });
  expect(read(game.compare("undo", turn, player)).lines).toContain("turn · Round 1 · Orin → Round 1 · Rook");
  game.commit("undo", turn);
  expect(game.compare("redo", turn).outcomes.at(-1)).toMatchObject({ subject: "Rook", turn: "Orin", after: "Round 1 · Orin · Initiative 19" });
});

test("one of two spends of an earlier turn leaves that turn's reaction spent", () => {
  const game = fight();
  const first = game.act(reactionMark(game.context.state, 1));
  const second = game.act(reactionMark(game.context.state, 1));
  game.nextTurn();
  expect(read(game.compare("undo", first)).lines).toEqual(["spend · Orin · Reaction (earlier turn) · true → true"]);
  game.commit("undo", first);
  expect(read(game.compare("undo", second)).lines).toEqual(["spend · Orin · Reaction (earlier turn) · true → false"]);
});

test("a slot and a limit go by the turn they were used in, also while whoever used them has had no other", () => {
  const game = fight();
  const mark = (kind: string): DnD5eEncounterEvent => ({ type: "setSpend", values: { targetId: 0, kind, used: true, thisTurn: true } });
  const first = game.act(mark("Group")), second = game.act(mark("Group")), cast = game.act(mark(TURN_SLOT));
  expect(read(game.compare("undo", cast)).lines).toEqual(["spend · Rook · Spell slot of this turn · true → false"]);
  game.nextTurn();
  expect(read(game.compare("undo", cast)).lines).toEqual(["spend · Rook · Spell slot (earlier turn) · true → false"]);
  expect(read(game.compare("undo", first)).lines).toEqual(["spend · Rook · Group (earlier turn) · true → true"]);
  // Off their own turn, in the one that is played.
  const now = game.act(mark("Group"));
  expect(read(game.compare("undo", now)).lines).toEqual(["spend · Rook · Group · true → false"]);
  // Back to the turn it was used in, where it counts again.
  expect(read(game.compare("rewind", second)).lines.filter(text => text.startsWith("spend"))).toEqual([
    "spend · Rook · Group · true → true", "spend · Rook · Spell slot of this turn · true → false"]);
});

test("what comes back each turn is counted for its own turn", () => {
  const game = fight();
  const mark: DnD5eEncounterEvent = { type: "setSpend", values: { targetId: 1, kind: counterKind("Veil", true), used: true } };
  const first = game.act(mark);
  for (let turn = 0; turn < 4; turn++) game.nextTurn();
  const second = game.act(mark);
  expect(read(game.compare("undo", second)).lines).toEqual(["spend · Orin · Veil · 1 → 0"]);
  expect(read(game.compare("undo", first)).lines).toEqual(["spend · Orin · Veil (earlier turn) · 1 → 0"]);
});

test("an effect gained today says nothing about an earlier turn, and what was given on that turn does", () => {
  const game = fight();
  const mark = (kind: string): DnD5eEncounterEvent => ({ type: "setSpend", values: { targetId: 1, kind, used: true } });
  game.act(mark("action"));
  const surge = game.act(mark(EXTRA_ACTION));
  game.nextTurn();
  const haste = game.apply({ name: "Haste", extraAction: true }, 1, 1);
  expect(read(game.compare("undo", haste)).lines.filter(text => text.startsWith("spend"))).toEqual(["spend · Orin · Action · false → false"]);
  expect(read(game.compare("undo", surge)).lines).toEqual(["spend · Orin · Action (earlier turn) · false → true"]);
});

describe("the turn of someone with checks", () => {
  /** The turn's checks are answered in order, and what is not named is put off. */
  function answered(game: Fight, answers: ("success" | "failure" | "dismiss" | "later")[]) {
    const board = rosterState(game.context.state);
    const [end, start] = scheduledBoundaries(board, { type: "advance" });
    const due = pendingForTurn(board);
    const { state: ended, results } = finishBoundary(board.effects!, end, due.map(p => String(p.id)),
      due.flatMap((p, index) => answers[index] === "later" ? [] : [{ pendingId: p.id, revision: p.revision, outcome: answers[index] }]),
      answers.includes("later"))!;
    const values = effectReplay(board.effects!, triggerBoundary(ended, start, start.board))!;
    return game.act({ type: "nextTurn", values: {} },
      { type: "effectChange", values: { ...values, kind: "turn", results, explicitIds: [] } } as DnD5eEncounterEvent);
  }
  const checks = (outcomes: HistoryOutcome[]) => outcomes.filter(({ kind }) => /check|effect/i.test(kind))
    .map(row => [line(row), row.effect, row.save].filter(Boolean).join(" · "));

  test("asks for each again at its end, in one line with the effect that a pass ended, and a Redo answers them alike", () => {
    const game = fight();
    for (const name of ["Web", "Poison", "Fear", "Chill"]) game.apply({ name, saves: save }, 1, 0);
    const turn = answered(game, ["success", "later", "failure", "dismiss"]);
    expect(checks(game.compare("undo", turn).outcomes)).toEqual(["turnCheck · Rook · Web · passed → turnEnd · endedBefore",
      "turnCheck · Rook · Poison · deferred → turnEnd · stays", "turnCheck · Rook · Fear · failed → turnEnd · stays", "turnCheck · Rook · Chill · dismissed → turnEnd · stays"]);
    // Rook is this player's own, and nobody else's to be told of.
    expect(checks(game.compare("undo", turn, player).outcomes)).toEqual(checks(game.compare("undo", turn).outcomes));
    expect(checks(game.compare("undo", turn, { ...player, userId: 8 }).outcomes)).toEqual(["effect · Rook · Web · ended → active"]);
    game.commit("undo", turn);
    expect(checks(game.compare("redo", turn).outcomes)).toEqual(["turnCheck · Rook · Web · turnEnd → passed · endedAfter",
      "turnCheck · Rook · Poison · turnEnd → deferred · stays", "turnCheck · Rook · Fear · turnEnd → failed · stays", "turnCheck · Rook · Chill · turnEnd → dismissed · stays"]);
  });

  const ending = { duration: { kind: "nextTurn", anchor: "target", boundary: "end" } } as const;
  test("never says that a check ended an effect whose time was up", () => {
    const game = fight();
    game.nextTurn();
    for (const name of ["Web", "Poison", "Fear"]) game.apply({ name, saves: save, ...ending }, 1, 0);
    for (let index = 0; index < 3; index++) game.nextTurn();
    const turn = answered(game, ["failure", "later", "success"]);
    expect(game.context.state.effects!.applications).toEqual([]);
    expect(checks(game.compare("undo", turn).outcomes)).toEqual(["effect · Rook · Web · ended → active",
      "turnCheck · Rook · Poison · null → turnEnd · endedBefore", "turnCheck · Rook · Fear · passed → turnEnd · endedBefore", "turnCheck · Rook · Web · failed → turnEnd"]);
  });

  test("keeps the effect apart from the check of someone whom another's pass freed", () => {
    const game = fight();
    game.context.state.roster!.groups.push({ id: 9, name: "Pair", memberIds: [0, 1], turnMode: "group" } as never);
    game.apply({ name: "Web", saves: [{ ...save[0], onSuccess: "endApplication" }] }, 2, 0, 1);
    const turn = answered(game, ["success", "failure"]);
    expect(checks(game.compare("undo", turn).outcomes)).toEqual(["turnCheck · Rook · Web · passed → turnEnd · endedBefore", "effect · Orin · Web · ended → active",
      "turnCheck · Orin · Web · failed → turnEnd"]);
  });

  test("keeps every check of an effect with several, by its ability, and the effect apart from them", () => {
    const game = fight();
    game.apply({ name: "Web", saves: [save[0], { ...save[0], ability: "str" }] }, 1, 0);
    expect(checks(game.compare("undo", answered(game, ["success", "failure"])).outcomes)).toEqual(["effect · Rook · Web · ended → active",
      "turnCheck · Rook · Web · passed → turnEnd · wis", "turnCheck · Rook · Web · failed → turnEnd · str"]);
  });

  test("tells two effects of one name apart by where they came from, and players only that there are two", () => {
    const game = fight();
    game.apply({ name: "Web", saves: save }, 2, 0);
    game.apply({ name: "Web", saves: save }, 3, 0);
    game.apply({ name: "Poison", saves: save }, 3, 0);
    const turn = answered(game, ["success", "later", "later"]);
    const sources = (outcomes: HistoryOutcome[]) => outcomes.filter(({ kind }) => /check|effect/i.test(kind)).map(({ subject, source, before }) => [subject, source, before]);
    expect(sources(game.compare("undo", turn).outcomes)).toEqual([["Web", "Goblin 1", "passed"], ["Web", "Goblin 2", "deferred"], ["Poison", undefined, "deferred"]]);
    expect(sources(game.compare("undo", turn, player).outcomes)).toEqual([["Web", undefined, "passed"], ["Web", undefined, "deferred"], ["Poison", undefined, "deferred"]]);
  });

  test("names whose turn it is once several come back together", () => {
    const game = fight();
    game.apply({ name: "Web", saves: save }, 1, 0);
    const turn = answered(game, ["success"]);
    expect(game.compare("undo", turn).outcomes.find(({ kind }) => kind === "turnCheck")).not.toHaveProperty("turn");
    game.nextTurn();
    expect(game.compare("rewind", turn).outcomes.find(({ kind }) => kind === "turnCheck")).toMatchObject({ before: "passed", after: "turnEnd", effect: "endedBefore", turn: "Rook" });
  });

  test("says that a check which waits on both sides changes", () => {
    const game = fight();
    game.apply({ name: "Ward", concentration: true }, 0, 1);
    const asked = game.context.state.effects!;
    game.act(damage(0, 4), { type: "effectChange", values: effectReplay(asked, afterDamage(asked, 0, 4, false))! });
    const settle = (choice: { outcome: "defer" } | { outcome: "override"; ability: "wis"; dc: number }) => {
      const board = game.context.state.effects!, [{ id, revision }] = board.pending;
      const { state, results } = resolveSaves(board, [{ pendingId: id, revision, ...choice }])!;
      return game.act({ type: "effectChange", values: { ...effectReplay(board, state)!, kind: "resolution", results } });
    };
    settle({ outcome: "defer" });
    const changed = settle({ outcome: "override", ability: "wis", dc: 25 });
    game.nextTurn();
    expect(checks(game.compare("rewind", changed).outcomes)).toEqual(["turnCheck · Rook · Ward · deferred → deferred"]);
  });

  /** Rook holds Bless, was hit and has passed the check for it in an action of its own. */
  function settled() {
    const game = fight();
    game.apply({ name: "Bless", concentration: true }, 0, 1);
    const board = game.context.state.effects!;
    game.act(damage(0, 4), { type: "effectChange", values: effectReplay(board, afterDamage(board, 0, 4, false))! });
    const asked = game.context.state.effects!;
    const { state, results } = resolveSaves(asked, [{ pendingId: asked.pending[0].id, revision: asked.pending[0].revision, outcome: "success" }])!;
    const answer = game.act({ type: "effectChange", values: { ...effectReplay(asked, state)!, kind: "resolution", results } });
    return { game, answer };
  }
  test("keeps what an action of its own settled in that turn, unless it was undone, and tells whoever runs that combatant", () => {
    const { game } = settled();
    const turn = game.nextTurn();
    expect(checks(game.compare("undo", turn).outcomes)).toEqual(["settledCheck · Rook · Bless · passed → passed"]);
    expect(checks(game.compare("undo", turn, player).outcomes)).toEqual(["settledCheck · Rook · Bless · passed → passed"]);
    expect(game.compare("undo", turn, { ...player, userId: 8 }).outcomes.map(({ kind }) => kind)).toEqual(["turn"]);
    // The answers of another turn are not of this one.
    expect(checks(game.compare("undo", game.nextTurn()).outcomes)).toEqual([]);
    // A rewind from before that answer takes it along.
    expect(checks(game.compare("rewind", game.context.history[1]).outcomes).join()).not.toContain("settledCheck");
    // One that was taken back settles nothing: its check waits, and the turn puts it off.
    const other = settled();
    other.game.commit("undo", other.answer);
    expect(checks(other.game.compare("undo", other.game.nextTurn()).outcomes)).toEqual(["turnCheck · Rook · Bless · deferred → due"]);
  });

  test("says that a reminder which came up waits for its time again", () => {
    const game = fight();
    const plan = { text: "Gate falls", round: 1, repeat: false, count: 19, side: "start" as const };
    game.act({ type: "schedule", values: { type: "create", id: 1, plan } });
    const turn = game.act({ type: "nextTurn", values: {} }, { type: "remindersDue", values: { due: [
      { id: "1:1:2", reminderId: 1, text: plan.text, round: 1, count: 19, side: "start", repeat: false, settled: true }] } } as unknown as DnD5eEncounterEvent);
    expect(read(game.compare("undo", turn)).lines).toContain("reminder · Gate falls · done → scheduled");
    game.commit("undo", turn);
    expect(read(game.compare("redo", turn)).lines).toContain("reminder · Gate falls · scheduled → done");
  });
});

test("A check that a hit asked for is named with it", () => {
  const game = fight();
  game.apply({ name: "Bless", concentration: true }, 1, 0);
  const effects = game.context.state.effects!;
  const act = game.act(damage(1, 4), { type: "effectChange", values: effectReplay(effects, afterDamage(effects, 1, 4, false))! });
  expect(read(game.compare("undo", act))).toEqual({ review: true, lines: ["hp · Orin · 6 → 10", "check · Orin · Bless · true → false"] });
});

describe("damage that a turn asked for", () => {
  function burned() {
    const game = fight();
    game.apply({ name: "Ember", damageTiming: { anchor: "source", boundary: "end" } }, 0, 1, 2);
    const turn = game.nextTurn();
    const effects = game.context.state.effects!;
    const link = { applicationId: effects.applications[0].id, dueId: effects.dueDamage![0].id };
    const settle = (...ids: number[]) => settleDamage(effects, link, 1, linkedRecipients(effects, game.context.state, link, ids)!
      .map(recipient => ({ recipient, outcome: { kind: "hit", amount: 3, source: { kind: "unknown" } } })));
    return { ...game, turn, effects, link, settle };
  }

  test("is owed again after the hit that settled it, also by one recipient", () => {
    const game = burned();
    const hit = game.act(damage(1, 3), { type: "effectChange", values: { ...effectReplay(game.effects, game.settle(1))!, kind: "settlement" } });
    expect(read(game.compare("undo", hit))).toEqual({ review: true, lines: ["hp · Orin · 7 → 10", "damage · Orin · Ember · false → true"] });
    game.commit("undo", hit);
    expect(read(game.compare("redo", hit)).lines).toEqual(["hp · Orin · 10 → 7", "damage · Orin · Ember · true → false"]);
  });

  test("is owed again when no damage this time is taken back, by everyone it spared", () => {
    const game = burned();
    const skip = game.effect({ type: "noDamage", dueId: game.link.dueId, recipientIds: game.effects.applications[0].recipients.map(row => row.id) });
    expect(read(game.compare("undo", skip))).toEqual({ review: true,
      lines: ["damage · Orin · Ember · false → true", "damage · Goblin 1 · Ember · false → true"] });
  });

  const leaving: [string, DnD5eEncounterEvent][] = [["in reserve", { type: "rosterChange", values: { type: "park", memberIds: [1] } }],
    ["in the Grave", { type: "moveToGrave", values: { targetId: 1 } }]];
  test.each(leaving)("is owed again also to someone who is %s by now", (_where, leave) => {
    const skipped = burned();
    const skip = skipped.effect({ type: "noDamage", dueId: skipped.link.dueId, recipientIds: [skipped.effects.applications[0].recipients[0].id] });
    skipped.act(leave);
    expect(read(skipped.compare("undo", skip))).toEqual({ review: true, lines: ["damage · Orin · Ember · false → true"] });
  });

  test("is owed again after its hit too, when that recipient went to the reserves since", () => {
    const struck = burned();
    const hit = struck.act(damage(1, 3), { type: "effectChange", values: { ...effectReplay(struck.effects, struck.settle(1))!, kind: "settlement" } });
    struck.act({ type: "rosterChange", values: { type: "park", memberIds: [1] } });
    expect(read(struck.compare("undo", hit))).toEqual({ review: true, lines: ["hp · Orin · 7 → 10", "damage · Orin · Ember · false → true"] });
  });

  test("goes with the turn, and a player is told of the turn alone", () => {
    const { compare, turn } = burned();
    expect(read(compare("undo", turn)).lines).toEqual(expect.arrayContaining(["damage · Orin · Ember · true → false", "damage · Goblin 1 · Ember · true → false"]));
    expect(read(compare("undo", turn, player))).toEqual({ review: true, lines: ["turn · Round 1 · Orin → Round 1 · Rook"] });
  });
});

describe("what players will see", () => {
  const hide = (hidden: boolean): DnD5eEncounterEvent => ({ type: "setHidden", values: { targetId: 2, hidden } });
  const masked = { type: "identity", instanceId: 2, displayName: "Old man", displayNameSource: "explicit", publicIdentity: { disguised: true } } as const;
  const identity = (change: Partial<Omit<typeof masked, "displayName" | "publicIdentity">> & { displayName?: string | null; publicIdentity?: { disguised: boolean } | null }) =>
    ({ type: "rosterChange", values: { ...masked, ...change } }) as DnD5eEncounterEvent;
  const disguised = { displayName: "Old man", displayNameSource: "explicit" as const, publicIdentity: { disguised: true } };

  test.each<[string, Partial<DnD5eEntityState>, DnD5eEncounterEvent, [boolean, string], [boolean, string]]>([
    ["hidden", {}, hide(true), [true, "reveal · Goblin 1 · null → Goblin"], [false, "identity · Goblin 1 · Goblin → null"]],
    ["shown", { hidden: true }, hide(false), [false, "identity · Goblin 1 · Goblin → null"], [true, "reveal · Goblin 1 · null → Goblin"]],
    ["disguised", {}, identity({}), [true, "reveal · Goblin 1 · Goblin · Old man → Goblin"], [true, "reveal · Old man · Goblin → Old man"]],
    ["disguised under the name it had", { ...disguised, publicIdentity: { disguised: false } }, identity({}),
      [true, "reveal · Old man · Goblin · Old man → Old man"], [false, "identity · Old man · Old man → Old man"]],
    ["given its first public name", {}, identity({ displayName: "Strahd", publicIdentity: null }),
      [true, "reveal · Goblin 1 · Goblin · Strahd → Goblin"], [true, "reveal · Strahd · Goblin → Strahd"]],
    ["given its own numbered name for players", { publicIdentity: { disguised: false } }, identity({ displayName: "Goblin 1", publicIdentity: { disguised: false } }),
      [true, "reveal · Goblin 1 · Goblin 1 → Goblin"], [true, "reveal · Goblin 1 · Goblin → Goblin 1"]],
    ["cleared of its public name", { displayName: "Strahd", displayNameSource: "explicit" }, identity({ displayName: null, publicIdentity: null }),
      [true, "reveal · Strahd · Goblin → Strahd"], [true, "reveal · Goblin · Goblin · Strahd → Goblin"]],
    ["revealed", disguised, identity({ publicIdentity: { disguised: false } }),
      [false, "identity · Old man · Old man → Old man"], [true, "reveal · Old man · Goblin · Old man → Old man"]],
    ["given another public name", disguised, identity({ displayName: "Beggar" }),
      [true, "reveal · Old man · Beggar → Old man"], [true, "reveal · Beggar · Old man → Beggar"]],
  ])("by taking back that it was %s", (_, start, event, undo, redo) => {
    const game = fight({ 2: start, 3: { inReserve: true } });
    const action = game.act(event);
    expect(read(game.compare("undo", action))).toEqual({ review: undo[0], lines: [undo[1]] });
    game.commit("undo", action);
    expect(read(game.compare("redo", action))).toEqual({ review: redo[0], lines: [redo[1]] });
  });

  test.each<[string, Partial<DnD5eEntityState>]>([["hidden", { hidden: true }], ["in reserve", { inReserve: true }]])(
    "is nothing for a creature that is %s, but the GM reads which name and disguise come back", (_where, away) => {
      const game = fight({ 2: { ...disguised, ...away } });
      const named = game.act(identity({ displayName: "Beggar" }));
      expect(read(game.compare("undo", named))).toEqual({ review: false, lines: ["publicName · Old man · Beggar (disguised) → Old man (disguised)"] });
      const shown = game.act(identity({ displayName: "Beggar", publicIdentity: { disguised: false } }));
      expect(read(game.compare("undo", shown))).toEqual({ review: false, lines: ["publicName · Beggar · Beggar → Beggar (disguised)"] });
      expect(read(game.compare("rewind", named))).toEqual({ review: true, lines: ["publicName · Old man · Beggar → Old man (disguised)"] });
      game.commit("undo", shown);
      expect(read(game.compare("redo", shown))).toEqual({ review: false, lines: ["publicName · Beggar · Beggar (disguised) → Beggar"] });
    });

  test("ends for a creature that goes out of sight, and the name it gets there is told too", () => {
    const game = fight({ 2: { hidden: true } });
    const named = game.act(identity({ displayName: "Strahd" }));
    game.act(hide(false));
    expect(read(game.compare("rewind", named))).toEqual({ review: true,
      lines: ["identity · Goblin 1 · Strahd → null", "publicName · Goblin 1 · Strahd (disguised) → Goblin 1"] });
  });
});

test("What has no line of its own is reviewed as something that cannot be named, never as nothing", () => {
  const game = fight({ 2: { hidden: true, displayName: "Old man", displayNameSource: "explicit", publicIdentity: { disguised: true } } });
  const action = game.act({ type: "rosterChange", values: { type: "identity", instanceId: 2, displayName: "Old man", displayNameSource: "explicit",
    publicIdentity: { disguised: true, icon: "raven" } } } as DnD5eEncounterEvent);
  expect(read(game.compare("undo", action))).toEqual({ review: true, lines: ["other · null → null"] });
  // A hit without timing that was prevented leaves a record and nothing to put back.
  const plain = fight();
  plain.apply({ name: "Ember" }, 0, 1);
  const effects = plain.context.state.effects!, link = { applicationId: effects.applications[0].id, dueId: null };
  const none = settleDamage(effects, link, 1, [{ recipient: effects.applications[0].recipients[0], outcome: { kind: "prevented" } }]);
  const prevented = plain.act({ type: "effectChange", values: { ...effectReplay(effects, none)!, kind: "settlement" } } as DnD5eEncounterEvent);
  expect(plain.compare("undo", prevented).outcomes).toEqual([]);
});

test("A record that is too old to tell is reviewed, and so is a board without effect records", () => {
  const game = fight();
  const hit = game.act(damage(1, 2));
  expect(game.compare("undo", hit).review).toBe(false);
  delete hit.occurrence;
  expect(game.compare("undo", hit).review).toBe(true);

  const old = fight();
  const action = old.act(damage(1, 2));
  const { restored, targets } = previewReversal(old.context, "undo", action.operationId) as Extract<ReturnType<typeof previewReversal>, { ok: true }>;
  const before = { ...old.context.state, effects: undefined };
  expect(compareReversal({ before, after: restored, targets, history: old.context.history, viewer: gm, profiles: old.context.profilesByTemplateId, nameOf: () => "" }).review).toBe(true);
});

test("A field this version does not know is reviewed and says that something else changes", () => {
  const game = fight();
  const action = game.act(damage(1, 2));
  action.changes.push({ scope: "entity", instanceId: 1, before: {}, after: { pcCarryRevision: 4 } });
  game.context.state.entityStates[1].pcCarryRevision = 4;
  expect(read(game.compare("undo", action))).toEqual({ review: true, lines: ["hp · Orin · 8 → 10", "other · Orin · null → null"] });
});

test("A rewind is reviewed as one, with the net result of every action it covers", () => {
  const game = fight();
  const first = game.act(damage(1, 6));
  game.act(heal(1, 4));
  game.act(damage(2, 3));
  expect(read(game.compare("rewind", first))).toEqual({ review: true, lines: ["hp · Orin · 8 → 10", "hp · Goblin 1 · 7 → 10"] });
  const second = game.act(damage(1, 1));
  game.act(damage(1, 1));
  expect(read(game.compare("rewind", second))).toEqual({ review: true, lines: ["hp · Orin · 6 → 8"] });
});

describe("a player", () => {
  test("sees stability on a correction only for an undisguised recipient with exact HP", () => {
    for (const disguised of [false, true]) {
      const game = fight({ 2: { currentHp: 0, deathSaveSuccesses: 1, deathSaveFailures: 2, publicIdentity: { disguised } } });
      const { state } = game.context;
      game.profilesByTemplateId.set(102, combatProfile(102, { role: "npc", settings: { combat: { deathSaves: true } } }));
      state.settings = { ...state.settings, visibility: { monsterHp: "exact" } };
      const action = game.act({ type: "stabilize", values: { targetId: 2 } });
      expect(read(game.compare("undo", action, player))).toEqual({
        review: true, lines: disguised ? [] : ["deathSaves · Goblin 1 · 0/0 → 1/2", "life · Goblin 1 · stable → down"],
      });
      state.settings = { ...state.settings, visibility: { monsterHp: "status" } };
      expect(game.compare("undo", action, player).outcomes).toEqual([]);
    }
  });

  test("reads numbers only where the board shows them, and nothing of anyone out of sight", () => {
    const game = fight({ 3: { hidden: true } });
    const hit = game.act(damage(0, 2), damage(2, 10), damage(3, 4), reactionMark(game.context.state, 3));
    expect(read(game.compare("undo", hit, player)).lines).toEqual(["hp · Rook · 8 → 10", "life · Goblin 1 · down → up"]);
    const { settings } = game.context.state;
    game.context.state.settings = { ...settings, visibility: { ...settings.visibility, monsterHp: "hidden" } };
    expect(read(game.compare("undo", hit, player)).lines).toEqual(["hp · Rook · 8 → 10"]);
  });

  test("reads a number only if it was exact when the hit was made and is exact now", () => {
    const showing = (game: Fight, monsterHp: "exact" | "status") => {
      const { settings } = game.context.state;
      game.context.state.settings = { ...settings, visibility: { ...settings.visibility, monsterHp } };
    };
    for (const [then, now] of [["status", "exact"], ["exact", "status"]] as const) {
      const game = fight();
      showing(game, then);
      const hit = game.act(damage(2, 3));
      showing(game, now);
      expect(game.compare("undo", hit, player)).toEqual({ review: true, outcomes: [] });
    }
    const game = fight();
    showing(game, "exact");
    expect(read(game.compare("undo", game.act(damage(2, 3)), player))).toEqual({ review: false, lines: ["hp · Goblin 1 · 7 → 10"] });
  });

  test("puts one simple result back at once, but looks first where something in sight changes without a word", () => {
    const own = fight();
    expect(read(own.compare("undo", own.act(damage(0, 3)), player))).toEqual({ review: false, lines: ["hp · Rook · 7 → 10"] });
    // Their only line is a simple one, and the goblin's HP changes with it.
    const mixed = fight();
    const hit = mixed.act(damage(2, 3), reactionMark(mixed.context.state, 2));
    expect(read(mixed.compare("undo", hit, player))).toEqual({ review: true, lines: ["spend · Goblin 1 · Reaction · true → false"] });
    // Nothing they are not told of can make them look.
    const unseen = fight({ 3: { hidden: true } });
    const both = unseen.act(damage(0, 3), damage(3, 3));
    both.participants = both.participants.filter(({ instanceId }) => instanceId === 0);
    both.appliedEvents = both.appliedEvents.slice(0, 1);
    both.changes = both.changes.filter(change => change.scope !== "entity" || change.instanceId === 0);
    expect(read(unseen.compare("undo", both, player))).toEqual({ review: false, lines: ["hp · Rook · 7 → 10"] });
  });

  test("looks first where they are shown no change at all, which the GM need not", () => {
    const game = fight();
    const hit = game.hit(6, [0, "zero"]);
    expect(game.compare("undo", hit)).toEqual({ review: false, outcomes: [] });
    expect(game.compare("undo", hit, player)).toEqual({ review: true, outcomes: [] });
  });

  test("is told of a field that this version does not know only by having to look", () => {
    const game = fight();
    const action = game.act(damage(0, 3));
    const rook = game.context.state.entityStates[0];
    const result = previewReversal(game.context, "undo", action.operationId);
    if (!result.ok) throw new Error(result.reason);
    const after = { ...result.restored, entityStates: result.restored.entityStates.map(row => row.instanceId === rook.instanceId ? { ...row, luck: 1 } : row) };
    expect(read(compareReversal({ before: game.context.state, after, targets: result.targets, history: game.context.history, viewer: player,
      profiles: game.context.profilesByTemplateId, nameOf: () => "Rook" }))).toEqual({ review: true, lines: ["hp · Rook · 7 → 10"] });
  });

  test("is told nothing of labels, sides, reminders, disguises or settings", () => {
    const game = fight();
    const events: DnD5eEncounterEvent[] = [
      { type: "rosterChange", values: { type: "edit", instanceId: 2, privateLabel: "Boss" } },
      { type: "rosterChange", values: { type: "edit", instanceId: 2, affiliation: "party" } },
      { type: "schedule", values: { type: "create", id: 1, plan: { text: "Gate falls", round: 3, repeat: false, count: null, side: "start" } } },
      { type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "exact" } } } },
      { type: "setHidden", values: { targetId: 3, hidden: true } },
      { type: "rosterChange", values: { type: "identity", instanceId: 2, displayName: "Old man", displayNameSource: "explicit", publicIdentity: { disguised: true } } },
    ];
    for (const event of events) {
      const action = game.act(event);
      expect(game.compare("undo", action).outcomes).not.toEqual([]);
      expect(game.compare("undo", action, player).outcomes).toEqual([]);
    }
  });

  test("reads an effect without the creature it came from while that is not theirs to know", () => {
    const game = fight({ 2: { hidden: true } });
    const cast = game.apply({ name: "Lich — Frost" }, 2, 0);
    expect(read(game.compare("undo", cast)).lines).toEqual(["effect · Rook · Lich — Frost · true → false"]);
    expect(read(game.compare("undo", cast, player)).lines).toEqual(["effect · Rook · Frost · true → false"]);
  });
});
