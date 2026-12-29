import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { PcManualPoolId, PcSheet, PcSpellId } from "shared/DTO/pcSheets/types.js";
import type { Spell, SpellInput } from "shared/domain/dnd5e/spell.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { previewPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { parse5eToolsSpells } from "src/imports/5etools/convert/spell-converter.js";
import { asToken } from "../../support/http.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const mark = "Hunter's Mark";
const renamed = "Mark of the Hunt";
const pool = (sheet: PcSheet, label: string) => sheet.calculated.pools.find(row => row.label === label)!;
const favored = (sheet: PcSheet) => pool(sheet, "Favored Enemy");
const spell = (sheet: PcSheet) => sheet.calculated.spells.find(row => row.name === mark)!;
const short = { kind: "short", completed: true } as const;
const long = { kind: "long", completed: true } as const;

async function world(name: string, throughLevel = 17, printing: "original" | "substitute" | "renamed" = "original") {
  const hero = name === "Demon Hunter";
  const app = await pinnedWorld({ throughLevel, classFile: pinnedClasses(["ranger", "XPHB"], ["hunter", "WoW"],
    ["demonhunter", "WoW", "Demon Hunter|WoW"]) });
  const rows = parse5eToolsSpells(JSON.parse(readFileSync(join(pinnedData, "spells/spells-xphb.json"), "utf8")));
  const markId = printing === "substitute" ? await app.createSpell(mark, false, 1, false, "XPHB", ["Ranger"])
    : (await import5eToolsSpells(rows.filter(row => row.name === mark))).results[0].spellId!;
  const rename = async (name: string) => {
    const path = `/api/dnd5e/spells/${markId}`;
    const { spell } = (await asToken(app.http.get(path), app.gm.token).expect(200)).body as { spell: Spell };
    const asInput = ({ id: _id, gm: _gm, origin: _origin, formerly: _formerly, derivedFromId: _derived, locallyEdited: _edited, ...rest }: Spell): SpellInput => rest;
    await asToken(app.http.put(path), app.gm.token).send({ ...asInput(spell), name }).expect(200);
  };
  if (printing === "renamed") await rename(renamed);
  if (hero) {
    for (const spell of ["Throw Glaive", "Fel Rush"]) await app.createSpell(spell, false, 1, false, "WoW", ["Ranger"]);
  }
  const options = await app.previewOptions();
  const parent = options.find(row => row.kind === "class" && row.name === name)!;
  const direct = options.find(row => row.kind === "subclass" && row.name === "Demon Hunter")!;
  const run = async (input: object) => {
    const response = await app.command({ ...input, expected: (await app.read()).revisions });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body.details ?? response.body.message ?? response.status));
    return app.read();
  };
  const advance = async (level: number) => {
    const sheet = await app.read();
    const { build, expectedRevision } = app.levelTo(sheet, parent, level);
    if (hero && level === 1) build.classes[0].subclass = pcBuildOrigin(direct);
    const context = { build, entity: sheet.entity };
    const acquire = [app.asks(context, parent)];
    if (hero && level === 3) acquire.push(app.asks(context, direct, [picks("branch.spell-package", ["spells-named-havoc", "Havoc"])]));
    for (const label of ["Tireless", "Nature's Veil"]) {
      const feature = options.find(row => row.kind === "classFeature" && row.name === label);
      if (feature?.level && feature.level <= level && !build.features.some(row => row.source.catalogId === feature.id)) {
        acquire.push({ optionId: feature.id, classId: ID, keys: [`${feature.id}:pool:${feature.metadata.resources![0].key}`] });
      }
    }
    const response = await app.save({ build, acquire, expectedRevision, ...hero && level === 1 && { earlyDemonHunter: true } }, app.owner.token);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body.details ?? response.body.message ?? response.status));
    return app.read();
  };
  const start = await advance(1);
  const { id: spellId, sourceId } = start.calculated.spells.find(row => row.spellId === markId)!;
  const free = { kind: "cast", sourceId, spellId, payment: { kind: "freeUse", poolId: favored(start).id } } as const;
  return { ...app, parent, start, options, run, advance, free, markId, rename };
}

describe.skipIf(!existsSync(pinnedData))("Ranger actions on a saved player sheet", () => {
  test.each(["Ranger", "Hunter", "Demon Hunter"])("%s spends its existing allowance without slots and earns Tireless at ten", async name => {
    const app = await world(name);
    const { start, free, run } = app;
    expect(spell(start)).toMatchObject({ spellId: app.markId, prepared: true, canPrepare: false, freeUsePoolId: favored(start).id });
    expect(start.calculated.spellPreparation[0].count).toBe(0);
    expect(favored(start).current).toBe(2);
    const slot = start.calculated.pools.find(row => row.slotLevel === 1)!;
    const paid = { ...free, payment: { kind: "slot", poolId: slot.id } };
    await run(paid);
    const empty = await run(paid);
    expect(pool(empty, slot.label).current).toBe(0);
    expect(favored(empty).current).toBe(2);
    const first = { ...free, expected: empty.revisions };
    await app.command(first).expect(200); // Discard the reply. A reload and retry must agree.
    const after = await app.read();
    expect(favored(after).current).toBe(1);
    await app.command(first).expect(409);
    expect(await app.read()).toEqual(after);
    expect(favored(await run(free)).current).toBe(0);
    const spent = await run({ kind: "rest", rest: short });
    expect(favored(spent).current).toBe(0);
    await app.command({ ...free, expected: spent.revisions }).expect(409);
    expect(await app.read()).toEqual(spent);
    expect(favored(await run({ kind: "rest", rest: long })).current).toBe(2);
    await app.command({ kind: "grantLevel", level: 17, expected: (await app.read()).revisions }, app.gm.token).expect(200);
    const third = await app.advance(3);
    const hero = name === "Demon Hunter";
    expect(start.build.classes[0].subclass?.name).toBe(hero ? name : undefined);
    expect(start.build.classes[0].subclass?.choices ?? []).toEqual([]);
    expect(start.calculated.spells.map(row => row.name)).toEqual([mark]);
    const choices = third.build.classes[0].subclass?.choices ?? [];
    expect(choices.map(row => [row.key, row.selections[0].key])).toEqual(hero ? [["branch.spell-package", "spells-named-havoc"]] : []);
    expect(third.calculated.spells.map(row => row.name).sort()).toEqual(hero ? ["Fel Rush", mark, "Throw Glaive"] : [mark]);
    await run(free);
    await run(free);
    const slotted = await run(paid);
    expect(favored(slotted).current).toBe(0);
    expect(pool(slotted, slot.label).current).toBe(2);
    await run({ kind: "rest", rest: long });
    await run(free);
    const advance = async (level: number, capacity: number) => {
      const next = await app.advance(level);
      expect(favored(next)).toMatchObject({ id: favored(start).id, capacity, spent: 1 });
      return next;
    };
    await advance(5, 3);
    await advance(9, 4);
    await run({ kind: "setExhaustion", level: 3 });
    expect((await run({ kind: "rest", rest: short })).play.exhaustion).toBe(3);
    const sheet = await advance(10, 4);
    const use = { kind: "tireless", roll: 5, poolId: pool(sheet, "Tireless").id };
    await app.command({ ...use, roll: 9, expected: sheet.revisions }).expect(400);
    expect(await app.read()).toEqual(sheet);
    const raised = await run(use);
    expect(raised.play.tempHp).toBe(8);
    expect(raised.revisions.play).toBe(sheet.revisions.play + 1);
    await app.command({ ...use, expected: raised.revisions }).expect(400);
    await app.command({ ...use, expected: sheet.revisions }).expect(409);
    expect(await app.read()).toEqual(raised);
    expect((await run({ ...use, roll: 1, tempHp: "keep" })).play.tempHp).toBe(8);
    expect((await run({ ...use, roll: 1, tempHp: "replace" })).play.tempHp).toBe(4);
    const rested = await run({ kind: "rest", rest: short });
    expect(rested.play.exhaustion).toBe(2);
    expect(pool(rested, "Tireless").current).toBe(0);
    await app.command({ ...use, tempHp: "replace", expected: rested.revisions }).expect(409);
    expect(await app.read()).toEqual(rested);
    const reduced = await app.undo(10, app.options);
    expect(reduced.ranger?.shortRest).toBe(false);
    await app.command({ ...use, expected: reduced.revisions }).expect(409);
    expect((await run({ kind: "rest", rest: short })).play.exhaustion).toBe(2);
    expect((await advance(10, 4)).ranger?.shortRest).toBe(true);
    await advance(13, 5);
    const high = await advance(17, 6);
    expect(pool(high, "Nature's Veil").current).toBe(3);
    const rest = { kind: "long", completed: false, completedShortRest: {} } as const;
    expect(previewPcSheetCommand(high, { kind: "rest", rest, expected: high.revisions })).toMatchObject({ change: { play: { exhaustion: 1 } } });
    expect((await run({ kind: "rest", rest })).play.exhaustion).toBe(1);
    await run({ kind: "setExhaustion", level: 3 });
    const recovered = await run({ kind: "rest", rest: long });
    expect(pool(recovered, "Tireless").current).toBe(3);
    expect(favored(recovered).current).toBe(6);
    expect(recovered.play.exhaustion).toBe(2);
  });

  test("an existing mark follows its GM rename and keeps its spent uses and local copy on Update", async () => {
    const app = await world("Ranger", 1);
    const { free, run, markId } = app;
    await run(free);
    await app.rename(renamed);
    const held = await app.read();
    expect(held.calculated.spells).toMatchObject([{ id: free.spellId, name: renamed, spellId: markId, freeUsePoolId: free.payment.poolId }]);
    expect(previewPcSheetCommand(held, { ...free, expected: held.revisions }).ok).toBe(true);
    // Levelling before the optional Update must not offer a second class award.
    const current = await app.option("class", "Ranger");
    expect(app.asks(held, current).keys.filter(key => key.includes(":spell:"))).toEqual([]);
    const updated = await run({ kind: "refreshOrigin", originRef: "class:" + ID });
    expect(updated.calculated.spells).toMatchObject([{ id: free.spellId, name: renamed, spellId: markId, freeUsePoolId: free.payment.poolId }]);
    expect(favored(updated).current).toBe(1);
    expect(favored(await run(free)).current).toBe(0);
  });

  test("a character created after a rename can pay while hidden, including after the GM restores the name", async () => {
    const app = await world("Demon Hunter", 1, "renamed");
    const { free, start, run, markId } = app;
    expect(start.calculated.spells).toMatchObject([{ name: renamed, spellId: markId, freeUsePoolId: free.payment.poolId }]);
    const build = structuredClone(start.build);
    const id = "independent" as PcSpellId;
    build.spellSources[0].spells.push({ id, name: renamed, source: "XPHB", spellId: markId, level: 1,
      availability: "alwaysPrepared", freeUsePoolId: free.payment.poolId });
    await app.save({ build, expectedRevision: start.revisions.build }, app.owner.token).expect(200);
    await asToken(app.http.put(`/api/dnd5e/spells/${markId}/visibility`), app.gm.token).send({ scope: "library", hidden: true }).expect(200);
    const hidden = await app.read();
    expect(hidden.calculated.spells.map(row => row.spellId)).toEqual([undefined, undefined]);
    expect(hidden.build.spellSources[0].spells.map(row => row.spellId)).toEqual([undefined, undefined]);
    expect((await app.unchanged()).after).toEqual(hidden);
    await app.command({ ...free, spellId: id, expected: hidden.revisions }).expect(409);
    expect(favored(await run(free)).current).toBe(1);
    await app.rename(mark);
    const spent = await run(free);
    expect(favored(spent).current).toBe(0);
    const removed = structuredClone(spent.build);
    removed.spellSources[0].spells = removed.spellSources[0].spells.filter(row => row.id === id);
    await app.save({ build: removed, expectedRevision: spent.revisions.build }, app.owner.token).expect(200);
    const remaining = await app.read();
    expect(remaining.calculated.spells.map(row => row.spellId)).toEqual([undefined]);
    expect(remaining.calculated.spells[0].freeUsePoolId).toBeUndefined();
  });

  test("a homebrew spell under the printed name and book cannot take the printed payment", async () => {
    const { start, free, read, command, markId } = await world("Ranger", 1, "substitute");
    expect(spell(start).spellId).toBe(markId);
    expect(spell(start).freeUsePoolId).toBeUndefined();
    await command({ ...free, expected: start.revisions }).expect(409);
    expect(await read()).toEqual(start);
  });

  test("an older manual payment survives Update", async () => {
    const { id, start, run, free, command, rename } = await world("Hunter", 1);
    const build = structuredClone(start.build);
    const manual = "house" as PcManualPoolId;
    build.pools.push({ id: manual, label: "House rule", source: { name: "House" }, recovery: [], capacity: 2 });
    const copy = build.spellSources[0].spells[0];
    copy.freeUsePoolId = manual;
    // Ordinary saves can't redirect a granted copy. Start with a previously stored choice.
    await withTransaction(dnd5ePool, db => storePcBuild(db, id, build, start.revisions.build + 1));
    await run({ ...free, payment: { kind: "freeUse", poolId: manual } });
    await rename(renamed);
    const updated = await run({ kind: "refreshOrigin", originRef: "class:" + ID });
    expect(updated.calculated.spells).toMatchObject([{ id: free.spellId, name: renamed, freeUsePoolId: manual }]);
    expect(pool(updated, "House rule").current).toBe(1);
    expect(favored(updated).current).toBe(2);
    await command({ ...free, expected: updated.revisions }).expect(409);
  });

  test("dropping the scaling ends automatic payment", async () => {
    const { start, free, read, save, owner, command } = await world("Ranger", 1);
    const detached = structuredClone(start.build);
    delete detached.pools.find(row => row.id === free.payment.poolId)!.scaling;
    detached.pools.find(row => row.id === free.payment.poolId)!.capacity = 2;
    await save({ build: detached, expectedRevision: start.revisions.build }, owner.token).expect(200);
    const next = await read();
    expect(spell(next).freeUsePoolId).toBeUndefined();
    await command({ ...free, expected: next.revisions }).expect(409);
    expect(await read()).toEqual(next);
  });

  test("an earlier hidden grant keeps the local payment through Update, without authorizing a forged copy", async () => {
    const app = await world("Ranger", 1);
    const { start, free, run } = app;
    const old = structuredClone(start.build);
    const origin = old.classes[0].origin;
    origin.applied = origin.applied?.filter(mark => !mark.startsWith("effect.ranger="));
    const copy = old.spellSources[0].spells[0];
    copy.note = "Use the red die";
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, old, start.revisions.build + 1));
    await app.edit(app.parent.id, { name: "Scout" });
    await app.hide(app.parent.id);
    await asToken(app.http.put(`/api/dnd5e/spells/${app.markId}/visibility`), app.gm.token).send({ scope: "library", hidden: true }).expect(200);
    const hidden = await app.read();
    expect(hidden.build.classes[0].origin.catalogId).toBeUndefined();
    expect(hidden.build.spellSources[0].spells[0].spellId).toBeUndefined();
    expect(spell(hidden).spellId).toBeUndefined();
    expect(spell(hidden).freeUsePoolId).toBe(free.payment.poolId);
    expect(previewPcSheetCommand(hidden, { ...free, expected: hidden.revisions })).toMatchObject({ ok: true });
    expect((await app.unchanged()).after).toEqual(hidden);
    await run(free);
    await app.hide(app.parent.id, false);
    const refreshed = await run({ kind: "refreshOrigin", originRef: "class:" + ID });
    expect(favored(refreshed)).toMatchObject({ id: free.payment.poolId, current: 1 });
    expect(spell(refreshed)).toMatchObject({ id: copy.id, note: copy.note, freeUsePoolId: free.payment.poolId });
    const build = structuredClone(refreshed.build);
    const id = "mine" as PcSpellId;
    build.spellSources[0].spells.push({ id, name: mark, level: 1, availability: "alwaysPrepared", freeUsePoolId: free.payment.poolId });
    await app.save({ build, expectedRevision: refreshed.revisions.build }, app.owner.token).expect(200);
    const forged = await app.read();
    await app.command({ ...free, spellId: id, expected: forged.revisions }).expect(409);
    expect(await app.read()).toEqual(forged);
    expect(favored(await run(free)).current).toBe(0);
    expect((await app.undo(1, await app.previewOptions())).build.classes).toEqual([]);
  });
});
