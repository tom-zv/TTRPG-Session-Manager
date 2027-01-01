import { existsSync } from "node:fs";
import { expect, test } from "vitest";
import type { PcClass, PcClassId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { classRecords } from "shared/domain/encounters/dnd5e/testSupport.js";
import { ID, setup } from "../../support/pcAcquireSetup.js";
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

test("a bare Wizard link grants nothing until the character takes the option's casting rules on Update", async () => {
  const app = await setup();
  const wizard = await app.create({ kind: "class", name: "Wizard", description: "A house class." });
  const { build } = app.levelTo(await app.read(), wizard, 3);
  await app.save({ expectedRevision: 0, build }).expect(200);
  const bare = await app.read();
  expect(bare.catalogStates?.[`class:${ID}`]).toBe("current");
  expect(bare.calculated.pools.map(pool => pool.kind)).toEqual(["hitDie"]);
  await app.edit(wizard.id, { name: "Renamed", metadata: {
    spellcasting: { progression: "pact", preparation: "known", ability: "cha" },
  } });
  const pending = await app.read();
  expect(pending.calculated.pools.map(pool => pool.kind)).toEqual(["hitDie"]);
  await app.command({ kind: "refreshOrigin", originRef: `class:${ID}`, expected: { build: pending.revisions.build } }).expect(200);
  const changed = await app.read();
  expect(changed.build.classes[0].origin.name).toBe("Renamed");
  expect(changed.calculated.pools).toMatchObject([{ kind: "hitDie" }, { kind: "pact", capacity: 2, slotLevel: 2 }]);
});

test.each(["class", "subclass"] as const)("Update restores missing %s casting even when the option has not changed", async kind => {
  const app = await setup();
  const metadata = { spellcasting: { progression: "third", preparation: "known", ability: "int" } } as const;
  const parent = await app.create({ kind: "class", name: "Guard", description: "Guard.", ...(kind === "class" && { metadata }) });
  const { build } = app.levelTo(await app.read(), parent, 3);
  const option = kind === "class" ? parent : await app.create({
    kind: "subclass", name: "Warden", parentId: parent.id, description: "Warden.", metadata,
  });
  if (kind === "subclass") build.classes[0].subclass = pcBuildOrigin(option);
  await app.save({ expectedRevision: 0, build }).expect(200);
  const bare = await app.read();
  const originRef = `${kind}:${ID}` as const;
  expect(bare.calculated.pools.map(pool => pool.kind)).toEqual(["hitDie"]);
  expect(bare.catalogStates?.[originRef]).toBe("changed");
  await app.hide(option.id);
  expect((await app.read()).catalogStates?.[originRef]).toBe("current");
  await app.hide(option.id, false);
  await app.command({ kind: "refreshOrigin", originRef, expected: { build: bare.revisions.build } }).expect(200);
  const repaired = await app.read();
  expect(repaired.calculated.pools).toContainEqual(expect.objectContaining({ kind: "slot", slotLevel: 1, capacity: 2 }));
  expect(repaired.catalogStates?.[originRef]).toBe("current");
});
