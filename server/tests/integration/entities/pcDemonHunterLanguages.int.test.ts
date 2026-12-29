import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import type { PcCatalogChoice } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireRequest, PcFeature, PcFeatureChoice, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcAcquireChoices } from "shared/domain/encounters/dnd5e/pcAcquire/choices.js";
import { pcBuildOrigin, pcCatalogOrigin, pcCatalogParagraphs } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { resolveChangePlan } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { azerothLanguages, azerothRare } from "shared/domain/encounters/dnd5e/pcLanguages.js";
import { pcTrainingKey } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { asToken } from "../../support/http.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const client = "../../../../client/src/pages/Compendium/components/pcSheet";
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

const clientPreview = () => import(/* @vite-ignore */ `${client}/features/acquireDraft.js`) as Promise<{
  previewAcquire: (base: object, items: object[], answers: object, catalog: object) => {
    loading: boolean; invalid: boolean; requests: PcAcquireRequest[];
    nodes: { id: string; reached: PcCatalogChoice[]; given: PcFeatureChoice[]; option: { id: number }; choices: PcCatalogChoice[] }[];
  };
}>;

const warcraft = [...azerothLanguages.unaffiliated, ...azerothRare];
const answer = (...labels: string[]) => picks("language-1", ...labels.map((label): [string, string] => ["language:" + pcTrainingKey(label), label]));
const languages = (choices: PcCatalogChoice[]) => {
  const choice = choices.find(row => row.key === "language-1");
  if (choice?.kind !== "proficiency") throw Error("Missing Deft Explorer languages");
  expect(choice.count).toBe(2);
  return choice.values.map(value => value.label);
};

async function expandLanguages(
  app: Pick<Awaited<ReturnType<typeof pinnedWorld>>, "detail" | "edit">, id: number, edit: "extra language" | "extra slot",
) {
  const { choices } = (await app.detail(id)).authoring!;
  const question = choices.find(choice => choice.key === "language-1");
  if (question?.kind !== "proficiency") throw Error("Missing language question");
  if (edit === "extra language") question.values.push({ category: "language", value: "language:vrykul", label: "Vrykul" });
  else question.count = 3;
  await app.edit(id, { choices });
}

async function world(standard: boolean) {
  const app = await pinnedWorld({ throughLevel: 2, classFile: pinnedClasses(["demonhunter", "WoW", "Demon Hunter|WoW"]) });
  const token = app.owner.token;
  const options = new Map(await Promise.all((await app.previewOptions()).map(async row => [row.id, await app.detail(row.id, token)] as const)));
  const hero = [...options.values()].find(row => row.kind === "class")!;
  const direct = [...options.values()].find(row => row.kind === "subclass")!;
  const deft = [...options.values()].find(row => row.name === "Deft Explorer")!;
  const feature = (sheet: PcSheet) => sheet.build.features.find(row => row.source.catalogId === deft.id)!;
  const save = async (body: object) => {
    const response = await app.save(body, token);
    if (response.status !== 200) throw Error(JSON.stringify(response.body));
    return app.read();
  };
  const refuse = async (body: object) => {
    const before = await app.read();
    await app.save(body, token).expect(400);
    expect(await app.read()).toEqual(before);
  };
  const blank = await app.read();
  await app.command({ kind: "grantLevel", level: 2, expected: { play: blank.revisions.play } }, app.gm.token).expect(200);
  const start = app.levelTo(await app.read(), hero, 1);
  start.build.classes[0].subclass = pcBuildOrigin(direct);
  start.build.classes[0].hitDie = 10;
  if (standard) {
    const learned = ["Common", "Gnomish", "Goblin"];
    start.build.training.languages = learned;
    start.build.originLanguages = { table: "standard", learned };
  }
  await refuse(start);
  const one = await save({ ...start, earlyDemonHunter: true });
  const update = async (sheet: PcSheet) => {
    const response = await app.command({ kind: "refreshOrigin", originRef: "feature:" + feature(sheet).id,
      expected: { build: sheet.revisions.build } }).expect(200);
    expect(response.body.refreshIssues ?? []).toEqual([]);
    return app.read();
  };
  const undo = (sheet: PcSheet) => {
    const { build, entity } = resolveChangePlan(sheet, { kind: "removeLevels", fromLevel: 2 }, options);
    return save({ build, entity, expectedRevision: sheet.revisions.build });
  };
  const level = (sheet: PcSheet) => app.levelTo(sheet, hero, 2);
  const request = (sheet: PcSheet, selections: ReturnType<typeof answer>) => ({
    expectedRevision: sheet.revisions.build, build: sheet.build,
    acquire: [app.asks(sheet, deft, [selections], feature(sheet).id)],
  });
  return { ...app, hero, direct, deft, options, one, level, feature, save, refuse, update, undo, request };
}

describe.skipIf(!existsSync(pinnedData))("Deft Explorer languages", () => {
  test("a player with standard Origin can take two Warcraft languages from the level preview and keep them through Update", async () => {
    const app = await world(true);
    const { previewAcquire } = await clientPreview();
    const { build, expectedRevision } = app.level(app.one);
    const items = [app.hero, app.direct].map(row => ({ optionId: row.id, classId: ID }));
    const preview = (choices: object) => previewAcquire({ build, entity: app.one.entity, previous: app.one.build },
      items, { choices, ticks: {} }, { options: app.options, failed: new Set() });
    const node = preview({}).nodes.find(row => row.option.id === app.deft.id)!;
    expect(languages(node.choices)).toEqual(warcraft);
    const selected = answer("Draenei", "Titan");
    const result = preview({ [node.id]: { [selected.key]: { dirty: true, picks: selected.selections } } });
    expect([result.loading, result.invalid]).toEqual([false, false]);
    const two = await app.save({ build, expectedRevision, acquire: result.requests });
    const learned = [...app.one.build.training.languages, "Draenei", "Titan"];
    expect(two.build.training.languages).toEqual(learned);
    expect(two.entity.languages).toEqual(learned);
    expect(app.feature(two).choices).toEqual([selected]);
    const original = await app.update(two);
    expect(app.feature(original).choices).toEqual([selected]);
    await app.edit(app.deft.id, { sections: [{ text: "Clarified description." }] });
    const updated = await app.update(original);
    expect(app.feature(updated).choices).toEqual([selected]);
    expect(updated.build.training.languages).toEqual(learned);
    const current = await app.detail(app.deft.id, app.owner.token);
    const held = app.feature(updated);
    const offered = pcAcquireChoices(current, { build: updated.build, characterLevel: 2, featureId: held.id });
    expect(languages(offered)).toContain("Draenei");
    expect(languages(offered)).not.toContain("Vrykul");
    const mixed = answer("Draenei", "Eredun");
    const changed = await app.save({ expectedRevision: updated.revisions.build, build: updated.build,
      acquire: [app.asks(updated, current, [mixed], held.id)] });
    expect(app.feature(changed).choices).toEqual([mixed]);
    expect(changed.build.training.languages).toEqual([...app.one.build.training.languages, "Draenei", "Eredun"]);
    await app.refuse(app.request(changed, selected));
    expect((await app.undo(changed)).build.training.languages).toEqual(app.one.build.training.languages);
  });

  test.each([
    ["feature rename", { name: "Deft Explorer (table)" }], ["feature source", { source: "TABLE" }], ["feature level", { level: 1 }],
    ["extra language", "extra language"], ["extra slot", "extra slot"],
  ] as const)("Update keeps exactly the held pair after a catalog edit (%s)", async (_, edit) => {
    const app = await world(true);
    const two = await app.save(app.level(app.one));
    const selected = answer("Draenei", "Titan");
    const taken = await app.save(app.request(two, selected));
    if (typeof edit === "string") await expandLanguages(app, app.deft.id, edit);
    else await app.edit(app.deft.id, edit);
    const updated = await app.update(taken);
    expect(app.feature(updated).choices).toEqual([selected]);
    expect(updated.build.training.languages).toEqual([...app.one.build.training.languages, "Draenei", "Titan"]);
    expect(updated.entity.languages).toEqual(updated.build.training.languages);
  });

  test("a saved older pair remains readable without Origin but neither language is newly available on retake", async () => {
    const app = await world(false);
    const two = await app.save(app.level(app.one));
    const prior = answer("Moonkin", "Quilboar");
    const stored = (await app.stored())!;
    const { build } = stored;
    const feature = build.features.find(row => row.id === app.feature(two).id)!;
    feature.choices = [prior];
    build.training.languages.push("Moonkin", "Quilboar");
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, build, stored.build_revision + 1));
    const old = await app.read();
    const held = pcAcquireChoices(app.deft, { build: old.build, characterLevel: 2, featureId: feature.id });
    expect(languages(held)).toEqual([...warcraft, "Moonkin", "Quilboar"]);
    const edited = await app.save({ build: { ...old.build, story: { ...old.build.story, alignment: "Neutral" } }, expectedRevision: old.revisions.build });
    const updated = await app.update(edited);
    expect(app.feature(updated).choices).toEqual([prior]);
    expect(updated.build.training.languages).toEqual(old.build.training.languages);
    const mixed = answer("Moonkin", "Titan");
    const changed = await app.save(app.request(updated, mixed));
    expect(app.feature(changed).choices).toEqual([mixed]);
    expect(changed.build.training.languages).toEqual(["Moonkin", "Titan"]);
    await app.refuse(app.request(changed, prior));
    const undone = await app.undo(changed);
    expect(undone.build.training.languages).toEqual(app.one.build.training.languages);
    expect(app.feature(undone)).toBeUndefined();
    const retaken = await app.save(app.level(undone));
    await app.refuse(app.request(retaken, prior));
    await app.refuse(app.request(retaken, answer("Titan", "Titan")));
    const taken = await app.save(app.request(retaken, answer("Titan", "Vrykul")));
    expect(taken.build.training.languages).toEqual(["Titan", "Vrykul"]);
    expect(app.feature(taken).choices).toEqual([answer("Titan", "Vrykul")]);

    // A GM replacing the unrestricted pick with a named list still removes picks that no longer fit.
    const values = ["Titan", "Eredun"].map(label => ({ value: "language:" + pcTrainingKey(label), label, category: "language" as const }));
    await app.edit(app.deft.id, { choices: [{ kind: "proficiency", key: prior.key, label: "Languages", count: 2, values }] });
    await app.command({ kind: "refreshOrigin", originRef: "feature:" + app.feature(taken).id,
      expected: { build: taken.revisions.build } }).expect(200);
    const restricted = await app.read();
    expect(app.feature(restricted).choices).toEqual([answer("Titan")]);
    expect(restricted.build.training.languages).toEqual(["Titan"]);
  });

  test("Its own class accepts the player preview on a Compendium add and Edit choices without a class ID", async () => {
    const app = await world(false);
    const two = await app.save(app.level(app.one));
    const removed = await app.save({ expectedRevision: two.revisions.build,
      build: { ...two.build, features: two.build.features.filter(row => row.id !== app.feature(two).id) } });
    const { previewAcquire } = await clientPreview();
    const feature: PcFeature = { id: "new-deft" as PcFeature["id"], name: app.deft.name, source: pcCatalogOrigin(app.deft),
      category: "class", level: 2, choices: [], paragraphs: pcCatalogParagraphs(app.deft) };
    const choose = async (sheet: PcSheet, adding: boolean, selected: PcFeatureChoice) => {
      const build = adding ? { ...sheet.build, features: [...sheet.build.features, feature] } : sheet.build;
      const base = { build, entity: sheet.entity, ...adding ? { stored: sheet.build } : { previous: sheet.build } };
      const item = { optionId: app.deft.id, featureId: feature.id, ...adding ? { answered: true } : { editing: true } };
      const preview = (choices: object) => previewAcquire(base, [item], { choices, ticks: {} }, { options: app.options, failed: new Set() });
      const [node] = preview({}).nodes;
      expect(languages(node.reached)).toEqual(warcraft);
      const result = preview({ [node.id]: { [selected.key]: { dirty: true, picks: selected.selections } } });
      expect([result.loading, result.invalid]).toEqual([false, false]);
      expect(result.requests[0].classId).toBeUndefined();
      const features = build.features.map(row => row.id === feature.id ? { ...row, choices: result.nodes[0].given } : row);
      return app.save({ expectedRevision: sheet.revisions.build, build: { ...build, features }, acquire: result.requests });
    };
    const added = await choose(removed, true, answer("Draenei", "Titan"));
    expect(added.build.training.languages).toEqual(["Draenei", "Titan"]);
    expect(app.feature(added).classId).toBeUndefined();
    const changed = await choose(added, false, answer("Draenei", "Vrykul"));
    expect(changed.build.training.languages).toEqual(["Draenei", "Vrykul"]);
    expect(app.feature(await app.update(changed)).choices).toEqual([answer("Draenei", "Vrykul")]);
  });

  test("copies, renamed lookalikes and a different parent cannot inherit the printed language exception", async () => {
    const app = await pinnedWorld({ throughLevel: 2, classFile: pinnedClasses(["ranger", "XPHB"], ["fighter", "XPHB"]) });
    const deft = await app.option("classFeature", "Deft Explorer", 2);
    const fighter = await app.option("class", "Fighter");
    const other = (await app.previewOptions()).find(row => row.kind === "classFeature" && row.parent?.id === deft.parent!.id && row.id !== deft.id)!;
    const { build } = await app.read();
    const offers = async (id: number) => {
      const detail = await app.detail(id, app.owner.token);
      expect(JSON.stringify(detail)).not.toContain("classFeature:deft explorer|");
      return languages(pcAcquireChoices(detail, { build, characterLevel: 2, persisted: [answer("Titan")] }));
    };
    expect(await offers(deft.id)).toContain("Titan");
    const copy = await asToken(app.http.post(`/api/dnd5e/pc-options/${deft.id}/duplicate`), app.gm.token)
      .send({ name: deft.name, source: deft.source }).expect(201);
    await app.hide(copy.body.id, false);
    expect(await offers(copy.body.id)).not.toContain("Titan");
    await app.edit(other.id, deft.authoring!);
    expect(await offers(other.id)).not.toContain("Titan");
    await app.hide(deft.parent!.id);
    await asToken(app.http.get(`/api/dnd5e/pc-options/${deft.id}`).query({ campaignId: app.campaign.id }), app.owner.token).expect(404);
    await app.hide(deft.parent!.id, false);
    await app.edit(deft.id, { parentId: fighter.id });
    expect(await offers(deft.id)).not.toContain("Titan");
  });

  test.each(["Ranger", "Hunter"])("%s keeps the Origin list and its Warcraft picks on Update", async name => {
    const app = await pinnedWorld({ throughLevel: 2, classFile: pinnedClasses(["ranger", "XPHB"], ["hunter", "WoW"]) });
    const klass = await app.option("class", name);
    const deft = await app.option("classFeature", "Deft Explorer", 2);
    const blank = await app.read();
    await app.command({ kind: "grantLevel", level: 2, expected: { play: blank.revisions.play } }, app.gm.token).expect(200);
    await app.save(app.levelTo(await app.read(), klass, 1), app.owner.token).expect(200);
    const next = app.levelTo(await app.read(), klass, 2);
    const offered = () => languages(pcAcquireChoices(deft, { build: next.build, characterLevel: 2, classId: ID }));
    expect(offered()).not.toContain("Titan");
    next.build.originLanguages = { table: "standard", learned: ["Common"] };
    expect(offered()).not.toContain("Titan");
    next.build.originLanguages = { table: "alliance", learned: ["Common"] };
    next.build.training.languages = ["Common"];
    expect(offered()).toEqual(warcraft);
    await app.save(next, app.owner.token).expect(200);
    const sheet = await app.read();
    const feature = sheet.build.features.find(row => row.source.catalogId === deft.id)!;
    const selected = answer("Draenei", "Titan");
    await app.save({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [app.asks(sheet, deft, [selected], feature.id)] }, app.owner.token).expect(200);
    const taken = await app.read();
    expect(taken.build.training.languages).toEqual(["Common", "Draenei", "Titan"]);
    const update = async (before: PcSheet) => {
      await app.command({ kind: "refreshOrigin", originRef: "feature:" + feature.id,
        expected: { build: before.revisions.build } }).expect(200);
      const updated = await app.read();
      expect(updated.build.features.find(row => row.id === feature.id)?.choices).toEqual([selected]);
      expect(updated.build.training.languages).toEqual(taken.build.training.languages);
      return updated;
    };
    let current = await update(taken);
    for (const [id, change] of [
      [deft.parent!.id, { name: "Ranger (table)" }], [deft.id, { name: "Deft Explorer (table)" }],
      [deft.parent!.id, { source: "TABLE" }], [deft.id, { source: "TABLE" }], [deft.id, { level: 1 }],
    ] as const) {
      await app.edit(id, change);
      current = await update(current);
    }
    await expandLanguages(app, deft.id, "extra language");
    const expanded = await update(current);
    await expandLanguages(app, deft.id, "extra slot");
    await update(expanded);
  });
});
