import { describe, expect, test } from "vitest";
import type { PcBuild, PcClassId, PcFeature, PcFeatureId, PcManualPoolId, PcPlayState, PcSheet, PcSheetCommand, PcSheetCommandKind } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { applyPcSheetCommand, PERSISTENT_VITALS_COMMANDS } from "./pcResources.js";
import { initialPcBuild, initialPcPlayState, projectPcSheet } from "./pcSheet.js";

const ENTITY: DnD5eEntityDetails = {
  templateId: 1, name: "Vex", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 30, ac: 12,
  abilityScores: { str: 8, dex: 14, con: 12, int: 10, wis: 10, cha: 18 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};

const WARLOCK = "warlock" as PcClassId;
const WIZARD = "wizard" as PcClassId;
const CUNNING_POOL = "pool-cunning" as PcManualPoolId;
const MASTER_POOL = "pool-master" as PcManualPoolId;

function warlockSheet({
  level, spent = {}, wizardLevel = 0, cunningMark = "effect.pactRecovery=half",
  eldritchMaster = false, elder2014 = false, bound = false,
}: {
  level: number;
  spent?: PcPlayState["spent"];
  wizardLevel?: number;
  cunningMark?: string | null;
  eldritchMaster?: boolean;
  elder2014?: boolean;
  bound?: boolean;
}): PcSheet {
  const classes: PcBuild["classes"] = [
    {
      id: WARLOCK, origin: { name: "Warlock", book: elder2014 ? "PHB" : "XPHB", catalogId: 10, catalogRevision: 1, choices: [] },
      level, hitDie: 8, rules: { spellcasting: { ability: "cha", progression: "pact", preparation: elder2014 ? "known" : "prepared" } },
    },
    ...(wizardLevel > 0 ? [{
      id: WIZARD, origin: { name: "Wizard", book: "XPHB", catalogId: 20, catalogRevision: 1, choices: [] },
      level: wizardLevel, hitDie: 6 as const, rules: { spellcasting: { ability: "int" as const, progression: "full" as const, preparation: "prepared" as const } },
    }] : []),
  ];
  const features: PcFeature[] = [];
  const pools: PcBuild["pools"] = [];
  if (!elder2014) {
    const source = { name: "Magical Cunning", book: "XPHB", catalogId: 11, ...(cunningMark ? { applied: [cunningMark] } : {}) };
    features.push({ id: "feat-cunning" as PcFeatureId, name: "Magical Cunning", category: "class", classId: WARLOCK, level: 2, poolIds: [CUNNING_POOL], source, choices: [], paragraphs: [] });
    pools.push({ id: CUNNING_POOL, label: "Magical Cunning", resourceKey: "magical-cunning", capacity: 0, scaling: { kind: "fixed", amount: 1, classId: WARLOCK }, source, recovery: [{ on: "long", kind: "all" }] });
    if (eldritchMaster) {
      features.push({
        id: "feat-master" as PcFeatureId, name: "Eldritch Master", category: "class", classId: WARLOCK, level: 20,
        source: { name: "Eldritch Master", book: "XPHB", catalogId: 12, applied: ["effect.pactRecovery=all"] }, choices: [], paragraphs: [],
      });
    }
  } else {
    const source = { name: "Eldritch Master", book: "PHB", catalogId: 13, applied: ["effect.pactRecovery=all"] };
    features.push({ id: "feat-master-14" as PcFeatureId, name: "Eldritch Master", category: "class", classId: WARLOCK, level: 20, poolIds: [MASTER_POOL], source, choices: [], paragraphs: [] });
    pools.push({ id: MASTER_POOL, label: "Eldritch Master", resourceKey: "eldritch-master", capacity: 0, scaling: { kind: "fixed", amount: 1, classId: WARLOCK }, source, recovery: [{ on: "long", kind: "all" }] });
  }
  const build: PcBuild = { ...initialPcBuild(ENTITY), startingClassId: WARLOCK, classes, features, pools };
  const commands = ["spendPool", "restorePool", "rest", "recoverPactSlots"] as PcSheetCommandKind[];
  const authority: PcSheet["context"]["authority"] = bound ? {
    kind: "live", encounterId: 1, instanceId: 1, operationVersion: 1,
    vitals: { currentHp: 10, maxHp: 10, tempHp: 0, conditions: [], exhaustion: 0 },
    combat: { conditions: [], deathSaveSuccesses: 0, deathSaveFailures: 0, isConcentrating: false, reactionSpent: false },
  } : { kind: "persistent" };
  return projectPcSheet({
    entity: ENTITY, build, play: { ...initialPcPlayState(), spent }, currentHp: 10,
    revisions: { build: 3, play: 5, inventory: 0 },
    context: { campaignId: 1, authority, capabilities: { editBuild: true, commands, liveActions: false } },
  });
}

const recover = (sheet: PcSheet, poolId: PcManualPoolId = CUNNING_POOL, expected = { build: sheet.revisions.build, play: sheet.revisions.play }) =>
  applyPcSheetCommand(sheet, { kind: "recoverPactSlots", poolId, expected } as unknown as PcSheetCommand);

describe("Magical Cunning and Eldritch Master Pact Magic recovery", () => {
  test.each([
    // [Warlock level, Pact capacity, spent before, restored, spent after]
    [1, 1, 1, 1, 0],
    [2, 2, 2, 1, 1],
    [11, 3, 3, 2, 1],
    [11, 3, 1, 1, 0],
    [17, 4, 4, 2, 2],
    [17, 4, 3, 2, 1],
  ])("Warlock %i (%i Pact Magic slots, %i spent) restores %i slot(s) and spends 1 Magical Cunning", (level, capacity, spentBefore, _restored, spentAfter) => {
    const sheet = warlockSheet({ level, spent: { [`pact:${WARLOCK}`]: spentBefore } });
    expect(sheet.calculated.pools.find(pool => pool.id === `pact:${WARLOCK}`)?.capacity).toBe(capacity);
    const result = recover(sheet);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.change.play?.spent[CUNNING_POOL]).toBe(1);
    expect(result.change.play?.spent[`pact:${WARLOCK}`] ?? 0).toBe(spentAfter);
    expect(result.revisions.play).toBe(sheet.revisions.play + 1);
  });

  test("refuses when all Pact Magic slots are full or Magical Cunning has no uses left", () => {
    const full = recover(warlockSheet({ level: 11, spent: {} }));
    expect(full).toMatchObject({ ok: false, issue: { kind: "conflict", reason: "resource" } });

    const spent = recover(warlockSheet({ level: 11, spent: { [`pact:${WARLOCK}`]: 3, [CUNNING_POOL]: 1 } }));
    expect(spent).toMatchObject({ ok: false, issue: { kind: "conflict", reason: "resource" } });
  });

  test("leaves ordinary Spellcasting slots of another class untouched", () => {
    const sheet = warlockSheet({ level: 11, wizardLevel: 5, spent: { [`pact:${WARLOCK}`]: 3, "slot:1": 4, "slot:2": 3, "slot:3": 2 } });
    const result = recover(sheet);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.change.play?.spent[`pact:${WARLOCK}`]).toBe(1);
    expect(result.change.play?.spent["slot:1"]).toBe(4);
    expect(result.change.play?.spent["slot:2"]).toBe(3);
    expect(result.change.play?.spent["slot:3"]).toBe(2);
  });

  test("2024 Eldritch Master upgrades Magical Cunning to restore all expended Pact Magic slots", () => {
    const sheet = warlockSheet({ level: 20, eldritchMaster: true, spent: { [`pact:${WARLOCK}`]: 4 } });
    const result = recover(sheet);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.change.play?.spent[CUNNING_POOL]).toBe(1);
    expect(result.change.play?.spent[`pact:${WARLOCK}`] ?? 0).toBe(0);
  });

  test("2014 PHB Eldritch Master spends its own counter and restores all expended Pact Magic slots", () => {
    const sheet = warlockSheet({ level: 20, elder2014: true, spent: { [`pact:${WARLOCK}`]: 4 } });
    const result = recover(sheet, MASTER_POOL);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.change.play?.spent[MASTER_POOL]).toBe(1);
    expect(result.change.play?.spent[`pact:${WARLOCK}`] ?? 0).toBe(0);
  });

  test("refuses a pre-Update feature without the pactRecovery mark, stale revisions, and live encounters", () => {
    expect(PERSISTENT_VITALS_COMMANDS.has("recoverPactSlots" as PcSheetCommandKind)).toBe(true);

    const unmarked = recover(warlockSheet({ level: 11, cunningMark: null, spent: { [`pact:${WARLOCK}`]: 2 } }));
    expect(unmarked).toMatchObject({ ok: false, issue: { kind: "conflict", reason: "eligibility" } });

    const sheet = warlockSheet({ level: 11, spent: { [`pact:${WARLOCK}`]: 2 } });
    const stale = recover(sheet, CUNNING_POOL, { build: sheet.revisions.build, play: sheet.revisions.play - 1 });
    expect(stale).toMatchObject({ ok: false, issue: { kind: "conflict", reason: "stale" } });

    const live = recover(warlockSheet({ level: 11, bound: true, spent: { [`pact:${WARLOCK}`]: 2 } }));
    expect(live).toMatchObject({ ok: false, issue: { kind: "conflict", reason: "liveAuthority" } });
  });
});
