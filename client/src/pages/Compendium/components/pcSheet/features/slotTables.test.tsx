import { screen } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeature, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { pcWithLocalPayments } from "shared/domain/encounters/dnd5e/pcFeatSpellSlot.js";
import { withoutFeature } from "shared/domain/encounters/dnd5e/pcAcquire/refresh.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { catalogOption, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { emptyCaster } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { NO_ANSWERS, previewAcquire } from "./acquireDraft.js";
import { AcquirePlanList } from "./AcquirePlanList.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

// Potent Dragonmark (EFA p. 45): "You always have the spells on your dragonmark's Spells of the Mark list prepared".
const mark = (id: number, name: string, spells: string[]): PcCatalogOptionDetail => ({
  ...catalogOption({ id, kind: "feat", source: "EFA", origin: "imported", name }), families: ["D"],
  metadata: { spellSuggestions: spells.map(spell => ({ name: spell, source: "XPHB", mode: "expanded" as const })) },
});
const healing = mark(901, "Mark of Healing", ["Healing Word", "Aura of Life"]);
const making = mark(902, "Mark of Making", ["Identify", "Creation"]);
const lucky = { ...catalogOption({ id: 903, kind: "feat", source: "EFA", origin: "imported", name: "Lucky" }), families: ["O"] };
const potent: PcCatalogOptionDetail = {
  ...catalogOption({ id: 904, kind: "feat", source: "EFA", origin: "imported", name: "Potent Dragonmark" }), families: ["G"],
  metadata: { featSpellSlot: { resourceKey: "dragonmark-slot", family: "D" }, resources: [{ key: "dragonmark-slot", label: "Potent Dragonmark slot", capacity: { kind: "fixed", amount: 1 }, recovery: [{ on: "short", kind: "all" }] }] },
  choices: [{ key: "dragonmark-ability", label: "Ability", kind: "ability", count: 1, values: [{ value: "wis", label: "Wisdom" }] }],
};
const catalog = { options: new Map([healing, making, lucky, potent].map(option => [option.id, option])), failed: new Set<number>() };
const id = (option: PcCatalogOptionDetail) => `f${option.id}` as PcFeatureId;
const holding = (build: PcBuild, option: PcCatalogOptionDetail): PcBuild => ({ ...build, features: [...build.features, {
  id: id(option), name: option.name, category: "feat", source: { name: option.name, catalogId: option.id }, choices: [], paragraphs: [],
} satisfies PcFeature] });
const preview = (build: PcBuild, option: PcCatalogOptionDetail, previous = build) =>
  previewAcquire({ build: holding(build, option), entity: emptyCaster.entity, previous }, [{ optionId: option.id, featureId: id(option) }], NO_ANSWERS, catalog);
/** A caster with Mark of Healing and Potent Dragonmark, which holds the mark's table. */
const marked = (() => {
  const both = holding(holding(emptyCaster.build, healing), potent);
  return previewAcquire({ build: both, entity: emptyCaster.entity, previous: emptyCaster.build }, [{ optionId: potent.id, featureId: id(potent) }], NO_ANSWERS, catalog).build;
})();
const table = (build: PcBuild) => build.spellSources.find(source => source.origin.catalogId === potent.id)?.spells.map(spell => [spell.name, spell.availability]);
const prepared = (...names: string[]) => names.map(name => [name, "alwaysPrepared"]);

test("a mark in place of another names the table that goes and the one that comes, which the build then holds", () => {
  expect(table(marked)).toEqual(prepared("Healing Word", "Aura of Life"));
  const replaced = preview(withoutFeature(marked, id(healing)), making, marked);
  expect(replaced.tables).toEqual([{ name: "Potent Dragonmark", goes: ["Healing Word", "Aura of Life"], comes: ["Identify", "Creation"] }]);
  expect(table(replaced.build)).toEqual(prepared("Identify", "Creation"));
  renderSheet(<PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [...catalog.options.values()] }).adapter}>
    <AcquirePlanList preview={replaced} answers={NO_ANSWERS} onAnswers={() => {}} />
  </PcCatalogAdapterContext.Provider>, { sheet: emptyCaster });
  expect(screen.getByText("Saving removes from Potent Dragonmark: Healing Word, Aura of Life. Saving adds to Potent Dragonmark, always prepared: Identify, Creation.")).toBeVisible();
});

test("a mark lost with none in its place keeps its table, whatever other feat is taken", () => {
  const lost = preview(withoutFeature(marked, id(healing)), lucky, marked);
  expect(lost.tables).toEqual([]);
  expect(table(lost.build)).toEqual(prepared("Healing Word", "Aura of Life"));
});

test.each([["the old mark", healing], ["Potent Dragonmark", potent]])("with %s hidden from the player, the change is checked on save and names neither feat nor spell", (_name, hidden) => {
  const seen: PcBuild = { ...marked, features: marked.features.map(feature => {
    const source = pcWithLocalPayments(feature.source, marked, option => option === hidden.id);
    return { ...feature, source: feature.source.catalogId === hidden.id ? { name: source.name, applied: source.applied?.filter(entry => entry.startsWith("effect.")) } : source };
  }) };
  const replaced = preview(withoutFeature(seen, id(healing)), making, seen);
  expect(replaced.tables).toEqual([{ hidden: true }]);
  expect(preview(seen, lucky).tables).toEqual([]);
});
