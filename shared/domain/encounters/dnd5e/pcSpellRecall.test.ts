import { describe, expect, test, vi } from "vitest";
import type { PcCastingPayment, PcClassId, PcFeatureId, PcPoolId, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { pcCastingFixture } from "./pcCastingFixtures.testSupport.js";
import { applyPcSheetCommand, previewPcSheetCommand } from "./pcResources.js";
import { pcReconcileRecall, pcResolveSpellRecall, pcSpellRecall, SPELL_RECALL_MARK } from "./pcSpellRecall.js";
import { projectPcSheet } from "./pcSheet.js";

function eligible(grant: Parameters<typeof pcCastingFixture>[0]) {
  const sheet = pcCastingFixture(grant);
  const [entry] = sheet.build.classes;
  if (entry.spellcasting === "full") entry.level = 19;
  else sheet.build.classes.push({ id: "wiz" as PcClassId, level: 19 - entry.level, origin: { name: "Wizard" }, spellcasting: "full", hitDie: 6 });
  const name = "Boon of Spell Recall";
  sheet.build.features.push({
    id: "recall" as PcFeatureId, category: "feat", name, choices: [], paragraphs: [], source: { name, applied: [SPELL_RECALL_MARK] },
  });
  sheet.context.capabilities.commands.push("spendPool");
  return projectPcSheet({ ...sheet, inventory: sheet.inventory.items });
}

function cast(sheet: PcSheet, payment: PcCastingPayment): PcSheetCommand {
  const { id, sourceId } = sheet.calculated.spells[0];
  const { build, play } = sheet.revisions;
  return { kind: "cast", spellId: id, sourceId, payment, expected: { build, play } };
}

describe("Boon of Spell Recall (XPHB p. 211)", () => {
  test("an upcast compares the d4 with the paid slot. No roll or fabricated outcome for previews or refusals", () => {
    const sheet = eligible("rote");
    const command = cast(sheet, { kind: "slot", poolId: "slot:4" });
    const rollDie = vi.fn(() => 4);
    const preview = previewPcSheetCommand(sheet, command);
    expect(preview).toMatchObject({ ok: true, change: { play: { spent: { "slot:4": 1 } } } });
    expect(preview).not.toHaveProperty("change.play.spellRecall");
    const options = { rollDie };
    expect(applyPcSheetCommand(sheet, cast(sheet, { kind: "slot", poolId: "slot:10" }), options).ok).toBe(false);
    expect(applyPcSheetCommand({ ...sheet, revisions: { ...sheet.revisions, play: 1 } }, command, options).ok).toBe(false);
    expect(rollDie).not.toHaveBeenCalled();
    const result = applyPcSheetCommand(sheet, command, options);
    expect(result).toMatchObject({ ok: true, cast: { castLevel: 4, slotExpended: false },
      change: { play: { spellRecall: { roll: 4, slotLevel: 4, retained: true, revision: 1 } } } });
    if (!result.ok) throw new Error("Cast refused");
    expect(result.change.play?.spent).toEqual({});
    expect(applyPcSheetCommand({ ...sheet, revisions: result.revisions }, command, options).ok).toBe(false);
    expect(rollDie.mock.calls).toEqual([[4]]);
    rollDie.mockReturnValue(1);
    expect(applyPcSheetCommand(sheet, command, options)).toMatchObject({ ok: true, cast: { slotExpended: true }, change: {
      play: { spent: { "slot:4": 1 }, spellRecall: { roll: 1, slotLevel: 4, retained: false } },
    } });
    expect(rollDie.mock.calls).toEqual([[4], [4]]);
  });

  test("spending without casting, cantrips, free spells, rituals, charges and a fifth-level slot never roll", () => {
    const rollDie = vi.fn(() => 1);
    const sheet = eligible("rote");
    const command = (from: PcSheet, plan: PcSheetCommand) => {
      const result = applyPcSheetCommand(from, plan, { rollDie });
      expect(result).toMatchObject({ ok: true });
      expect(result).not.toHaveProperty("change.play.spellRecall");
    };
    command(sheet, { kind: "spendPool", amount: 1, poolId: "slot:1", expected: sheet.revisions });
    command(sheet, cast(sheet, { kind: "slot", poolId: "slot:5" }));
    command(sheet, cast(sheet, { kind: "atWill" }));
    const cantrip = eligible("rote");
    const source = cantrip.build.spellSources[0];
    source.spells[0] = { id: source.spells[0].id, name: "Light", level: 0, availability: "alwaysPrepared" };
    command(cantrip, cast(cantrip, { kind: "atWill" }));
    const ritual = eligible("wild");
    command(ritual, cast(ritual, { kind: "ritual" }));
    const free = eligible("gnome");
    command(free, cast(free, { kind: "freeUse", poolId: free.calculated.spells[0].rights!.poolId! }));
    const charge = eligible("shadow");
    command(charge, cast(charge, { kind: "resource", poolId: charge.calculated.spells[0].rights!.poolId! }));
    expect(rollDie).not.toHaveBeenCalled();
  });

  test("a Warlock with Spellcasting keeps the Pact slot and still pays the invocation once", () => {
    const sheet = eligible("fates");
    const slot = "pact:caster" as PcPoolId;
    const payment = cast(sheet, { kind: "slot", poolId: slot });
    const rollDie = vi.fn(() => 2);
    const result = applyPcSheetCommand(sheet, payment, { rollDie });
    if (!result.ok) throw new Error("Cast refused");
    const play = result.change.play!;
    expect(play.spent).toEqual({ [sheet.build.pools[0].id]: 1 });
    expect(result.cast).toMatchObject({ castLevel: 2, slotExpended: false });
    expect(rollDie.mock.calls).toEqual([[4]]);
    sheet.build.classes.pop();
    sheet.build.classes[0].level = 19;
    expect(pcSpellRecall(sheet.build)).toBe("unmet");
    expect(pcReconcileRecall(sheet.build, play)).not.toHaveProperty("spellRecall");
    sheet.build.features.at(-1)!.source.applied = [];
    expect(pcSpellRecall(sheet.build)).toBeUndefined();
  });

  test("a restricted slot restores only the actual pool, preserving a standard spent slot of the same rank", () => {
    const sheet = eligible("rote");
    const before = { ...sheet.play, spent: { "slot:4": 2 } };
    const slot = sheet.calculated.pools.find(pool => pool.id === "slot:4")!;
    const id = "slot:innervate" as PcPoolId;
    const play = pcResolveSpellRecall(sheet.build, before, { ...before, spent: { ...before.spent, [id]: 1 } },
      { ...slot, id, slotFor: [sheet.calculated.spells[0].id] }, 42, undefined, () => 4);
    expect(play.spent).toEqual(before.spent);
    expect(play.spellRecall).toEqual({ revision: 42, slotLevel: 4, roll: 4, retained: true });
  });
});
