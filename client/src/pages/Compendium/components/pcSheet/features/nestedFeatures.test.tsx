import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeature, PcFeatureChoice, PcFeatureId, PcSheet, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin, pcCatalogOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { usePcSheetAdapter } from "../adapter.js";
import { FeaturesTab } from "./FeaturesTab.js";
import { BuildView } from "../build/BuildView.js";
import { openDecisions } from "../build/buildStatus.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { CATALOG_SPELLS, createFakeCatalog, spellSummary } from "../testSupport/catalogFixtures.js";
import { emptyCaster, reprojectSheet, withFinishedOrigin } from "../testSupport/fixtures.js";
import { acquireAsServer, acquiredAsServer } from "../testSupport/realShapes.js";
import { renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import { NO_ANSWERS, previewAcquire, type AcquireAnswers } from "./acquireDraft.js";
import { removeFeature } from "./buildChanges.js";
import { useFeatureEditing } from "./FeatureEditing.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const ID = "cleric" as PcClassId;
const option = (id: number, name: string, patch: Partial<PcCatalogOptionDetail> = {}): PcCatalogOptionDetail => ({
  id, kind: "classFeature", name, source: "IRONVALE", origin: "homebrew", level: 1, sections: [{ text: `${name} rules.` }], metadata: {}, choices: [], references: [], ...patch,
});
const protector = option(902, "Protector", { metadata: { proficiencies: [{ kind: "armor", value: "heavy", label: "Heavy" }] } });
const sage = option(903, "Sage", { metadata: { proficiencies: [{ kind: "tool", value: "herbalism kit", label: "Herbalism Kit" }] } });
const order = option(901, "Divine Order", { choices: [{ key: "role", label: "Choose a role", kind: "catalog", count: 1, options: [protector, sage] }] });
const cleric = option(900, "Cleric", { kind: "class", level: undefined, references: [{ relation: "progression", option: order, level: 1 }] });
const options = new Map([cleric, order, protector, sage].map(entry => [entry.id, entry]));
const catalog = { options, failed: new Set<number>() };
const pick = (target: PcCatalogOptionDetail): PcFeatureChoice => ({ key: "role", selections: [{ key: "pick-1", label: target.name, catalogId: target.id }] });

const base: PcBuild = {
  ...emptyCaster.build, classes: [{ id: ID, origin: pcBuildOrigin(cleric), level: 1, hitDie: 8 }], startingClassId: ID, features: [], spellSources: [],
  training: { ...emptyCaster.build.training, armor: [], tools: [] }, levels: [{ level: 1, classId: ID, spells: [] }],
};
const item = { optionId: cleric.id, classId: ID };
const parentNode = `${cleric.id}@${ID}>${cleric.id}:feature:${order.id}`;
const answered = (target: PcCatalogOptionDetail): AcquireAnswers => ({ ticks: {}, choices: { [parentNode]: { role: { picks: pick(target).selections, dirty: true } } } });
/** Cleric 1 whose Divine Order was answered at the level, as the save leaves it. */
const taken = () => {
  const { requests } = previewAcquire({ build: base, entity: emptyCaster.entity }, [item], answered(protector), catalog);
  return acquireAsServer(base, emptyCaster.entity, requests, options);
};
const names = (build: PcBuild) => build.features.map(feature => feature.name);
const label = (): PcBuild => ({ ...base, features: taken().features.filter(feature => !feature.from) });

describe("a class feature picked inside another at a level", () => {
  test("the preview takes it with its training, and the save it sends leaves the same", () => {
    const preview = previewAcquire({ build: base, entity: emptyCaster.entity }, [item], answered(protector), catalog);
    expect(preview.invalid).toBe(false);
    expect(names(preview.build)).toEqual(["Divine Order", "Protector"]);
    const saved = taken();
    expect(names(saved)).toEqual(names(preview.build));
    expect([preview.build.training.armor, saved.training.armor]).toEqual([["Heavy"], ["Heavy"]]);
    // It answers the level: nothing of it is left open.
    expect(openDecisions(saved, emptyCaster.entity, catalog).decisions.filter(decision => "source" in decision)).toEqual([]);
  });

  test("an answer that is not given yet asks for nothing more than its choice", () => {
    const preview = previewAcquire({ build: base, entity: emptyCaster.entity }, [item], NO_ANSWERS, catalog);
    expect(names(preview.build)).toEqual(["Divine Order"]);
  });
});

test("removing the parent takes the feature picked in it", () => {
  const build = taken();
  expect(names(removeFeature(build, build.features[0].id))).toEqual([]);
});

test("a character that stored only the label is offered the missing feature as an open line", () => {
  const build = label();
  const found = openDecisions(build, emptyCaster.entity, catalog).decisions.filter(decision => decision.kind === "line");
  expect(found).toMatchObject([{ kind: "line", label: "Protector", source: "Divine Order", stop: "level:1" }]);
  // Shown beside another answer of the same feature, it waits for the player's tick.
  const held = { optionId: order.id, featureId: build.features[0].id, classId: ID };
  const { nodes, requests } = previewAcquire({ build, entity: emptyCaster.entity, previous: build }, [held], NO_ANSWERS, catalog);
  expect(nodes[0].lines).toMatchObject([{ line: { label: "Protector" }, state: "add", earlier: true, ticked: false }]);
  expect(requests).toEqual([]);
});

test("that offer is a box in Build, off until the player ticks it, and brings the feature with its training", async () => {
  const user = userEvent.setup();
  const finished = withFinishedOrigin(label());
  const build = { ...finished, levels: [{ level: 1, classId: ID, spells: [], hp: { method: "max" as const, value: 8 } }] };
  const { recorder } = renderSheet(
    <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [...options.values()] }).adapter}><BuildView onClose={() => {}} layout="wide" /></PcCatalogAdapterContext.Provider>,
    { sheet: reprojectSheet(emptyCaster, { build, entity: { ...emptyCaster.entity, templateId: 7901 } }) },
  );
  await user.click(await screen.findByRole("button", { name: /^Level 1/ }));
  const box = await screen.findByRole("checkbox", { name: /Protector/ });
  expect(box).not.toBeChecked();
  await user.click(box);
  await user.click(screen.getByRole("button", { name: /^(Confirm|Save)/ }));
  await waitFor(() => expect(recorder.saves).toHaveLength(1));
  expect(recorder.saves[0].acquire?.map(request => request.keys)).toEqual([
    [`${order.id}:feature:choice.role.${protector.id}`], [`${protector.id}:training:armor.heavy`],
  ]);
});

test("changing the answer in Features sends the new feature with its training, and drops the old one", async () => {
  const user = userEvent.setup();
  function Controls() {
    const { sheet } = usePcSheetAdapter();
    const { choices, panel } = useFeatureEditing(sheet.build.features.find(feature => feature.name === "Divine Order")!, () => {});
    return <>{choices}{panel}</>;
  }
  const stored: { sheet?: PcSheet } = {};
  const { recorder } = renderSheet(
    <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [...options.values()] }).adapter}><Controls /></PcCatalogAdapterContext.Provider>,
    { sheet: reprojectSheet(emptyCaster, { build: taken() }), saveBuild: (change, current) => {
      // The harness releases no training: the server's own tests cover that.
      const outcome = saveLocally(current, { ...change, build: acquireAsServer(change.build, current.entity, change.acquire ?? [], options, current.build) });
      if (outcome.kind === "ok") stored.sheet = outcome.sheet;
      return outcome;
    } },
  );
  await user.click(await screen.findByRole("button", { name: "Edit choices" }));
  const form = within(screen.getByRole("form", { name: "Edit choices for Divine Order" }));
  await user.click(form.getByRole("button", { name: /^Sage/ }));
  expect(await form.findByText("Saving removes: Protector, Heavy proficiency.")).toBeVisible();
  await user.click(form.getByRole("button", { name: "Save choices" }));

  await waitFor(() => expect(recorder.saves).toHaveLength(1));
  expect(recorder.saves[0].acquire?.map(request => request.keys)).toEqual([
    [`${order.id}:feature:choice.role.${sage.id}`], [`${sage.id}:training:tool.herbalism kit`],
  ]);
  expect(names(stored.sheet!.build)).toEqual(["Divine Order", "Sage"]);
  expect(stored.sheet!.build.training.tools).toEqual(["Herbalism Kit"]);
});

test("Divine Order names lost training or the cantrip, leaving the Tempest domain’s shared training alone", () => {
  const guard = { ...protector, metadata: { proficiencies: [...protector.metadata.proficiencies!, { kind: "weapon" as const, value: "martial", label: "Martial" }] } };
  const mage = option(907, "Thaumaturge");
  const tempest = option(908, "Tempest", { kind: "subclass", metadata: guard.metadata });
  const divine = option(order.id, order.name, { choices: [{ key: "role", label: "Choose a role", kind: "catalog", count: 1, options: [guard, mage] }] });
  const known = { ...catalog, options: new Map([cleric, divine, guard, mage, tempest].map(row => [row.id, row])) };
  const change = (from: PcCatalogOptionDetail, to: PcCatalogOptionDetail, shared = false) => {
    const { requests } = previewAcquire({ build: base, entity: emptyCaster.entity }, [item], answered(from), known);
    const build = acquireAsServer(base, emptyCaster.entity, requests, known.options);
    if (shared) build.classes[0].subclass = pcBuildOrigin(tempest);
    if (from === mage) build.spellSources = [{ id: "order" as PcSpellSourceId, featureId: build.features[1].id, origin: pcCatalogOrigin(mage),
      spells: [{ id: "guidance" as PcSpellId, name: "Guidance", level: 0, availability: "learned" }] }];
    const edited = { optionId: order.id, featureId: build.features[0].id, classId: ID, editing: true };
    return previewAcquire({ build, entity: emptyCaster.entity, previous: build }, [edited],
      { ticks: {}, choices: { [`${order.id}@${ID}@${edited.featureId}`]: { role: { picks: pick(to).selections, dirty: true } } } }, known).nodes[0].removes;
  };
  expect(change(guard, mage).sort()).toEqual(["Heavy proficiency", "Martial proficiency", "Protector"]);
  expect(change(guard, mage, true)).toEqual(["Protector"]);
  expect(change(mage, guard)).toEqual(["Thaumaturge", "Guidance"]);
});

test.each([60, 30, 10])("changing a role to swim and see %i feet names only reductions", distance => {
  const build = taken();
  const [parent, old] = build.features;
  old.source = { ...old.source, applied: ["speed.swim.30", 'trait.{"kind":"sense","sense":"darkvision","distance":30,"mode":"absolute"}'] };
  const replacement = { ...sage, metadata: { speeds: { swim: distance }, senses: { darkvision: distance } } };
  const entity = { ...emptyCaster.entity, speeds: { walk: 30, swim: 30 }, senses: ["darkvision 30 ft."] };
  const edited = { optionId: order.id, featureId: parent.id, classId: ID, editing: true };
  const preview = previewAcquire({ build, entity, previous: build }, [edited],
    { ticks: {}, choices: { [`${order.id}@${ID}@${parent.id}`]: { role: { picks: pick(sage).selections, dirty: true } } } },
    { ...catalog, options: new Map([...options, [sage.id, replacement]]) });
  expect(preview.entity.speeds.swim).toBe(distance);
  expect(preview.entity.senses).toContain(`darkvision ${distance} ft.`);
  expect(preview.nodes[0].removes.filter(name => name.includes("ft."))).toEqual(distance < 30 ? ["Darkvision 30 ft.", "Swim speed 30 ft."] : []);
});

test("a new role asks again for the training only the old one gave, and leaves what the player or another feature holds", () => {
  const plate = { kind: "armor" as const, value: "heavy", label: "Heavy" };
  const warden = option(904, "Warden", { metadata: { proficiencies: [plate, { kind: "armor", value: "medium", label: "Medium" }] } });
  const armored = option(905, "Heavily Armored", { kind: "feat", metadata: { proficiencies: [plate] } });
  const wider = { options: new Map([...options, [warden.id, warden], [armored.id, armored], [order.id, { ...order, choices: [{ ...order.choices[0], options: [protector, warden] }] } as PcCatalogOptionDetail]]), failed: new Set<number>() };
  const build = taken();
  const switched = (held: PcBuild) => {
    const edited = { optionId: order.id, featureId: held.features.find(feature => feature.name === "Divine Order")!.id, classId: ID, editing: true };
    const preview = previewAcquire({ build: held, entity: emptyCaster.entity, previous: held }, [edited],
      { ticks: {}, choices: { [`${order.id}@${ID}@${edited.featureId}`]: { role: { picks: pick(warden).selections, dirty: true } } } }, wider);
    return [preview.requests.at(-1)?.keys, preview.build.training.armor];
  };
  const [heavy, medium] = ["heavy", "medium"].map(value => `${warden.id}:training:armor.${value}`);
  expect(switched(build)).toEqual([[heavy, medium], ["Heavy", "Medium"]]);
  // Held before the role came: its own line was left out (`prior.`), so it is not the role's to give up.
  const line = `prior.training:armor.heavy`;
  const manual = { ...build, features: build.features.map(feature => feature.name === "Protector" ? { ...feature, source: { ...feature.source, applied: [line] } } : feature) };
  expect(switched(manual)).toEqual([[medium], ["Heavy", "Medium"]]);
  const feat = { id: "feat-1" as PcBuild["features"][number]["id"], name: armored.name, category: "feat" as const, source: { name: armored.name, catalogId: armored.id }, choices: [], paragraphs: [] };
  expect(switched({ ...build, features: [...build.features, feat] })).toEqual([[medium], ["Heavy", "Medium"]]);
});

test("a new role asks for held training when the preview cannot tell who gives it, and only then", () => {
  const armor = (value: string, label: string) => ({ kind: "armor" as const, value, label });
  const warden = option(904, "Warden", { metadata: { proficiencies: [armor("heavy", "Heavy"), armor("medium", "Medium"), armor("light", "Light")] } });
  const lucky = option(906, "Lucky", { kind: "feat" });
  const read = new Map([...options, [warden.id, warden], [lucky.id, lucky], [order.id, { ...order, choices: [{ ...order.choices[0], options: [protector, warden] }] } as PcCatalogOptionDetail]]);
  const role = taken();
  const extra = (name: string, catalogId?: number): PcBuild["features"][number] =>
    ({ id: "feat-1" as PcBuild["features"][number]["id"], name, category: "feat", source: { name, ...(catalogId === undefined ? {} : { catalogId }) }, choices: [], paragraphs: [] });
  // Light armor is the player's own; Heavy came with Protector.
  const start: PcBuild = { ...role, training: { ...role.training, armor: ["Light", "Heavy"] } };
  const parent = start.features.find(feature => feature.name === "Divine Order")!;
  const node = `${order.id}@${ID}@${parent.id}`;
  const asked = (build: PcBuild, { without, ticks = {} }: { without?: number; ticks?: Record<string, boolean> } = {}) =>
    previewAcquire({ build, entity: emptyCaster.entity, previous: build }, [{ optionId: order.id, featureId: parent.id, classId: ID, editing: true }],
      { ticks, choices: { [node]: { role: { picks: pick(warden).selections, dirty: true } } } },
      { options: new Map([...read].filter(([id]) => id !== without)), failed: new Set(without === undefined ? [] : [without]) }).requests.at(-1)?.keys.map(key => key.split(".").at(-1));
  const withFeat = (catalogId?: number, name = lucky.name): PcBuild => ({ ...start, features: [...start.features, extra(name, catalogId)] });
  const redacted: PcBuild = { ...start, features: start.features.map(feature => feature.name === "Protector" ? { ...feature, source: { name: feature.name } } : feature) };

  // Everything read, a feature the player wrote included: Light stays the player's.
  expect(asked(withFeat(lucky.id))).toEqual(["heavy", "medium"]);
  expect(asked(withFeat(undefined, "My trick"))).toEqual(["heavy", "medium"]);
  // A kept feat that failed to load: Protector's own training is in doubt, Light is not.
  expect(asked(withFeat(lucky.id), { without: lucky.id })).toEqual(["heavy", "medium"]);
  // The old role itself is hidden or failed to load: any held line may have been its own.
  expect(asked(redacted)).toEqual(["heavy", "medium", "light"]);
  expect(asked(start, { without: protector.id })).toEqual(["heavy", "medium", "light"]);
  // A line the player turned off stays declined.
  const line = `${node}>${order.id}:feature:choice.role.${warden.id}|${warden.id}:training:armor.heavy`;
  expect(asked(withFeat(lucky.id), { without: lucky.id, ticks: { [line]: false } })).toEqual(["medium"]);
});

// ─── A feat picked inside a feat ──────────────────────────────────────────────

const LISTS = ["Cleric", "Druid"].map((name, at) => option(911 + at, `Magic Initiate – ${name}`, { kind: "feat", level: undefined, choices: [
  { kind: "ability", key: "casting", label: "Spellcasting ability", count: 1, context: "spellcasting", values: [{ value: "int", label: "Intelligence" }, { value: "wis", label: "Wisdom" }] },
  { kind: "spell", key: "cantrips", label: "Choose cantrips", count: 2, filter: { levels: [0], classes: [name] }, mode: "known" },
] }));
const [clericList] = LISTS;
const initiate = option(910, "Magic Initiate", { kind: "feat", level: undefined, choices: [{ kind: "variant", key: "variant", label: "Choose a variant", count: 1, options: LISTS }] });
const listed = { options: new Map([...options, ...[initiate, ...LISTS].map(entry => [entry.id, entry] as const)]), failed: new Set<number>() };
const variant = (target: PcCatalogOptionDetail): PcFeatureChoice => ({ ...pick(target), key: "variant" });
const feat = (id: string, target: PcCatalogOptionDetail, patch: Partial<PcFeature> = {}): PcFeature =>
  ({ id: id as PcFeatureId, name: target.name, category: "feat", source: { name: target.name, catalogId: target.id }, choices: [], paragraphs: [], ...patch });
const inside = (id: string, choice = "variant") => ({ from: { ref: `feature:${id as PcFeatureId}` as const, choice } });

describe("the questions of a feat picked inside a feat stand where that feat does", () => {
  const four = { ...base, classes: [{ ...base.classes[0], level: 4 }], levels: [1, 2, 3, 4].map(level => ({ level, classId: ID, spells: [] })) };
  test.each<[string, Partial<PcFeature>, string]>([
    ["taken with the species", { from: { ref: "species", choice: "feat" } }, "origin"],
    ["taken at level 4", { acquiredAtLevel: 4 }, "level:4"],
  ])("%s", (_when, parent, stop) => {
    const build = { ...four, features: [feat("initiate", initiate, { ...parent, choices: [variant(clericList)] }), feat("list", clericList, inside("initiate"))] };
    const { decisions } = openDecisions(build, emptyCaster.entity, listed);
    expect(decisions.filter(decision => "source" in decision && decision.source === clericList.name).map(({ stop: at, label }) => [at, label]).sort())
      .toEqual([[stop, "Choose cantrips"], [stop, "Spellcasting ability"]]);
  });
});

test("the answers of a feat picked inside a species' feat are listed at Origin with that feat's", () => {
  const casting = { key: "casting", selections: [{ key: "wis", label: "Wisdom" }] };
  const build = { ...base, features: [feat("initiate", initiate, { from: { ref: "species", choice: "feat" }, choices: [variant(clericList)] }), feat("list", clericList, { ...inside("initiate"), choices: [casting] })] };
  expect(openDecisions(build, emptyCaster.entity, listed).answered.filter(entry => entry.featureId).map(({ stop, source, values }) => [stop, source, values]))
    .toEqual([["origin", initiate.name, [clericList.name]], ["origin", clericList.name, ["Wisdom"]]]);
});

test("an invocation the class holds is not taken for the copy a feat of that class picks", () => {
  const tough = option(941, "Tough", { kind: "feat", families: ["O"], level: undefined });
  const lessons = option(940, "Lessons", { kind: "optionalFeature", families: ["EI"], level: undefined, choices: [{ kind: "feat", key: "lesson", label: "Origin feat", count: 1, filter: { families: ["O"] } }] });
  const adept = option(942, "Eldritch Adept", { kind: "feat", families: ["G"], level: undefined, choices: [{ kind: "optionalFeature", key: "invocation", label: "Invocation", count: 1, filter: { families: ["EI"] } }] });
  const pact = { ...cleric, references: [], choices: [{ kind: "feat" as const, key: "feat", label: "Feat", count: 1, level: 1, filter: { families: ["G"] } }] };
  const known = { options: new Map([pact, lessons, adept, tough].map(entry => [entry.id, entry])), failed: new Set<number>() };
  const build = { ...base, features: [feat("older", lessons, { classId: ID })] };
  const adeptNode = `${pact.id}@${ID}>${pact.id}:feature:choice.feat.${adept.id}`;
  const answer = (key: string, target: PcCatalogOptionDetail) => ({ [key]: { picks: pick(target).selections, dirty: true } });
  const { requests } = previewAcquire({ build, entity: emptyCaster.entity }, [{ optionId: pact.id, classId: ID }], { ticks: {}, choices: {
    [`${pact.id}@${ID}`]: answer("feat", adept), [adeptNode]: answer("invocation", lessons),
    [`${adeptNode}>${adept.id}:feature:choice.invocation.${lessons.id}`]: answer("lesson", tough),
  } }, known);
  const saved = acquireAsServer(build, emptyCaster.entity, requests, known.options);
  const at = (ref?: string) => saved.features.find(feature => `feature:${feature.id}` === ref);
  expect(names(saved)).toEqual(["Lessons", "Eldritch Adept", "Lessons", "Tough"]);
  expect(at(saved.features[3].from?.ref)).toBe(saved.features[2]);
  expect(at(saved.features[2].from?.ref)?.name).toBe("Eldritch Adept");
});

test("two copies of one feat ask for their own list, whichever was picked first", () => {
  const held = [feat("first", initiate, { choices: [variant(clericList)] }), feat("first-list", clericList, inside("first")), feat("second", initiate)];
  const { requests, build } = previewAcquire({ build: { ...base, features: held }, entity: emptyCaster.entity, previous: { ...base, features: held } },
    [{ optionId: initiate.id, featureId: "second" as PcFeatureId, editing: true }],
    { ticks: {}, choices: { [`${initiate.id}@second`]: { variant: { picks: variant(clericList).selections, dirty: true } } } }, listed);
  expect(requests[0].keys).toEqual([`${initiate.id}:feature:choice.variant.${clericList.id}`]);
  expect(build.features.filter(feature => feature.source.catalogId === clericList.id).map(feature => feature.from?.ref)).toEqual(["feature:first", "feature:second"]);
});

test("a list the character has already is marked and can still be taken", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(
    <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [...listed.options.values()] }).adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>,
    { sheet: reprojectSheet(emptyCaster, { build: { ...base, features: [feat("list", clericList)] } }) },
  );
  await user.click(screen.getByRole("button", { name: "+ Add feature" }));
  await user.click(screen.getByRole("menuitem", { name: "Browse catalog" }));
  const picker = await screen.findByRole("dialog", { name: "Add a feature" });
  await user.type(within(picker).getByRole("combobox", { name: "Search options" }), "magic initiate");
  await user.click(await within(picker).findByRole("option", { name: /Magic Initiate(?! –)/ }));
  await user.click(await within(picker).findByRole("button", { name: "Choose Magic Initiate" }));
  const form = within(await screen.findByRole("form", { name: "Add Magic Initiate" }));
  expect(await form.findByRole("button", { name: /Cleric.*Already taken/ })).toBeEnabled();
  expect(form.getByRole("button", { name: /Druid/ })).not.toHaveAccessibleName(/Already taken/);
  await user.click(form.getByRole("button", { name: /Cleric/ }));
  await waitFor(() => expect(form.getByRole("button", { name: /Cleric/ })).toHaveAttribute("aria-pressed", "true"));
  expect(recorder.saves).toEqual([]);
});

test("a damage type another Elemental Adept holds is marked and can still be taken, a completed answer is not marked", async () => {
  const user = userEvent.setup();
  const adept = (id: number, name: string): PcCatalogOptionDetail => option(id, name, { kind: "feat", level: undefined, metadata: { groups: [{ id: "element", label: "Choose a damage type", distinct: true,
    alternatives: [{ id: "cold", label: "Cold", textOnly: true }, { id: "fire", label: "Fire", textOnly: true }, { id: "pair", label: "Two types" }] }] },
    choices: [{ kind: "manual", key: "pair", label: "Two types", text: "Name both.", branch: { groupId: "element", alternativeId: "pair" } }] });
  const [older, newer] = [adept(950, "Old Adept"), adept(951, "Elemental Adept")];
  const element = (key: string): PcFeatureChoice[] => [{ key: "branch.element", selections: [{ key, label: key }] }];
  renderSheet(
    <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [older, newer] }).adapter}><FeaturesTab layout="wide" /></PcCatalogAdapterContext.Provider>,
    { sheet: reprojectSheet(emptyCaster, { build: { ...base, features: [feat("one", older, { choices: element("fire") }), feat("two", older, { choices: element("pair") })] } }) },
  );
  await user.click(screen.getByRole("button", { name: "+ Add feature" }));
  await user.click(screen.getByRole("menuitem", { name: "Browse catalog" }));
  const picker = await screen.findByRole("dialog", { name: "Add a feature" });
  await user.type(within(picker).getByRole("combobox", { name: "Search options" }), "elemental");
  await user.click(await within(picker).findByRole("option", { name: /Elemental Adept/ }));
  await user.click(await within(picker).findByRole("button", { name: "Choose Elemental Adept" }));
  const form = within(await screen.findByRole("form", { name: "Add Elemental Adept" }));
  expect(await form.findByRole("button", { name: /Fire.*Already taken/ })).toBeEnabled();
  for (const name of [/Cold/, /Two types/]) expect(form.getByRole("button", { name })).not.toHaveAccessibleName(/Already taken/);
  await user.click(form.getByRole("button", { name: /Fire/ }));
  await waitFor(() => expect(form.getByRole("button", { name: /Fire/ })).toHaveAttribute("aria-pressed", "true"));
});

test("a family pick stored only as a label is read, and then offered as an open line", () => {
  const tough = option(921, "Tough", { kind: "feat", families: ["O"], level: undefined });
  const lessons = option(920, "Lessons", { kind: "optionalFeature", level: undefined, choices: [{ kind: "feat", key: "lesson", label: "Origin feat", count: 1, filter: { families: ["O"] } }] });
  const build = { ...base, features: [feat("lessons", lessons, { acquiredAtLevel: 1, choices: [{ ...pick(tough), key: "lesson" }] })] };
  const unread = openDecisions(build, emptyCaster.entity, { options: new Map([...options, [lessons.id, lessons]]), failed: new Set() });
  expect([unread.loading, unread.needed.includes(tough.id)]).toEqual([true, true]);
  const read = openDecisions(build, emptyCaster.entity, { options: new Map([...options, [lessons.id, lessons], [tough.id, tough]]), failed: new Set() });
  expect(read.decisions.filter(decision => "source" in decision && decision.source === "Lessons")).toMatchObject([{ kind: "line", label: "Tough", stop: "level:1" }]);
});

test("a feat picked inside another feat does not answer the background's own choice of it", () => {
  const temple = option(930, "Temple", { kind: "background", level: undefined, choices: [{ kind: "catalog", key: "gift", label: "Temple gift", count: 1, options: LISTS }] });
  const build = { ...base, background: { name: temple.name, catalogId: temple.id, choices: [] }, features: [feat("initiate", initiate, { choices: [variant(clericList)] }), feat("list", clericList, inside("initiate"))] };
  const { decisions } = openDecisions(build, emptyCaster.entity, { ...listed, options: new Map([...listed.options, [temple.id, temple]]) });
  expect(decisions.filter(decision => "source" in decision && decision.source === "Temple").map(({ stop, label }) => [stop, label])).toEqual([["origin", "Temple gift"]]);
});

describe("a lineage picked inside a lineage", () => {
  const lineages = (...targets: PcCatalogOptionDetail[]) => ({ kind: "lineage" as const, key: "lineage", label: "Lineage", count: 1, options: targets });
  const swim = option(953, "Swim Speed", { kind: "lineage", level: undefined, metadata: { speeds: { swim: 30 }, replacesParentGrants: ["skill-1"] } });
  const versatile = option(954, "Skill Versatility", { kind: "lineage", level: undefined });
  const descent = option(952, "Aquatic Elf Descent", { kind: "lineage", level: undefined, choices: [lineages(swim, versatile)] });
  const elf = option(951, "Half-Elf", { kind: "species", level: undefined, choices: [
    { kind: "skill", key: "skill-1", label: "Choose skill proficiencies", count: 2, values: ["arcana", "stealth"].map(value => ({ value, label: value })) }, lineages(descent)] });
  const known = { options: new Map([cleric, order, elf, descent, swim, versatile].map(entry => [entry.id, entry])), failed: new Set<number>() };
  const lineage = (target: PcCatalogOptionDetail): PcFeatureChoice => ({ ...pick(target), key: "lineage" });
  const draft = (target: PcCatalogOptionDetail) => ({ lineage: { picks: lineage(target).selections, dirty: true } });
  const asked = (choices: AcquireAnswers["choices"]) => previewAcquire({ build: { ...base, species: pcBuildOrigin(elf) }, entity: emptyCaster.entity, previous: base },
    [{ optionId: elf.id }], { ticks: {}, choices }, known).nodes[0].choices.map(choice => choice.key).sort();
  const species = { ...pcBuildOrigin(elf), choices: [lineage(descent)] };
  const held = (...answers: PcFeatureChoice[]): PcBuild => ({ ...base, species, features: [
    feat("descent", descent, { category: "species", from: { ref: "species", choice: "lineage" }, choices: answers })] });

  test("the species does not ask the skills a drafted trait replaces, and asks them beside another", () => {
    const [top, below] = [`${elf.id}`, `${elf.id}>${elf.id}:feature:choice.lineage.${descent.id}`];
    expect([swim, versatile].map(trait => asked({ [top]: draft(descent), [below]: draft(trait) }))).toEqual([["lineage"], ["lineage", "skill-1"]]);
    expect(asked({ [top]: draft(descent) })).toEqual(["lineage", "skill-1"]);
  });

  test("stored only as a label it is offered at Origin as an open line, and the skills it replaces are not asked", () => {
    const { decisions } = openDecisions(held(lineage(swim)), emptyCaster.entity, known);
    expect(decisions.filter(decision => "source" in decision && [elf.name, descent.name].includes(decision.source)).map(decision => [decision.kind, decision.stop, decision.label])).toEqual([["line", "origin", swim.name]]);
  });
});

describe("a lineage answered on a saved species", () => {
  const spell = (name: string) => ({ name, source: "PHB", mode: "innate" as const, spellGrant: { groupId: "legacy", daily: { uses: 1, per: "spell" as const, recovery: "long" as const } } });
  const target = (id: number, name: string, metadata: PcCatalogOptionDetail["metadata"], choices: PcCatalogOptionDetail["choices"] = []) =>
    option(id, name, { kind: "lineage", level: undefined, metadata, choices });
  const ask = (...targets: PcCatalogOptionDetail[]) => ({ kind: "lineage" as const, key: "lineage", label: "Lineage", count: 1, options: targets });
  const spellGroups = [{ id: "legacy", label: "Legacy", ability: "cha" as const }];
  const winged = target(962, "Winged", { speeds: { fly: 30 }, replacesParentGrants: ["species-spells"] });
  const hellfire = target(963, "Hellfire", { replacesParentGrants: ["species-spells"], spellGroups, spellSuggestions: [spell("Burning Hands"), spell("darkness")] });
  const finding = target(964, "Mark of Finding", { replacesParentGrants: ["skill-intimidation", "resource-endurance", "ability-con", "skill-1"] });
  const keeping = target(965, "Mark of Keeping", { replacesParentGrants: ["skill-intimidation"], proficiencies: [{ kind: "skill", value: "intimidation", label: "Intimidation" }] });
  const plain = target(966, "Plain", {});
  const enduring = target(968, "Enduring", { replacesParentGrants: ["resource-endurance"],
    resources: [{ key: "endurance-again", label: "Relentless Endurance", capacity: { kind: "fixed", amount: 2 }, recovery: [{ on: "long", kind: "all" }] }] });
  const deep = target(967, "Descent", {}, [ask(winged, plain)]);
  const kin = option(961, "Tiefling", { kind: "species", level: undefined, metadata: {
    abilityIncreases: [{ ability: "con", amount: 1 }], proficiencies: [{ kind: "skill", value: "intimidation", label: "Intimidation" }], spellGroups, spellSuggestions: [spell("Hellish Rebuke"), spell("Darkness")],
    resources: [{ key: "endurance", label: "Relentless Endurance", capacity: { kind: "fixed", amount: 1 }, recovery: [{ on: "long", kind: "all" }] }],
  }, choices: [ask(winged, hellfire, finding, keeping, plain, deep, enduring),
    { kind: "skill", key: "skill-1", label: "Choose skill proficiencies", count: 1, values: [{ value: "arcana", label: "Arcana" }, { value: "stealth", label: "Stealth" }] }] });
  const known = { options: new Map([cleric, order, kin, winged, hellfire, finding, keeping, plain, deep, enduring].map(entry => [entry.id, entry])), failed: new Set<number>() };
  const root = [{ optionId: kin.id }];
  const drafted = (to: PcCatalogOptionDetail) => ({ lineage: { picks: [{ key: `${to.id}`, label: to.name, catalogId: to.id }], dirty: true } });
  const linked: PcBuild = { ...base, species: pcBuildOrigin(kin) };
  const saved = (drafts: AcquireAnswers["choices"][string] = {}) => {
    const { requests } = previewAcquire({ build: linked, entity: emptyCaster.entity, previous: base }, root,
      { ticks: { [`${kin.id}|${kin.id}:abilityIncrease:fixed.con`]: true }, choices: { [kin.id]: { "skill-1": { picks: [{ key: "arcana", label: "Arcana" }], dirty: true }, ...drafts } } }, known);
    return acquiredAsServer(linked, emptyCaster.entity, requests, known.options, base);
  };
  const answer = (to: PcCatalogOptionDetail, build = saved().build) =>
    previewAcquire({ build, entity: { ...emptyCaster.entity, ...saved().entity }, previous: build }, root, { ticks: {}, choices: { [kin.id]: drafted(to) } }, known);

  test.each([
    [winged, ["Hellish Rebuke", "Darkness"]],
    // What the lineage gives again is not named, though its record writes the spell's name its own way.
    [enduring, []],
    [hellfire, ["Hellish Rebuke"]],
    [finding, ["Relentless Endurance", "Intimidation proficiency", "Arcana proficiency", "Constitution −1"]],
    [keeping, []],
    [plain, []],
  ])("$name names what it takes from the species", (lineage, removes) => {
    expect(answer(lineage).nodes.map(node => [node.option.name, [...node.removes].sort()])).toEqual([["Tiefling", removes.toSorted()], [lineage.name, []]]);
  });

  test("what the player holds of their own is not named, nor is anything while no lineage is answered", () => {
    const { build } = saved();
    const mine = { ...build, spellSources: [...build.spellSources, { ...build.spellSources[0], id: "mine" as PcBuild["spellSources"][number]["id"], origin: { name: "Mine" },
      spells: [{ id: "own" as PcBuild["spellSources"][number]["spells"][number]["id"], name: "Fly", level: 3, availability: "learned" as const }] }] };
    expect(answer(winged, mine).nodes[0].removes).toEqual(["Hellish Rebuke", "Darkness"]);
    expect(previewAcquire({ build, entity: emptyCaster.entity, previous: build }, root, NO_ANSWERS, known).nodes.flatMap(node => node.removes)).toEqual([]);
  });

  test("the Origin stop says so under the question before it is saved", async () => {
    const user = userEvent.setup();
    const { adapter } = createFakeCatalog({ options: [...known.options.values()] });
    renderSheet(<PcCatalogAdapterContext.Provider value={adapter}><BuildView onClose={() => {}} layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet: reprojectSheet(emptyCaster, { build: saved().build }) });
    await user.click(within(await screen.findByRole("navigation", { name: "Build track" })).getByRole("button", { name: /^Origin/ }));
    await user.click(await screen.findByRole("button", { name: /Lineage/ }));
    await user.click(await screen.findByRole("button", { name: /^Winged/ }));
    expect(await screen.findByText("Saving removes: Hellish Rebuke, Darkness.")).toBeVisible();
  });

  test("a trait answered inside a held lineage names it on that question", () => {
    const { build } = saved(drafted(deep));
    const held = build.features.find(feature => feature.name === deep.name)!;
    const asked = { optionId: deep.id, featureId: held.id };
    const { nodes } = previewAcquire({ build, entity: emptyCaster.entity, previous: build }, [asked], { ticks: {}, choices: { [`${deep.id}@${held.id}`]: drafted(winged) } }, known);
    expect(nodes.map(node => [node.option.name, node.removes])).toEqual([["Descent", ["Hellish Rebuke", "Darkness"]], ["Winged", []]]);
  });
});

// ─── A repeatable option picked more than once in one question ────────────────

const blast = option(921, "Agonizing Blast", { kind: "optionalFeature", level: undefined, families: ["EI"], metadata: { repeatable: true }, choices: [
  { kind: "skill", key: "for", label: "Blast skill", count: 1, values: [{ value: "arcana", label: "Arcana" }, { value: "history", label: "History" }] },
] });
const caster = option(920, "Warlock", { kind: "class", level: undefined, choices: [
  { kind: "optionalFeature", key: "invocations", label: "Invocations", count: 3, level: 1, filter: { families: ["EI"] } },
] });
const invoking = { options: new Map([caster, blast].map(entry => [entry.id, entry])), failed: new Set<number>() };
const fresh: PcBuild = { ...base, classes: [{ ...base.classes[0], origin: pcBuildOrigin(caster) }] };
const root = `${caster.id}@${ID}`;
const copy = (at: number) => ({ key: at === 1 ? `new-${blast.id}` : `new-${blast.id}-${at}`, label: blast.name, catalogId: blast.id });
const blastNode = (at: number) => `${root}>${caster.id}:feature:choice.invocations.${blast.id}${at === 1 ? "" : `#new-${blast.id}-${at}`}`;
const taking = (...copies: number[]): AcquireAnswers => ({ ticks: {}, choices: {
  [root]: { invocations: { picks: copies.map(copy), dirty: true } },
  [blastNode(1)]: { for: { picks: [{ key: "arcana", label: "Arcana" }], dirty: true } },
  [blastNode(2)]: { for: { picks: [{ key: "history", label: "History" }], dirty: true } },
} });
const skillsOf = (build: PcBuild) => build.features.map(feature => feature.choices[0]?.selections[0].label);
const twice = () => {
  const { requests } = previewAcquire({ build: fresh, entity: emptyCaster.entity }, [{ optionId: caster.id, classId: ID }], taking(1, 2), invoking);
  return acquireAsServer(fresh, emptyCaster.entity, requests, invoking.options);
};

describe("a repeatable option picked twice in one question", () => {
  test("each copy has its own answer, and removing the first leaves the second's", () => {
    const read = (...copies: number[]) =>
      previewAcquire({ build: fresh, entity: emptyCaster.entity }, [{ optionId: caster.id, classId: ID }], taking(...copies), invoking);
    const both = read(1, 2);
    expect([both.invalid, skillsOf(both.build)]).toEqual([false, ["Arcana", "History"]]);
    expect(both.requests.map(request => request.optionId)).toEqual([caster.id, blast.id, caster.id, blast.id]);
    expect(skillsOf(twice())).toEqual(["Arcana", "History"]);
    expect(skillsOf(read(2).build)).toEqual(["History"]);
  });

  test.each([["a full question", 2], ["a question with an open pick", 3]])("the finished level removes the first copy of %s with its own button and keeps the second", async (_name, count) => {
    const user = userEvent.setup();
    const { adapter } = createFakeCatalog({ options: [{ ...caster, choices: [{ ...caster.choices[0], count } as PcCatalogOptionDetail["choices"][number]] }, blast] });
    adapter.useEligible = ({ ids }) => {
      const rows = !ids || ids.includes(blast.id) ? [blast] : [];
      return { status: "ready", retry: () => {}, data: { rows, total: rows.length, limit: 100, offset: 0, unmetIds: [], unmetHidden: false, repeatableIds: rows.map(row => row.id) } };
    };
    const held = twice();
    const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={adapter}><BuildView onClose={() => {}} layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet: reprojectSheet(emptyCaster, { build: withFinishedOrigin(held) }) });
    await user.click(within(await screen.findByRole("navigation", { name: "Build track" })).getByRole("button", { name: /^Level 1/ }));
    await user.click(await screen.findByRole("button", { name: /Invocations/ }));
    await user.click(await screen.findByRole("button", { name: "Remove Agonizing Blast · Arcana" }));
    expect(screen.getByRole("checkbox", { name: "Agonizing Blast" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Take another Agonizing Blast" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [{ build, acquire }] = recorder.saves;
    const [, second] = held.classes[0].origin.choices![0].selections;
    expect(acquire).toEqual([{ optionId: caster.id, classId: ID, selections: [{ key: "invocations", selections: [second] }], keys: [] }]);
    // A full answer gives up its feature in the build itself. The server does it for the other (pcItemPlans.int.test.ts).
    expect(build.features.map(feature => feature.id)).toEqual((count === 2 ? held.features.slice(1) : held.features).map(feature => feature.id));
  });
});

// ─── A picked option that asks which known cantrip it is on ───────────────────

const onCantrip = option(922, "Agonizing Blast", { kind: "optionalFeature", level: undefined, families: ["EI"], metadata: { repeatable: true }, choices: [
  { kind: "spell", key: "cantrip", label: "Choose Warlock cantrips", count: 1, filter: { levels: [0], classes: ["Warlock"], known: true } },
] });
const cantripCatalog = { options: new Map([caster, onCantrip].map(entry => [entry.id, entry])), failed: new Set<number>() };
/** The Warlock with the two Warlock cantrips it knows, its invocations question saved with `picks`. */
function invoker(picks: number, patch: Partial<PcBuild> = {}): PcBuild {
  const known = [[101, "Eldritch Blast"], [107, "Chill Touch"]].map(([spellId, name]) =>
    ({ id: `known-${spellId}` as PcSpellId, spellId: spellId as number, name: name as string, level: 0, availability: "learned" as const }));
  const build: PcBuild = { ...fresh, spellSources: [{ id: "cantrips" as PcSpellSourceId, classId: ID, origin: pcCatalogOrigin(caster), spells: known }], ...patch };
  if (picks === 0) return build;
  const answers: AcquireAnswers = { ticks: {}, choices: { [root]: { invocations: { picks: Array.from({ length: picks }, (_, at) => copyOf(at + 1)), dirty: true } } } };
  const { requests } = previewAcquire({ build, entity: emptyCaster.entity }, [{ optionId: caster.id, classId: ID }], answers, cantripCatalog);
  return acquireAsServer(build, emptyCaster.entity, requests, cantripCatalog.options);
}
const copyOf = (at: number) => ({ ...copy(at), catalogId: onCantrip.id, key: at === 1 ? `new-${onCantrip.id}` : `new-${onCantrip.id}-${at}` });
const cantripsOf = (build: PcBuild) => build.features.map(feature => feature.choices[0]?.selections[0]?.label);
const openLabels = (build: PcBuild) => openDecisions(build, emptyCaster.entity, cantripCatalog).decisions
  .flatMap(decision => "source" in decision && decision.source === onCantrip.name ? [decision.label] : []);

describe("a cantrip a picked option is on, at a finished stop", () => {
  const render = (build: PcBuild) => {
    const { adapter } = createFakeCatalog({ options: [...cantripCatalog.options.values()], spells: [...CATALOG_SPELLS, spellSummary(107, "Chill Touch", 0, ["Warlock"])] });
    adapter.useEligible = () => ({ status: "ready", retry: () => {}, data: {
      rows: [onCantrip], total: 1, limit: 100, offset: 0, unmetIds: [], unmetHidden: false, repeatableIds: [onCantrip.id],
    } });
    return renderSheet(<PcCatalogAdapterContext.Provider value={adapter}><BuildView onClose={() => {}} layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet: reprojectSheet(emptyCaster, { build: withFinishedOrigin(build) }) });
  };
  type User = ReturnType<typeof userEvent.setup>;
  const openLevel = async (user: User) =>
    user.click(within(await screen.findByRole("navigation", { name: "Build track" })).getByRole("button", { name: /^Level 1/ }));
  const answer = async (user: User, row: string, cantrip: string) => {
    await user.click(await screen.findByRole("button", { name: row }));
    await user.click(await screen.findByRole("checkbox", { name: new RegExp(`^${cantrip}`) }));
  };

  test("a held pick that was saved without one is open, and is answered there", async () => {
    const user = userEvent.setup();
    const held = invoker(1);
    expect(openLabels(held)).toEqual(["Choose Warlock cantrips"]);
    const { recorder } = render(held);
    await openLevel(user);
    await answer(user, "Choose Warlock cantrips", "Eldritch Blast");
    await user.click(screen.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [{ build, acquire }] = recorder.saves;
    expect(acquire).toMatchObject([{ optionId: onCantrip.id, featureId: held.features[0].id, selections: [{ key: "cantrip", selections: [{ spellId: 101 }] }] }]);
    const saved = acquireAsServer(build, emptyCaster.entity, acquire!, cantripCatalog.options);
    expect([cantripsOf(saved), openLabels(saved)]).toEqual([["Eldritch Blast"], []]);
  });

  test("picks made there ask it before Save, once per copy", async () => {
    const user = userEvent.setup();
    const { recorder } = render(invoker(0));
    await openLevel(user);
    await user.click(await screen.findByRole("button", { name: /Invocations/ }));
    await user.click(await screen.findByRole("checkbox", { name: "Agonizing Blast" }));
    await user.click(screen.getByRole("button", { name: "Take another Agonizing Blast" }));
    await answer(user, "Choose Warlock cantrips (1 of 2)", "Eldritch Blast");
    await answer(user, "Choose Warlock cantrips (2 of 2)", "Chill Touch");
    await user.click(screen.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [{ build, acquire }] = recorder.saves;
    const saved = acquireAsServer(build, emptyCaster.entity, acquire!, cantripCatalog.options);
    expect([cantripsOf(saved), openLabels(saved)]).toEqual([["Eldritch Blast", "Chill Touch"], []]);
  });

  test("two held copies that ask it are numbered over all rows of the stop", async () => {
    const user = userEvent.setup();
    const held = invoker(2);
    const { recorder } = render(held);
    await openLevel(user);
    expect((await screen.findAllByRole("button", { name: /^Choose Warlock cantrips/ })).map(row => row.getAttribute("aria-label") ?? row.textContent))
      .toEqual([expect.stringContaining("(1 of 2)"), expect.stringContaining("(2 of 2)")]);
    await answer(user, "Choose Warlock cantrips (2 of 2)", "Chill Touch");
    await user.click(screen.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toMatchObject([{ featureId: held.features[1].id, selections: [{ key: "cantrip", selections: [{ spellId: 107 }] }] }]);
  });
});
