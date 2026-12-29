import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { PcSheet, PcSpell, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const sourceId = "class-list" as PcSpellSourceId;
const first = [
  { name: "Druid", source: "XPHB", places: 5, die: 8 },
  { name: "Paladin", source: "XPHB", places: 3, die: 10 },
  { name: "Artificer", source: "EFA", places: 3, die: 8 },
] as const;

test.skipIf(!existsSync(join(pinnedData, "class/class-druid.json"))).each(first)(
  "$name can fill a new place after a swap, reusing or adding a spell without losing earlier rows on Undo",
  async ({ name, source, places, die }) => {
    const made = await pinnedWorld({ throughLevel: 3, classFile: pinnedClasses([name.toLowerCase(), source]) });
    const klass = await made.option("class", name);
    const picked: PcSpell[] = [];
    for (let index = 0; index < places + 3; index++) {
      const title = "List spell " + index;
      const spellId = await made.createSpell(title, false, 1, false, "TEST", [name]);
      await made.onList(spellId, klass.id);
      picked.push({ name: title, level: 1, spellId, id: ("list-" + index) as PcSpellId, availability: "preparable" });
    }
    const prepare = async (row: PcSpell, status = 200) => {
      const { revisions } = await made.read();
      await made.command({ kind: "setPrepared", sourceId, spellId: row.id, prepared: true,
        expected: { build: revisions.build, play: revisions.play } }).expect(status);
    };
    const summary = (sheet: PcSheet) => sheet.calculated.spellPreparation.find(row => row.sourceId === sourceId);
    // A retained row is no longer prepared. The other rows occupy the class's full level-two allowance.
    const { build, acquire } = made.levelTo(await made.read(), klass, 2);
    build.classes[0].hitDie = die;
    const earlier = picked.slice(0, places + 1);
    build.spellSources = [{ id: sourceId, classId: ID, origin: { name, catalogId: klass.id }, spells: earlier }];
    await made.saved(acquire, { build });
    for (const row of earlier.slice(1)) await prepare(row);
    const two = await made.read();
    expect(summary(two)).toMatchObject({ limit: places, count: places });
    const three = (sheet: PcSheet, additions: PcSpell[]) => {
      const level = made.levelTo(sheet, klass, 3);
      const next = level.build;
      next.spellSources = next.spellSources.map(row => row.id !== sourceId ? row : { ...row, spells: [...row.spells, ...additions] });
      const records = next.levels.map(row => row.level === 3 ? { ...row, spells: additions.map(spell => spell.spellId!) } : row);
      return [level.acquire, { build: { ...next, levels: records } }] as const;
    };
    const fresh = picked.at(-1)!;
    expect(await made.refused(...three(two, picked.slice(-2)))).toContain("This spell is not available for this class level.");
    const confirm = async (sheet: PcSheet, additions: PcSpell[], row: PcSpell) => {
      const [steps, next] = three(sheet, additions);
      const response = await made.save({ ...next, acquire: steps, expectedRevision: sheet.revisions.build,
        levelPreparation: { classId: ID, spellIds: [row.spellId], expectedPlay: sheet.revisions.play } }).expect(200);
      const saved = response.body as PcSheet;
      expect(saved.play.preparedSpellIds).toEqual([...sheet.play.preparedSpellIds, row.id]);
      const immediately = await made.read();
      expect(immediately.play).toEqual(saved.play);
      expect(immediately.revisions.play).toBe(sheet.revisions.play + 1);
    };
    await confirm(two, [fresh], fresh);
    await prepare(earlier[0], 409);
    expect(summary(await made.read())).toMatchObject({ limit: places + 1, count: places + 1 });
    const down = await made.undo(3, [klass]);
    expect(down.build.spellSources.find(row => row.id === sourceId)?.spells).toEqual(two.build.spellSources[0].spells);
    expect(down.play.preparedSpellIds).toEqual(two.play.preparedSpellIds);
    await confirm(down, [], earlier[0]);
    const reused = await made.read();
    expect(reused.build.levels?.at(-1)?.spells).toEqual([]);
    expect(summary(reused)).toMatchObject({ limit: places + 1, count: places + 1 });
    await made.undo(3, [klass]);
    const reloaded = await made.read();
    expect(reloaded.build.spellSources.find(row => row.id === sourceId)?.spells).toEqual(two.build.spellSources[0].spells);
    expect(reloaded.play.preparedSpellIds).toEqual(two.play.preparedSpellIds);
  },
);

test.skipIf(!existsSync(join(pinnedData, "class/class-druid.json")))("the first success stores all four preparations or none, with stale retry and no follow-up writes", async () => {
  const made = await pinnedWorld({ throughLevel: 1, classFile: pinnedClasses(["druid", "XPHB"]) });
  const druid = await made.option("class", "Druid");
  const spells: PcSpell[] = [];
  for (const name of ["Fog Cloud", "Ice Knife", "Detect Magic", "Detect Poison and Disease"]) {
    const spellId = await made.createSpell(name, false, 1, false, "TEST", ["Druid"]);
    await made.onList(spellId, druid.id);
    spells.push({ id: ("new-" + spellId) as PcSpellId, name, spellId, level: 1, availability: "preparable" });
  }
  const initial = await made.read();
  const plan = made.levelTo(initial, druid, 1);
  const ids = spells.map(row => row.spellId!);
  const request = (expectedPlay: number, spellIds = ids, classId = ID) => ({
    ...plan, build: { ...plan.build, levels: [{ classId: ID, level: 1, spells: ids }],
      spellSources: [{ classId: ID, id: sourceId, origin: { name: druid.name, catalogId: druid.id }, spells }] },
    levelPreparation: { classId, spellIds, expectedPlay },
  });
  await made.command({ kind: "grantLevel", level: 3, expected: { play: initial.revisions.play } }, made.gm.token).expect(200);
  const locked = await made.read();
  const before = locked.revisions;
  const send = (...args: Parameters<typeof request>) => made.save(request(...args), made.owner.token);
  const stale = await send(initial.revisions.play).expect(409);
  expect(stale.body).toMatchObject({ reason: "stale", domain: "play" });
  await send(before.play, [...ids, ids[0]]).expect(400);
  await send(before.play, [...ids.slice(0, -1), 999999]).expect(400);
  await send(before.play, ids, "other-class" as typeof ID).expect(400);
  expect((await made.read()).revisions).toEqual(before);
  expect((await made.read()).build.classes).toEqual([]);
  const first = (await send(before.play).expect(200)).body as PcSheet;
  expect(first.play.preparedSpellIds).toEqual(spells.map(row => row.id));
  expect(first.revisions).toMatchObject({ build: before.build + 1, play: before.play + 1 });
  const reloaded = await made.read();
  expect(reloaded.calculated.spellPreparation).toContainEqual(expect.objectContaining({ sourceId, count: 4, limit: 4 }));
  expect(reloaded.revisions).toEqual(first.revisions);
  expect(reloaded.play).toEqual(first.play);
});
