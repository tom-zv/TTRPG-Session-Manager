import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { usePcSheetAdapter } from "../adapter.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { emptyCaster, reprojectSheet } from "../testSupport/fixtures.js";
import { acquireAsServer } from "../testSupport/realShapes.js";
import { renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import { openDecisions } from "../build/buildStatus.js";
import { acquireItemId, changedAcquisitions, NO_ANSWERS, previewAcquire, type AcquireAnswers } from "./acquireDraft.js";
import { useFeatureEditing } from "./FeatureEditing.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

// Storm Soul's environment is the one saved in Storm Aura: one question for both.
const ID = "barbarian" as PcClassId;
const option = (id: number, name: string, level: number | undefined, patch: Partial<PcCatalogOptionDetail> = {}): PcCatalogOptionDetail => ({
  id, kind: "classFeature", name, source: "IRONVALE", origin: "homebrew", ...(level === undefined ? {} : { level }), sections: [{ text: `${name} rules.` }], metadata: {}, choices: [], references: [], ...patch,
});
const list = (targets: PcCatalogOptionDetail[]) => [{ key: "storm", label: "Choose an environment", kind: "catalog" as const, count: 1, options: targets }];
const [desert3, tundra3] = [option(1, "Desert", 3), option(2, "Tundra", 3)];
const [desert6, tundra6] = [["fire", 3, "Desert"], ["cold", 4, "Tundra"]].map(([value, id, name]) =>
  option(id as number, name as string, 6, { metadata: { defenses: [{ category: "resistances", value: value as string }] } }));
const bareAura = option(10, "Storm Aura", 3, { choices: list([desert3, tundra3]) });
const soul = option(11, "Storm Soul", 6, { choices: list([desert6, tundra6]), references: [{ relation: "mention", option: bareAura }] });
const aura = { ...bareAura, references: [{ relation: "mention" as const, option: soul }] };
const barbarian = option(12, "Barbarian", undefined, { kind: "class", references: [{ relation: "progression", option: aura, level: 3 }, { relation: "progression", option: soul, level: 6 }] });
const options = new Map([barbarian, aura, soul, desert3, tundra3, desert6, tundra6].map(entry => [entry.id, entry]));
const catalog = { options, failed: new Set<number>() };

const base: PcBuild = {
  ...emptyCaster.build, classes: [{ id: ID, origin: pcBuildOrigin(barbarian), level: 6, hitDie: 12 }], startingClassId: ID, features: [], spellSources: [],
  levels: [1, 2, 3, 4, 5, 6].map(level => ({ level, classId: ID, spells: [] })),
};
const item = { optionId: barbarian.id, classId: ID };
const node = (feature: PcCatalogOptionDetail) => `${barbarian.id}@${ID}>${barbarian.id}:feature:${feature.id}`;
const inDesert: AcquireAnswers = { ticks: {}, choices: { [node(aura)]: { storm: { picks: [{ key: "1", label: "Desert", catalogId: desert3.id }], dirty: true } } } };
const preview = (answers: AcquireAnswers) => previewAcquire({ build: base, entity: emptyCaster.entity }, [item], answers, catalog);
const asked = (answers: AcquireAnswers, feature: PcCatalogOptionDetail) => preview(answers).nodes.find(entry => entry.id === node(feature))?.choices.map(choice => choice.key);
const environments = (build: PcBuild) => build.features.filter(feature => feature.from).map(feature => [feature.name, feature.source.catalogId]);
const taken = () => acquireAsServer(base, emptyCaster.entity, preview(inDesert).requests, options);

test("a level that brings both asks the environment once, in Storm Aura", () => {
  expect([asked(NO_ANSWERS, aura), asked(NO_ANSWERS, soul)]).toEqual([["storm"], ["storm"]]);
  expect(asked(inDesert, soul)).toEqual([]);
  expect(environments(preview(inDesert).build)).toEqual([["Desert", desert3.id], ["Desert", desert6.id]]);
  expect(environments(taken())).toEqual([["Desert", desert3.id], ["Desert", desert6.id]]);
});

const openAt = (build: PcBuild, name: string, read = options) => openDecisions(build, emptyCaster.entity, { ...catalog, options: read }).decisions
  .flatMap(decision => decision.kind === "line" && decision.source === name ? [decision.item] : []);

test("answering an open Aura in Build takes the held Soul's new pick and resistance in the same save", () => {
  const build = { ...base, features: taken().features.filter(feature => !feature.from).map(feature => ({ ...feature, choices: [] })) };
  const [question] = openAt(build, aura.name);
  const answers = { ticks: {}, choices: { [acquireItemId(question)]: { storm: { picks: [{ key: "2", label: "Tundra", catalogId: tundra3.id }], dirty: true } } } };
  const { requests } = previewAcquire({ build, previous: build, entity: emptyCaster.entity }, [question], answers, catalog);
  expect(requests.map(request => request.optionId)).toEqual([aura.id, soul.id, tundra6.id]);
  const saved = acquireAsServer(build, emptyCaster.entity, requests, options);
  expect(environments(saved)).toEqual([["Tundra", tundra3.id], ["Tundra", tundra6.id]]);
  expect(openAt(saved, soul.name)).toEqual([]);
});

test.each([false, true])("answering Aura while gaining Soul at 6 takes one matching pick (conflicting Soul first: %s)", conflicting => {
  const build = { ...base, features: taken().features.filter(feature => feature.name === aura.name).map(feature => ({ ...feature, choices: [] })) };
  const previous = { ...build, classes: build.classes.map(entry => ({ ...entry, level: 5 })), levels: build.levels!.slice(0, 5) };
  const items = changedAcquisitions(previous, build);
  const question = items.find(entry => entry.optionId === aura.id)!;
  const answer = (target: PcCatalogOptionDetail) => ({ storm: { picks: [{ key: String(target.id), label: target.name, catalogId: target.id }], dirty: true } });
  const choices = { ...(conflicting ? { [node(soul)]: answer(desert6) } : {}), [acquireItemId(question)]: answer(tundra3) };
  const { nodes, requests } = previewAcquire({ build, previous, entity: emptyCaster.entity }, items, { ticks: {}, choices }, catalog);
  expect(requests.flatMap(request => request.featureId ?? [])).toEqual([question.featureId]);
  expect(nodes.filter(entry => entry.option.id === soul.id).map(entry => entry.choices)).toEqual([[]]);
  expect(requests.filter(request => request.optionId === soul.id)).toHaveLength(1);
  const saved = acquireAsServer(build, emptyCaster.entity, requests, options, previous);
  expect(environments(saved)).toEqual([["Tundra", tundra3.id], ["Tundra", tundra6.id]]);
});

test("a held Soul follows Aura once and keeps its unrelated draft on the same level-up", () => {
  const shelter = option(40, "Shelter", 6);
  const extra = { ...list([shelter])[0], key: "extra", label: "Other benefit" };
  const read = new Map([...options, [shelter.id, shelter], [soul.id, { ...soul, choices: [...soul.choices, extra] }]]);
  const previous = { ...base, features: taken().features.filter(feature => !feature.from).map(feature => ({ ...feature, choices: [] })).reverse() };
  const build = { ...previous, classes: previous.classes.map(entry => ({ ...entry, level: 7 })), levels: [...previous.levels!, { level: 7, classId: ID, spells: [] }] };
  const items = changedAcquisitions(previous, build);
  const id = (optionId: number) => acquireItemId(items.find(entry => entry.optionId === optionId)!);
  const draft = (target: PcCatalogOptionDetail) => ({ dirty: true, picks: [{ key: String(target.id), label: target.name, catalogId: target.id }] });
  const choices: AcquireAnswers["choices"] = { [id(soul.id)]: { storm: draft(desert6), extra: draft(shelter) }, [id(aura.id)]: { storm: draft(tundra3) } };
  const { requests } = previewAcquire({ build, previous, entity: emptyCaster.entity }, items, { ticks: {}, choices }, { ...catalog, options: read });
  const answers = requests.filter(request => request.optionId === soul.id).map(request => request.selections?.map(answer => answer.selections[0].label));
  expect(answers).toEqual([["Tundra", "Shelter"]]);
});

test("the open Soul line on an already mismatched sheet can be saved at level 6", () => {
  const held = taken();
  const build = { ...held, features: held.features.map(feature => feature.name === aura.name
    ? { ...feature, choices: [{ key: "storm", selections: [{ key: "2", label: "Tundra", catalogId: tundra3.id }] }] }
    : feature.source.catalogId === desert3.id ? { ...feature, name: tundra3.name, source: pcBuildOrigin(tundra3) } : feature) };
  const items = openAt(build, soul.name);
  expect(items).toHaveLength(1);
  const preview = (ticks: AcquireAnswers["ticks"]) => previewAcquire({ build, previous: build, entity: emptyCaster.entity }, items, { ...NO_ANSWERS, ticks }, catalog);
  const untouched = preview({});
  const line = untouched.nodes[0].lines.find(view => view.line.apply?.kind === "feature" && view.line.apply.optionId === tundra6.id)!;
  expect.soft(untouched.requests).toEqual([]);
  expect.soft(line.ticked).toBe(false);
  expect.soft(preview({ [line.id]: false }).requests).toEqual([]);
  const { requests } = preview({ [line.id]: true });
  expect(requests.map(request => request.optionId)).toEqual([soul.id, tundra6.id]);
  const saved = acquireAsServer(build, emptyCaster.entity, requests, options);
  expect(environments(saved)).toEqual([["Tundra", tundra3.id], ["Tundra", tundra6.id]]);
  expect(openAt(saved, soul.name)).toEqual([]);
});

/** Opens Edit choices on a held feature, picks a choice and saves: what the save sends and leaves. */
async function edit(build: PcBuild, name: string, press: RegExp, read: ReadonlyMap<number, PcCatalogOptionDetail> = options) {
  const user = userEvent.setup();
  function Controls() {
    const { sheet } = usePcSheetAdapter();
    const { choices, panel } = useFeatureEditing(sheet.build.features.find(feature => feature.name === name)!, () => {});
    return <>{choices}{panel}</>;
  }
  const stored: { sheet?: PcSheet } = {};
  const { recorder } = renderSheet(
    <PcCatalogAdapterContext.Provider value={createFakeCatalog({ gm: true, options: [...read.values()] }).adapter}><Controls /></PcCatalogAdapterContext.Provider>,
    { sheet: reprojectSheet(emptyCaster, { build }), saveBuild: (change, current) => {
      const outcome = saveLocally(current, { ...change, build: acquireAsServer(change.build, current.entity, change.acquire ?? [], read, current.build) });
      if (outcome.kind === "ok") stored.sheet = outcome.sheet;
      return outcome;
    } },
  );
  await user.click(await screen.findByRole("button", { name: "Edit choices" }));
  const form = within(screen.getByRole("form", { name: `Edit choices for ${name}` }));
  await user.click(form.getByRole("button", { name: press }));
  await user.click(form.getByRole("button", { name: "Save choices" }));
  await waitFor(() => expect(recorder.saves).toHaveLength(1));
  return { acquire: recorder.saves[0].acquire, build: stored.sheet!.build };
}

test("changing Storm Aura in Features sends Storm Soul's new environment with it", async () => {
  const { acquire, build } = await edit(taken(), "Storm Aura", /^Tundra/);
  expect(acquire?.map(request => request.keys)).toEqual([
    [`${aura.id}:feature:choice.storm.${tundra3.id}`], [`${soul.id}:feature:choice.storm.${tundra6.id}`], [expect.stringContaining("cold")],
  ]);
  expect(environments(build)).toEqual([["Tundra", tundra3.id], ["Tundra", tundra6.id]]);
});

test("a Storm Soul hidden from players is not sent when a GM changes Storm Aura", async () => {
  const seen = new Map([...options, [soul.id, { ...soul, placement: { campaignId: 1, hidden: true } }]]);
  const { acquire, build } = await edit(taken(), "Storm Aura", /^Tundra/, seen);
  expect(acquire?.map(request => request.optionId)).toEqual([aura.id]);
  expect(environments(build)).toEqual([["Desert", desert6.id], ["Tundra", tundra3.id]]);
});

test("changing only a feature's casting ability is sent, and reaches its spells", async () => {
  const shaper = option(20, "Rune Shaper", undefined, { kind: "feat", metadata: { spellGroups: [{ id: "runes", label: "Runes", abilityChoiceKey: "ability" }],
    spellSuggestions: [{ name: "Comprehend Languages", source: "PHB", mode: "innate", spellGrant: { groupId: "runes" } }] },
  choices: [{ key: "ability", label: "Spellcasting ability", kind: "ability", context: "spellcasting", count: 1, values: [{ value: "wis", label: "Wisdom" }, { value: "int", label: "Intelligence" }] }] });
  const read = new Map([...options, [shaper.id, shaper]]);
  const id = "shaper" as PcFeatureId;
  const holding = { ...base, features: [{ id, name: shaper.name, category: "feat" as const, source: { name: shaper.name, catalogId: shaper.id }, choices: [], paragraphs: [] }] };
  const picked = previewAcquire({ build: holding, entity: emptyCaster.entity }, [{ optionId: shaper.id, featureId: id }],
    { ticks: {}, choices: { [`${shaper.id}@${id}`]: { ability: { picks: [{ key: "wis", label: "Wisdom" }], dirty: true } } } }, { options: read, failed: new Set() });
  const held = acquireAsServer(holding, emptyCaster.entity, picked.requests, read);
  expect(held.spellSources.map(source => source.ability)).toEqual(["wis"]);
  const { acquire, build } = await edit(held, "Rune Shaper", /^Intelligence/, read);
  expect(acquire).toEqual([expect.objectContaining({ optionId: shaper.id, keys: [], selections: [expect.objectContaining({ key: "ability" })] })]);
  expect(build.spellSources.map(source => source.ability)).toEqual(["int"]);
});

// A pick that adds nothing is still sent: the request is what links the copy held from before the question.
test("answering with a copy held from before links it and its follower, and adds none", async () => {
  const chosen = taken();
  const before = { ...chosen, features: chosen.features.map(({ from, ...feature }) => from ? feature : { ...feature, choices: [] }) };
  const { acquire, build } = await edit(before, "Storm Aura", /^Desert/);
  expect(acquire?.map(request => [request.optionId, request.keys.length])).toEqual([[aura.id, 0], [soul.id, expect.any(Number)]]);
  expect(environments(build)).toEqual([["Desert", desert3.id], ["Desert", desert6.id]]);
  expect(build.features).toHaveLength(chosen.features.length);
});

// Adept of the Red Robes casts with the ability of Initiate of High Sorcery.
const ABILITY_LABELS: Record<string, string> = { wis: "Wisdom", int: "Intelligence", cha: "Charisma" };
const mental = [{ value: "wis", label: "Wisdom" }, { value: "int", label: "Intelligence" }];
const caster = (id: number, name: string, key: string, spell: string, patch: Partial<PcCatalogOptionDetail> = {}) => option(id, name, undefined, { kind: "feat",
  metadata: { spellGroups: [{ id: "own", label: "Own", abilityChoiceKey: key }], spellSuggestions: [{ name: spell, source: "PHB", mode: "innate", spellGrant: { groupId: "own" } }] },
  choices: [{ key, label: "Spellcasting ability", kind: "ability", context: "spellcasting", count: 1, values: mental }], ...patch });
const sorcery = caster(30, "Initiate of High Sorcery", "spellcasting-ability", "Detect Magic");
const robes = caster(31, "Adept of the Red Robes", "initiate-ability", "Jump", { references: [{ relation: "mention", option: sorcery }] });
const sorcery2 = caster(32, "Other Sorcery", "spellcasting-ability", "Light");

/** A character with these feats, each taken with an ability, whose own copies of the spells are read by name. */
function casting(...feats: [PcCatalogOptionDetail, string][]) {
  const read = new Map([...options, ...feats.map(([feat]) => [feat.id, feat] as const)]);
  const holding: PcBuild = { ...base, features: feats.map(([feat]) => ({ id: `f${feat.id}` as PcFeatureId, name: feat.name, category: "feat" as const, source: { name: feat.name, catalogId: feat.id }, choices: [], paragraphs: [] })) };
  const choices = Object.fromEntries(feats.map(([feat, ability]) => [`${feat.id}@f${feat.id}`,
    { [feat.choices[0].key]: { picks: [{ key: ability, label: ABILITY_LABELS[ability] }], dirty: true } }]));
  const { requests } = previewAcquire({ build: holding, entity: emptyCaster.entity }, feats.map(([feat]) => ({ optionId: feat.id, featureId: `f${feat.id}` as PcFeatureId })),
    { ticks: {}, choices }, { options: read, failed: new Set() });
  return { read, build: acquireAsServer(holding, emptyCaster.entity, requests, read) };
}
const abilities = (build: PcBuild) => Object.fromEntries(build.spellSources.map(source => [source.origin.name, source.ability]));

test("changing the ability of a feat another one casts with sends the follower's too, and adds back nothing the player removed", async () => {
  const { read, build } = casting([sorcery, "wis"], [robes, "wis"]);
  expect(abilities(build)).toEqual({ "Initiate of High Sorcery": "wis", "Adept of the Red Robes": "wis" });
  const without = { ...build, spellSources: build.spellSources.map(source => source.origin.name === robes.name ? { ...source, spells: [] } : source) };
  const saved = await edit(without, sorcery.name, /^Intelligence/, read);
  expect(saved.acquire?.map(({ optionId, keys, selections }) => [optionId, keys, selections?.map(answer => [answer.key, answer.selections[0].key])]))
    .toEqual([[sorcery.id, [], [["spellcasting-ability", "int"]]], [robes.id, [], [["initiate-ability", "int"]]]]);
  expect(abilities(saved.build)).toEqual({ "Initiate of High Sorcery": "int", "Adept of the Red Robes": "int" });
  expect(saved.build.spellSources.find(source => source.origin.name === robes.name)?.spells).toEqual([]);
});

test("a follower keeps its ability while another feat it can follow still gives it, or it follows none that changed", async () => {
  const both = { ...robes, references: [...robes.references, { relation: "mention" as const, option: sorcery2 }] };
  const two = casting([sorcery, "wis"], [sorcery2, "wis"], [both, "wis"]);
  expect((await edit(two.build, sorcery.name, /^Intelligence/, two.read)).acquire?.map(request => request.optionId)).toEqual([sorcery.id]);
});

// Two feats the Robes can follow cast with Wisdom and Charisma. The first goes from Wisdom to Intelligence.
test("a follower whose ability is none of the several it can follow asks in the same edit, which waits for the answer", async () => {
  const wide = (feat: PcCatalogOptionDetail) => ({ ...feat, choices: feat.choices.map(choice => ({ ...choice, values: [...mental, { value: "cha", label: "Charisma" }] }) as typeof choice) });
  const [first, second, follower] = [wide(sorcery), wide(sorcery2), wide({ ...robes, references: [...robes.references, { relation: "mention" as const, option: sorcery2 }] })];
  const { read, build } = casting([first, "wis"], [second, "cha"], [follower, "wis"]);
  const user = userEvent.setup();
  function Controls() {
    const { sheet } = usePcSheetAdapter();
    const { choices, panel } = useFeatureEditing(sheet.build.features.find(feature => feature.name === first.name)!, () => {});
    return <>{choices}{panel}</>;
  }
  const { recorder } = renderSheet(
    <PcCatalogAdapterContext.Provider value={createFakeCatalog({ gm: true, options: [...read.values()] }).adapter}><Controls /></PcCatalogAdapterContext.Provider>,
    { sheet: reprojectSheet(emptyCaster, { build }), saveBuild: (change, current) =>
      saveLocally(current, { ...change, build: acquireAsServer(change.build, current.entity, change.acquire ?? [], read, current.build) }) },
  );
  await user.click(await screen.findByRole("button", { name: "Edit choices" }));
  const form = within(screen.getByRole("form", { name: `Edit choices for ${first.name}` }));
  const question = () => form.queryByRole("group", { name: `${follower.name} follows this change` });
  // Wisdom is still the first one's, so nothing is asked before the edit.
  expect(question()).not.toBeInTheDocument();
  await user.click(form.getByRole("button", { name: /^Intelligence/ }));
  const asked = within(question()!);
  expect(asked.getByRole("button", { name: /^Wisdom/, pressed: false })).toHaveAttribute("aria-disabled", "true");
  expect([/^Intelligence/, /^Charisma/].map(name => asked.getByRole("button", { name, pressed: false }))).toHaveLength(2);

  await user.click(form.getByRole("button", { name: "Save choices" }));
  expect(recorder.saves).toHaveLength(0);
  expect(asked.getByText("Choose an ability.")).toBeVisible();
  await user.click(asked.getByRole("button", { name: /^Charisma/ }));
  await user.click(form.getByRole("button", { name: "Save choices" }));
  await waitFor(() => expect(recorder.saves).toHaveLength(1));
  expect(recorder.saves[0].acquire?.map(({ optionId, selections }) => [optionId, selections?.map(answer => [answer.key, answer.selections[0].key])]))
    .toEqual([[first.id, [["spellcasting-ability", "int"]]], [follower.id, [["initiate-ability", "cha"]]]]);
});

test("Perfected Armor follows a reopened model in Build and a change to Dreadnaught with no new counter", async () => {
  const guardian = option(71, "Guardian", 3);
  const dread = option(72, "Dreadnaught", 3);
  const first = option(73, "Armor Model", 3, { choices: [{
    key: "armor-model", label: "Choose an armor model", kind: "catalog", count: 1, options: [guardian, dread],
  }] });
  const upgrade = option(74, "Perfected Armor", 15, {
    references: [{ relation: "mention", option: first }],
    metadata: { groups: [{ id: "armor-model", label: "Armor model", alternatives: [
      { id: "guardian", label: "Guardian", textOnly: true }, { id: "dreadnaught", label: "Dreadnaught", textOnly: true },
    ] }] },
  });
  const model = { ...first, references: [{ relation: "mention" as const, option: upgrade }] };
  const artificer = option(75, "Artificer", undefined, { kind: "class", references: [
    { relation: "progression", option: model, level: 3 }, { relation: "progression", option: upgrade, level: 15 },
  ] });
  const options = new Map([guardian, dread, model, upgrade, artificer].map(entry => [entry.id, entry]));
  const id = "inventor" as PcClassId;
  const build: PcBuild = { ...base, classes: [{ id, origin: pcBuildOrigin(artificer), level: 15, hitDie: 8 }], startingClassId: id,
    levels: Array.from({ length: 15 }, (_, i) => ({ level: i + 1, classId: id, spells: [] })) };
  const drafts = { [`${artificer.id}@${id}>${artificer.id}:feature:${model.id}`]: {
    "armor-model": { picks: [{ key: "1", label: guardian.name, catalogId: guardian.id }], dirty: true },
  } };
  const { requests } = previewAcquire({ build, entity: emptyCaster.entity }, [{ optionId: artificer.id, classId: id }],
    { ticks: {}, choices: drafts }, { options, failed: new Set() });
  const before = acquireAsServer(build, emptyCaster.entity, requests, options);
  const open = { ...before, features: before.features.filter(feature => !feature.from).map(feature => ({ ...feature, choices: [] })) };
  const [question] = openAt(open, model.name, options);
  const deferred = previewAcquire({ build: open, previous: open, entity: emptyCaster.entity }, [question],
    { ticks: {}, choices: { [acquireItemId(question)]: Object.values(drafts)[0] } }, { options, failed: new Set() });
  expect(deferred.requests.find(request => request.optionId === upgrade.id)?.selections?.[0].selections[0].key).toBe("guardian");
  const { acquire } = await edit(before, model.name, /^Dreadnaught/, options);
  expect(acquire?.find(request => request.optionId === upgrade.id)).toMatchObject({
    keys: [], selections: [{ key: "branch.armor-model", selections: [{ key: "dreadnaught" }] }],
  });
});
