import { seenSpend } from "../../support/markedHunt.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { PcAcquireRequest, PcSheet, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { calculatePcSheetPreview } from "shared/domain/encounters/dnd5e/pcResources.js";
import { pcUnlistedSpells, refreshPcOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/refresh.js";
import { isPcMissingLine, pcReviewLines, pcUntickedLines } from "shared/domain/encounters/dnd5e/pcAcquire/turnedDown.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { import5eToolsPcCatalog } from "src/imports/5etools/5eToolsPcCatalogImportService.js";
import { buildPcCatalogImportPlan } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { createSourceFilter } from "src/imports/5etools/convert/source-filter.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { parse5eToolsSpells } from "src/imports/5etools/convert/spell-converter.js";
import { createPlayer } from "../../support/factories.js";
import { asToken } from "../../support/http.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { wizardEncounter } from "../../support/wizardEncounter.js";
import { classWorld } from "../../support/pcClassPreview.js";
import { pcGrantedEffects } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { pcFeatureHits } from "shared/domain/encounters/dnd5e/pcHits.js";
import { offeredUses } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const CLIENT = "../../../../client/src/pages/Compendium/components/pcSheet";
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

const misty = "Misty Step";
const summon = "Summon Fey";
const spells = (sheet: PcSheet, name: string) => sheet.calculated.spells.filter(row => row.name === name);
const pool = (sheet: PcSheet, name: string) => sheet.calculated.pools.find(row => row.label === name);

async function rangerWorld(defaultSources: boolean, ...choices: string[]) {
  const classFile = pinnedClasses(["ranger", "PHB", ...choices], ["ranger", "XPHB", ...choices], ["hunter", "WoW"]);
  if (!defaultSources) return pinnedWorld({ classFile });
  // Keep the original rows for the converter's _copy resolution, then apply the normal import filter.
  const app = await pinnedWorld({});
  const plan = buildPcCatalogImportPlan({
    classFiles: [{ file: "class/class-ranger.json", data: classFile }], races: { race: [], subrace: [] },
    backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
  }, createSourceFilter());
  expect(plan.invalid).toEqual([]);
  const result = await import5eToolsPcCatalog(plan, { revision: "pinned", mode: "upsert", continueOnError: false });
  expect(result.failed).toEqual([]);
  return app;
}

async function world(owner: string, book = "TCE", defaultSources = false) {
  const app = await rangerWorld(defaultSources, "Fey Wanderer|" + book);
  const names = [misty, summon, "Charm Person", "Dispel Magic", "Dimension Door", "Mislead", "Invisibility"];
  const rows = (defaultSources ? ["xphb"] : ["phb", "xphb", "tce"]).flatMap(source =>
    parse5eToolsSpells(JSON.parse(readFileSync(join(pinnedData, "spells/spells-" + source + ".json"), "utf8"))))
    .filter(row => typeof row.name === "string" && names.includes(row.name));
  const { results } = await import5eToolsSpells(rows);
  expect(results.every(row => row.status === "inserted")).toBe(true);
  if (owner === "Demon Hunter") await app.load({ classFile: pinnedClasses(["demonhunter", "WoW", "Demon Hunter|WoW"]) });
  if (owner === "Custom") {
    const ranger = (await app.previewOptions()).find(row => row.kind === "class" && row.source === "XPHB")!;
    await app.create({ kind: "class", name: owner, description: "Uses Ranger subclasses.",
      references: [{ relation: "mention", optionId: ranger.id, grantsSubclass: true }] });
  }
  const options = await app.previewOptions();
  const klass = options.find(row => row.kind === "class" && row.name === (owner === "PHB" ? "Ranger" : owner)
    && (owner === "Custom" || row.source === (owner === "PHB" ? "PHB" : owner === "Ranger" ? "XPHB" : "WoW")))!;
  const subclass = options.find(row => row.kind === "subclass" && row.name === "Fey Wanderer" && row.source === book
    && row.parent?.source === (owner === "PHB" ? "PHB" : "XPHB"))!;
  const feature = options.find(row => row.name === "Misty Wanderer" && row.source === book)!;
  const { changedAcquisitions, previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
    changedAcquisitions(previous: PcSheet["build"], next: PcSheet["build"]): object[];
    previewAcquire(base: object, items: object[], answers: object, catalog: object): { requests: PcAcquireRequest[] };
  };
  const draft = async (level: number, catalog = options, selected = subclass) => {
    const sheet = await app.read();
    const { build, expectedRevision } = app.levelTo(sheet, klass, level);
    const entry = build.classes[0];
    const levels = build.levels.map((row, i) => sheet.build.levels?.[i] ?? row);
    entry.origin = sheet.build.classes[0]?.origin ?? pcBuildOrigin(klass);
    entry.subclass ??= pcBuildOrigin(selected);
    const preview = previewAcquire({ build, entity: sheet.entity, previous: sheet.build },
      changedAcquisitions(sheet.build, build), { ticks: {}, choices: {} },
      { options: new Map(catalog.map(option => [option.id, option])), failed: new Set() });
    return { build: { ...build, levels }, expectedRevision, acquire: preview.requests };
  };
  const advance = async (level: number, catalog = options) => {
    const result = await app.save(await draft(level, catalog), app.owner.token);
    if (result.status !== 200) throw new Error(JSON.stringify({ level, status: result.status, saved: (await app.read()).calculated.level, details: result.body.details ?? result.body.message }));
    return app.read();
  };
  await app.command({ kind: "grantLevel", level: 17, expected: (await app.read()).revisions }, app.gm.token).expect(200);
  const refuse = async (body: object) => {
    const before = await app.read();
    await app.save(body, app.owner.token).expect(400);
    expect(await app.read()).toEqual(before);
  };
  const run = async (body: object) => {
    await app.command({ ...body, expected: (await app.read()).revisions }).expect(200);
    return app.read();
  };
  const reject = async (body: object) => {
    const before = await app.read();
    await app.command({ ...body, expected: before.revisions }).expect(409);
    expect(await app.read()).toEqual(before);
  };
  const printing = (name: string, source: string) => results.find(row => row.name === name && row.source === source)!.spellId!;
  const hideSpell = (name: string, source: string, hidden = true) => asToken(
    app.http.put("/api/dnd5e/spells/" + printing(name, source) + "/visibility?campaignId=" + app.campaign.id), app.gm.token,
  ).send({ scope: "campaign", hidden }).expect(200);
  const editSpell = async (name: string, source: string, change: object) => {
    const path = "/api/dnd5e/spells/" + printing(name, source);
    const { spell } = (await asToken(app.http.get(path + "/official"), app.gm.token).expect(200)).body as { spell: object };
    await asToken(app.http.put(path), app.gm.token).send({ ...spell, ...change }).expect(200);
  };
  return { ...app, printing, hideSpell, editSpell, options, klass, subclass, feature, draft, advance, refuse, run, reject };
}

test.skipIf(!existsSync(pinnedData))("Persistent Wrath keeps its prevention counter on Ancient Might without a healing action", async () => {
  const app = await classWorld(() => pinnedClasses(["ranger", "XPHB", "Hollow Warden|RHW"]));
  const sheet = await app.level(await app.named("class", "Ranger", "XPHB"), 15, await app.named("subclass", "Hollow Warden", "RHW"));
  const card = app.featureOf(sheet, "Ancient Might");
  const uses = offeredUses(sheet).map(({ use }) => use.key);
  expect(uses).toContain("wrath-rot");
  expect(uses).not.toContain("persistent-wrath");
  expect(card.paragraphs[0]).toMatch(/before.*zero.*twice.*spend.*concentration/i);
  expect(card.poolIds).toEqual([pool(sheet, "Persistent Wrath")!.id]);
  await app.spend(sheet, "Persistent Wrath");
  expect(pool(await app.read(), "Persistent Wrath")).toMatchObject({ current: 0, capacity: 1, recovery: [{ on: "long", kind: "all" }] });
});

describe.skipIf(!existsSync(pinnedData))("revised Hunter choices", () => {
  test.each([["Ranger", "XPHB", "XPHB"], ["Hunter", "WoW", "WoW"], ["Hunter", "WoW", "XPHB"]])(
    "%s (%s) with Hunter (%s) keeps only the chosen die and defense when either answer changes", async (name, book, printing) => {
      const app = await classWorld(() => pinnedClasses(["ranger", "XPHB", "Hunter|XPHB"], ["hunter", "WoW", "Hunter|WoW"]));
      const klass = await app.named("class", name, book), hunter = await app.named("subclass", "Hunter", printing);
      const prey = await app.named("subclassFeature", "Hunter's Prey", "XPHB"), defense = await app.named("subclassFeature", "Defensive Tactics", "XPHB");
      const slayer = picks("branch.hunters-prey", ["colossus-slayer", "Colossus Slayer"]);
      const breaker = picks("branch.hunters-prey", ["horde-breaker", "Horde Breaker"]);
      const escape = picks("branch.defensive-tactics", ["escape-the-horde", "Escape the Horde"]);
      const guard = picks("branch.defensive-tactics", ["multiattack-defense", "Multiattack Defense"]);
      const first = await app.level(klass, 7, hunter, [[prey, [breaker]], [defense, [escape]]]);
      const benefits = ({ build, calculated, featureCatalog }: PcSheet) => [
        pcFeatureHits(pcGrantedEffects(build), build, calculated).some(row => row.source === prey.name),
        offeredUses({ build, featureCatalog }).some(row => row.use.key === "multiattack-defense"),
      ];
      const swap = (option: typeof prey, answer: typeof slayer) => app.take([{
        option, featureId: app.featureOf(first, option.name).id, editChoices: true,
      }], [[option, [answer]]]);
      expect(benefits(first)).toEqual([false, false]);
      expect(benefits(await swap(prey, slayer))).toEqual([true, false]);
      expect(benefits(await swap(defense, guard))).toEqual([true, true]);
      expect(benefits(await swap(prey, breaker))).toEqual([false, true]);
      expect(benefits(await swap(defense, escape))).toEqual([false, false]);
    });
});

describe.skipIf(!existsSync(pinnedData))("Fey Wanderer on the player's saved class", () => {
  test.each([
    ["Ranger", "TCE", false], ["Hunter", "TCE", false], ["Ranger", "TCE", true], ["Hunter", "TCE", true],
    ["Hunter", "XPHB", false], ["Ranger", "XPHB", true], ["PHB", "TCE", false],
  ] as const)("%s with %s (default sources %s) earns Misty Wanderer only at 15", async (owner, book, defaults) => {
    const app = await world(owner, book, defaults);
    const original = app.options.find(row => row.name === "Fey Wanderer" && row.kind === "subclass" && row.parent?.source === "PHB");
    expect(app.feature.parent?.id).toBe(book === "XPHB" ? app.subclass.id : original?.id);
    const lower = await app.advance(14);
    expect(pool(lower, misty)).toBeUndefined();
    const gained = await app.advance(15);
    for (const spell of spells(gained, misty)) expect(spell.rangerGrant).toBe("wanderer");
    for (const spell of spells(gained, summon)) expect(spell.rangerGrant).toBe("reinforcements");
    expect(pool(gained, misty)).toMatchObject({ capacity: 3, current: 3 });
    expect(pool(await app.undo(15, app.options), misty)).toBeUndefined();
    expect(pool(await app.advance(15), misty)?.current).toBe(3);
    const high = await app.advance(17);
    expect(spells(high, misty)).toHaveLength(2);
    expect(spells(high, misty).map(row => row.source)).toEqual(owner === "PHB" ? ["PHB", "PHB"] : ["XPHB", "XPHB"]);
    expect(spells(high, summon)[0].source).toBe(owner === "PHB" ? "TCE" : "XPHB");
    expect(spells(high, "Mislead")).toHaveLength(1);
  });

  test("an ordinary feature moved to 13 grants its level 15 spell when the held feature is revisited", async () => {
    const app = await world("Ranger", "XPHB");
    const copy = await app.create({ ...app.feature.authoring!, name: "Fey Passage" });
    await app.edit(app.subclass.id, { references: app.subclass.authoring!.references.map(ref =>
      ref.optionId === app.feature.id ? { ...ref, optionId: copy.id, level: 13 } : ref) });
    const catalog = await app.previewOptions();
    const held = await app.advance(13, catalog);
    expect(held.build.features.some(row => row.source.catalogId === copy.id)).toBe(true);
    expect(pool(await app.advance(14, catalog), misty)).toBeUndefined();
    expect(pool(await app.advance(15, catalog), misty)?.current).toBe(3);
  });

  const moves = [["Ranger", "XPHB"], ["Hunter", "XPHB"], ["Ranger", "TCE"]].flatMap(([owner, book]) =>
    [true, false].flatMap(defaults => [13, 16].map(link => ({ owner, book, defaults, link }))));
  test.each(moves)("moving only the $book link to $link on $owner (default sources $defaults)", async ({ owner, book, defaults, link }) => {
    const app = await world(owner, book, defaults);
    await app.edit(app.subclass.id, { references: app.subclass.authoring!.references.map(ref =>
      ref.optionId === app.feature.id ? { ...ref, level: link } : ref) });
    const selected = await app.detail(app.subclass.id, app.owner.token);
    const catalog = app.options.map(row => row.id === selected.id ? selected : row);
    const due = Math.max(15, link);
    for (let level = link - 1; level <= due; level++) {
      if (level === 16) {
        const next = await app.draft(level, catalog);
        await app.refuse({ ...next, acquire: next.acquire.map(row => row.optionId === app.feature.id ? { ...row, classLevel: 15 } : row) });
      }
      const sheet = await app.advance(level, catalog);
      expect(sheet.build.features.some(row => row.source.catalogId === app.feature.id)).toBe(level >= link);
      expect(spells(sheet, misty).map(row => row.source)).toEqual(level < due ? ["XPHB"] : ["XPHB", "XPHB"]);
      expect(pool(sheet, misty)?.current).toBe(level < due ? undefined : 3);
    }
  });

  test("editing the progression never substitutes an XPHB spell for a GM replacement", async () => {
    const app = await world("Ranger", "TCE", true);
    const { metadata, references } = app.subclass.authoring!;
    await app.edit(app.subclass.id, {
      references: references.map(ref => ref.optionId === app.feature.id ? { ...ref, level: 13 } : ref),
      metadata: { ...metadata, spellSuggestions: metadata.spellSuggestions!.map(row =>
        row.level === 5 ? { ...row, name: "Invisibility", source: "PHB" } : row) },
    });
    const selected = await app.detail(app.subclass.id, app.owner.token);
    expect(selected.metadata.spellSuggestions?.map(row => row.name)).not.toContain("Invisibility");
    const before = await app.advance(14, app.options.map(row => row.id === selected.id ? selected : row));
    expect(spells(before, "Invisibility")).toEqual([]);
    expect(spells(before, misty)).toEqual([]);
  });

  test.each([true, false])("a hidden or mismatched progression cannot lend its feature (default sources %s)", async defaults => {
    const app = await world("Hunter", "TCE", defaults);
    const lower = await app.advance(14);
    const next = await app.draft(15);
    const request = next.acquire.find(row => row.optionId === app.feature.id)!;
    expect(request.keys.some(key => key.includes(":spell:"))).toBe(true);
    await app.refuse({ ...next, build: lower.build, acquire: [{ ...request, classLevel: 15 }] });
    await app.refuse({ ...next, acquire: next.acquire.map(row => row === request ? { ...row, classLevel: 14 } : row) });
    // The previously selected subclass is hidden independently of its shared feature.
    await app.hide(app.subclass.id);
    await app.refuse(next);
    await app.hide(app.subclass.id, false);
    await app.hide(app.feature.id);
    await app.refuse(next);
    await app.hide(app.feature.id, false);
    const refs = app.subclass.authoring!.references;
    await app.edit(app.subclass.id, { references: refs.filter(ref => ref.optionId !== app.feature.id) });
    await app.refuse(next);
    await app.edit(app.subclass.id, { references: refs.map(ref => ref.optionId === app.feature.id ? { ...ref, level: 16 } : ref) });
    await app.refuse(next);
    await app.edit(app.subclass.id, { references: refs });
    if (!defaults) {
      await app.edit(app.feature.id, { parentId: app.subclass.id });
      await app.refuse(next);
      await app.edit(app.feature.id, { parentId: app.feature.parent!.id });
    }
    await app.edit(app.klass.id, { references: app.klass.authoring!.references.filter(ref => !ref.grantsSubclass || ref.relation !== "mention") });
    await app.refuse(next);
    expect((await app.unchanged()).after.build.classes[0].level).toBe(14);
  });

  test.each([["XPHB", false], ["TCE", true]] as const)(
    "%s honors a custom lender at 15 (default sources %s)", async (book, defaults) => {
      const app = await world("Custom", book, defaults);
      await app.advance(14);
      expect(pool(await app.advance(15), misty)?.current).toBe(3);
    });

  test.each([["XPHB", false], ["TCE", true]] as const)(
    "%s honors a Hunter hidden after 14 (default sources %s)", async (book, defaults) => {
      const app = await world("Hunter", book, defaults);
      await app.advance(14);
      await app.hide(app.klass.id);
      const hidden = await app.read();
      expect(hidden.build.classes[0].origin.catalogId).toBeUndefined();
      const next = await app.advance(15, app.options.filter(row => row.id !== app.klass.id));
      expect(pool(next, misty)?.current).toBe(3);
      expect(next.build.classes[0].origin.catalogId).toBeUndefined();
    });

  test.each([true, false])("the native feature follows its subclass to a custom class (default sources %s)", async defaults => {
    const app = await world("Custom", "XPHB", defaults);
    await app.edit(app.klass.id, { references: [] });
    await app.edit(app.subclass.id, { parentId: app.klass.id });
    const catalog = await app.previewOptions();
    expect(pool(await app.advance(14, catalog), misty)).toBeUndefined();
    const next = await app.draft(15, catalog);
    expect(next.acquire.some(row => row.optionId === app.feature.id && row.keys.some(key => key.includes(":spell:")))).toBe(true);
    const other = await app.create({ kind: "subclass", parentId: app.klass.id, name: "Other", description: "Another path." });
    await app.edit(app.feature.id, { parentId: other.id });
    await app.refuse(next);
    await app.edit(app.feature.id, { parentId: app.subclass.id });
    await app.hide(app.feature.id);
    await app.refuse(next);
    await app.hide(app.feature.id, false);
    await app.edit(app.subclass.id, { parentId: app.subclass.parent!.id });
    await app.refuse(next);
    await app.edit(app.subclass.id, { parentId: app.klass.id });
    expect(pool(await app.advance(15, catalog), misty)?.current).toBe(3);
  });

  test.each([true, false])("a copy cannot borrow the shared TCE feature (default sources %s)", async defaults => {
    const app = await world("Ranger", "TCE", defaults);
    const copy = (await asToken(app.http.post("/api/dnd5e/pc-options/" + app.subclass.id + "/duplicate"), app.gm.token)
      .send({ name: "Other Wanderer" }).expect(201)).body as typeof app.subclass;
    const next = await app.draft(15, [...app.options, copy], copy);
    expect(next.acquire.some(row => row.optionId === app.feature.id && row.keys.some(key => key.includes(":spell:")))).toBe(true);
    await app.refuse(next);
  });

  test("the GM can move the native feature and its progression and payment together", async () => {
    const app = await world("Ranger", "XPHB");
    await app.advance(12);
    const metadata = app.feature.authoring!.metadata!;
    await app.edit(app.feature.id, { level: 13, metadata: { ...metadata,
      spellSuggestions: metadata.spellSuggestions!.map(row => ({ ...row, level: 13 })) } });
    await app.edit(app.subclass.id, { references: app.subclass.authoring!.references.map(ref =>
      ref.optionId === app.feature.id ? { ...ref, level: 13 } : ref) });
    const moved = await app.advance(13, await app.previewOptions());
    expect(pool(moved, misty)?.current).toBe(3);
    expect(spells(moved, misty).map(row => row.rangerGrant)).toEqual(["wanderer", "wanderer"]);
  });

  test("keeping the same local class ID cannot transfer a Hunter loan to Demon Hunter", async () => {
    const app = await world("Hunter", "XPHB");
    await app.advance(4);
    await app.load({ classFile: pinnedClasses(["demonhunter", "WoW", "Demon Hunter|WoW"]) });
    const hero = await app.option("class", "Demon Hunter");
    const next = await app.draft(5);
    next.build.classes[0].origin = pcBuildOrigin(hero);
    const acquire = next.acquire.filter(row => row.optionId === app.subclass.id);
    expect(acquire.some(row => row.keys.some(key => key.includes(":spell:")))).toBe(true);
    await app.refuse({ ...next, acquire });
  });

  test.each(["XPHB", "TCE"])("a held Demon Hunter loan keeps its %s progression and cannot be borrowed again", async book => {
    const app = await world("Demon Hunter", book);
    const sheet = await app.read();
    const { build } = app.levelTo(sheet, app.klass, 4);
    build.classes[0].origin = pcBuildOrigin(app.klass);
    build.classes[0].subclass = pcBuildOrigin(app.subclass);
    await app.refuse(await app.draft(4));
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, build, sheet.revisions.build + 1));
    const held = (await app.unchanged()).after;
    expect(held.build.classes[0].subclass?.catalogId).toBe(app.subclass.id);
    // The client cannot transfer the held subclass to a new class instance or swap in a namesake.
    const fresh = await app.draft(5);
    const other = "other" as typeof ID;
    fresh.build.classes[0].id = other;
    fresh.build.startingClassId = other;
    for (const level of fresh.build.levels) level.classId = other;
    await app.refuse({ ...fresh, acquire: fresh.acquire.map(row => ({ ...row, classId: other })) });
    const copy = await app.create({ kind: "subclass", name: app.subclass.name, description: "Another progression.",
      parentId: app.subclass.parent!.id, metadata: app.subclass.authoring!.metadata });
    const swap = app.levelTo(held, app.klass, 5);
    swap.build.classes[0].subclass = pcBuildOrigin(copy);
    const ask = app.asks({ ...held, build: swap.build }, copy);
    expect(ask.keys.some(key => key.includes(":spell:"))).toBe(true);
    await app.refuse({ ...swap, acquire: [ask] });
    const five = await app.advance(5);
    expect(spells(five, misty).map(row => row.source)).toEqual([book === "TCE" ? "PHB" : "XPHB"]);
    await app.advance(14);
    const next = await app.draft(15);
    const refs = app.klass.authoring!.references;
    await app.edit(app.klass.id, { references: refs.filter(ref => !ref.grantsSubclass || ref.relation !== "mention") });
    await app.refuse(next);
    await app.edit(app.klass.id, { references: refs });
    const fifteen = await app.advance(15);
    expect(pool(fifteen, misty)?.current).toBe(3);
    expect(spells(fifteen, misty).map(row => row.source)).toEqual(Array(2).fill(book === "TCE" ? "PHB" : "XPHB"));
    const removed = await app.undo(3, app.options);
    expect(removed.build.classes[0].subclass).toBeUndefined();
    await app.refuse({ ...next, expectedRevision: removed.revisions.build });
  });

  test("reply recalculation keeps the paid award even after the GM hides its printing", async () => {
    const app = await world("Ranger");
    const start = await app.advance(15);
    const spell = spells(start, summon)[0];
    const paid = (await app.command({ kind: "cast", sourceId: spell.sourceId, spellId: spell.id, expected: start.revisions,
      payment: { kind: "freeUse", poolId: spell.rights!.poolId } }).expect(200)).body as PcSheet;
    expect(calculatePcSheetPreview(paid).spells.filter(row => row.rangerGrant).map(row => row.rangerGrant).sort())
      .toEqual(["reinforcements", "wanderer", "wanderer"]);
    // The same name at another source, local ID or printing never inherits the previous decision.
    for (const field of ["sourceId", "id", "spellId"] as const) {
      const stale = structuredClone(paid);
      const prior = spells(stale, summon)[0];
      Object.assign(prior, { [field]: field === "spellId" ? app.printing(summon, "TCE") : "other" });
      expect(calculatePcSheetPreview(stale).spells.find(row => row.id === spell.id)?.rangerGrant).toBeUndefined();
    }
    await app.hideSpell(summon, "XPHB");
    const hidden = await app.read();
    const [copy] = spells(hidden, summon);
    expect(copy.spellId).toBeUndefined();
    expect(copy.rangerGrant).toBe("reinforcements");
    expect(calculatePcSheetPreview(hidden).spells.find(row => row.id === spell.id)?.rangerGrant).toBe("reinforcements");
  });

  async function updateSubclass(app: Awaited<ReturnType<typeof world>>) {
    // The Update dialog accepts every new spell that starts ticked. No nested feature is added here.
    const originRef = `subclass:${ID}` as const;
    const current = await app.read();
    const option = await app.detail(app.subclass.id, app.owner.token);
    const unlisted = pcUnlistedSpells(current.build, originRef, option);
    const build = refreshPcOrigin(current.build, originRef, option, undefined, undefined, unlisted, current.ranger)!;
    const extra = pcReviewLines(option, originRef, { build, entity: current.entity }).filter(line => isPcMissingLine(option, line));
    const unticked = pcUntickedLines(current, originRef, option, extra);
    const keys = extra.filter(row => !unticked.has(row.key)).map(row => row.key);
    return app.run({ kind: "refreshOrigin", originRef, ...(keys.length ? { keys } : {}) });
  }

  const retained = [false, true].flatMap(rename => [
    { name: "Invisibility", rename, availability: "visible" },
    { name: summon, rename, availability: "deleted" },
    { name: "Invisibility", rename, availability: "deleted" },
    { name: "Invisibility", rename, availability: "hidden" },
  ]);
  test.each(retained)("retains the spent $availability $name on level-up and Update (rename $rename)", async ({ name, rename, availability }) => {
    const app = await world("Ranger", "XPHB", availability === "visible");
    if (name !== summon) {
      const metadata = app.subclass.authoring!.metadata;
      await app.edit(app.subclass.id, { metadata: { ...metadata, spellSuggestions: metadata.spellSuggestions!.map(row =>
        row.level === 11 ? { ...row, name, source: "XPHB" } : row) } });
    }
    const catalog = async () => {
      const selected = await app.detail(app.subclass.id, app.owner.token);
      return app.options.map(row => row.id === selected.id ? selected : row);
    };
    const initial = await catalog();
    const before = await app.advance(11, initial);
    const copies = spells(before, name);
    const grant = copies.find(row => row.rights?.poolId)!;
    const free = { kind: "cast", sourceId: grant.sourceId, spellId: grant.id, payment: { kind: "freeUse", poolId: grant.rights!.poolId } };
    await app.run(free);
    if (rename) await app.editSpell(name, "XPHB", { name: "Veil of Leaves" });
    if (availability === "deleted") await asToken(app.http.delete("/api/dnd5e/spells/" + grant.spellId), app.gm.token).expect(204);
    if (availability === "hidden") {
      await app.hideSpell(name, "XPHB");
      await app.editSpell(name, "XPHB", { name: rename ? "Veil of Leaves" : name, range: "Private edit" });
    }
    await app.edit(app.subclass.id, { description: "A new description." });
    const current = await catalog();
    const check = (sheet: PcSheet) => {
      const held = spells(sheet, rename ? "Veil of Leaves" : name);
      const paid = held.find(row => row.rights?.poolId)!;
      expect(sheet.calculated.pools.find(row => row.id === paid.rights?.poolId)?.current).toBe(0);
      expect(held.map(row => [row.id, row.rights?.poolId])).toEqual(copies.map(row => [row.id, row.rights?.poolId]));
      expect(paid.details?.range).toBe(grant.details?.range);
      expect(paid.spellId).toBe(availability === "visible" ? grant.spellId : undefined);
    };
    check(await app.advance(12, current));
    check(await updateSubclass(app));
    await app.reject(free);
    // Even a request from the previously visible preview cannot reclaim a private or deleted grant.
    const selected = current.find(row => row.id === app.subclass.id)!;
    expect(selected.metadata.spellSuggestions?.some(row => row.level === 11)).toBe(availability === "visible");
    await app.undo(11, current);
    const retaken = await app.advance(11, initial);
    expect(retaken.calculated.spells.some(row => row.rights?.poolId)).toBe(availability === "visible");
  });

  const trades = [summon, "Invisibility"].flatMap(name => ["none", "chain", "swap"].map(rename => ({ name, rename })));
  test.each(trades)("$name and Dimension Door stay separate grants when they trade names (rename $rename)", async ({ name, rename }) => {
    const door = "Dimension Door";
    const app = await world("Ranger", "XPHB", true);
    if (name !== summon) {
      const metadata = app.subclass.authoring!.metadata;
      await app.edit(app.subclass.id, { metadata: { ...metadata, spellSuggestions: metadata.spellSuggestions!.map(row =>
        row.level === 11 ? { ...row, name, source: "XPHB" } : row) } });
    }
    const catalog = async () => {
      const selected = await app.detail(app.subclass.id, app.owner.token);
      return app.options.map(row => row.id === selected.id ? selected : row);
    };
    const before = await app.advance(11, await catalog());
    const copies = spells(before, name);
    const grant = copies.find(row => row.rights?.poolId)!;
    const free = { kind: "cast", sourceId: grant.sourceId, spellId: grant.id, payment: { kind: "freeUse", poolId: grant.rights!.poolId } };
    await app.run(free);
    if (rename !== "none") {
      await app.editSpell(name, "XPHB", { name: "Veil of Leaves" });
      await app.editSpell(door, "XPHB", { name });
      if (rename === "swap") await app.editSpell(name, "XPHB", { name: door });
    }
    const current = await catalog();
    const id = (sheet: PcSheet, spellId: number) => sheet.calculated.spells.filter(row => row.spellId === spellId).map(row => row.id);
    const check = (sheet: PcSheet) => {
      const held = sheet.calculated.spells.filter(row => row.spellId === app.printing(name, "XPHB"));
      expect(held.map(row => [row.id, row.rights?.poolId])).toEqual(copies.map(row => [row.id, row.rights?.poolId]));
      expect(sheet.calculated.pools.find(row => row.id === grant.rights!.poolId)?.current).toBe(0);
      expect(id(sheet, app.printing(door, "XPHB"))).toHaveLength(sheet.calculated.level >= 13 ? 1 : 0);
    };
    check(await app.advance(12, current));
    const gained = await app.advance(13, current);
    check(gained);
    const updated = await updateSubclass(app);
    check(updated);
    expect(id(updated, app.printing(door, "XPHB"))).toEqual(id(gained, app.printing(door, "XPHB")));
    await app.reject(free);
  });

  const edits = ["TCE", "XPHB"].flatMap(book => [false, true].flatMap(rename =>
    ["level", "insert", "remove unrelated", "description", "mode"].map(edit => ({ book, rename, edit }))));
  test.each(edits)("$book keeps the spent Summon Fey after $edit on Update (rename $rename)", async ({ book, rename, edit }) => {
    const app = await world("Ranger", book);
    const before = await app.advance(15);
    const copies = spells(before, summon);
    const grant = copies.find(row => row.rights?.poolId)!;
    const free = { kind: "cast", sourceId: grant.sourceId, spellId: grant.id, payment: { kind: "freeUse", poolId: grant.rights!.poolId } };
    await app.run(free);
    if (rename) await app.editSpell(summon, "XPHB", { name: "Call the Fey" });
    const metadata = (await app.detail(app.subclass.id)).authoring!.metadata;
    const list = metadata.spellSuggestions!;
    if (edit === "level") for (const row of list) if (row.level === 11) row.level = 12;
    if (edit === "mode") for (const row of list) if (row.level === 11) row.mode = "prepared";
    if (edit === "insert") list.unshift({ ...list[0], name: "Invisibility", source: "XPHB" });
    if (edit === "remove unrelated") list.shift();
    await app.edit(app.subclass.id, edit === "description" ? { description: "A revised description." } : { metadata });

    const updated = await updateSubclass(app);
    const after = spells(updated, rename ? "Call the Fey" : summon);
    const payment = after.find(row => row.rights?.poolId)?.rights?.poolId;
    expect(updated.calculated.pools.find(row => row.id === payment)?.current).toBe(0);
    expect(after.map(row => [row.id, row.rights?.poolId])).toEqual(copies.map(row => [row.id, row.rights?.poolId]));
    expect(spells(updated, "Invisibility")).toHaveLength(edit === "insert" ? 1 : 0);
    expect(spells(updated, "Charm Person")).toHaveLength(edit === "remove unrelated" ? 0 : 1);
    await app.reject(free);
  });

  test.each(["replace", "remove"])("a GM can still %s the renamed spell grant", async edit => {
    const app = await world("Ranger");
    const before = await app.advance(15);
    const grant = spells(before, summon)[0];
    const free = { kind: "cast", sourceId: grant.sourceId, spellId: grant.id, payment: { kind: "freeUse", poolId: grant.rights!.poolId } };
    await app.run(free);
    await app.editSpell(summon, "XPHB", { name: "Call the Fey" });
    const metadata = (await app.detail(app.subclass.id)).authoring!.metadata!;
    await app.edit(app.subclass.id, { metadata: { ...metadata, spellSuggestions: metadata.spellSuggestions!.flatMap(row =>
      row.level !== 11 ? [row] : edit === "remove" ? [] : [{ ...row, name: "Invisibility", source: "XPHB" }]) } });
    const changed = await app.detail(app.subclass.id, app.owner.token);
    const keys = app.asks(await app.read(), changed).keys.filter(key => key.includes(":spell:"));
    expect(keys).toHaveLength(edit === "remove" ? 0 : 1);
    const replaced = await app.run({ kind: "refreshOrigin", originRef: "subclass:" + ID, ...(keys.length ? { keys } : {}) });
    expect(spells(replaced, "Invisibility")).toHaveLength(edit === "remove" ? 0 : 1);
    expect(spells(replaced, "Call the Fey")).toEqual([]);
    expect(replaced.calculated.pools.some(row => row.id === free.payment.poolId)).toBe(false);
  });

  test.each(["TCE", "XPHB"])("%s free uses, slots, Update and rest keep independent balances", async book => {
    const app = await world("Hunter", book);
    const sheet = await app.advance(15);
    const free = (name: string) => {
      const spell = spells(sheet, name).find(row => row.rights?.poolId)!;
      return { kind: "cast", sourceId: spell.sourceId, spellId: spell.id, payment: { kind: "freeUse", poolId: spell.rights!.poolId } };
    };
    const slot = (name: string, rank: number) => {
      const spell = spells(sheet, name).find(row => row.rights?.withSlot !== false)!;
      return { kind: "cast", sourceId: spell.sourceId, spellId: spell.id, payment: { kind: "slot", poolId: "slot:" + rank } };
    };
    const balances = (s: PcSheet) => [pool(s, summon)?.current, pool(s, misty)?.current,
      ...[3, 2].map(level => s.calculated.pools.find(row => row.slotLevel === level)?.spent)];
    const { run } = app;
    await app.reject(slot(summon, 2));
    await app.reject(slot(misty, 1));
    await app.reject({ ...free(misty), payment: free(summon).payment });
    expect(balances(await run(free(summon)))).toEqual([0, 3, 0, 0]);
    await app.reject(free(summon));
    await run(slot(summon, 3));
    await run(slot(misty, 2));
    expect(balances(await run(free(misty)))).toEqual([0, 2, 1, 1]);
    const award = sheet.build.features.find(row => row.source.catalogId === app.feature.id)!;
    for (const originRef of ["subclass:" + ID, "feature:" + award.id]) {
      const updated = await run({ kind: "refreshOrigin", originRef });
      expect(balances(updated)).toEqual([0, 2, 1, 1]);
    }
    await run(free(misty));
    expect(balances(await run(free(misty)))).toEqual([0, 0, 1, 1]);
    await app.reject(free(misty));
    expect(balances(await run({ kind: "rest", rest: { kind: "short", completed: true } }))).toEqual([0, 0, 1, 1]);
    expect(balances(await run({ kind: "rest", rest: { kind: "long", completed: true } }))).toEqual([1, 3, 0, 0]);
  });

  const summons = (sheet: PcSheet) => {
    const cast = (paid: "freeUse" | "slot") => {
      const spell = spells(sheet, summon).find(row => paid === "freeUse" ? row.rights?.poolId : row.rights?.withSlot !== false)!;
      return { kind: "cast", sourceId: spell.sourceId, spellId: spell.id,
        payment: { kind: paid, poolId: paid === "freeUse" ? spell.rights!.poolId! : "slot:3" } };
    };
    return { free: () => cast("freeUse"), slot: cast("slot") };
  };

  test.each([["Ranger", "XPHB"], ["Hunter", "XPHB"], ["Ranger", "TCE"], ["Hunter", "TCE"], ["PHB", "TCE"]])(
    "%s with %s casts Summon Fey for a minute on either payment", async (owner, book) => {
      const app = await world(owner, book);
      await app.advance(11);
      const start = await app.read();
      const { slot, ...others } = summons(start);
      const free = others.free();
      for (const cast of [free, slot]) {
        const before = await app.read();
        const short = { ...cast, feyMinute: true, expected: before.revisions };
        const paid = (await app.command(short).expect(200)).body as PcSheet;
        expect(paid.play.spent).toEqual({ ...before.play.spent, [cast.payment.poolId]: 1 });
        // A lost reply cannot pay or change the duration again.
        await app.command(short).expect(409);
        expect(await app.read()).toEqual(paid);
      }
      await app.reject({ ...free, feyMinute: true });
      await app.run(slot);
    }, 30_000);

  test("only the earned Summon Fey can last a minute, whatever the request claims", async () => {
    const app = await world("Ranger", "XPHB");
    // At ten the fixed grant is held, but the feature that shortens it is not.
    const ten = await app.advance(10);
    await app.reject({ ...summons(ten).slot, feyMinute: true });
    expect(spells(ten, summon)[0].rangerGrant).toBeUndefined();
    const earned = await app.advance(11);
    const { slot, free: paidFree } = summons(earned);
    const free = paidFree();
    const build = structuredClone(earned.build);
    const mine = "mine" as PcSpellId;
    build.spellSources.find(row => row.id === slot.sourceId)!.spells.push({ id: mine, name: summon, source: "XPHB", level: 3,
      spellId: app.printing(summon, "XPHB"), availability: "alwaysPrepared" });
    await app.save({ build, expectedRevision: earned.revisions.build }, app.owner.token).expect(200);
    await app.reject({ ...slot, spellId: mine, feyMinute: true });
    await app.reject({ ...slot, payment: { kind: "slot", poolId: "slot:2" }, feyMinute: true });
    await app.reject({ ...slot, payment: free.payment, spellId: mine, feyMinute: true });
    const step = spells(earned, misty)[0];
    await app.reject({ ...slot, sourceId: step.sourceId, spellId: step.id, feyMinute: true });
    const before = await app.read();
    for (const feyMinute of [false, "minute", 1]) await app.command({ ...slot, feyMinute, expected: before.revisions }).expect(400);
    await app.command({ ...slot, feyMinute: true, rangerGrant: "reinforcements", expected: before.revisions }).expect(400);
    await app.command({ ...slot, feyMinute: true, expected: before.revisions }, (await createPlayer()).token).expect(404);
    expect(await app.read()).toEqual(before);
    await app.undo(11, app.options);
    await app.reject({ ...slot, feyMinute: true });
    const again = summons(await app.advance(11)).free();
    // A saved award keeps its terms through a rename and once the GM hides the printing.
    await app.editSpell(summon, "XPHB", { name: "Call the Fey" });
    await app.hideSpell(summon, "XPHB");
    await app.run({ ...again, feyMinute: true });
  }, 30_000);

  test("the hidden slot copy can still be cast for a minute", async () => {
    const app = await world("Ranger", "XPHB");
    const earned = await app.advance(11);
    const { slot } = summons(earned);
    expect(spells(earned, summon).find(row => row.id === slot.spellId)?.binding).toBeUndefined();
    await app.hideSpell(summon, "XPHB");
    expect((await app.run({ ...slot, feyMinute: true })).play.spent["slot:3"]).toBe(1);
  }, 30_000);

  test.each(["free", "slot"] as const)("a short Summon Fey paid with a %s keeps Hunter's Mark, and an ordinary one ends it", async payment => {
    const app = await world("Ranger", "XPHB");
    await app.advance(11);
    const rows = parse5eToolsSpells(JSON.parse(readFileSync(join(pinnedData, "spells/spells-xphb.json"), "utf8")));
    const { results } = await import5eToolsSpells(rows.filter(row => row.name === "Hunter's Mark"));
    const id = "mark" as PcSpellId;
    const earned = await app.read();
    const { slot, free } = summons(earned);
    const held = structuredClone((await app.stored())!.build);
    held.spellSources.find(row => row.id === slot.sourceId)!.spells.push({ id, name: "Hunter's Mark", level: 1, spellId: results[0].spellId!, availability: "alwaysPrepared" });
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, held, earned.revisions.build + 1));
    const table = await wizardEncounter(app, true);
    const marks = async () => (await table.stored()).effects!.applications;
    expect(await table.send([{ type: "useCast", values: { targetId: 0, quarryId: 1, spends: await seenSpend(table.stored), command: { kind: "cast", sourceId: slot.sourceId,
      spellId: id, payment: { kind: "slot", poolId: "slot:1" as never }, expected: (await app.read()).revisions } } }])).toEqual({ success: true });
    const before = { marks: await marks(), sheet: await app.read() };
    expect(before.marks).toMatchObject([{ cast: { name: "huntersMark" }, recipients: [{ instanceId: 1 }], clock: { remaining: 600 } }]);
    const cast = payment === "slot" ? slot : free();
    const { poolId } = cast.payment;
    const short = { ...cast, feyMinute: true, expected: before.sheet.revisions };
    await app.command(short).expect(200);
    await app.command(short).expect(409);
    expect(await marks()).toEqual(before.marks);
    expect((await app.read()).play.spent).toEqual({ ...before.sheet.play.spent, [poolId]: 1 });
    // The board cannot be asked for the short casting, nor for an ordinary one that spares the mark.
    const { revisions, play } = await app.read();
    const command = { ...slot, expected: revisions } as never;
    // Nor does a sheet away from the board pay for the ordinary one and leave the mark up.
    for (const away of [slot, free()]) await app.reject(away);
    const replaces = heldConcentration((await table.stored()).effects!, 0);
    for (const values of [{ command: { ...slot, feyMinute: true, expected: revisions } as never, replaces }, { command }]) {
      expect(await table.send([{ type: "useCast", values: { targetId: 0, spends: await seenSpend(table.stored, "action"), ...values } }])).toMatchObject({ success: false });
    }
    expect((await app.read()).play.spent).toEqual(play.spent);
    expect(await table.send([{ type: "useCast", values: { targetId: 0, spends: await seenSpend(table.stored, "action"), command, replaces } }])).toEqual({ success: true });
    expect(await marks()).toEqual([]);
    expect((await app.read()).play.spent["slot:3"]).toBe(payment === "slot" ? 2 : 1);
    await table.correct();
    expect(await marks()).toEqual(before.marks);
    expect((await app.read()).play.spent).toEqual(play.spent);
  }, 30_000);

  test("a bound Ranger's short cast leaves the board's concentration alone", async () => {
    const app = await world("Ranger", "XPHB");
    await app.advance(11);
    const table = await wizardEncounter(app);
    await table.board.send({ type: "effect", values: { type: "apply", source: 0,
      preset: { name: "Consecration", concentration: true }, targets: [{ instanceId: 0 }] } });
    const before = await app.read();
    const { free } = summons(before);
    const { version } = await table.stored();
    const paid = await app.run({ ...free(), feyMinute: true });
    expect(paid.context.authority).toMatchObject({ kind: "live", combat: { isConcentrating: true } });
    expect((await table.stored()).version).toBe(version);
  }, 30_000);

  test("TCE releases a prepared Summon Fey at 11, restores it on Undo and retires only the removed allowance", async () => {
    const app = await world("Ranger");
    await app.advance(8);
    const next = await app.draft(9);
    const spellId = app.printing(summon, "XPHB");
    await app.onList(spellId, app.klass.id);
    const source = next.build.spellSources.find(row => row.classId === ID)!;
    const id = "ordinary-summon" as PcSpellId;
    source.spells.push({ id, spellId, name: summon, level: 3, availability: "preparable" });
    next.build.levels[8].spells = [spellId];
    await app.save({ ...next, levelPreparation: { classId: ID, spellIds: [spellId], expectedPlay: (await app.read()).revisions.play } }, app.owner.token).expect(200);
    const ten = await app.advance(10);
    expect(ten.play.preparedSpellIds).toEqual([id]);
    expect(spells(ten, summon)).toMatchObject([{ id, prepared: true, details: { materialCost: "worth 300 GP", concentration: true } }]);
    expect(spells(ten, summon)[0].rangerGrant).toBeUndefined();
    const eleven = await app.advance(11);
    expect(eleven.calculated.spellPreparation[0].count).toBe(0);
    expect(eleven.play.preparedSpellIds).toEqual([]);
    const ordinary = spells(eleven, summon).find(row => row.id === id)!;
    expect(ordinary).toMatchObject({ prepared: false, canPrepare: false });
    expect(ordinary.rangerGrant).toBeUndefined();
    const grant = spells(eleven, summon).find(row => row.id !== id)!;
    expect(grant).toMatchObject({ rangerGrant: "reinforcements", rights: { withSlot: true } });
    const cast = { kind: "cast", sourceId: grant.sourceId, spellId: grant.id };
    const free = { ...cast, payment: { kind: "freeUse", poolId: grant.rights!.poolId } };
    await app.reject({ ...free, spellId: id });
    await app.run(free);
    await app.run({ ...cast, payment: { kind: "slot", poolId: "slot:3" } });
    const down = await app.undo(11, app.options);
    expect(down.play.preparedSpellIds).toEqual([id]);
    expect(pool(down, summon)).toBeUndefined();
    const again = await app.advance(11);
    expect(again.play.preparedSpellIds).toEqual([]);
    expect(pool(again, summon)?.current).toBe(1);
    expect(again.calculated.pools.find(row => row.slotLevel === 3)?.spent).toBe(1);
  });

  test("a hidden original blocks both prints, while an unavailable revision leaves the old copy intact", async () => {
    const app = await world("Ranger");
    await app.hideSpell("Charm Person", "PHB");
    await app.hideSpell(misty, "XPHB");
    await app.editSpell("Dispel Magic", "XPHB", { name: "Dispel Enchantment", aliases: ["Dispel Magic"] });
    await app.editSpell("Dimension Door", "PHB", { range: "Self" });
    const shown = await app.detail(app.subclass.id, app.owner.token);
    expect(shown.metadata.spellSuggestions?.map(row => row.name)).not.toContain("charm person");
    expect(shown.revisedSpellNames).toEqual(["mislead"]);
    const sheet = await app.advance(14);
    expect(spells(sheet, "Charm Person")).toEqual([]);
    for (const name of [misty, "Dispel Magic", "Dimension Door"]) {
      expect(spells(sheet, name)).toMatchObject([{ spellId: app.printing(name, "PHB") }]);
    }
    const [earlier] = spells(sheet, misty);
    await app.hideSpell(misty, "XPHB", false);
    const next = await app.draft(15);
    await app.save({ ...next, entity: { abilityScores: { ...sheet.entity.abilityScores, wis: 8 } } }, app.owner.token).expect(200);
    const mixed = await app.read();
    expect(spells(mixed, misty)).toMatchObject([{ id: earlier.id, spellId: earlier.spellId }, { spellId: app.printing(misty, "XPHB") }]);
    expect(pool(mixed, misty)).toMatchObject({ current: 1, capacity: 1 });
  });

  test("renaming a fixed spell retains its own copies, including a spent grant on Update", async () => {
    const app = await world("Ranger");
    const before = await app.advance(15);
    const grant = spells(before, summon)[0];
    const free = { kind: "cast", sourceId: grant.sourceId, spellId: grant.id, payment: { kind: "freeUse", poolId: grant.rights!.poolId } };
    await app.run(free);
    await app.editSpell(summon, "XPHB", { name: "Call the Fey" });
    await app.editSpell(misty, "PHB", { name: "Misty Passage" });
    const held = await app.read();
    const feature = held.build.features.find(row => row.source.catalogId === app.feature.id)!;
    for (const [id, originRef] of [[app.subclass.id, "subclass:" + ID], [app.feature.id, "feature:" + feature.id]] as const) {
      const option = await app.detail(id, app.owner.token);
      expect(app.asks(held, option).keys.filter(key => key.includes(":spell:"))).toEqual([]);
      await app.run({ kind: "refreshOrigin", originRef });
    }
    const updated = await app.read();
    expect(spells(updated, "Call the Fey")).toMatchObject([{ id: grant.id, spellId: grant.spellId }]);
    expect(spells(updated, misty).map(row => row.id)).toEqual(spells(before, misty).map(row => row.id));
    expect(updated.calculated.pools.find(row => row.id === free.payment.poolId)?.current).toBe(0);
    await app.reject(free);
  });
});

const rangerGrants = new Map([
  ["Gloom Stalker|XGE", ["Disguise Self", "Rope Trick", "Fear", "Greater Invisibility", "Seeming"]],
  ["Horizon Walker|XGE", ["Protection from Evil and Good", "Misty Step", "Haste", "Banishment", "Teleportation Circle"]],
  ["Monster Slayer|XGE", ["Protection from Evil and Good", "Zone of Truth", "Magic Circle", "Banishment", "Hold Monster"]],
  ["Swarmkeeper|TCE", ["Mage Hand", "Faerie Fire", "Web", "Gaseous Form", "Arcane Eye", "Insect Plague"]],
  ["Drakewarden|FTD", ["Thaumaturgy"]],
]);

test.skipIf(!existsSync(pinnedData)).each([true, false])(
  "Ranger and Hunter take the revised spells of older subclasses (default sources %s)", async defaultSources => {
    const app = await rangerWorld(defaultSources, ...rangerGrants.keys());
    const names = new Set([...rangerGrants.values()].flat());
    for (const book of defaultSources ? ["xphb"] : ["phb", "xphb"]) {
      const raw = parse5eToolsSpells(JSON.parse(readFileSync(join(pinnedData, "spells/spells-" + book + ".json"), "utf8")));
      const { results } = await import5eToolsSpells(raw.filter(spell => typeof spell.name === "string" && names.has(spell.name)));
      expect(results.filter(row => row.status === "inserted")).toHaveLength(names.size);
    }
    const options = await app.previewOptions();
    const empty = await app.read();
    for (const name of ["Ranger", "Hunter"]) {
      const klass = options.find(row => row.kind === "class" && row.name === name && row.source !== "PHB")!;
      for (const [key, expected] of rangerGrants) {
        const option = options.find(row => row.kind === "subclass" && row.parent?.source === "XPHB" && row.name + "|" + row.source === key)!;
        const projected = await app.detail(option.id, app.owner.token);
        const start = app.levelTo(empty, klass, 2);
        const lower = await app.saved(start.acquire, { build: start.build });
        const { build, acquire } = app.levelTo(lower, klass, 17);
        build.classes[0].subclass = pcBuildOrigin(option);
        const learned = await app.saved([...acquire, app.asks({ ...lower, build }, projected)], { build });
        const granted = learned.build.spellSources.flatMap(source => source.spells).map(row => row.name + "|" + row.source).sort();
        expect(granted).toEqual(expected.map(spell => spell + "|XPHB").sort());
        await app.saved([], { build: empty.build });
      }
    }
  }, 60_000,
);
