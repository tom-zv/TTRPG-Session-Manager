import { expect, test } from "vitest";
import type { EffectRef } from "shared/DTO/effects/library.js";
import type { EffectEnding, EffectPreset, EffectSave } from "shared/DTO/effects/types.js";
import type { CampaignAutomation } from "shared/DTO/campaigns/types.js";
import { state, withExtraTurn } from "../testSupport.js";
import { changeEffects, projectEffects, reconcileEffects, type EffectChange } from "./applications.js";
import type { EffectsState } from "./effectsState.js";
import { normalizeEffects } from "./legacyConditions.js";
import { applyRosterChange, normalizeRoster } from "./roster.js";
import type { RosterEdit } from "./rosterRequest.js";
import type { RosterState } from "./rosterTypes.js";
import { scheduledBoundaries } from "./timing.js";
import { afterDamage, finishBoundary, pendingForTurn, resolveSaves, triggerBoundary } from "./triggers.js";
import { currentSlot } from "./turnSlots.js";

const save: EffectSave = {
  anchor: "target", boundary: "end", ability: "con", dc: { kind: "fixed", value: 20 },
  onSuccess: "endRecipient", onFailure: "continue",
};
const tenRounds = { kind: "minutes", count: 1, anchor: "source", boundary: "start" } as const;
const breath: EffectPreset = { name: "Breath", conditions: [{ name: "paralyzed" }], saves: [save], duration: tenRounds };

/** The same order as the server: end and settle, then the incoming turn. */
function table(count = 3, automation: Partial<CampaignAutomation> = {}) {
  const initial = state(count);
  initial.settings = { ...initial.settings, automation: { ...initial.settings.automation, ...automation } };
  let board = normalizeRoster(initial);
  let effects = normalizeEffects(board);
  const live = (next: RosterState) => { board = { ...next, effects }; };
  live(board);
  return {
    get board() { return board; },
    get effects() { return effects; },
    set effects(next: EffectsState) { effects = next; live(board); },
    reload() { effects = JSON.parse(JSON.stringify(effects)) as EffectsState; live(board); },
    apply(preset: EffectPreset, source: number | "manual", ...targets: number[]) {
      return this.change({ type: "apply", preset, source, targets: targets.map(instanceId => ({ instanceId })) });
    },
    change(change: EffectChange) {
      const next = changeEffects(effects, board, change);
      if (!next) throw new Error("Refused effect");
      effects = next;
      live(board);
    },
    roster(change: RosterEdit) {
      const next = applyRosterChange(board, change);
      if (!next) throw new Error("Refused roster edit");
      effects = reconcileEffects(effects, board, next);
      for (const event of scheduledBoundaries(board, { type: "roster", after: next })) effects = triggerBoundary(effects, event, next);
      live(next);
    },
    extraTurn(id: number, initiative: number) { live(withExtraTurn(board, id, initiative)); },
    /** Returns the prompts of the ending turn. They must match what the writer allocates. */
    advance() {
      const due = pendingForTurn(board);
      const [end, start] = scheduledBoundaries(board, { type: "advance" });
      const finished = finishBoundary(effects, end, due.map(p => String(p.id)), [], due.length > 0)!;
      expect(finished.projected.pending.filter(p => p.status === "due")).toEqual(due);
      effects = triggerBoundary(finished.state, start, start.board);
      live(start.board);
      return due;
    },
    until(round: number, actor: number) {
      for (let i = 0; i < 200; i++) {
        if (board.currentRound === round && currentSlot(board)?.memberIds.includes(actor)) return;
        this.advance();
      }
      throw new Error("Turn never came");
    },
    remaining: (id: number) => projectEffects(effects, id).effects[0]?.remaining,
  };
}

test("a dead dragon's paralysis keeps one repeat save per target turn and ends after ten rounds", () => {
  const fight = table();
  fight.apply(breath, 0, 1);
  fight.advance();
  fight.roster({ type: "bury", instanceId: 0 });
  for (let round = 1; round <= 10; round++) {
    expect(fight.board.currentRound).toBe(round);
    expect(projectEffects(fight.effects, 1).badges.has("paralyzed")).toBe(true);
    expect(fight.advance().filter(p => p.status === "due")).toMatchObject([{ instanceId: 1, reason: "repeat" }]);
    if (round % 3 === 0) fight.reload();
    if (round < 10) fight.advance();
  }
  fight.advance();
  expect(fight.board.currentRound).toBe(11);
  expect(fight.effects).toMatchObject({ applications: [], pending: [] });
});

test("burying the source keeps the prompts its targets already owe, but not its own", () => {
  const fight = table();
  fight.apply(breath, 0, 0, 1);
  fight.advance();
  fight.advance();
  expect(fight.effects.pending.map(p => p.instanceId)).toEqual([0, 1]);
  const owed = fight.effects.pending[1];
  fight.roster({ type: "bury", instanceId: 0 });
  expect(fight.effects.pending).toEqual([owed]);
});

// Source 1 of four. The clock must reach zero at the same point of the order as the control.
test.each([
  { when: "before its turn", round: 2, actor: 0 },
  { when: "during its turn", round: 2, actor: 1 },
  { when: "after its turn", round: 2, actor: 2 },
  { when: "at the end of the round", round: 2, actor: 3 },
])("a source buried $when counts every round exactly once", ({ round, actor }) => {
  for (const boundary of ["start", "end"] as const) {
    const preset = { name: "Ward", duration: { ...tenRounds, kind: "rounds", count: 4, boundary } } as const;
    const control = table(4);
    const fight = table(4);
    for (const item of [control, fight]) {
      item.until(1, 1);
      item.apply(preset, 1, 3);
      item.until(round, actor);
    }
    fight.roster({ type: "bury", instanceId: 1 });
    for (const last of [2, 3, 4, 5]) {
      for (const item of [control, fight]) item.until(last, 3);
      expect(fight.remaining(3)).toBe(control.remaining(3));
    }
    expect(fight.remaining(3)).toBeUndefined();
  }
});

test("a save on the dead source's turn still comes due once per round", () => {
  const fight = table();
  fight.apply({ name: "Alarm", saves: [{ ...save, anchor: "source" }] }, 1, 2);
  fight.roster({ type: "bury", instanceId: 1 });
  expect(fight.effects.pending).toEqual([]);
  for (const round of [1, 2, 3]) {
    fight.until(round, 2);
    expect(fight.effects.pending.filter(p => p.status === "due")).toHaveLength(1);
    expect(fight.effects.pending).toHaveLength(round);
    fight.advance();
  }
});

test("a return from the grave neither repeats nor loses a turn, even with tied initiative", () => {
  for (const returns of [2, 3]) {
    const fight = table(4);
    for (const instanceId of [1, 2]) fight.roster({ type: "initiative", instanceId, initiative: 18 });
    fight.apply({ name: "Ward", duration: tenRounds }, 1, 3);
    fight.until(2, 2);
    expect(fight.remaining(3)).toBe(9);
    fight.roster({ type: "bury", instanceId: 1 });
    fight.until(returns, 2);
    const left = 11 - returns;
    expect(fight.remaining(3)).toBe(left);
    // It rejoins behind its tie and may act again this round. That turn is already counted.
    fight.roster({ type: "restore", instanceId: 1 });
    fight.until(fight.board.currentRound, 3);
    expect(fight.remaining(3)).toBe(left);
    fight.until(fight.board.currentRound + 1, 3);
    expect(fight.remaining(3)).toBe(left - 1);
    fight.until(fight.board.currentRound + 1, 3);
    expect(fight.remaining(3)).toBe(left - 2);
    expect(fight.effects.applications[0].buried).toBeUndefined();
  }
});

/** A clock and a save timed to the start and the end of source 1's turn. All four must agree. */
function timedWards(fight: ReturnType<typeof table>) {
  for (const boundary of ["start", "end"] as const) {
    fight.apply({ name: boundary, saves: [{ ...save, anchor: "source", boundary }],
      duration: { ...tenRounds, kind: "rounds", count: 9, boundary } }, 1, 3);
  }
}

function counts(fight: ReturnType<typeof table>) {
  return fight.effects.applications.map(app => ({
    name: app.snapshot.name, left: app.clock?.remaining,
    saves: fight.effects.pending.filter(p => p.applicationId === app.id).length,
  }));
}

test("parking and redeploying a returned source keeps the round it already counted, without catching up its absence", () => {
  for (const [away, timing] of [[0, "normal"], [0, "actNext"], [2, "normal"]] as const) {
    const fight = table(4);
    for (const instanceId of [1, 2]) fight.roster({ type: "initiative", instanceId, initiative: 18 });
    timedWards(fight);
    fight.roster({ type: "bury", instanceId: 1 });
    fight.until(2, 2);
    const counted = [{ name: "start", left: 8, saves: 2 }, { name: "end", left: 8, saves: 2 }];
    expect(counts(fight)).toEqual(counted);
    fight.roster({ type: "restore", instanceId: 1 });
    fight.roster({ type: "park", memberIds: [1] });
    fight.until(2 + away, 2);
    fight.reload();
    fight.roster({ type: "deploy", memberIds: [1], hidden: false, timing });
    // It came back behind 2, so it acts in the round of a later deployment. In the round of its return its
    // turn had passed before 2 began, and only an insert acts again.
    const acts = away > 0 || timing === "actNext";
    fight.advance();
    expect(currentSlot(fight.board)?.memberIds).toEqual([acts ? 1 : 3]);
    if (acts) fight.advance();
    const spent = Number(away > 0);
    expect(counts(fight)).toEqual(counted.map(item => ({ ...item, left: 8 - spent, saves: 2 + spent })));
    fight.until(3 + away, 3);
    expect(counts(fight)).toEqual(counted.map(item => ({ ...item, left: 7 - spent, saves: 3 + spent })));
    expect(fight.effects.applications.some(app => app.buried)).toBe(false);
  }
});

/** Source 1 dies before its pack acts and returns to it during the pack's round two turn. */
function returnedMidTurn() {
  const fight = table(4);
  fight.roster({ type: "group", memberIds: [1, 2], name: "Pack", rollerId: 1 });
  timedWards(fight);
  fight.roster({ type: "bury", instanceId: 1 });
  fight.until(2, 2);
  expect(counts(fight)).toMatchObject([{ left: 8, saves: 2 }, { left: 9, saves: 1 }]);
  fight.roster({ type: "restore", instanceId: 1 });
  return fight;
}

test("a pack that leaves on its own turn and acts again that round repeats no start", () => {
  const fight = returnedMidTurn();
  fight.roster({ type: "park", memberIds: [1, 2] });
  fight.roster({ type: "deploy", memberIds: [1, 2], hidden: false, timing: "actNext" });
  fight.advance();
  expect(currentSlot(fight.board)?.memberIds).toEqual([1, 2]);
  fight.advance();
  expect(counts(fight)).toMatchObject([{ left: 8, saves: 2 }, { left: 8, saves: 2 }]);
});

test("a source parked halfway through its turn is owed no end for that turn", () => {
  const fight = returnedMidTurn();
  fight.roster({ type: "park", memberIds: [1] });
  fight.until(2, 3);
  fight.roster({ type: "initiative", instanceId: 1, initiative: 25 });
  fight.roster({ type: "deploy", memberIds: [1], hidden: false, timing: "normal" });
  fight.until(3, 1);
  expect(counts(fight)).toMatchObject([{ left: 7, saves: 3 }, { left: 9, saves: 1 }]);
  fight.advance();
  expect(counts(fight)).toMatchObject([{ left: 7, saves: 3 }, { left: 8, saves: 2 }]);
});

test("a group slot keeps the buried member's turn until its last mate leaves", () => {
  const fight = table(4);
  fight.roster({ type: "group", memberIds: [1, 2], name: "Pack", rollerId: 1 });
  fight.until(1, 1);
  fight.apply({ name: "Ward", saves: [{ ...save, anchor: "source" }],
    duration: { ...tenRounds, kind: "rounds", boundary: "end", count: 4 } }, 1, 3);
  fight.roster({ type: "bury", instanceId: 1 });
  expect(fight.advance()).toMatchObject([{ instanceId: 3 }]);
  expect(fight.remaining(3)).toBe(4);
  fight.until(2, 2);
  expect(fight.remaining(3)).toBe(4);
  expect(fight.advance()).toHaveLength(1);
  expect(fight.remaining(3)).toBe(3);
  fight.until(3, 2);
  fight.roster({ type: "bury", instanceId: 2 });
  expect(fight.remaining(3)).toBe(2);
  fight.until(4, 0);
  expect(fight.remaining(3)).toBe(2);
  fight.advance();
  expect(fight.remaining(3)).toBe(1);
});

test("an inserted turn in the round of the burial does not move the dead source's position", () => {
  const fight = table(4);
  fight.roster({ type: "park", memberIds: [3] });
  fight.apply({ name: "Ward", duration: { ...tenRounds, kind: "rounds", count: 3, boundary: "start" } }, 1, 2);
  fight.until(2, 0);
  fight.roster({ type: "bury", instanceId: 1 });
  fight.roster({ type: "deploy", memberIds: [3], hidden: false, timing: "actNext" });
  fight.advance();
  expect(currentSlot(fight.board)?.memberIds).toEqual([3]);
  expect(fight.remaining(2)).toBe(3);
  fight.advance();
  expect(currentSlot(fight.board)?.memberIds).toEqual([2]);
  expect(fight.remaining(2)).toBe(2);
  fight.until(3, 2);
  expect(fight.remaining(2)).toBe(1);
});

test("an initiative edit across the dead source's position still counts the round once", () => {
  const fight = table(4);
  fight.apply({ name: "Ward", duration: tenRounds }, 1, 2);
  fight.until(2, 0);
  fight.roster({ type: "bury", instanceId: 1 });
  fight.roster({ type: "initiative", instanceId: 0, initiative: 1 });
  // Rounds two and three have both passed the dead source by this turn.
  fight.until(3, 2);
  expect(fight.remaining(2)).toBe(8);
  fight.until(4, 2);
  expect(fight.remaining(2)).toBe(7);
});

test("a dead source last in the order is counted as the round wraps", () => {
  const fight = table();
  fight.apply({ name: "Ward", duration: tenRounds }, 2, 0);
  fight.until(2, 0);
  fight.roster({ type: "bury", instanceId: 2 });
  fight.until(2, 1);
  expect(fight.remaining(0)).toBe(10);
  fight.advance();
  expect(fight.remaining(0)).toBe(9);
});

test("a dead source tied on initiative keeps its place behind the earlier member", () => {
  const fight = table(4);
  for (const instanceId of [1, 2]) fight.roster({ type: "initiative", instanceId, initiative: 18 });
  fight.apply({ name: "Ward", duration: tenRounds }, 2, 3);
  fight.until(2, 0);
  fight.roster({ type: "bury", instanceId: 2 });
  fight.advance();
  expect(currentSlot(fight.board)?.memberIds).toEqual([1]);
  expect(fight.remaining(3)).toBe(10);
  fight.advance();
  expect(fight.remaining(3)).toBe(9);
});

/** The sources of the open prompts, in allocation order. */
function promptSources({ effects }: ReturnType<typeof table>) {
  return effects.pending.map(p => effects.applications.find(app => app.id === p.applicationId)!.source);
}

test("dead sources tied on initiative keep the GM's order, whichever died first", () => {
  const alarm: EffectPreset = { name: "Alarm", saves: [{ ...save, anchor: "source", boundary: "start" }] };
  const ties = [4, 2, 1];
  for (const deaths of [[1, 2, 4], [1, 4, 2], [2, 1, 4], [2, 4, 1], [4, 1, 2], [4, 2, 1]]) {
    for (const reload of [false, true]) {
      const fight = table(5);
      for (const instanceId of ties) fight.roster({ type: "initiative", instanceId, initiative: 18 });
      fight.roster({ type: "order", initiativeOrder: [0, ...ties, 3] });
      for (const source of [1, 2, 4]) fight.apply(alarm, source, 3);
      for (const instanceId of deaths) {
        fight.roster({ type: "bury", instanceId });
        if (reload) fight.reload();
      }
      fight.advance();
      const sources = promptSources(fight);
      expect({ deaths, sources }).toEqual({ deaths, sources: ties });
    }
  }
});

test("dead members of one group keep the group's order after the last one dies", () => {
  for (const deaths of [[1, 2], [2, 1]]) {
    const fight = table(4);
    fight.roster({ type: "group", memberIds: [2, 1], name: "Pack", rollerId: 1 });
    for (const source of [1, 2]) fight.apply({ name: "Alarm", saves: [{ ...save, anchor: "source", boundary: "start" }] }, source, 3);
    const order = fight.board.roster.groups[0].memberIds;
    for (const instanceId of deaths) fight.roster({ type: "bury", instanceId });
    fight.advance();
    expect(promptSources(fight)).toEqual(order);
  }
});

test("reordering the living between burials cannot contradict the order of the dead", () => {
  const fight = table(5);
  for (const instanceId of [1, 2, 4]) fight.roster({ type: "initiative", instanceId, initiative: 18 });
  fight.roster({ type: "order", initiativeOrder: [0, 2, 1, 4, 3] });
  for (const source of [1, 2, 4]) {
    fight.apply({ name: "Alarm", saves: [{ ...save, anchor: "source", boundary: "start" }] }, source, 3);
  }
  // 2 acted before 1. Then 4 moves ahead of 2, so it is ahead of both.
  fight.roster({ type: "bury", instanceId: 1 });
  fight.roster({ type: "order", initiativeOrder: [0, 4, 2, 3] });
  fight.roster({ type: "bury", instanceId: 2 });
  fight.roster({ type: "bury", instanceId: 4 });
  fight.advance();
  expect(promptSources(fight)).toEqual([4, 2, 1]);
});

test("an effect retimed to a dead source joins the position its other effects already hold", () => {
  const fight = table(4);
  for (const instanceId of [1, 2]) fight.roster({ type: "initiative", instanceId, initiative: 18 });
  fight.apply({ name: "First", duration: tenRounds }, 2, 3);
  fight.apply({ name: "Second" }, 2, 3);
  fight.until(2, 0);
  fight.roster({ type: "bury", instanceId: 2 });
  const { id: applicationId, revision } = fight.effects.applications[1];
  fight.change({ type: "edit", applicationId, revision, overrides: { saves: [{ ...save, anchor: "source", boundary: "start" }] } });
  fight.advance();
  expect(currentSlot(fight.board)?.memberIds).toEqual([1]);
  expect(fight.effects.pending).toEqual([]);
  fight.advance();
  expect(fight.remaining(3)).toBe(9);
  expect(fight.effects.pending).toHaveLength(1);
});

test("an older snapshot without a record resumes at the dead source's initiative", () => {
  const fight = table();
  fight.apply({ name: "Ward", duration: tenRounds }, 1, 2);
  fight.until(2, 0);
  fight.roster({ type: "bury", instanceId: 1 });
  const { effects } = fight;
  fight.effects = { ...effects, applications: effects.applications.map(({ buried: _buried, ...app }) => app) };
  fight.until(2, 2);
  expect(fight.remaining(2)).toBe(9);
  fight.until(3, 2);
  expect(fight.remaining(2)).toBe(8);
});

test("a GM can still retime or refresh an effect whose source is dead", () => {
  const fight = table();
  fight.apply({ name: "Ward" }, 0, 2);
  fight.until(1, 1);
  fight.roster({ type: "bury", instanceId: 0 });
  expect(fight.effects.applications[0].buried).toBeUndefined();
  const [app] = fight.effects.applications;
  fight.change({ type: "edit", applicationId: app.id, revision: app.revision,
    overrides: { duration: { ...tenRounds, kind: "rounds", count: 2 } } });
  fight.until(2, 1);
  expect(fight.remaining(2)).toBe(1);
  fight.until(3, 1);
  expect(fight.effects.applications).toEqual([]);
});

test("parking the source freezes its own clock but not the target's clock or repeat saves", () => {
  const fight = table();
  fight.apply({ name: "Frightened", conditions: [{ name: "frightened" }], saves: [save],
    duration: { kind: "nextTurn", anchor: "target", boundary: "end" } }, 0, 1);
  fight.apply({ name: "Ward", duration: tenRounds }, 0, 2);
  fight.roster({ type: "park", memberIds: [0] });
  expect(currentSlot(fight.board)?.memberIds).toEqual([1]);
  expect(fight.advance()).toMatchObject([{ instanceId: 1 }]);
  expect(projectEffects(fight.effects, 1).effects).toEqual([]);
  fight.until(4, 1);
  expect(fight.remaining(2)).toBe(10);
  fight.roster({ type: "deploy", memberIds: [0], hidden: false, timing: "normal" });
  fight.until(5, 1);
  expect(fight.remaining(2)).toBe(9);
});

test("an actor parked on its own turn owes nobody an end save", () => {
  const fight = table();
  fight.apply({ name: "Alarm", saves: [{ ...save, anchor: "source" }] }, 0, 1);
  fight.roster({ type: "park", memberIds: [0] });
  expect(fight.effects.pending).toEqual([]);
});

test("two sources on one target are counted apart", () => {
  const fight = table(4);
  fight.apply({ name: "First", duration: tenRounds }, 0, 3);
  fight.apply({ name: "Second", duration: tenRounds, concentration: true }, 1, 3);
  fight.apply({ name: "Third", duration: tenRounds }, 1, 3);
  fight.roster({ type: "bury", instanceId: 1 });
  expect(projectEffects(fight.effects, 3).effects.map(e => e.snapshot.name)).toEqual(["First", "Third"]);
  fight.until(3, 3);
  expect(projectEffects(fight.effects, 3).effects.map(e => e.remaining)).toEqual([8, 8]);
});

test("concentration survives burial only when its automation is off, and then keeps counting", () => {
  for (const concentrationLoss of [true, false]) {
    const fight = table(3, { concentrationLoss });
    fight.apply({ ...breath, concentration: true }, 0, 1);
    fight.roster({ type: "bury", instanceId: 0 });
    expect(fight.effects.applications).toHaveLength(concentrationLoss ? 0 : 1);
    if (concentrationLoss) continue;
    expect(fight.advance()).toHaveLength(1);
    fight.until(2, 1);
    expect(fight.remaining(1)).toBe(9);
  }
});

test("turning off expiry or recurring saves pauses a dead source's effects without a later burst", () => {
  const fight = table(3, { expiry: false, recurringSaves: false });
  fight.apply({ name: "Ward", duration: tenRounds, saves: [{ ...save, anchor: "source" }] }, 0, 1);
  fight.roster({ type: "bury", instanceId: 0 });
  fight.until(4, 1);
  expect(fight.effects.pending).toEqual([]);
  expect(fight.remaining(1)).toBe(10);
  fight.board.settings.automation = { ...fight.board.settings.automation, expiry: true, recurringSaves: true };
  fight.until(5, 1);
  expect(fight.remaining(1)).toBe(9);
  expect(fight.effects.pending).toHaveLength(1);
});

const holding = (endsWhen?: EffectEnding[]): EffectPreset => ({ name: "Hold", endsWhen, saves: [{ ...save, boundary: "start" }] });
const names = (effects: EffectsState) => effects.applications.map(app => app.snapshot.name);

test("each ending releases every target and prompt at its own moment only", () => {
  const stun: EffectPreset = { name: "Stun", conditions: [{ name: "stunned" }] };
  const causes: Record<string, (fight: ReturnType<typeof table>) => void> = {
    sourceDead: fight => fight.roster({ type: "bury", instanceId: 0 }),
    sourceIncapacitated: fight => fight.apply(stun, "manual", 0),
    sourceConcentrationEnds: fight => fight.change({ type: "endConcentration", instanceId: 0 }),
    park: fight => fight.roster({ type: "park", memberIds: [0] }),
    none: fight => fight.apply(stun, "manual", 3),
  };
  // Incapacity, death and parking all end concentration as well.
  const released = {
    sourceDead: ["sourceDead"], sourceIncapacitated: ["sourceIncapacitated"],
    sourceConcentrationEnds: ["sourceDead", "sourceIncapacitated", "sourceConcentrationEnds", "park"],
  } satisfies Record<EffectEnding, string[]>;
  for (const [ending, expected] of Object.entries(released)) {
    for (const [cause, act] of Object.entries(causes)) {
      const fight = table(4);
      fight.apply({ name: "Focus", concentration: true }, 0, 3);
      fight.apply(holding([ending as EffectEnding]), 0, 1, 2);
      fight.apply(holding(), 0, 1);
      fight.advance();
      expect(fight.effects.pending.filter(p => p.applicationId === fight.effects.applications[1].id)).toHaveLength(1);
      act(fight);
      const label = `${ending} on ${cause}`;
      const holds = names(fight.effects).filter(name => name === "Hold").length;
      const ids = new Set(fight.effects.applications.map(app => app.id));
      const orphans = fight.effects.pending.filter(p => !ids.has(p.applicationId));
      expect({ label, holds, orphans }).toEqual({ label, holds: expected.includes(cause) ? 1 : 2, orphans: [] });
    }
  }
});

test("dropping to zero releases a hold even when concentration loss is manual", () => {
  const fight = table(3, { concentrationLoss: false });
  fight.apply({ name: "Focus", concentration: true }, 0, 1);
  fight.apply(holding(["sourceIncapacitated"]), 0, 1);
  expect(names(afterDamage(fight.effects, 0, 3, false))).toEqual(["Focus", "Hold"]);
  expect(names(afterDamage(fight.effects, 0, 30, true, { concentrationLoss: false }))).toEqual(["Focus"]);
  // Automatic burial skips the drop, so the burial itself must see zero HP.
  fight.board.entityStates[0].currentHp = 0;
  fight.roster({ type: "bury", instanceId: 0 });
  expect(names(fight.effects)).toEqual(["Focus"]);
});

test("a victim is bound to the concentration held on application, through failure, replacement and expiry", () => {
  const focus: EffectPreset = { name: "Focus", concentration: true,
    duration: { kind: "nextTurn", anchor: "source", boundary: "start" } };
  const victim = holding(["sourceConcentrationEnds"]);
  function held() {
    const fight = table();
    fight.apply(focus, 0, 1);
    fight.apply(victim, 0, 2);
    return fight;
  }
  const failed = held();
  const hit = afterDamage(failed.effects, 0, 12, false);
  const { id: pendingId, revision } = hit.pending[0];
  expect(names(resolveSaves(hit, [{ pendingId, revision, outcome: "success" }])!.state)).toEqual(["Focus", "Hold"]);
  expect(names(resolveSaves(hit, [{ pendingId, revision, outcome: "failure" }])!.state)).toEqual([]);

  const replaced = held();
  replaced.change({ type: "apply", source: 0, targets: [{ instanceId: 1 }], concentration: "replace",
    preset: { name: "Other", concentration: true } });
  expect(names(replaced.effects)).toEqual(["Other"]);

  const expired = held();
  expired.until(2, 0);
  expect(names(expired.effects)).toEqual([]);

  // With nothing held it never ends this way, even after the source concentrates later.
  const unbound = table();
  unbound.apply(victim, 0, 2);
  unbound.apply(focus, 0, 1);
  unbound.change({ type: "endConcentration", instanceId: 0 });
  expect(names(unbound.effects)).toEqual(["Hold"]);

  const manual = table();
  manual.effects = { ...manual.effects, manualConcentration: [0] };
  manual.apply(victim, 0, 2);
  manual.change({ type: "endConcentration", instanceId: 0 });
  expect(names(manual.effects)).toEqual([]);
});

test("a hold ends with the source's own concentration when that spell is handed to another caster", () => {
  const fight = table(4);
  fight.apply({ name: "Focus", concentration: true }, 0, 3);
  fight.apply(holding(["sourceConcentrationEnds"]), 0, 1);
  fight.apply(holding(), 0, 1);
  fight.advance();
  expect(fight.effects.pending).toHaveLength(2);
  const [focus, , other] = fight.effects.applications;
  fight.change({ type: "edit", applicationId: focus.id, revision: focus.revision, source: 2 });
  expect(projectEffects(fight.effects, 0).isConcentrating).toBe(false);
  expect(fight.effects.applications.map(app => app.id)).toEqual([focus.id, other.id]);
  expect(fight.effects.pending).toMatchObject([{ applicationId: other.id }]);
});

/** Focus and an early hold are staged by 0 before Start, with one Focus target still in reserve. */
function staged(...targets: number[]) {
  const fight = table(4);
  const setup: RosterState = { ...fight.board, phase: "setup",
    entityStates: fight.board.entityStates.map(row => ({ ...row, inReserve: row.instanceId === 3 })) };
  let effects = fight.effects;
  for (const change of [
    { type: "apply", preset: { name: "Focus", concentration: true }, source: 0, targets: targets.map(instanceId => ({ instanceId })) },
    { type: "apply", preset: { ...holding(["sourceConcentrationEnds"]), name: "Staged" }, source: 0, targets: [{ instanceId: 1 }] },
  ] satisfies EffectChange[]) effects = changeEffects(effects, setup, change)!;
  fight.roster({ type: "park", memberIds: [3] });
  fight.effects = reconcileEffects(effects, setup, fight.board);
  return fight;
}

test("a hold staged with a waiting concentration survives Start, but a new one does not bind to it", () => {
  const fight = staged(3);
  expect(projectEffects(fight.effects, 0).isConcentrating).toBe(false);
  expect(names(fight.effects)).toEqual(["Focus", "Staged"]);
  fight.apply(holding(["sourceConcentrationEnds"]), 0, 2);
  fight.until(2, 0);
  fight.reload();
  const [{ id: applicationId, revision }] = fight.effects.applications;
  fight.change({ type: "remove", applicationId, revision });
  expect(names(fight.effects)).toEqual(["Hold"]);

  // Handing the waiting spell to another caster means it will never be this source's concentration.
  const transferred = staged(3);
  const [focus] = transferred.effects.applications;
  transferred.change({ type: "edit", applicationId: focus.id, revision: focus.revision, source: 2 });
  expect(names(transferred.effects)).toEqual(["Focus"]);

  const deployed = staged(3);
  deployed.roster({ type: "deploy", memberIds: [3], hidden: false, timing: "normal" });
  deployed.apply(holding(["sourceConcentrationEnds"]), 0, 2);
  deployed.change({ type: "endConcentration", instanceId: 0 });
  expect(names(deployed.effects)).toEqual([]);
});

test("losing the last active target ends the concentration even when a staged target still waits", () => {
  const fight = staged(1, 3);
  expect(projectEffects(fight.effects, 0).isConcentrating).toBe(true);
  const [focus] = fight.effects.applications;
  fight.change({ type: "remove", applicationId: focus.id, revision: focus.revision, recipientId: focus.recipients[0].id });
  expect(projectEffects(fight.effects, 0).isConcentrating).toBe(false);
  expect(names(fight.effects)).toEqual(["Focus"]);
});

test("a hold follows manual concentration when the source's only spell is still waiting", () => {
  const fight = staged(3);
  fight.effects = { ...fight.effects, manualConcentration: [0] };
  fight.apply(holding(["sourceConcentrationEnds"]), 0, 2);
  fight.advance();
  expect(names(fight.effects)).toEqual(["Focus", "Staged", "Hold"]);
  fight.change({ type: "endConcentration", instanceId: 0 });
  expect(names(fight.effects)).toEqual([]);
});

test("a standard grapple ends with its grappler, while presets and sourceless grapples do not", () => {
  const grapple: EffectPreset = { name: "Grappled", conditions: [{ name: "grappled" }] };
  function held(source: number | "manual", origin?: EffectRef) {
    const fight = table();
    fight.change({ type: "apply", preset: grapple, source, origin, targets: [{ instanceId: 1 }] });
    return fight;
  }
  const stun = { name: "Stun", conditions: [{ name: "stunned" }] } satisfies EffectPreset;
  const buried = held(0);
  buried.roster({ type: "bury", instanceId: 0 });
  expect(names(buried.effects)).toEqual([]);
  const stunned = held(0);
  stunned.apply(stun, "manual", 0);
  expect(names(stunned.effects)).toEqual(["Stun"]);
  for (const fight of [held("manual"), held(0, { kind: "library", id: 4, revision: 1 })]) {
    expect(fight.effects.applications[0].snapshot).not.toHaveProperty("endsWhen");
    fight.apply(stun, "manual", 0);
    fight.roster({ type: "bury", instanceId: 0 });
    expect(names(fight.effects)).toEqual(["Grappled", "Stun"]);
  }
});

const nextTurnOf = { kind: "nextTurn", anchor: "source", boundary: "end" } as const;

test("a buried source with two turns keeps timing at both positions and rounds at the main one only", () => {
  // 20 source, 19 target, 18 other, then the source again at 5.
  const fight = table();
  fight.extraTurn(0, 5);
  fight.until(1, 1);
  fight.apply({ name: "Ward", duration: { kind: "rounds", count: 2, anchor: "source", boundary: "start" } }, 0, 1);
  fight.apply({ name: "Curse", saves: [{ ...save, anchor: "source" }] }, 0, 1);
  fight.roster({ type: "bury", instanceId: 0 });
  expect(fight.board.roster.schedule.remaining).toEqual(["actor:2"]);
  const due = () => fight.effects.pending.filter(p => p.reason === "repeat").length;
  const ward = () => projectEffects(fight.effects, 1).effects.find(e => e.snapshot.name === "Ward")?.remaining;
  expect([due(), ward()]).toEqual([0, 2]);
  fight.reload();
  // Wrapping past 5 and 20 asks at both, with one round gone.
  fight.until(2, 1);
  expect([due(), ward()]).toEqual([2, 1]);
  expect(new Set(fight.effects.pending.map(p => p.turn?.slotId))).toEqual(new Set(["extra:0", "actor:0"]));
  fight.until(3, 1);
  expect([due(), ward()]).toEqual([4, undefined]);
});

test("burying an actor on the extra turn ends that turn once and hands over once", () => {
  const fight = table();
  fight.extraTurn(0, 18);
  fight.apply({ name: "Mark", duration: nextTurnOf }, 0, 1);
  for (let i = 0; i < 3; i++) fight.advance();
  expect(currentSlot(fight.board)?.id).toBe("extra:0");
  expect(fight.remaining(1)).toBe(1);
  fight.roster({ type: "bury", instanceId: 0 });
  // The extra turn was the last of round 1, so its end expired the mark and the round wrapped.
  expect([fight.board.currentRound, currentSlot(fight.board)?.id]).toEqual([2, "actor:1"]);
  expect(fight.remaining(1)).toBeUndefined();
});

test("a source that dies between its turns still expires a next-turn effect at the later one", () => {
  const fight = table();
  fight.extraTurn(0, 18);
  fight.until(1, 1);
  fight.apply({ name: "Mark", duration: nextTurnOf }, 0, 1);
  fight.roster({ type: "bury", instanceId: 0 });
  fight.advance();
  expect(fight.remaining(1)).toBe(1);
  fight.advance();
  expect(fight.board.currentRound).toBe(2);
  expect(fight.remaining(1)).toBeUndefined();
});

test("a dead source without a score is passed after a negative total, not at it", () => {
  const initial = state(4, { entityStates: [10, -1, 0, 0].map((initiative, instanceId) =>
    ({ ...state(1).entityStates[0], instanceId, templateId: 100 + instanceId, initiative, initiativeEntered: instanceId < 2 })) });
  const board = normalizeRoster(initial);
  board.roster.blanksLast = true;
  let effects = changeEffects(normalizeEffects(board), board, { type: "apply", source: 2, targets: [{ instanceId: 0 }],
    preset: { name: "Mark", duration: { kind: "nextTurn", anchor: "source", boundary: "start" } } })!;
  const buried = applyRosterChange(board, { type: "bury", instanceId: 2 })!;
  effects = reconcileEffects(effects, board, buried);
  let current = buried;
  const live = [];
  for (let i = 0; i < 2; i++) {
    const [, start] = scheduledBoundaries(current, { type: "advance" });
    effects = triggerBoundary(effects, start, start.board);
    current = start.board;
    live.push([currentSlot(current)?.id, effects.applications.length]);
  }
  expect(live).toEqual([["actor:1", 1], ["actor:3", 0]]);
});

test("an insert after the acting turn drops in initiative does not pass a dead source it never reached", () => {
  const fight = table(4);
  fight.roster({ type: "park", memberIds: [3] });
  fight.until(2, 0);
  fight.apply({ name: "Ward", duration: { kind: "nextTurn", anchor: "source", boundary: "start" } }, 1, 2);
  fight.roster({ type: "bury", instanceId: 1 });
  fight.roster({ type: "initiative", instanceId: 0, initiative: 10 });
  fight.roster({ type: "deploy", memberIds: [3], timing: "actNext", hidden: false });
  fight.advance();
  expect(currentSlot(fight.board)?.id).toBe("actor:3");
  expect(fight.effects.applications).toHaveLength(1);
  fight.advance();
  expect(currentSlot(fight.board)?.id).toBe("actor:2");
  expect(fight.effects.applications).toEqual([]);
});

test("a turn owed from above does not pass a dead source tied behind someone still waiting", () => {
  const fight = table(5);
  fight.roster({ type: "initiative", instanceId: 4, initiative: 5 });
  for (const instanceId of [3, 2, 1]) fight.roster({ type: "initiative", instanceId, initiative: 15 });
  fight.until(2, 1);
  fight.apply({ name: "Ward", duration: { kind: "nextTurn", anchor: "source", boundary: "start" } }, 3, 0);
  fight.roster({ type: "bury", instanceId: 3 });
  fight.roster({ type: "initiative", instanceId: 4, initiative: 18 });
  const left = [];
  for (let turn = 0; turn < 3; turn++) {
    fight.advance();
    left.push([currentSlot(fight.board)?.id, fight.effects.applications.length]);
  }
  expect(left).toEqual([["actor:4", 1], ["actor:2", 1], ["actor:0", 0]]);
});
