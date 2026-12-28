import { describe, expect, test } from "vitest";
import type { PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcClassId, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { FieldReplay } from "./fieldReplay.js";
import { paladinChange, planPaladinChanges, restorePaladinState, type PaladinChange } from "./paladinHistory.js";

const owner = "paladin" as PcClassId;
const shield = { name: "Divine Shield", detail: "Immune", rounds: 1, revision: 11 };
const guided = { name: "Guided Prayer", detail: "+17 HP", rounds: 2, revision: 12 };
const favor = { name: "Divine Favor", detail: "1d4", rounds: 3 };
const build = 4;
const view = (state: Partial<PaladinState>) => ({ ...initialPcPlayState(), paladin: { owner, ...state } });

function receiptFor(before: PcPlayState, next: PcPlayState, buildRevision: number) {
  return paladinChange(1, 0, { play: before, buildRevision }, next, "reaction");
}

function reverse(play: PcPlayState, buildRevision: number, casts: PaladinChange[], redo: boolean) {
  const replay = new FieldReplay(redo ? "redo" : "rewind");
  const plan = planPaladinChanges(new Map([[1, { play, buildRevision }]]),
    [{ paladin: casts, operationId: "cast" }], replay);
  if (typeof plan === "string" || !replay.resolve()) throw new Error("Reversal refused");
  return restorePaladinState(play, plan().get(1));
}

describe("Paladin reaction history", () => {
  test("later notes, an answered save and a changed effect leave an unrelated tick reversible", () => {
    const focus = { ...favor, focus: true, revision: 9 };
    const before = view({ effects: { sense: { rounds: 10 }, peace: { rounds: 5 } }, spells: [focus] });
    const after = view({ effects: { sense: { rounds: 9 }, peace: { rounds: 4 } }, spells: [{ ...focus, saves: [10] }] });
    const action = paladinChange(1, 0, { play: before, buildRevision: build }, after)!;
    const edited = view({ spells: [{ ...focus, saves: [] }], effects: { ...after.paladin.effects, peace: { rounds: 10 } },
      last: { rule: "casting", title: "Save passed", lines: [] } });
    const replay = new FieldReplay("undo");
    const plan = planPaladinChanges(new Map([[1, { play: edited, buildRevision: build }]]),
      [{ paladin: [action], operationId: "turn" }], replay);
    if (typeof plan === "string" || !replay.resolve()) throw new Error("Reversal refused");
    expect(plan().get(1)).toEqual({ ...edited.paladin, effects: { sense: { rounds: 10 }, peace: { rounds: 10 } } });
    expect(replay.keptFields().map(row => row.key).sort()).toEqual(["paladin/effect/peace", "paladin/saves/Divine Favor/9"]);
  });

  test("an older mismatch discards tentative newer edits to the same field across the range", () => {
    const effect = (rounds: number) => view({ effects: { sense: { rounds } } });
    const tick = (rounds: number) => paladinChange(1, 0, { play: effect(rounds), buildRevision: build }, effect(rounds - 1))!;
    const holds = new Map([[1, { play: effect(8), buildRevision: build }]]);
    const rewind = new FieldReplay("rewind");
    const plan = planPaladinChanges(holds, [{ operationId: "new", paladin: [tick(9)] }, { operationId: "old", paladin: [tick(20)] }], rewind);
    if (typeof plan === "string" || !rewind.resolve()) throw new Error("Reversal refused");
    expect(plan().size).toBe(0);
    expect(rewind.keptFields()).toEqual([{ entityId: 1, key: "paladin/effect/sense" }]);
  });

  test("a free cast round-trips its exact roll and mount healing with no pool, even as the first effect", () => {
    const empty = initialPcPlayState();
    const free = view({ spells: [shield] });
    const cast = receiptFor(empty, free, build)!;
    expect(cast.after.slotCast).toBeUndefined();
    const undone = reverse(free, build, [cast], false);
    expect(undone).toEqual(empty);
    expect(reverse(undone, build, [cast], true)).toEqual(free);

    const steed = { form: "Mare", type: "Fey", hp: 3, rank: 2, riding: true, used: false, diceSpent: 1 } as const;
    const mounted = view({ steed, spells: [favor] });
    const healed = view({ steed: { ...steed, hp: 20 }, spells: [favor, guided] });
    const receipt = receiptFor(mounted, healed, build)!;
    const undo = reverse(healed, build, [receipt], false);
    expect(undo).toEqual(mounted);
    expect(reverse(undo, build, [receipt], true)).toEqual(healed);
    const hurt = view({ steed: { ...steed, hp: 18 }, spells: [guided, favor], element: "cold" });
    expect(reverse(hurt, build, [receipt], false)).toBe(hurt);
  });

  test("a paid correction leaves later actions, spells, turns, subclasses and newer payments alone", () => {
    const before = view({ turn: {}, turnRevision: 7 });
    const after = view({ ...before.paladin, spells: [shield], slotCast: true, slotRevision: 11 });
    const cast = receiptFor(before, after, build)!;
    const later = view({ ...after.paladin, spells: [shield, favor], turn: { action: "Attack" } });
    const undo = reverse(later, build, [cast], false);
    expect(undo).toBe(later);
    const other = view({ ...after.paladin, spells: [{ ...shield, revision: 13 }], slotRevision: 13 });
    expect(reverse(other, build, [cast], false)).toBe(other);
    const next = view({ ...after.paladin, turnRevision: 15 });
    expect(reverse(next, build, [cast], false)).toBe(next);
    expect(reverse(after, build + 1, [cast], false)).toBe(after);
    expect(receiptFor(before, { ...before, spent: { "slot:4": 1 } }, build)).toBeUndefined();
  });

  test("a private attack before a paid Shield keeps its payment but cannot preserve a later retained Shield", () => {
    const one = view({ turn: {}, turnRevision: 1 });
    const two = view({ turn: {}, turnRevision: 2 });
    const attacked = view({ turn: { action: "Attack" }, turnRevision: 2 });
    const paid = view({ ...attacked.paladin, slotCast: true, slotRevision: 11, spells: [shield] });
    const expired = view({ turn: {}, turnRevision: 12, spells: [] });
    const retained = view({ ...expired.paladin, spells: [{ ...shield, revision: 13 }] });
    const automatic = (before: PcPlayState, after: PcPlayState) => paladinChange(1, 0, { play: before, buildRevision: build }, after)!;
    const replay = new FieldReplay("rewind");
    const ordered = [
      { operationId: "retained", paladin: [receiptFor(expired, retained, build)!] },
      { operationId: "expire", paladin: [automatic(paid, expired)] },
      { operationId: "paid", paladin: [receiptFor(attacked, paid, build)!] },
      { operationId: "start", paladin: [automatic(one, two)] },
    ];
    const plan = planPaladinChanges(new Map([[1, { play: retained, buildRevision: build }]]), ordered, replay);
    if (typeof plan === "string" || !replay.resolve()) throw new Error("Reversal refused");
    expect(replay.payment(1, "paid").kept).toBe(true);
    expect(replay.payment(1, "retained").kept).toBe(false);
    const rewind = restorePaladinState(retained, plan().get(1));
    expect(rewind.paladin?.spells).toEqual([]);
    expect(rewind.paladin?.turnRevision).toBe(12);
  });

  test("a lost concentration effect can only be restored while no other focus has taken its place", () => {
    const old = { name: "Aura of Vitality", detail: "heal", focus: true, rounds: 5 };
    const before = view({ spells: [old] });
    const after = view({ spells: [] });
    const cast = receiptFor(before, after, build)!;
    expect(reverse(after, build, [cast], false)).toEqual(before);
    const replacement = view({ spells: [{ ...old, name: "Consecration" }] });
    expect(reverse(replacement, build, [cast], false)).toBe(replacement);
  });
});
