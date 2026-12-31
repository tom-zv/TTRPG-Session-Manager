import { expect, test } from "vitest";
import type { EffectOverrides, EffectPreset, EffectSave } from "shared/DTO/effects/types.js";
import { state } from "../testSupport.js";
import {
  changeEffects, endsWhole, keptOff, expireEffects, heldConcentration, projectEffects, reconcileEffects, sameConcentration,
} from "./applications.js";
import { normalizeEffects } from "./legacyConditions.js";
import type { ActiveUse } from "./effectsState.js";
import { applyRosterChange, normalizeRoster } from "./roster.js";
import { scheduledBoundaries } from "./timing.js";

const board = normalizeRoster(state(4));
const empty = normalizeEffects(board);
const save: EffectSave = {
  anchor: "target", boundary: "end", ability: "wis", dc: { kind: "sourceDC" },
  onSuccess: "endRecipient", onFailure: "continue",
};
const hold: EffectPreset = {
  name: "Hold", concentration: true, conditions: [{ name: "paralyzed" }], saves: [save],
  duration: { kind: "minutes", count: 1, anchor: "source", boundary: "start" },
};
const cast = {
  type: "apply" as const, source: 0, preset: hold, targets: [1, 2, 3].map(instanceId => ({ instanceId })),
};
const target = { instanceId: 1 };

test("only effective source saves require a combatant, including inherited and overridden rules", () => {
  const saves: EffectSave[] = [{ ...save, anchor: "source", dc: { kind: "fixed", value: 13 } }];
  const preset = { name: "Warning", saves };
  const manual = { ...cast, preset, source: "environment" as const };
  expect(changeEffects(empty, board, manual)).toBeNull();
  const replaced = changeEffects(empty, board, {
    ...manual, targets: [{ ...target, overrides: { saves: [] } }],
  })!;
  const [app] = replaced.applications;
  expect(projectEffects(replaced, 1).effects[0].snapshot.saves).toEqual([]);
  expect(changeEffects(replaced, board, { type: "recipient", applicationId: app.id,
    revision: 1, recipientId: app.recipients[0].id, overrides: { saves } })).toBeNull();

  const applied = changeEffects(empty, board, {
    ...cast, preset: { name: "Warning" }, targets: [{ ...target, overrides: { saves } }],
  })!;
  const edit = { type: "edit" as const, applicationId: applied.applications[0].id, revision: 1 };
  expect(changeEffects(applied, board, { ...edit, source: "manual", overrides: { saves: [] } })).toBeNull();
  const reassigned = changeEffects(applied, board, { ...edit, source: 2 })!;
  expect(reassigned.applications[0].source).toBe(2);
  expect(projectEffects(reassigned, 1).effects[0].snapshot.saves).toMatchObject([{ anchor: "source", dc: 13 }]);
});

test("suppressing paralysis leaves the independent cause and preserves the other two recipients", () => {
  const held = changeEffects(empty, board, cast)!;
  const app = held.applications[0];
  const stacked = changeEffects(held, board, {
    type: "apply", source: "manual", targets: [target],
    preset: { name: "Dazed", conditions: [{ name: "incapacitated" }] },
  })!;
  expect(projectEffects(stacked, 1).badges.get("incapacitated")).toHaveLength(2);
  const scope = { applicationId: app.id, revision: app.revision, recipientId: app.recipients[0].id };
  const suppressed = changeEffects(stacked, board, { type: "suppress", ...scope, condition: "paralyzed" })!;
  const first = projectEffects(suppressed, 1);
  expect(first.badges.has("paralyzed")).toBe(false);
  expect(first.badges.get("incapacitated")).toHaveLength(1);
  expect(first.effects[0].snapshot.implications).toContainEqual({ parent: "paralyzed", child: "incapacitated" });
  expect(changeEffects(suppressed, board, { type: "remove", ...scope })).toBeNull();
  const removed = changeEffects(suppressed, board, { type: "remove", ...scope, revision: 2 })!;
  expect(projectEffects(removed, 1).effects).toHaveLength(1);
  for (const id of [2, 3]) expect(projectEffects(removed, id).badges.has("paralyzed")).toBe(true);
  const ended = changeEffects(removed, board, { type: "remove", applicationId: app.id, revision: 3 })!;
  expect(projectEffects(ended, 0).isConcentrating).toBe(false);
  expect(projectEffects(ended, 1).badges.has("incapacitated")).toBe(true);
  expect(projectEffects(ended, 2).badges.size).toBe(0);
  expect(projectEffects(held, 1).badges.has("paralyzed")).toBe(true);
});

test("variant and recipient overrides survive later edits, including a suppressed dependency and a frozen DC", () => {
  const preset: EffectPreset = { ...hold, variants: [{ key: "web", name: "Web", rules: {
    reference: "Web", conditions: [{ name: "blinded", dependsOn: "stunned" }, { name: "stunned" }],
  } }] };
  const applied = changeEffects(empty, board, {
    ...cast, preset, origin: { kind: "library", id: 9, revision: 2 }, variantKey: "web",
    targets: [{ instanceId: 1, overrides: { reference: null, suppress: ["stunned"], saves: [save] } }, { instanceId: 2 }],
  }, { sourceDC: 15 })!;
  preset.name = "Revised";
  const edit = { type: "edit" as const, applicationId: applied.applications[0].id, revision: 1 };
  const revised = changeEffects(applied, board, { ...edit, overrides: { saves: [save] }, refresh: true }, { sourceDC: 18 })!;
  const first = projectEffects(revised, 1);
  expect(first.badges.size).toBe(0);
  expect(first.effects[0].snapshot).toMatchObject({ name: "Hold", saves: [{ dc: 15 }] });
  expect(first.effects[0].snapshot.reference).toBeUndefined();
  expect(projectEffects(revised, 2).effects[0].snapshot).toMatchObject({ reference: "Web", saves: [{ dc: 18 }] });
  expect(projectEffects(revised, 2).badges.has("blinded")).toBe(true);
  const recipient = { type: "recipient" as const, applicationId: edit.applicationId, revision: 2,
    recipientId: first.effects[0].recipientId };
  expect(changeEffects(revised, board, { ...recipient, overrides: { suppress: [], conditions: [
    { name: "incapacitated" }, { name: "stunned", dependsOn: "incapacitated" },
  ] } })).toBeNull();
  const restored = changeEffects(revised, board, { ...recipient, overrides: { suppress: [] } })!;
  expect(projectEffects(restored, 1).badges.has("incapacitated")).toBe(true);
});

test("losing consciousness ends concentration and its checks once, and waking up leaves the caster prone", () => {
  const held = changeEffects(empty, board, cast)!;
  const app = held.applications[0];
  held.pending.push({
    id: held.nextId++, occurrenceId: 42, revision: 1, applicationId: app.id, recipientId: null,
    instanceId: 0, reason: "concentration", save: { ...save, ability: "con", dc: 10 }, status: "deferred",
  });
  const knockedOut = changeEffects(held, board, { type: "apply", source: "environment", targets: [{ instanceId: 0 }],
    preset: { name: "Sleep", conditions: [{ name: "unconscious" }] } })!;
  expect(knockedOut.pending).toEqual([]);
  expect(projectEffects(knockedOut, 0).isConcentrating).toBe(false);
  expect(projectEffects(knockedOut, 3).badges.size).toBe(0);
  const awake = changeEffects(knockedOut, board, { type: "remove",
    applicationId: knockedOut.applications[0].id, revision: 1 })!;
  expect([...projectEffects(awake, 0).badges.keys()]).toEqual(["prone"]);
  expect(projectEffects(changeEffects(awake, board, { type: "stand", instanceId: 0 })!, 0).badges.size).toBe(0);
});

test("a second concentration needs a decision and an invalid batch cannot spend the old link", () => {
  const held = changeEffects(empty, board, cast)!;
  const other = { ...cast, preset: { name: "Ward", concentration: true }, targets: [target] };
  expect(changeEffects(held, board, other)).toBeNull();
  expect(changeEffects(held, board, { ...other, concentration: "cancel" })).toBeNull();
  expect(changeEffects(held, board, { ...other, concentration: "replace", targets: [target, target] })).toBeNull();
  const both = changeEffects(held, board, { ...other, concentration: "without" })!;
  const ended = changeEffects(both, board, { type: "endConcentration", instanceId: 0 })!;
  expect(projectEffects(ended, 1).effects.map(e => e.snapshot.name)).toEqual(["Ward"]);
  const replaced = changeEffects(held, board, { ...other, concentration: "replace" })!;
  expect(projectEffects(replaced, 2).effects).toHaveLength(0);
  expect(projectEffects(replaced, 0).isConcentrating).toBe(true);
});

test("what a source holds is told apart by recipients and manual tracking, not by revision or order", () => {
  const held = changeEffects(empty, board, cast)!;
  const seen = heldConcentration(held, 0);
  const app = held.applications[0];
  expect(seen.applications).toEqual([{ id: app.id, recipients: app.recipients.map(r => r.id) }]);
  expect(heldConcentration(held, 1)).toEqual({ source: 1, manual: false, applications: [] });
  const both = { ...empty, manualConcentration: [0, 1] };
  expect(sameConcentration(heldConcentration(both, 0), heldConcentration(both, 1))).toBe(false);
  const edited = changeEffects(held, board, { type: "edit", applicationId: app.id, revision: app.revision, overrides: { reference: "p. 2" } })!;
  expect(sameConcentration(seen, heldConcentration(edited, 0))).toBe(true);
  const fewer = changeEffects(held, board, { type: "remove", applicationId: app.id, revision: app.revision, recipientId: app.recipients[0].id })!;
  expect(sameConcentration(seen, heldConcentration(fewer, 0))).toBe(false);
  expect(sameConcentration(seen, heldConcentration({ ...held, manualConcentration: [0] }, 0))).toBe(false);
  expect(sameConcentration(seen, heldConcentration(empty, 0))).toBe(false);
});

test.each([true, false])("what a replacement would end includes effects bound to the concentration (manual %s), and is exactly what ends", manual => {
  const before = manual ? { ...empty, manualConcentration: [0] } : changeEffects(empty, board, cast)!;
  const seen = heldConcentration(before, 0);
  const trapped = changeEffects(before, board, { type: "apply", source: 0, preset: { name: "Trapped", endsWhen: ["sourceConcentrationEnds"] },
    targets: [{ instanceId: 2 }, { instanceId: 3, overrides: { endsWhen: [] } }] })!;
  const held = heldConcentration(trapped, 0);
  const victim = trapped.applications.at(-1)!;
  expect(held.applications).toContainEqual({ id: victim.id, recipients: [victim.recipients[0].id] });
  expect(sameConcentration(seen, held)).toBe(false);
  const after = changeEffects(trapped, board, { type: "apply", source: 0, concentration: "replace",
    preset: { name: "Ward", concentration: true }, targets: [target] })!;
  const ids = (state: typeof after) => state.applications.flatMap(app => app.recipients.map(r => r.id));
  expect(ids(trapped).filter(id => !ids(after).includes(id)).sort()).toEqual(held.applications.flatMap(app => app.recipients).sort());
});

test("a grave ends the caster's links without reviving them on return or clearing unrelated effects", () => {
  const held = changeEffects(empty, board, cast)!;
  const combined = changeEffects(held, board, { type: "apply", source: "manual", preset: { name: "Cover" }, targets: [target] })!;
  const grave = applyRosterChange(board, { type: "bury", instanceId: 0 })!;
  const buried = reconcileEffects(combined, board, grave);
  const restored = reconcileEffects(buried, grave, board);
  expect(projectEffects(restored, 1).effects.map(e => e.snapshot.name)).toEqual(["Cover"]);
  expect(projectEffects(restored, 0).isConcentrating).toBe(false);
});

test("a parked target keeps the unspent shared duration after both peers expire, then resumes on deployment", () => {
  const applied = changeEffects(empty, board, { ...cast, preset: {
    name: "Ward", duration: { kind: "nextTurn", anchor: "source", boundary: "start" },
  } })!;
  const parked = applyRosterChange(board, { type: "park", memberIds: [1] })!;
  let effects = reconcileEffects(applied, board, parked);
  let current = parked;
  for (let i = 0; i < 3; i++) {
    const events = scheduledBoundaries(current, { type: "advance" });
    effects = events.reduce(expireEffects, effects);
    current = events[1].board;
  }
  expect(projectEffects(effects, 1).effects[0].remaining).toBe(1);
  expect(projectEffects(effects, 2).effects).toHaveLength(0);
  expect(projectEffects(effects, 3).effects).toHaveLength(0);
  current = applyRosterChange(current, { type: "deploy", memberIds: [1], timing: "actNext", hidden: false })!;
  for (let i = 0; i < 4; i++) {
    const events = scheduledBoundaries(current, { type: "advance" });
    effects = events.reduce(expireEffects, effects);
    current = events[1].board;
  }
  expect(projectEffects(effects, 1).effects).toHaveLength(0);
});

test("changing the source or editing reminders keeps elapsed rounds and individual duration overrides", () => {
  const applied = changeEffects(empty, board, { ...cast, preset: { ...hold, conditions: [] }, targets: [
    target, { instanceId: 2, overrides: { duration: { kind: "manual" } } },
    { instanceId: 3, overrides: { duration: { kind: "rounds", count: 3, anchor: "source", boundary: "start" } } },
  ] })!;
  let current = board;
  let effects = applied;
  for (let i = 0; i < 4; i++) {
    const events = scheduledBoundaries(current, { type: "advance" });
    effects = events.reduce(expireEffects, effects);
    current = events[1].board;
  }
  const app = effects.applications[0];
  const edit = { type: "edit" as const, applicationId: app.id, revision: app.revision };
  const reassigned = changeEffects(effects, current, {
    ...edit, source: 2, overrides: { reminders: [{ context: "active", text: "Check line of sight" }] },
  })!;
  expect([1, 2, 3].map(id => projectEffects(reassigned, id).effects[0].remaining)).toEqual([9, null, 2]);
  expect(projectEffects(reassigned, 0).isConcentrating).toBe(false);
  expect(projectEffects(reassigned, 2).isConcentrating).toBe(true);
  expect(changeEffects(effects, current, { ...edit, source: "manual" })).toBeNull();
  const next = scheduledBoundaries(current, { type: "advance" })[1].board;
  const ticked = scheduledBoundaries(next, { type: "advance" }).reduce(expireEffects, reassigned);
  expect([1, 2, 3].map(id => projectEffects(ticked, id).effects[0].remaining)).toEqual([8, null, 1]);
});

test("a cast stays with whoever made it when its effect is given another source, also by way of nobody", () => {
  const active: ActiveUse = { level: 1, castLevel: 3, characterLevel: 5, modifier: 4, dc: 15, rules: { steps: [] },
    owner: { kind: "spell", id: 1, revision: 1, name: "Ward", source: "XPHB", origin: "imported", school: "abjuration", concentration: false } };
  let effects = changeEffects(empty, board, { ...cast, preset: { name: "Ward", duration: { kind: "manual" } }, active, targets: [target] })!;
  const edit = (values: { source?: number | "manual"; overrides?: EffectOverrides }) => {
    const [{ id, revision }] = effects.applications;
    effects = changeEffects(effects, board, { type: "edit", applicationId: id, revision, ...values })!;
    return effects.applications[0].active;
  };
  expect(edit({ source: cast.source, overrides: { reminders: [{ context: "active", text: "Stay close" }] } })).toEqual(active);
  expect(edit({ source: "manual" })).toBeUndefined();
  expect(edit({ source: 2 })).toBeUndefined();
});

test("parking the current target freezes its end clock and dismissal removes only its pending saves", () => {
  const initial = normalizeRoster(state(2, { phase: "setup", currentRound: 0 }));
  const running = normalizeRoster(state(2));
  const staged = changeEffects(normalizeEffects(initial), initial, {
    type: "apply", source: "environment", targets: [{ instanceId: 0 }, target],
    preset: { name: "Mist", saves: [save], duration: { kind: "nextTurn", anchor: "target", boundary: "end" } },
  })!;
  expect(scheduledBoundaries(initial, { type: "advance" })).toEqual([]);
  const ready = reconcileEffects(staged, initial, running);
  const live = scheduledBoundaries(initial, { type: "start", after: running }).reduce(expireEffects, ready);
  const app = live.applications[0];
  for (const recipient of app.recipients) {
    live.pending.push({ id: live.nextId++, occurrenceId: 42, applicationId: app.id, recipientId: recipient.id,
      instanceId: recipient.instanceId, reason: "repeat", save: { ...save, dc: 15 }, status: "due", revision: 1 });
  }
  const parked = applyRosterChange(running, { type: "park", memberIds: [0] })!;
  const boundaries = scheduledBoundaries(running, { type: "roster", after: parked });
  const result = boundaries.reduce(expireEffects, reconcileEffects(live, running, parked));
  expect(projectEffects(result, 0).effects[0].remaining).toBe(1);
  expect(result.pending.map(p => p.instanceId)).toEqual([1]);
  const finished = scheduledBoundaries(parked, { type: "advance" }).reduce(expireEffects, result);
  expect(finished.pending).toEqual([]);
  expect(projectEffects(finished, 0).effects[0].remaining).toBe(1);
});

test("neither an application nor a recipient edit can start concentration for an absent caster", () => {
  const applied = changeEffects(empty, board, { ...cast, preset: { name: "Ward" } })!;
  const app = applied.applications[0];
  const edit = { applicationId: app.id, revision: app.revision, overrides: { concentration: true } };
  for (const absent of [
    applyRosterChange(board, { type: "park", memberIds: [0] })!,
    applyRosterChange(board, { type: "bury", instanceId: 0 })!,
  ]) {
    const effects = reconcileEffects(applied, board, absent);
    expect(changeEffects(effects, absent, { type: "edit", ...edit })).toBeNull();
    expect(changeEffects(effects, absent, { type: "recipient", ...edit, recipientId: app.recipients[0].id })).toBeNull();
    const reassigned = changeEffects(effects, absent, { type: "edit", ...edit, source: 2 })!;
    expect(projectEffects(reassigned, 2).isConcentrating).toBe(true);
    const restored = reconcileEffects(effects, absent, board);
    expect(projectEffects(restored, 0).isConcentrating).toBe(false);
    expect(projectEffects(restored, 1).effects[0].snapshot.name).toBe("Ward");
  }
});

test("a reserve caster's staged Sleep waits for deployment before affecting an active target", () => {
  const setup = applyRosterChange(normalizeRoster(state(3, { phase: "setup", currentRound: 0 })),
    { type: "park", memberIds: [0] })!;
  const running = applyRosterChange(normalizeRoster(state(3)), { type: "park", memberIds: [0] })!;
  const staged = changeEffects(normalizeEffects(setup), setup, {
    ...cast, targets: [target], preset: { name: "Sleep", concentration: true, conditions: [{ name: "unconscious" }] },
  })!;
  const started = reconcileEffects(staged, setup, running);
  expect(projectEffects(started, 0).isConcentrating).toBe(false);
  expect(projectEffects(started, 1).badges.size).toBe(0);
  const reloaded = normalizeEffects(JSON.parse(JSON.stringify({ ...running, effects: started })));
  const deployed = applyRosterChange(running, { type: "deploy", memberIds: [0], hidden: true, timing: "actNext" })!;
  const active = reconcileEffects(reloaded, running, deployed);
  expect(projectEffects(active, 0).isConcentrating).toBe(true);
  expect(new Set(projectEffects(active, 1).badges.keys())).toEqual(new Set(["prone", "unconscious", "incapacitated"]));
  const ended = reconcileEffects(active, deployed, running);
  expect([...projectEffects(ended, 1).badges.keys()]).toEqual(["prone"]);
});

test("undefined recipient edits preserve manual duration and suppression through reload and target start", () => {
  const duration = { kind: "nextTurn", anchor: "target", boundary: "start" } as const;
  const applied = changeEffects(empty, board, {
    ...cast, preset: { ...hold, duration },
    targets: [{ ...target, overrides: { duration: { kind: "manual" }, suppress: ["paralyzed"] } }, { instanceId: 2 }],
  })!;
  const app = applied.applications[0];
  const edit = { type: "recipient" as const, applicationId: app.id, recipientId: app.recipients[0].id };
  const edited = changeEffects(applied, board, { ...edit, revision: 1,
    overrides: { reference: "new", duration: undefined, suppress: undefined } })!;
  const reloaded = normalizeEffects(JSON.parse(JSON.stringify({ ...board, effects: edited })));
  const events = scheduledBoundaries(board, { type: "advance" });
  const active = events.reduce(expireEffects, reloaded);
  const first = projectEffects(active, 1);
  expect(first.effects[0]).toMatchObject({
    remaining: null, snapshot: { reference: "new", duration: { kind: "manual" }, suppress: ["paralyzed"] },
  });
  expect(first.badges.size).toBe(0);
  const changed = changeEffects(reloaded, board, { ...edit, revision: 2,
    overrides: { duration, suppress: [], saves: [], reference: null, concentration: false } })!;
  const revised = projectEffects(changed, 1);
  expect(revised.badges.has("paralyzed")).toBe(true);
  expect(revised.effects[0]).toMatchObject({ remaining: 1, snapshot: { duration, concentration: false, saves: [] } });
  expect(revised.effects[0].snapshot.reference).toBeUndefined();
  const saved = normalizeEffects(JSON.parse(JSON.stringify({ ...board, effects: changed })));
  expect(projectEffects(events.reduce(expireEffects, saved), 1).effects).toHaveLength(0);
});

test("undefined suppressions inherit the frozen application choice until explicitly cleared", () => {
  const applied = changeEffects(empty, board, {
    ...cast, overrides: { suppress: ["paralyzed"] }, targets: [{ ...target, overrides: { suppress: undefined } }],
  })!;
  const edit = { type: "edit" as const, applicationId: applied.applications[0].id };
  const edited = changeEffects(applied, board, { ...edit, revision: 1, overrides: { suppress: undefined } })!;
  expect(projectEffects(edited, 1).badges.size).toBe(0);
  const reloaded = normalizeEffects(JSON.parse(JSON.stringify({ ...board, effects: edited })));
  expect(projectEffects(reloaded, 1).badges.size).toBe(0);
  const cleared = changeEffects(reloaded, board, { ...edit, revision: 2, overrides: { suppress: [] } })!;
  expect(projectEffects(cleared, 1).badges.has("paralyzed")).toBe(true);
});

test("an agreed concentration can end before its first recipient joins the fight", () => {
  const staged = changeEffects(empty, board, cast)!;
  for (const recipient of staged.applications[0].recipients) recipient.dormant = true;
  expect(projectEffects(staged, 0).isConcentrating).toBe(false);
  expect(heldConcentration(staged, 0).applications).toHaveLength(1);
  const end = { type: "endConcentration", instanceId: 0 } as const;
  const ended = changeEffects(staged, board, end)!;
  expect(ended.applications).toEqual([]);
  expect(changeEffects(ended, board, end)).toBeNull();
});

test("ending conditions ends the effect only where nothing else is left of it", () => {
  const on = (preset: Partial<EffectPreset>) => {
    const [app] = changeEffects(empty, board, { type: "apply", source: 0, preset: { name: "Venom", ...preset }, targets: [target] })!.applications;
    return endsWhole(app, app.recipients[0], ["poisoned"]);
  };
  const conditions: EffectPreset["conditions"] = [{ name: "poisoned" }];
  expect(on({ conditions })).toBe(true);
  expect(on({ conditions: [...conditions, { name: "blinded" }] })).toBe(false);
  expect(on({ conditions, reminders: [{ context: "active", text: "Takes damage each turn." }] })).toBe(false);
  expect(on({ conditions, extraAction: true })).toBe(false);
  expect(keptOff(conditions, [{ name: "poisoned" }]).immune).toBe(true);
  expect(keptOff(conditions, [{ name: "poisoned" }], { extraAction: true }).immune).toBe(false);
});

test("an extra ends with the effect it goes with, on each creature that had both", () => {
  const turned = changeEffects(empty, board, { type: "apply", source: 0, preset: { name: "Turn" }, targets: [{ instanceId: 1 }, { instanceId: 2 }] })!;
  const [{ id }] = turned.applications;
  // The third has the extra alone, so it goes once nobody is left on the main one.
  const both = changeEffects(turned, board, { type: "apply", source: 0, preset: { name: "Sear" }, endsWith: id, targets: [1, 2, 3].map(instanceId => ({ instanceId })) })!;
  const without = (state: typeof both, instanceId: number) => {
    const app = state.applications.find(row => row.id === id)!;
    return changeEffects(state, board, { type: "remove", applicationId: id, revision: app.revision, recipientId: app.recipients.find(row => row.instanceId === instanceId)!.id })!;
  };
  const left = ({ applications }: typeof both) => applications.map(app => [app.snapshot.name, app.recipients.map(row => row.instanceId)]);
  const once = without(both, 1);
  expect(left(once)).toEqual([["Turn", [2]], ["Sear", [2, 3]]]);
  expect(left(without(once, 2))).toEqual([]);
});
