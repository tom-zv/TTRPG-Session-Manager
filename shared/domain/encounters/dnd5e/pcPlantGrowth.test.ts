import { describe, expect, test } from "vitest";
import type { PcSpellId } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "./pcResources.js";
import { growth, plan, step } from "./pcPaladin/fixtures.testSupport.js";
import { pcPlantGrowth, pcPlantGrowthTime } from "./pcPlantGrowth.js";
import { validatePcSheetCommand } from "./pcSheetValidation.js";

function casting(source?: "PHB" | "XPHB") {
  const elder = step(growth(source), { kind: "capstone", rule: "elder", mode: "activate" });
  const pc = step(elder, { kind: "turn", step: "start" });
  pc.play.paladin!.spells = [{ name: "Aura of Vitality", detail: "Aura", rounds: 10, focus: true }];
  const cast = { sourceId: pc.build.spellSources[0].id, spellId: "growth" as PcSpellId, payment: { kind: "slot", poolId: "slot:3" } } as const;
  const command = { kind: "cast", ...cast, expected: pc.revisions } as const;
  return { pc, cast, command };
}

describe("Plant Growth casting time", () => {
  test.each(["PHB", "XPHB"] as const)("%s supports old action commands, Overgrowth and completed Enrichment", source => {
    const { pc, command } = casting(source);
    for (const choice of [undefined, "overgrowth", "enrichment"] as const) {
      const request = { ...command, ...(choice && { plantGrowth: choice }) };
      expect(validatePcSheetCommand(request).ok).toBe(true);
      const completed = applyPcSheetCommand(pc, request);
      if (!completed.ok) throw new Error(JSON.stringify(completed.issue));
      const enrichment = choice === "enrichment";
      expect(pcPlantGrowthTime(choice)).toBe(enrichment ? "8 hours" : "1 action");
      expect(completed.change.play?.paladin?.spells).toHaveLength(enrichment ? 0 : 1);
      expect(completed.change.play?.paladin?.turn?.action).toBe("Plant Growth");
      expect(completed.change.play?.spent["slot:3"]).toBe(1);
    }
  });

  test("Elder Champion can hasten only Overgrowth and never bypass the spell or slot check", () => {
    const { pc, cast } = casting();
    const action = { kind: "swift", cast: { ...cast, plantGrowth: "overgrowth" } } as const;
    expect(validatePcSheetCommand({ kind: "paladin", action, expected: pc.revisions }).ok).toBe(true);
    const swift = step(pc, action);
    expect(swift.play.paladin?.turn?.["bonus action"]).toBeDefined();
    expect(swift.play.paladin?.turn?.action).toBeUndefined();
    expect(swift.play.paladin?.spells).toHaveLength(1);
    expect(swift.play.spent["slot:3"]).toBe(1);
    expect(plan(pc, { kind: "swift", cast: { ...cast, plantGrowth: "enrichment" } }).ok).toBe(false);
    expect(plan(pc, { kind: "swift", cast: { ...cast, payment: { kind: "slot", poolId: "slot:2" } } }).ok).toBe(false);
    expect(validatePcSheetCommand({ kind: "paladin", action: { ...action, cast: { ...cast, plantGrowth: "swift" } }, expected: pc.revisions }).ok).toBe(false);
  });

  test("no casting choice for an unrelated spell, local copy or unavailable printing", () => {
    const { pc, command } = casting();
    const spell = pc.calculated.spells.find(row => row.id === command.spellId)!;
    expect(pcPlantGrowth({ ...spell, spellId: undefined })).toBe(false);
    expect(pcPlantGrowth({ ...spell, paladinCastOnly: true })).toBe(false);
    expect(pcPlantGrowth({ ...spell, source: "Other" })).toBe(false);
    expect(validatePcSheetCommand({ ...command, plantGrowth: "instant" }).ok).toBe(false);
    expect(applyPcSheetCommand(pc, { ...command, plantGrowth: "enrichment", spellId: "smite" as PcSpellId }).ok).toBe(false);
    expect(applyPcSheetCommand(pc, { ...command, plantGrowth: "overgrowth" }, { paladinPrintingAvailable: false }).ok).toBe(false);
  });
});
