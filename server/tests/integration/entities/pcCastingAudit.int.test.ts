import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import type { PcClass, PcClassId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { classRecords } from "shared/domain/encounters/dnd5e/testSupport.js";
import { dnd5ePool } from "src/db.js";
import { setup } from "../../support/pcAcquireSetup.js";
import { workerPorts } from "../../support/env.js";

const port = workerPorts()[Number(process.env.VITEST_POOL_ID) - 1];
const cli = fileURLToPath(new URL("../../../dist/server/src/scripts/castingAudit.js", import.meta.url));
const runAudit = () => promisify(execFile)(process.execPath, [cli, "127.0.0.1", port]);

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
      spellSources: classes.map(({ id, origin, rulesClass }) => ({ id: String(id) as PcSpellSourceId, origin, classId: id,
        ...(rulesClass === "custom" && { ritualFromSpellbook: true }), spells: [] })),
    } }).expect(200);
  };
  await save(typed, entry("Wizard"), entry("Warlock"), entry("Fighter", { subclass: { name: "Eldritch Knight" } }),
    entry("Sage", { rulesClass: "wizard" }));
  const unchanged = await setup();
  await save(unchanged, entry("Renamed"), entry("Wizard", { rulesClass: "custom" }),
    entry("Pact", { rules: { spellcasting: { progression: "pact", preparation: "known" } } }));
  const early = await setup();
  await save(early, entry("Fighter", { level: 2, subclass: { name: "Eldritch Knight" } }));
  const before = await typed.stored();
  const { stdout } = await runAudit();
  const lines = stdout.trim().split("\n");
  expect(lines[0]).toContain(`127.0.0.1:${port}`);
  expect(lines.filter(line => line.startsWith("#"))).toHaveLength(2);
  expect(lines[1]).toContain(`#${typed.id} `);
  for (const change of ["slots L2 3 → 2", "slots L4 1 → 0", "pact Warlock L2 2 → 0", "prepare Wizard 6 → 0",
    "prepare Fighter 3 → 0", "Arcane Recovery Wizard 1 → 0", "Build → Custom choices → Link to a Compendium entry…"]) expect(lines[1]).toContain(change);
  expect(lines[1]).not.toContain("Sage");
  expect(lines[2]).toContain(`#${early.id} "Brann" · no number changes yet · Eldritch Knight: Build → Custom choices`);
  expect(await typed.stored()).toEqual(before);
});

test("one unreadable build does not hide attack, DC, book-only or linked changes", async () => {
  const broken = await setup();
  await broken.acquired();
  await dnd5ePool.execute("UPDATE dnd5e.pc_sheets SET build = JSON_REMOVE(build, '$.classes') WHERE entity_id = ?", [broken.id]);
  const cleric = await setup();
  const { build } = await cleric.read();
  const entry: PcClass = {
    id: "priest" as PcClassId, origin: { name: "Cleric" }, level: 3, hitDie: 8, spellcasting: "full", preparedByLevel: [1, 2, 3],
  };
  await cleric.save({ expectedRevision: 0, build: {
    ...build, classes: [entry], startingClassId: entry.id, levels: classRecords(entry),
    spellSources: [{ id: "faith", classId: entry.id, origin: entry.origin, spells: [
      { id: "spark", name: "Spark", level: 1, availability: "preparable" },
      { id: "fixed", name: "Fixed", level: 1, availability: "preparable", ability: "int" },
    ] }],
  } }).expect(200);
  const book = await setup();
  const wizard: PcClass = { id: "mage" as PcClassId, origin: { name: "Wizard" }, level: 3, hitDie: 6,
    rules: { spellcasting: { ability: "int", progression: "full", preparation: "prepared" } } };
  await book.save({ expectedRevision: 0, build: {
    ...(await book.read()).build, classes: [wizard], startingClassId: wizard.id, levels: classRecords(wizard),
    spellSources: [{ id: "book", classId: wizard.id, origin: wizard.origin, spells: [] }],
  } }).expect(200);
  const bare = await setup();
  const option = await bare.create({ kind: "class", name: "Bard", description: "Bard.", metadata: {
    spellcasting: { ability: "cha", progression: "full", preparation: "known" },
  } });
  await bare.save({ expectedRevision: 0, build: bare.levelTo(await bare.read(), option, 3).build }).expect(200);
  const result = runAudit();
  await expect(result).rejects.toMatchObject({ code: 1, stdout: expect.stringContaining(`#${broken.id} could not be read: missing classes`) });
  const { stdout } = await result.catch((error: { stdout: string }) => error);
  const lines = stdout.split("\n");
  expect(lines[2]).toContain(`#${cleric.id} `);
  expect(lines[2]).toContain("save DC faith 13 → none");
  expect(lines[2]).toContain("spell attack faith 5 → none");
  expect(lines[3]).toContain(`#${book.id} "Brann" · book grants Wizard yes → no`);
  expect(lines[4]).toContain(`#${bare.id} `);
  expect(lines[4]).toContain("Features → Update");
  expect(lines[5]).toContain("save DCs, spell attacks and future spellbook grants");
  expect(lines[5]).toContain("3 affected of 4 stored builds, 1 unreadable");
});
