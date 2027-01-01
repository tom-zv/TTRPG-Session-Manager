import { existsSync } from "node:fs";
import { expect, test } from "vitest";
import type { PcClass, PcClassId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { classRecords } from "shared/domain/encounters/dnd5e/testSupport.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

test.skipIf(!existsSync(pinnedData))("imported class and subclass plans persist separate casting limits, shared slots, pact slots and recovery", async () => {
  const made = await pinnedWorld({ throughLevel: 3, classFile: pinnedClasses(
    ["wizard", "XPHB"], ["fighter", "XPHB", "Eldritch Knight|XPHB"], ["warlock", "XPHB"],
  ) });
  const wizard = await made.option("class", "Wizard");
  const fighter = await made.option("class", "Fighter");
  const knight = await made.option("subclass", "Eldritch Knight");
  const warlock = await made.option("class", "Warlock");
  const sheet = await made.read();
  const classes: PcClass[] = [wizard, fighter, warlock].map(option => ({
    id: option.name as PcClassId, origin: pcBuildOrigin(option), level: 3, hitDie: option.metadata.hitDie!.faces,
    ...(option === fighter && { subclass: pcBuildOrigin(knight) }),
  }));
  const build = { ...sheet.build, classes, startingClassId: classes[0].id, levels: classRecords(...classes) };
  const requests = [wizard, fighter, knight, warlock].map(option => {
    const classId = option === knight ? classes[1].id : option.name as PcClassId;
    const plan = resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: 9, classId });
    const keys = plan.lines.filter(line => !line.alreadyPresent && (line.apply?.kind === "classRules" || line.apply?.kind === "spellSource")).map(line => line.key);
    return { classId, optionId: option.id, keys };
  });
  const saved = await made.saved(requests, { build });
  expect(saved.build.classes.map(entry => entry.rules)).toMatchObject([
    { spellcasting: { progression: "full" }, arcaneRecovery: true },
    { subclassSpellcasting: { progression: "third" } },
    { spellcasting: { progression: "pact" } },
  ]);
  expect(saved.calculated.effectiveCasterLevel).toBe(4);
  expect(saved.calculated.pools.filter(pool => pool.kind === "slot").map(pool => pool.capacity)).toEqual([4, 3]);
  expect(saved.calculated.pools).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "arcaneRecovery", capacity: 1 }),
    expect.objectContaining({ kind: "pact", slotLevel: 2, capacity: 2 }),
  ]));
  expect(classes.map(entry => {
    const source = saved.build.spellSources.find(row => row.classId === entry.id);
    return saved.calculated.spellPreparation.find(row => row.sourceId === source?.id)?.limit;
  })).toEqual([6, 3, 4]);
  await made.hide(wizard.id);
  await made.remove(warlock.id).expect(204);
  const reread = await made.read();
  expect(reread.build.classes.map(entry => entry.rules)).toEqual(saved.build.classes.map(entry => entry.rules));
  expect(reread.calculated.spellPreparation).toEqual(saved.calculated.spellPreparation);
});
