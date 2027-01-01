import { applyAcquireLines } from "shared/domain/encounters/dnd5e/pcAcquire/apply.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeature, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { useChangePlan } from "../build/useChangePlan.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { catalogOption, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { emptyCaster, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { NO_ANSWERS, previewAcquire } from "./acquireDraft.js";
import { RemoveConfirm } from "./FeatureEditing.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const make = (id: number, kind: PcCatalogOptionDetail["kind"], name: string, rest: Partial<PcCatalogOptionDetail> = {}): PcCatalogOptionDetail =>
  ({ ...catalogOption({ id, kind, source: "XPHB", origin: "imported", name }), ...rest });
const tough = make(911, "feat", "Tough", { families: ["O"] });
const alert = make(912, "feat", "Alert", { families: ["O"] });
const lessons = make(913, "optionalFeature", "Lessons of the First Ones", { families: ["EI"],
  choices: [{ kind: "feat", key: "lesson", label: "Origin feat", count: 1, filter: { families: ["O"] } }] });
const printing = (id: number, name: string) => make(id, "background", name, { references: [{ relation: "grant", option: tough }] });
const farmer = printing(914, "Farmer");
const rancher = printing(915, "Rancher");
const options = [tough, alert, lessons, farmer, rancher];

const parent: PcFeature = { id: "f-lessons" as PcFeatureId, name: lessons.name, category: "class", source: { name: lessons.name, catalogId: lessons.id }, paragraphs: [],
  choices: [{ key: "lesson", selections: [{ key: "pick", label: "Tough", catalogId: tough.id }] }] };
const held: PcFeature = { id: "f-tough" as PcFeatureId, name: "Tough", category: "feat", source: { name: "Tough", catalogId: tough.id }, choices: [], paragraphs: [],
  from: { ref: `feature:${parent.id}`, choice: "lesson" } };
const farmed: PcBuild = { ...emptyCaster.build, background: { name: farmer.name, catalogId: farmer.id, choices: [] }, features: [parent, held] };
const hiddenFarmer = { ...farmed, background: { name: farmer.name, choices: [] } };
const states = { background: "current" as const };

test.each([["visible", undefined], ["hidden", ["Tough"]]] as const)("a pick of Lessons changed beside a %s Farmer lists its Tough as checked on save only when the Farmer cannot be read", (shown, checks) => {
  const build = shown === "visible" ? farmed : hiddenFarmer;
  const preview = previewAcquire({ build, entity: emptyCaster.entity, previous: build, ...(shown === "hidden" ? { states } : {}) }, [{ optionId: lessons.id, featureId: parent.id, editing: true }],
    { ...NO_ANSWERS, choices: { [`${lessons.id}@${parent.id}`]: {}, ...Object.fromEntries(previewAcquire({ build, entity: emptyCaster.entity, previous: build },
      [{ optionId: lessons.id, featureId: parent.id, editing: true }], NO_ANSWERS, { options: new Map(options.map(entry => [entry.id, entry])), failed: new Set() }).nodes
      .map(node => [node.id, { lesson: { picks: [{ key: "new", label: "Alert", catalogId: alert.id }], dirty: true } }])) } },
    { options: new Map(options.map(entry => [entry.id, entry])), failed: new Set() });
  expect(preview.build.features.some(feature => feature.id === held.id)).toBe(true);
  expect(preview.nodes[0].checks).toEqual(checks);
});

test.each([["visible", 0], ["hidden", 1]] as const)("removing Lessons beside a %s Farmer says its Tough is checked on save only when the Farmer cannot be read", async (shown, rows) => {
  const sheet = reprojectSheet(emptyCaster, { build: shown === "visible" ? farmed : hiddenFarmer });
  renderSheet(<PcCatalogAdapterContext.Provider value={createFakeCatalog({ options }).adapter}><RemoveConfirm feature={parent} onClose={() => {}} /></PcCatalogAdapterContext.Provider>,
    { sheet: shown === "visible" ? sheet : { ...sheet, catalogStates: states } });
  await waitFor(() => expect(screen.getByRole("button", { name: `Remove ${lessons.name}` })).toBeEnabled());
  expect(screen.queryAllByText("Checked on save: Tough.")).toHaveLength(rows);
});

function Replace() {
  const { plan, save } = useChangePlan({ kind: "background", to: { name: rancher.name, catalogId: rancher.id } });
  return <output aria-label="probe">{JSON.stringify([plan?.removes.map(row => row.label), save?.build.features.map(feature => feature.name), save?.acquire?.flatMap(request => request.keys)])}</output>;
}

test("replacing a hidden background by one that prints a feat it may have given asks for that feat, as the save can take the old one", async () => {
  const unowned = { ...held };
  delete unowned.from;
  const sheet = reprojectSheet(emptyCaster, { build: { ...hiddenFarmer, features: [unowned] } });
  renderSheet(<PcCatalogAdapterContext.Provider value={createFakeCatalog({ options }).adapter}><Replace /></PcCatalogAdapterContext.Provider>, { sheet: { ...sheet, catalogStates: states } });
  await waitFor(() => expect(JSON.parse(screen.getByLabelText("probe").textContent)).toEqual([[], ["Tough"], [`${rancher.id}:feature:${tough.id}`]]));
});

test("removing a feat names the points, training, traits and uses it takes with it", async () => {
  const scout = make(916, "feat", "Scout", { metadata: {
    abilityIncreases: [{ ability: "dex", amount: 1 }],
    proficiencies: [{ kind: "skill", value: "nature", label: "Nature" }],
    defenses: [{ category: "resistances", value: "cold" }],
    senseEffects: [{ sense: "darkvision", mode: "add", distance: 60 }],
    walkingSpeeds: [{ mode: "climb" }],
    spellSuggestions: [{ name: "Beacon", source: "XPHB", mode: "prepared" }],
    resources: [{ key: "trail", label: "Trail signs", capacity: { kind: "fixed", amount: 2 }, recovery: [{ on: "long", kind: "all" }] }],
  } });
  const input = { build: emptyCaster.build, entity: emptyCaster.entity, characterLevel: 1 };
  const { lines } = resolveAcquirePlan(scout, input);
  const taken = applyAcquireLines(scout, input, lines.filter(line => line.apply), {
    options: new Map([[scout.id, scout]]), spells: new Map(lines.filter(line => line.kind === "spell").map(line => [line.key, { name: "Beacon", level: 1 }])),
    newId: prefix => `scout-${prefix}`,
  });
  const sheet = reprojectSheet(emptyCaster, { build: taken.build, entity: { ...emptyCaster.entity, ...taken.entity } });
  const feature = sheet.build.features.find(entry => entry.source.catalogId === scout.id)!;
  renderSheet(<PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [scout] }).adapter}>
    <RemoveConfirm feature={feature} onClose={() => {}} />
  </PcCatalogAdapterContext.Provider>, { sheet });
  const group = screen.getByRole("group", { name: "Remove Scout" });
  await waitFor(() => expect(group).toHaveTextContent("Dexterity −1"));
  for (const name of ["Nature", "Cold resistance", "Darkvision 60 ft.", "Trail signs", "Climb speed equal to walking speed", "Beacon"]) expect(group).toHaveTextContent(name);
});
