import { describe, expect, test } from "vitest";
import type { PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcClassId, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { enterPaladinRound } from "shared/domain/encounters/dnd5e/pcPaladin/clock.js";
import { carryPaladinHp } from "shared/domain/encounters/dnd5e/pcPaladin/vampiric.js";
import { applyRosterChange, normalizeRoster } from "shared/domain/encounters/dnd5e/combat/roster.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { entity, state, withExtraTurn } from "shared/domain/encounters/dnd5e/testSupport.js";
import { FieldReplay } from "./history/fieldReplay.js";
import { paladinChange, restorePaladinState, planPaladinChanges, type PaladinChange } from "./history/paladinHistory.js";
import { paladinBoardEffects, paladinBoundary } from "./paladinBoard.js";

const member = { instanceId: 7, currentHp: 17, maxHp: 22, tempHp: 3, conditions: null, deathSaveFailures: 0 };
const owner = "paladin" as PcClassId;
const shield = { name: "Divine Shield", detail: "Immune", rounds: 1, revision: 7 };
const prayer = { name: "Guided Prayer", detail: "Advantage", rounds: 2, revision: 6 };
const focus = { name: "Aura of Vitality", detail: "Pulse", rounds: 10, focus: true, pulse: false };
const start = { outgoing: [2], incoming: [7, 8] };
const end = { outgoing: start.incoming, incoming: start.outgoing };
const sheet = (state: Partial<PaladinState> = {}): PcPlayState => ({ ...initialPcPlayState(), paladin: { owner, ...state } });
const stand = (play: PcPlayState, buildRevision = 5) => ({ play, buildRevision });

function replayChanges(stands: Map<number, ReturnType<typeof stand>> | undefined, range: { paladin: PaladinChange[] }[], redo: boolean) {
  const replay = new FieldReplay(redo ? "redo" : "undo");
  const actions = range.map((row, index) => ({ ...row, operationId: "op" + index }));
  const plan = planPaladinChanges(stands, redo ? actions : actions.reverse(), replay);
  return typeof plan === "string" || !replay.resolve() ? undefined : plan();
}

describe("Bound Paladin timing", () => {
  test.each([false, true])("a precombat minute lasts ten complete rounds with an extra slot %s", extra => {
    const setup = normalizeRoster(state(1, { phase: "setup", currentRound: 0,
      entityStates: [entity({ instanceId: 0, initiative: 8, initiativeEntered: true })] }));
    let board = extra ? withExtraTurn(setup, 0, 14) : setup;
    let play = enterPaladinRound(sheet({ effects: { vow: { rounds: 10 } }, spells: [focus, shield],
      groups: [{ rule: "will", rounds: 10, targets: [] }], protectedFromBanishment: [{ name: "Fiend", rounds: 10 }] }), 0);
    const pc = { ...member, instanceId: 0 };
    const slotsPerRound = extra ? 2 : 1;
    const next = { type: "nextTurn", values: {} } as const;
    const open = { type: "startCombat", values: { blanksLast: true } } as const;
    for (let revision = 1; revision <= 11 * slotsPerRound; revision++) {
      const event = board.currentRound ? next : open;
      const after = structuredClone(board);
      DnD5eEventProcessor.applyEvent(after, event);
      const turn = paladinBoundary(board, after, [event])!;
      play = paladinBoardEffects(play, pc, [event], turn, revision);
      expect(play.paladin?.spells?.some(spell => spell.name === shield.name)).toBe(false);
      const remaining = Math.min(10, 11 - after.currentRound + Number(turn.extra));
      expect(play.paladin?.effects?.vow?.rounds ?? 0).toBe(remaining);
      expect(play.paladin?.spells?.[0]?.rounds ?? 0).toBe(remaining);
      expect(play.paladin?.groups?.[0]?.rounds ?? 0).toBe(remaining);
      expect(play.paladin?.protectedFromBanishment?.[0]?.rounds ?? 0).toBe(remaining);
      board = after;
    }
    expect(board.currentRound).toBe(11);
    expect(play.paladin?.effects?.vow).toBeUndefined();
  });

  test("a grant before the main turn keeps its first round, alongside older effects and a turn-based expiry", () => {
    const active = enterPaladinRound(sheet({ effects: { sense: { rounds: 70 } } }), 4);
    const activated = enterPaladinRound(sheet({ ...active.paladin, spells: [focus, shield], effects: { ...active.paladin?.effects,
      vow: { rounds: 10 }, protect: { rounds: 1 } }, groups: [{ rule: "challenge", targets: [] }] }), 5, true);
    const fresh = paladinBoardEffects(activated, member, [], { ...start, round: 5 }, 2);
    expect(fresh.paladin?.effects).toEqual({ sense: { rounds: 69, countedRound: 5 }, vow: { rounds: 10, countedRound: 5 } });
    expect(fresh.paladin?.spells).toEqual([{ ...focus, countedRound: 5, pulse: true }]);
    expect(fresh.paladin?.groups).toEqual([{ rule: "challenge", targets: [] }]);
    const repeated = paladinBoardEffects(fresh, member, [], { ...start, round: 5 }, 3);
    expect(repeated.paladin?.effects).toEqual(fresh.paladin?.effects);
    const released = enterPaladinRound(repeated);
    expect(released.paladin?.effects).toEqual({ sense: { rounds: 69 }, vow: { rounds: 10 } });
    expect(released.paladin?.spells).toEqual([{ ...focus, pulse: true }]);
    const next = paladinBoardEffects(enterPaladinRound(released, 1), member, [], { ...start, round: 2 }, 4);
    expect(next.paladin?.effects?.vow).toEqual({ rounds: 9, countedRound: 2 });
  });

  test("opening with an extra turn grants the pulse and ends Shield without using a second round", () => {
    const setup = withExtraTurn(normalizeRoster(state(1, { phase: "setup", currentRound: 0,
      entityStates: [entity({ instanceId: 0, initiative: 8, initiativeEntered: true })] })), 0, 14);
    const open = { type: "startCombat", values: { blanksLast: true } } as const;
    const next = { type: "nextTurn", values: {} } as const;
    const extra = structuredClone(setup);
    DnD5eEventProcessor.applyEvent(extra, open);
    const opening = paladinBoundary(setup, extra, [open]);
    expect(opening).toEqual({ outgoing: [], incoming: [0], extra: true, round: 1 });
    const before = sheet({ spells: [shield, focus, prayer], turn: { action: "Attack" }, turnRevision: 4,
      effects: { sense: { rounds: 100 }, protect: { rounds: 1 }, smiteProtection: { rounds: 1 }, djinni: { rounds: 2 } },
      groups: [{ rule: "control", rounds: 14400, targets: [] }], protectedFromBanishment: [{ name: "Fey", rounds: 300 }] });
    const pc = { ...member, instanceId: 0 };
    const after = paladinBoardEffects(before, pc, [open], opening, 5);
    expect(after.paladin?.spells).toEqual([{ ...focus, pulse: true }, { ...prayer, rounds: 1 }]);
    expect(after.paladin?.effects).toEqual({ sense: { rounds: 100 }, djinni: { rounds: 1 } });
    expect(after.paladin?.turn).toEqual({});
    expect(after.paladin?.groups).toEqual(before.paladin?.groups);
    expect(after.paladin?.protectedFromBanishment).toEqual(before.paladin?.protectedFromBanishment);
    const main = structuredClone(extra);
    DnD5eEventProcessor.applyEvent(main, next);
    expect(main.currentRound).toBe(extra.currentRound);
    const boundary = paladinBoundary(extra, main, [next]);
    expect(boundary).toEqual({ outgoing: [0], incoming: [0], extra: false, round: 1 });
    const used = sheet({ ...after.paladin, spells: [focus, { ...prayer, rounds: 1 }], turn: { action: "Dash" } });
    const refreshed = paladinBoardEffects(used, pc, [next], boundary, 7);
    expect(refreshed.paladin?.spells).toEqual([{ ...focus, pulse: true }]);
    expect(refreshed.paladin?.effects).toEqual({ sense: { rounds: 100 } });
    expect(refreshed.paladin?.turn).toEqual({});
    expect(refreshed.paladin?.groups?.[0].rounds).toBe(14400);
    expect(refreshed.paladin?.protectedFromBanishment?.[0].rounds).toBe(300);
    const changes = [{ paladin: [paladinChange(1, 0, stand(used), refreshed)!] }];
    expect(replayChanges(new Map([[1, stand(refreshed)]]), changes, false)?.get(1)).toEqual(used.paladin);
    expect(replayChanges(new Map([[1, stand(used)]]), changes, true)?.get(1)).toEqual(refreshed.paladin);
  });

  test("a roster change begins a new turn only once the acting slot has gone", () => {
    const group = applyRosterChange(normalizeRoster(state(3)), { type: "group", name: "Scouts", memberIds: [0, 1], rollerId: 0 })!;
    const burial = (targetId: number) => ({ type: "moveToGrave", values: { targetId } } as const);
    const survivor = applyRosterChange(group, { type: "bury", instanceId: 0 })!;
    expect(paladinBoundary(group, survivor, [burial(0)])).toBeUndefined();
    const lost = applyRosterChange(survivor, { type: "bury", instanceId: 1 })!;
    const turn = paladinBoundary(survivor, lost, [burial(1)]);
    expect(turn).toEqual({ outgoing: [1], incoming: [2], extra: false, round: lost.currentRound });
    const expired = paladinBoardEffects(sheet({ spells: [shield] }), { ...member, instanceId: 2 }, [burial(1)], turn, 11);
    expect(expired.paladin?.spells).toEqual([]);
  });

  test("the two boundaries for the same group happen once, even without manual action tracking", () => {
    const before = sheet({ spells: [shield, prayer, focus], effects: { elder: { rounds: 6 }, djinni: { rounds: 2 } },
      marks: [{ kind: "Vex", target: "A", rounds: 2 }], groups: [{ rule: "wrath", targets: [], rounds: 10 }] });
    const after = paladinBoardEffects(before, member, [], start, 9);
    expect(after.paladin?.spells).toEqual([{ ...prayer, rounds: 1 }, { ...focus, rounds: 9, pulse: true }]);
    expect(after.paladin?.turn).toBeUndefined();
    expect(after.paladin?.last?.lines).toEqual(["Regain 5 HP on the board"]);
    const next = paladinBoardEffects(after, member, [], { incoming: [7], outgoing: [7] }, 10);
    expect(next.paladin).toMatchObject({ spells: [{ ...focus, rounds: 8, pulse: true }], effects: { elder: { rounds: 4 } },
      marks: [], groups: [{ rounds: 8 }] });
    expect(next.paladin?.effects?.djinni).toBeUndefined();
    expect(before.paladin?.spells).toEqual([shield, prayer, focus]);
  });

  test("end-of-turn effects leave on departure, start-of-turn effects survive a second copy's turn", () => {
    const before = sheet({ turn: { action: "Attack" }, turnRevision: 3, slotCast: true, slotRevision: 4, spells: [shield, { ...prayer, rounds: 1 }],
      effects: { djinni: { rounds: 1 } }, attacks: { count: 2 } });
    const other = paladinBoardEffects(before, member, [], end, 10);
    expect(other.paladin).toMatchObject({ offTurn: true, slotCast: true, turnRevision: 3, spells: [shield] });
    expect(other.paladin?.effects?.djinni).toBeUndefined();
    expect(other.paladin?.attacks).toBeUndefined();
    const same = paladinBoardEffects(other, member, [], { outgoing: [2], incoming: [4] }, 11);
    expect(paladinChange(1, 7, stand(other), same)).toBeUndefined();
    const after = paladinBoardEffects(same, member, [], start, 11);
    expect(after.paladin).toEqual({ owner, turnRevision: 11, turn: {}, spells: [], effects: {} });
  });

  test("each actual hit adds one save and incapacitation ends effects, even between turns", () => {
    const before = sheet({ spells: [focus, shield], effects: { sense: { rounds: 10 }, exalted: { rounds: 7 }, legend: { rounds: 8 } },
      groups: [{ rule: "challenge", targets: [] }] });
    const hit = paladinBoardEffects(before, member, [
      { type: "damage", values: { targetId: 7, amount: 29 } }, { type: "damage", values: { targetId: 8, amount: 3 } },
      { type: "damage", values: { targetId: 7, amount: 64 } }, { type: "damage", values: { targetId: 7, amount: 1 } },
    ], undefined, 8);
    expect(hit.paladin?.spells?.[0].saves).toEqual([14, 30, 10]);
    for (const status of [{ currentHp: 0 }, { conditions: [{ name: "Paralyzed", duration: 2, startedOnRound: 1 }] }, { exhaustion: 6 }]) {
      const disabled = paladinBoardEffects(hit, { ...member, ...status }, [], undefined, 9);
      expect(disabled.paladin).toEqual({ owner, spells: [shield], effects: { legend: { rounds: 8 } }, groups: [] });
      expect(paladinBoardEffects(disabled, member, [], undefined, 10)).toEqual(disabled);
    }
  });

  test.each([50, 52, 57, 60])("Vampiric Blood at a board maximum of %i follows focus through a hit to zero, Undo, Redo and Rewind", maxHp => {
    const spell = { name: "Vampiric Blood", detail: "HP", rounds: 10, revision: 4, focus: true, blood: { above: 0, rank: 1 } };
    const prior = sheet({ bloodMaximum: 60, spells: [spell] });
    const live = { ...member, currentHp: Math.min(maxHp, 57), maxHp, tempHp: 0 };
    const advanced = paladinBoardEffects(prior, live, [], start, 5);
    const down = paladinBoardEffects(advanced, { ...live, currentHp: 0 },
      [{ type: "damage", values: { targetId: member.instanceId, amount: live.currentHp } }], undefined, 6);
    expect(down.paladin?.spells).toEqual([]);
    expect(down.paladin?.bloodReleasedAt).toBe(maxHp > 50 && maxHp < 60 ? maxHp : undefined);
    const hit = { operationId: "hit", paladin: [paladinChange(1, 7, stand(advanced), down)!] };
    const undo = replayChanges(new Map([[1, stand(down)]]), [hit], false)?.get(1);
    const restored = restorePaladinState(down, undo);
    expect(restored).toEqual(advanced);
    expect(restored.paladin?.bloodReleasedAt).toBeUndefined();
    expect(carryPaladinHp(restored, { currentHp: 57, maxHp: 60 })).toMatchObject({ currentHp: 50, maxHp: 50 });
    const redo = replayChanges(new Map([[1, stand(restored)]]), [hit], true)?.get(1);
    expect(restorePaladinState(restored, redo)).toEqual(down);

    const turn = { operationId: "turn", paladin: [paladinChange(1, 7, stand(prior), advanced)!] };
    const rewind = (play: PcPlayState) => {
      const replay = new FieldReplay("rewind");
      const plan = planPaladinChanges(new Map([[1, stand(play)]]), [hit, turn], replay);
      if (typeof plan === "string" || !replay.resolve()) throw new Error("Expected a reversible hit.");
      return restorePaladinState(play, plan().get(1));
    };
    expect(rewind(down)).toEqual(prior);
    const changed = sheet({ ...down.paladin, bloodMaximum: 70, bloodReleasedAt: 65 });
    expect(rewind(changed)).toEqual(changed);
    expect(carryPaladinHp(changed, { currentHp: 64, maxHp: 66 })).toMatchObject({ currentHp: 64, maxHp: 66 });
    const recast = sheet({ spells: [{ ...spell, revision: 8 }], bloodMaximum: 72 });
    expect(rewind(recast)).toEqual(recast);
  });

  test("a rewind through a free reaction and expiry is ordered, guarded and private", () => {
    const before = sheet({ element: "cold", spells: [focus] });
    const after = sheet({ element: "cold", spells: [focus, shield] });
    const expired = paladinBoardEffects(after, member, [], start, 8);
    const cast = paladinChange(1, 7, stand(before), after, "reaction")!;
    const change = paladinChange(1, 7, stand(after), expired)!;
    expect(JSON.stringify(change)).not.toContain("element");
    const range = [{ paladin: [cast] }, { paladin: [change] }];
    const undo = replayChanges(new Map([[1, stand(expired)]]), range, false)!;
    expect(restorePaladinState(expired, undo.get(1))).toEqual(before);
    const redo = replayChanges(new Map([[1, stand(before)]]), range, true)!;
    expect(restorePaladinState(before, redo.get(1))).toEqual(expired);
    const newer = sheet({ spells: [...expired.paladin!.spells!, { ...shield, revision: 11 }] });
    expect(replayChanges(new Map([[1, stand(newer)]]), range, false)).toBeUndefined();
    expect(replayChanges(new Map([[1, stand(expired, 6)]]), range, false)).toBeUndefined();
    expect(replayChanges(undefined, range, false)).toBeUndefined();
  });

  test.each([false, true])("placement and a missed turn count only the boundaries that have passed, group %s", grouped => {
    const first = normalizeRoster(state(3));
    let before = grouped ? applyRosterChange(first, { type: "group", name: "Pair", memberIds: [1, 2], rollerId: 1 })! : first;
    let play = enterPaladinRound(sheet({ turn: { action: "Attack" }, spells: [shield, prayer, focus],
      effects: { vow: { rounds: 10 }, elder: { rounds: 10 } } }), before.currentRound);
    const apply = (event: DnD5eEncounterEvent) => {
      const after = structuredClone(before);
      DnD5eEventProcessor.applyEvent(after, event);
      const member = after.entityStates.find(row => row.instanceId === 1)!;
      play = paladinBoardEffects(play, member, [event], paladinBoundary(before, after, [event]), 12, { before, after });
      before = after;
      return play.paladin!;
    };
    const placed = apply({ type: "moveToGrave", values: { targetId: 1 } });
    expect(placed.buried).toMatchObject([{ instanceId: 1 }]);
    expect(placed.spells?.map(row => row.name)).toContain(shield.name);
    expect(enterPaladinRound(play).paladin?.buried).toBeUndefined();
    const passed = apply({ type: "nextTurn", values: {} });
    expect(passed.spells?.some(row => row.name === shield.name)).toBe(false);
    expect(passed.spells?.some(row => row.name === prayer.name)).toBe(grouped);
    expect(passed.spells?.find(row => row.focus)?.pulse).toBe(false);
    expect(passed.turn).toEqual({ action: "Attack" });
    expect(passed.last).toBeUndefined();
    expect(apply({ type: "nextTurn", values: {} }).spells?.some(row => row.name === prayer.name)).toBe(false);
    expect(apply({ type: "nextTurn", values: {} }).effects?.vow?.rounds).toBe(9);
  });

  test("an action after a turn that refreshed an already empty tracker belongs to that turn", () => {
    const before = sheet({ turn: {}, turnRevision: 6 });
    const after = paladinBoardEffects(before, member, [], start, 7);
    const range = [{ paladin: [paladinChange(1, 7, stand(before), after)!] }];
    const spent = sheet({ turn: { action: "Attack" }, turnRevision: 7 });
    expect(replayChanges(new Map([[1, stand(spent)]]), range, false)?.has(1)).toBe(false);
    expect(replayChanges(new Map([[1, stand(after)]]), range, false)?.get(1)).toEqual(before.paladin);
  });
});
