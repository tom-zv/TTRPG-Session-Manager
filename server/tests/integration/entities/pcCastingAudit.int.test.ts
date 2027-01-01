import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import type { PcClass, PcClassId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { classRecords } from "shared/domain/encounters/dnd5e/testSupport.js";
import { setup } from "../../support/pcAcquireSetup.js";
import { workerPorts } from "../../support/env.js";

test("the read-only check lists only changed characters, combining shared, pact, preparation and recovery differences", async () => {
  const linked = await setup();
  await linked.acquired();
  const typed = await setup();
  const entry = (name: string, extra: Partial<PcClass> = {}): PcClass =>
    ({ id: name as PcClassId, origin: { name }, level: 3, hitDie: 8, ...extra });
  const save = async (made: typeof typed, ...classes: PcClass[]) => {
    const { build } = await made.read();
    await made.save({ expectedRevision: 0, build: {
      ...build, classes, startingClassId: classes[0].id, levels: classRecords(...classes),
      spellSources: classes.map(({ id, origin }) => ({ id: String(id) as PcSpellSourceId, origin, classId: id, spells: [] })),
    } }).expect(200);
  };
  await save(typed, entry("Wizard"), entry("Warlock"), entry("Fighter", { subclass: { name: "Eldritch Knight" } }),
    entry("Sage", { rulesClass: "wizard" }));
  const unchanged = await setup();
  await save(unchanged, entry("Renamed"), entry("Wizard", { rulesClass: "custom" }),
    entry("Pact", { rules: { spellcasting: { progression: "pact", preparation: "known" } } }));
  const before = await typed.stored();
  const cli = fileURLToPath(new URL("../../../dist/server/src/scripts/castingAudit.js", import.meta.url));
  const port = workerPorts()[Number(process.env.VITEST_POOL_ID) - 1];
  const { stdout } = await promisify(execFile)(process.execPath, [cli, "127.0.0.1", port]);
  const lines = stdout.trim().split("\n");
  expect(lines[0]).toContain(`127.0.0.1:${port}`);
  expect(lines.filter(line => line.startsWith("#"))).toHaveLength(1);
  expect(lines[1]).toContain(`#${typed.id} `);
  for (const change of ["slots L2 3 → 2", "slots L4 1 → 0", "pact Warlock L2 2 → 0", "prepare Wizard 6 → 0",
    "prepare Fighter 3 → 0", "Arcane Recovery Wizard 1 → 0", "Build → Change"]) expect(lines[1]).toContain(change);
  expect(lines[1]).not.toContain("Sage");
  expect(await typed.stored()).toEqual(before);
});
