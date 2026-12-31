import { describe, expect, test } from "vitest";
import type { PcSpellId } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "./pcResources.js";
import { growth } from "./pcPaladin/fixtures.testSupport.js";
import { pcPlantGrowth, pcPlantGrowthTime } from "./pcPlantGrowth.js";
import { validatePcSheetCommand } from "./pcSheetValidation.js";

function casting(source?: "PHB" | "XPHB") {
  const pc = growth(source);
  const cast = { sourceId: pc.build.spellSources[0].id, spellId: "growth" as PcSpellId, payment: { kind: "slot", poolId: "slot:3" } } as const;
  const command = { kind: "cast", ...cast, expected: pc.revisions } as const;
  return { pc, command };
}

describe("Plant Growth casting time", () => {
  test.each(["PHB", "XPHB"] as const)("%s supports old action commands, Overgrowth and completed Enrichment", source => {
    const { pc, command } = casting(source);
    for (const choice of [undefined, "overgrowth", "enrichment"] as const) {
      const request = { ...command, ...(choice && { plantGrowth: choice }) };
      expect(validatePcSheetCommand(request).ok).toBe(true);
      const completed = applyPcSheetCommand(pc, request);
      if (!completed.ok) throw new Error(JSON.stringify(completed.issue));
      expect(pcPlantGrowthTime(choice)).toBe(choice === "enrichment" ? "8 hours" : "1 action");
      expect(completed.change.play?.spent["slot:3"]).toBe(1);
    }
  });

  test("no casting choice for an unrelated spell, local copy or unavailable printing", () => {
    const { pc, command } = casting();
    const spell = pc.calculated.spells.find(row => row.id === command.spellId)!;
    expect(pcPlantGrowth({ ...spell, spellId: undefined })).toBe(false);
    expect(pcPlantGrowth({ ...spell, unpublished: true })).toBe(false);
    expect(pcPlantGrowth({ ...spell, source: "Other" })).toBe(false);
    expect(validatePcSheetCommand({ ...command, plantGrowth: "instant" }).ok).toBe(false);
    expect(applyPcSheetCommand(pc, { ...command, plantGrowth: "enrichment", spellId: "smite" as PcSpellId }).ok).toBe(false);
    expect(applyPcSheetCommand(pc, { ...command, plantGrowth: "overgrowth" }, { printingChanged: true }).ok).toBe(false);
  });
});
