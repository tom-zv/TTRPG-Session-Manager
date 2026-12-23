import { describe, expect, test } from "vitest";
import type { DamageTiming, EffectSave } from "shared/DTO/effects/types.js";
import { DnD5eEventProcessor } from "../events/EventProcessor.js";
import { bury, state, withExtraTurn } from "../testSupport.js";
import { changeEffects, reconcileEffects } from "./applications.js";
import type { EffectsState } from "./effectsState.js";
import { linkedDamage, linkedRecipients, settleDamage } from "./linkedDamage.js";
import { placementEffects } from "./graveMove.js";
import { normalizeEffects } from "./legacyConditions.js";
import { applyRosterChange, normalizeRoster } from "./roster.js";
import type { RosterState } from "./rosterTypes.js";
import { scheduledBoundaries } from "./timing.js";
import { finishBoundary, pendingForTurn, triggerBoundary } from "./triggers.js";

const table = normalizeRoster(state(4));
const empty = normalizeEffects(table);
const timing = (anchor: DamageTiming["anchor"], boundary: DamageTiming["boundary"]): DamageTiming => ({ anchor, boundary });
const brand = (damageTiming?: DamageTiming, source: number | "manual" | "environment" = 0, targets = [2, 3]) => ({
  type: "apply" as const, source, preset: { name: "Ember brand", ...(damageTiming && { damageTiming }) },
  targets: targets.map(instanceId => ({ instanceId })),
});
const cast = (damageTiming?: DamageTiming, source?: number, targets?: number[], board = table, from = empty) =>
  changeEffects(from, board, brand(damageTiming, source, targets))!;

/** Plays turns as the server does: every check listed and put off. */
function pass(board: RosterState, effects: EffectsState, times = 1) {
  for (let turn = 0; turn < times; turn++) {
    const [end, start] = scheduledBoundaries(board, { type: "advance" });
    const due = pendingForTurn({ ...board, effects });
    effects = triggerBoundary(finishBoundary(effects, end, due.map(p => String(p.id)), [], due.length > 0)!.state, start, start.board);
    board = start.board;
  }
  return { board, effects };
}
const missed = (effects: EffectsState) => effects.dueDamage?.map(({ instanceId, turn, boundary, recipients }) =>
  [turn.round, instanceId, boundary, recipients.map(id => effects.applications[0].recipients.find(r => r.id === id)!.instanceId)]);

describe("The turns that ask for damage", () => {
  test("a source's turn asks once for everyone, each target's turn asks for that target alone", () => {
    expect(missed(pass(table, cast(timing("source", "start")), 4).effects)).toEqual([[2, 0, "start", [2, 3]]]);
    expect(missed(pass(table, cast(timing("source", "end")), 1).effects)).toEqual([[1, 0, "end", [2, 3]]]);
    expect(missed(pass(table, cast(timing("target", "start")), 3).effects)).toEqual([[1, 2, "start", [2]], [1, 3, "start", [3]]]);
    expect(missed(pass(table, cast(timing("target", "end")), 4).effects)).toEqual([[1, 2, "end", [2]], [1, 3, "end", [3]]]);
    // Without timing nothing is stored at all.
    expect(pass(table, cast(), 8).effects).not.toHaveProperty("dueDamage");
  });

  test("two turns of the source in one round are two hits, and so are two equal effects in one turn", () => {
    const board = withExtraTurn(table, 0, 5);
    const twice = pass(board, cast(timing("source", "end"), 0, [2, 3], board), 5).effects.dueDamage!;
    expect(twice.map(due => [due.turn.round, due.turn.slotId])).toEqual([[1, "actor:0"], [1, "extra:0"]]);
    expect(new Set(twice.map(due => due.turn.occurrence)).size).toBe(2);
    const both = cast(timing("source", "end"), 0, [2, 3], table, cast(timing("source", "end")));
    const rows = pass(table, both).effects.dueDamage!;
    expect(rows.map(due => due.applicationId)).toEqual(both.applications.map(app => app.id));
    expect(new Set(rows.map(due => due.id)).size).toBe(2);
  });

  test("members of a shared turn are asked for one by one", () => {
    const group = applyRosterChange(table, { type: "group", memberIds: [2, 3], name: "Guards", rollerId: 2 })!;
    expect(missed(pass(group, cast(timing("target", "start"), 0, [2, 3], group), 2).effects))
      .toEqual([[1, 2, "start", [2]], [1, 3, "start", [3]]]);
  });

  test("a dead source's former turn still asks, without an occurrence, and never the creature acting", () => {
    const { board, effects: brandOn } = pass(table, cast(timing("source", "start")));
    const dead = structuredClone(board);
    DnD5eEventProcessor.applyEvent(dead, bury(0));
    const buried = placementEffects(brandOn, board, dead);
    const { effects } = pass(dead, buried, 6);
    expect(missed(effects)).toEqual([[2, 0, "start", [2, 3]], [3, 0, "start", [2, 3]]]);
    expect(effects.dueDamage).toMatchObject([{ former: true, turn: { occurrence: null } }, { former: true, turn: { occurrence: null } }]);
  });

  test("a parked or buried target is not asked for, and an effect that ends takes its missed turns with it", () => {
    const parked = applyRosterChange(table, { type: "park", memberIds: [2] })!;
    const held = reconcileEffects(cast(timing("source", "end")), table, parked);
    const asked = pass(parked, held).effects;
    expect(missed(asked)).toEqual([[1, 0, "end", [3]]]);
    const [app] = asked.applications;
    const one = changeEffects(asked, table, { type: "remove", applicationId: app.id, revision: app.revision, recipientId: app.recipients[1].id })!;
    expect(one.dueDamage).toEqual(asked.dueDamage);
    const ended = changeEffects(asked, table, { type: "remove", applicationId: app.id, revision: app.revision })!;
    expect(ended.dueDamage ?? []).toEqual([]);
  });

  test("switching off save reminders leaves damage due", () => {
    const quiet = { ...table, settings: { ...table.settings, automation: { ...table.settings.automation, recurringSaves: false } } };
    expect(missed(pass(quiet, cast(timing("source", "end"))).effects)).toHaveLength(1);
  });

  test("damage due with a check at the same turn end does not move the check the user was shown", () => {
    const save: EffectSave = { anchor: "target", boundary: "end", ability: "wis", dc: { kind: "fixed", value: 14 },
      onSuccess: "endRecipient", onFailure: "continue" };
    const effects = changeEffects(empty, table, { ...brand(timing("target", "end"), 1, [0, 2]),
      preset: { name: "Ember brand", saves: [save], damageTiming: timing("target", "end") } })!;
    const [shown] = pendingForTurn({ ...table, effects });
    const after = pass(table, effects).effects;
    expect(after.pending.map(prompt => prompt.id)).toEqual([shown.id]);
    expect(after.dueDamage!.map(due => due.id)).not.toContain(shown.id);
  });
});

describe("Choosing the timing", () => {
  test("a change holds from the next turn on, other edits keep it, and only the GM's choice switches it off", () => {
    const { board, effects } = pass(table, cast(timing("source", "end")));
    const [app] = effects.applications;
    const edit = (overrides: object) => changeEffects(effects, board, { type: "edit", applicationId: app.id, revision: app.revision, overrides })!;
    const moved = edit({ damageTiming: timing("target", "start") });
    expect(moved.dueDamage).toEqual(effects.dueDamage);
    expect(missed(pass(board, moved).effects)).toEqual([[1, 0, "end", [2, 3]], [1, 2, "start", [2]]]);
    expect(edit({ concentration: false }).applications[0].snapshot.damageTiming).toEqual(timing("source", "end"));
    const off = edit({ damageTiming: null });
    expect(off.applications[0].snapshot).not.toHaveProperty("damageTiming");
    expect(off.dueDamage).toEqual(effects.dueDamage);
    // An effect that never had one gets none from an edit.
    const plain = cast();
    expect(changeEffects(plain, table, { type: "edit", applicationId: 1, revision: 1, overrides: { concentration: false } })!
      .applications[0].snapshot).not.toHaveProperty("damageTiming");
  });
});

describe("An effect that loses its combatant source", () => {
  const { board, effects } = pass(table, cast(timing("source", "end")));
  const [app] = effects.applications;
  const edit = (values: object, from = effects) =>
    changeEffects(from, board, { type: "edit", applicationId: app.id, revision: from.applications[0].revision, ...values });

  test.each(["manual", "environment"] as const)("to %s loses the timing on that source's turn, and keeps the turns that asked", source => {
    const next = edit({ source })!;
    expect(next.applications[0]).toMatchObject({ source });
    expect(next.applications[0].snapshot).not.toHaveProperty("damageTiming");
    expect(next.dueDamage).toEqual(effects.dueDamage);
    expect(changeEffects(empty, table, brand(timing("source", "end"), source))!.applications[0].snapshot).not.toHaveProperty("damageTiming");
  });

  test("keeps a timing on each target's own turn, or one the edit names, and may not name the source's", () => {
    const own = timing("target", "start");
    expect(changeEffects(empty, table, brand(own, "environment"))!.applications[0].snapshot.damageTiming).toEqual(own);
    expect(edit({ source: "manual", overrides: { damageTiming: own } })!.applications[0].snapshot.damageTiming).toEqual(own);
    expect(edit({ source: "manual" }, edit({ overrides: { damageTiming: own } })!)!.applications[0].snapshot.damageTiming).toEqual(own);
    expect(edit({ source: "manual", overrides: { damageTiming: timing("source", "start") } })).toBeNull();
    expect(changeEffects(empty, table, { ...brand(undefined, "manual"), overrides: { damageTiming: timing("source", "end") } })).toBeNull();
  });

  test("keeps its timing with another combatant, and through any other edit", () => {
    for (const next of [edit({ source: 1 }), edit({ overrides: { reference: "page 9" } })]) {
      expect(next!.applications[0].snapshot.damageTiming).toEqual(timing("source", "end"));
    }
  });
});

describe("Answering a turn", () => {
  const { board, effects } = pass(table, cast(timing("source", "end")));
  const [app] = effects.applications;
  const [due] = effects.dueDamage!;
  const link = { applicationId: app.id, dueId: due.id };
  const skip = (from: EffectsState, recipientIds: number[], on: RosterState = board) =>
    changeEffects(from, on, { type: "noDamage", dueId: due.id, recipientIds });
  const open = (from: EffectsState, on: RosterState = board) => linkedDamage(from, on, link)?.open.map(row => row.instanceId);

  test("settles only those answered, once each, and leaves the effect as it was", () => {
    const first = skip(effects, [due.recipients[0]])!;
    expect(open(effects)).toEqual([2, 3]);
    expect(open(first)).toEqual([3]);
    expect(first.applications).toEqual(effects.applications);
    expect(first.dueDamage).toEqual(effects.dueDamage);
    expect(first.settlements).toMatchObject([{ dueId: due.id, recipientId: due.recipients[0], instanceId: 2, outcome: { kind: "none" } }]);
    // One of the two is answered already, so nothing is written for either.
    expect(skip(first, due.recipients)).toBeNull();
    expect(linkedRecipients(first, board, link, [2, 3])).toBeNull();
    expect(open(skip(first, [due.recipients[1]])!)).toEqual([]);
  });

  test.each(["setup", "ended"] as const)("is refused while the fight is in %s", phase => {
    expect(changeEffects(effects, { ...board, phase }, { type: "noDamage", dueId: due.id, recipientIds: due.recipients })).toBeNull();
  });

  test("answers of one hit share it, and never reuse a number", () => {
    const rows = linkedRecipients(effects, board, link, [3, 2])!;
    const hit = settleDamage(effects, link, 1, rows.map(recipient => ({ recipient, outcome: { kind: "prevented" } })));
    const [a, b] = hit.settlements!;
    expect([a.instanceId, b.instanceId]).toEqual([3, 2]);
    expect(a.hitId).toBe(b.hitId);
    expect(a.id).not.toBe(b.id);
    expect(hit.nextId).toBeGreaterThan(b.id);
  });

  test("is refused for another effect's turn, one that is gone, nobody, and those who left or are out of play", () => {
    expect(skip(effects, [])).toBeNull();
    expect(changeEffects(effects, board, { type: "noDamage", dueId: 999, recipientIds: due.recipients })).toBeNull();
    expect(linkedDamage(effects, board, { ...link, applicationId: 999 })).toBeNull();
    const two = cast(timing("source", "end"), 0, [2, 3], board, effects);
    expect(linkedDamage(two, board, { applicationId: two.applications[1].id, dueId: due.id })).toBeNull();
    const dead = structuredClone(board);
    DnD5eEventProcessor.applyEvent(dead, bury(2));
    expect(open(effects, dead)).toEqual([3]);
    expect(skip(effects, due.recipients, dead)).toBeNull();
    const without = changeEffects(effects, board, { type: "remove", applicationId: app.id, revision: app.revision, recipientId: due.recipients[0] })!;
    expect(open(without)).toEqual([3]);
    const ended = changeEffects(effects, board, { type: "remove", applicationId: app.id, revision: app.revision })!;
    expect(linkedDamage(ended, board, link)).toBeNull();
  });

  test("an effect with timing is hit for a turn only, one without at any time and again", () => {
    expect(linkedDamage(effects, board, { applicationId: app.id, dueId: null })).toBeNull();
    const plain = cast();
    const free = { applicationId: plain.applications[0].id, dueId: null };
    const rows = linkedRecipients(plain, table, free, [2, 3])!;
    const hit = settleDamage(plain, free, 1, rows.map(recipient => ({ recipient, outcome: { kind: "prevented" } })));
    expect(linkedDamage(hit, table, free)!.open).toHaveLength(2);
    expect(hit.settlements).toMatchObject([{ dueId: null }, { dueId: null }]);
  });

  test("someone who joined the effect after the turn owes nothing for it", () => {
    const joined = structuredClone(effects);
    joined.applications[0].recipients.push({ ...app.recipients[0], id: 900, instanceId: 1 });
    expect(open(joined)).toEqual([2, 3]);
    expect(linkedRecipients(joined, board, link, [1])).toBeNull();
  });
});
