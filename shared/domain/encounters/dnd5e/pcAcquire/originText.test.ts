import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeature, PcFeatureId, PcManualPoolId } from "shared/DTO/pcSheets/types.js";
import { entity, option } from "./fixtures.testSupport.js";
import { isPcOriginText, pcBuildOrigin, pcCatalogOrigin, pcTrainingOwners } from "./origins.js";
import { pcSettledOriginTexts, pcWithoutLostOriginTexts, type PcTextOrigin } from "./originText.js";
import { refreshPcOrigin } from "./refresh.js";
import { initialPcBuild } from "../pcSheet.js";

const sage = option(1, "background", "Sage", { metadata: { proficiencies: [{ kind: "skill", value: "arcana", label: "Arcana" }] } });
const hill = option(3, "lineage", "Hill Dwarf", { origin: "imported" });
const mountain = option(4, "lineage", "Mountain Dwarf", { origin: "edited" });
const deep = option(5, "lineage", "Deep Dwarf");
const dwarf = option(2, "species", "Dwarf", { choices: [{ kind: "lineage", key: "lineage", label: "Choose a lineage", count: 1, options: [hill, mountain, deep] }] });
const options = new Map([sage, hill, mountain, dwarf].map(entry => [entry.id, entry]));

const empty = initialPcBuild(entity);
const holding = (patch: Partial<PcBuild>): PcBuild => ({ ...empty, ...patch });
const settle = (previous: PcBuild | null, build: PcBuild, updated?: PcTextOrigin, catalog: ReadonlyMap<number, PcCatalogOptionDetail> = options) =>
  pcSettledOriginTexts(previous, build, catalog, { newId: () => "text" as PcFeatureId, ...(updated ? { updated } : {}) });
const names = (build: PcBuild) => build.features.map(feature => feature.name);
const taken = (target: PcCatalogOptionDetail, patch: Partial<PcFeature> = {}): PcFeature =>
  ({ id: `held-${target.id}` as PcFeatureId, name: target.name, source: pcCatalogOrigin(target), category: "species", choices: [], paragraphs: ["Traits."], ...patch });
const withSage = settle(empty, holding({ background: pcBuildOrigin(sage) }));
const withDwarf = settle(empty, holding({ species: pcBuildOrigin(dwarf) }));

describe("adding an origin's text", () => {
  test("a newly linked origin gets one entry that owns no training; settling again adds none", () => {
    expect(withSage.features).toEqual([{ id: "text", name: "Sage", source: pcCatalogOrigin(sage), category: "background", choices: [], paragraphs: ["Sage rules."] }]);
    expect(isPcOriginText(withSage, withSage.features[0])).toBe(true);
    expect(pcTrainingOwners(withSage).filter(owner => owner.origin.catalogId === sage.id)).toHaveLength(1);
    expect(settle(withSage, withSage, "background")).toEqual(withSage);
  });

  test("an origin held from before gets it only by an update that names it", () => {
    const older = holding({ background: pcBuildOrigin(sage), species: pcBuildOrigin(dwarf) });
    expect(names(settle(older, older))).toEqual([]);
    expect(names(settle(older, older, "species"))).toEqual(["Dwarf"]);
  });

  test("asking for missing text gives it to an origin held all along, once, and not beside its lineage", () => {
    const ask = (build: PcBuild) => pcSettledOriginTexts(build, build, options, { newId: () => "asked" as PcFeatureId, missing: true });
    const asked = ask(holding({ background: pcBuildOrigin(sage), species: pcBuildOrigin(dwarf) }));
    expect(names(asked)).toEqual(["Dwarf", "Sage"]);
    expect(ask(asked)).toEqual(asked);
    const withHill = holding({ species: pcBuildOrigin(dwarf), features: [taken(hill, { category: "species" })] });
    expect(names(ask(withHill))).toEqual(["Hill Dwarf"]);
  });

  test("a typed entry of that name stands for it; a hidden, missing or empty option gives none", () => {
    const typed = taken(sage, { source: { name: "Sage" }, name: "sage" });
    const build = holding({ background: pcBuildOrigin(sage), features: [typed] });
    expect(settle(empty, build)).toEqual(build);
    const bare = holding({ background: pcBuildOrigin(sage) });
    for (const catalog of [new Map(), new Map([[1, { ...sage, sections: [] }]]), new Map([[1, { ...sage, placement: { ...sage.placement, hidden: true } } as PcCatalogOptionDetail]])]) {
      expect(names(settle(empty, bare, undefined, catalog))).toEqual([]);
    }
  });

  test("a held lineage is the species' copy, picked in the same save, later, changed or removed", () => {
    const lineage = (target: PcCatalogOptionDetail) => taken(target, { from: { ref: "species", choice: "lineage" } });
    expect(names(settle(empty, holding({ species: pcBuildOrigin(dwarf), features: [lineage(hill)] })))).toEqual(["Hill Dwarf"]);
    const later = settle(withDwarf, { ...withDwarf, features: [...withDwarf.features, lineage(hill)] });
    expect(names(later)).toEqual(["Hill Dwarf"]);
    const changed = settle(later, { ...later, features: [lineage(mountain)] }, "species");
    expect(names(changed)).toEqual(["Mountain Dwarf"]);
    expect(names(settle(changed, { ...changed, features: [] }))).toEqual(["Dwarf"]);
  });

  test.each<[string, Partial<PcFeature>]>([
    ["wording", { paragraphs: ["Mine."], sourceParagraphs: ["Dwarf rules."] }], ["name", { name: "My notes" }], ["pin", { pinned: true }], ["timing", { timing: "action" }],
    ["category", { category: "other" }], ["counter", { poolIds: ["pool" as PcManualPoolId] }],
  ])("a species entry with the player's own %s is kept when a lineage is taken", (_, patch) => {
    const mine = { ...withDwarf, features: [{ ...withDwarf.features[0], ...patch }] };
    const build = { ...mine, features: [...mine.features, taken(hill)] };
    expect(settle(mine, build)).toEqual(build);
  });

  test("an entry already beside a lineage, or added with one, is left alone, and a homebrew lineage is no copy", () => {
    const both = { ...withDwarf, features: [...withDwarf.features, taken(hill)] };
    expect(settle(both, both, "species")).toEqual(both);
    expect(settle(holding({ species: pcBuildOrigin(dwarf) }), both)).toEqual(both);
    const homebrew = { ...withDwarf, features: [...withDwarf.features, taken(deep, { from: { ref: "species", choice: "lineage" } })] };
    expect(settle(withDwarf, homebrew)).toEqual(homebrew);
    expect(names(settle(empty, holding({ species: pcBuildOrigin(dwarf), features: [taken(deep)] })))).toEqual(["Deep Dwarf", "Dwarf"]);
  });

  test("a player who reads none of the species' lineages is promised no text beside the one they hold", () => {
    const build = holding({ species: pcBuildOrigin(dwarf), features: [taken(hill, { source: { name: "Hill Dwarf" }, from: { ref: "species", choice: "lineage" } })] });
    expect(settle(build, build, "species", new Map([[dwarf.id, { ...dwarf, choices: [] }]]))).toEqual(build);
  });
});

describe("releasing an origin's text", () => {
  test("goes with its origin; an edited one stays as typed text, and one of the player's own is untouched", () => {
    const [entry] = withSage.features;
    const typed = taken(sage, { id: "typed" as PcFeatureId, source: { name: "Sage" } });
    expect(pcWithoutLostOriginTexts(withSage, { ...withSage, background: undefined, features: [entry, typed] }).features).toEqual([typed]);
    const edited = { ...entry, paragraphs: ["Mine."], sourceParagraphs: entry.paragraphs };
    const own = { ...entry, paragraphs: ["Mine."], source: { name: "Sage", book: "IRONVALE" } };
    expect(pcWithoutLostOriginTexts({ ...withSage, features: [edited] }, { ...withSage, background: undefined, features: [edited] }).features).toEqual([own]);
    expect(pcWithoutLostOriginTexts(withSage, withSage)).toEqual(withSage);
  });
});

test("an update moves the entry to the new text and keeps an edit beside it", () => {
  const changed = { ...sage, revision: 2, sections: [{ text: "New." }] };
  expect(refreshPcOrigin(withSage, "background", changed)!.features).toEqual([{ ...withSage.features[0], source: pcCatalogOrigin(changed), paragraphs: ["New."] }]);
  const edited = { ...withSage, features: [{ ...withSage.features[0], paragraphs: ["Mine."], sourceParagraphs: ["Sage rules."] }] };
  expect(refreshPcOrigin(edited, "background", changed)!.features[0]).toMatchObject({ paragraphs: ["Mine."], sourceParagraphs: ["New."], source: { catalogRevision: 2 } });
});
