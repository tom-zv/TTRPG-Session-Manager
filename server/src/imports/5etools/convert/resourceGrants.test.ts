import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcClassId, PcManualPoolId, PcPoolDefinition } from "shared/DTO/pcSheets/types.js";
import { refreshPcOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/refresh.js";
import { recoverPcInitiative } from "shared/domain/encounters/dnd5e/pcInitiativeRecovery.js";
import { recoveryOffers } from "shared/domain/encounters/dnd5e/pcRecoveryOffers.js";
import { initialPcBuild, initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { buildPcCatalogImportPlan, type PcCatalogImportRow } from "./pc-catalog-converter.js";
import { createSourceFilter } from "./source-filter.js";

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data/class");
const scores = { str: 10, dex: 10, con: 16, int: 16, wis: 10, cha: 10 };
const entity = {
  templateId: 7, name: "Lin", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 13,
  abilityScores: scores, speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
} as const;
const classId = "fighter" as PcClassId;

describe.skipIf(!existsSync(data))("Fighter resources from the pinned class files", () => {
  let rows: PcCatalogImportRow[];
  beforeAll(() => {
    const plan = buildPcCatalogImportPlan({
      classFiles: ["class-fighter.json", "class-warrior.json"].map(file => ({ file, data: JSON.parse(readFileSync(join(data, file), "utf8")) as unknown })),
      races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(plan.invalid).toEqual([]);
    rows = plan.rows;
  });

  function option(name: string, source: string): PcCatalogOptionDetail {
    const row = rows.find(entry => entry.name === name && entry.source === source)!;
    return { id: rows.indexOf(row) + 1, kind: row.kind, name, source, origin: "imported", revision: 2,
      metadata: row.content.metadata, sections: [], choices: [], references: [] };
  }

  test.each([
    ["Fighting Spirit", "XGE", 10, 3], ["Unleash Incarnation", "EGW", 18, 3],
    ["Arcane Shot", "XGE", 15, 2], ["Arcane Shot", "AU", 10, 3],
  ] as const)("%s (%s) gains its combat-start rule on Update without replacing the counter", (name, book, level, capacity) => {
    const detail = option(name, book);
    const grant = detail.metadata.resources![0];
    const pool: PcPoolDefinition = {
      id: "held" as PcManualPoolId, label: name, resourceKey: grant.key, capacity: 0, scaling: { ...grant.capacity, classId },
      source: { name, catalogId: detail.id, catalogRevision: 1 }, recovery: [{ on: "long", kind: "all" }],
    };
    const start = (at: number, left: number) => {
      const build = refreshPcOrigin({ ...initialPcBuild(entity), pools: [pool], classes: [
        { id: classId, origin: { name: "Fighter" }, level: at, hitDie: 10 },
        { id: "other" as PcClassId, origin: { name: "Bard" }, level: 1, hitDie: 8 },
      ] }, `pool:${pool.id}`, detail)!;
      const play = recoverPcInitiative(build, { ...initialPcPlayState(), spent: { held: capacity - left } }, scores);
      return [capacity - (play.spent.held ?? 0), recoveryOffers(build, play, scores, { currentHp: 20, maxHp: 20 }).map(row => row.restores)];
    };
    expect(start(level - 1, 0)).toEqual([0, []]);
    expect(start(level, 0)).toEqual(book === "AU" ? [0, [1]] : [1, []]);
    expect(start(level, 1)).toEqual(book === "AU" ? [1, [1]] : [1, []]);
    expect(start(level, capacity)).toEqual([capacity, []]);
  });
});
