import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeatureChoice, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { usePcSheetAdapter } from "../adapter.js";
import { BuildView } from "../build/BuildView.js";
import { openDecisions } from "../build/buildStatus.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { emptyCaster, reprojectSheet, withFinishedOrigin } from "../testSupport/fixtures.js";
import { acquireAsServer } from "../testSupport/realShapes.js";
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
  await user.click(form.getByRole("button", { name: "Save choices" }));

  await waitFor(() => expect(recorder.saves).toHaveLength(1));
  expect(recorder.saves[0].acquire?.map(request => request.keys)).toEqual([
    [`${order.id}:feature:choice.role.${sage.id}`], [`${sage.id}:training:tool.herbalism kit`],
  ]);
  expect(names(stored.sheet!.build)).toEqual(["Divine Order", "Sage"]);
  expect(stored.sheet!.build.training.tools).toEqual(["Herbalism Kit"]);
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
