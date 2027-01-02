import { useState } from "react";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import type { PcCatalogOptionDetail, PcCatalogSpellcastingRules } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcSpellSourceId, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcSpellMark } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { server } from "src/test/msw/server.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { testCampaign, testUser } from "src/test/render.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { BuildChip } from "../build/BuildChip.js";
import { BuildView } from "../build/BuildView.js";
import { catalogOption, createFakeCatalog, spellSummary } from "../testSupport/catalogFixtures.js";
import { reprojectSheet, withGrantedLevel } from "../testSupport/fixtures.js";
import { acquireAsServer, realSheet } from "../testSupport/realShapes.js";
import { deferred, renderSheet } from "../testSupport/renderSheet.js";
import { useCompendiumPcCatalog } from "./compendiumBindings.js";

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
});

const WARLOCK = "warlock" as PcClassId;
const casting: PcCatalogSpellcastingRules = { progression: "pact", preparation: "known", ability: "cha", cantripsByLevel: [2, 2], countByLevel: [2, 3] };
const warlock = catalogOption({
  id: 960, kind: "class", name: "Hexer", source: "IRONVALE", origin: "homebrew", metadata: { hitDie: { count: 1, faces: 8 }, spellcasting: casting },
  choices: [{ kind: "optionalFeature", key: "invocations", label: "Invocations", level: 2, count: 2, filter: { families: ["EI"] } }],
});
const invocation = (id: number, name: string, label: string, known: boolean): PcCatalogOptionDetail => catalogOption({
  id, kind: "optionalFeature", name, source: "IRONVALE", origin: "homebrew", families: ["EI"],
  choices: [{ kind: "spell", key: "cantrip", label, count: 1, filter: { levels: [0], classes: ["Warlock"], ...(known ? { known: true } : {}) } }],
});
const spear = invocation(961, "Eldritch Spear", "Spear target", true);
const tome = invocation(962, "Pact Tome", "Tome cantrip", false);
const cantrip = (id: number, name: string) => spellSummary(id, name, 0, ["Warlock"]);
const SPELLS = [cantrip(701, "Mage Hand"), cantrip(702, "Eldritch Blast"), cantrip(703, "Chill Touch"), cantrip(704, "Friends")];

function BuildHost() {
  const [open, setOpen] = useState(false);
  if (open) return <BuildView onClose={() => setOpen(false)} layout="wide" />;
  return <><button type="button" onClick={() => setOpen(true)}>Build</button><BuildChip onOpen={() => setOpen(true)} /></>;
}

test("Level 2: a known target takes the cantrip picked in the same level, which other choices then leave out", async () => {
  const user = userEvent.setup();
  const base = realSheet("humanBard");
  const build: PcBuild = {
    ...base.build, startingClassId: WARLOCK, features: [], pools: [],
    classes: [{ id: WARLOCK, origin: pcBuildOrigin(warlock), level: 1, hitDie: 8, rules: { spellcasting: casting } }],
    levels: [{ level: 1, classId: WARLOCK, spells: [], hp: { method: "max", value: 8 } }],
    spellSources: [{
      id: "pact" as PcSpellSourceId, origin: { name: "Hexer", catalogId: warlock.id }, classId: WARLOCK, ability: "cha",
      spells: [{ id: "hand" as PcSpellId, name: "Mage Hand", spellId: 701, level: 0, availability: "learned" }],
    }],
  };
  const sheet = withGrantedLevel(reprojectSheet(base, { build }), 2);
  const options = [warlock, spear, tome];
  const catalog = createFakeCatalog({ options, spells: SPELLS, spellLists: { [warlock.id]: SPELLS.map(entry => entry.id) } });
  const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>,
    { sheet, run: (_command, current) => ({ kind: "ok", sheet: current }) });
  await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
  const stop = within(await screen.findByRole("form", { name: "Level 2" }));
  await user.click(await stop.findByRole("button", { name: "Invocations" }));
  await user.click(await stop.findByRole("checkbox", { name: "Eldritch Spear" }));
  await user.click(stop.getByRole("checkbox", { name: "Pact Tome" }));

  const pickCantrip = async (name: string) => {
    await user.click(stop.getByRole("button", { name: "Spells" }));
    await user.click(within(stop.getByRole("group", { name: "Cantrips" })).getByRole("checkbox", { name }));
  };
  const offered = async (label: string) => {
    await user.click(await stop.findByRole("button", { name: label }));
    const panel = within(stop.getByRole("region", { name: label }));
    return panel.queryAllByRole("checkbox").map(box => box.getAttribute("aria-label") ?? box.closest("label")?.textContent ?? "");
  };
  const names = (rows: string[]) => SPELLS.filter(spell => rows.some(row => row.includes(spell.name))).map(spell => spell.name);

  await pickCantrip("Friends");
  expect(names(await offered("Spear target"))).toEqual(["Mage Hand", "Friends"]);
  await pickCantrip("Friends");
  await pickCantrip("Eldritch Blast");
  expect(names(await offered("Spear target"))).toEqual(["Mage Hand", "Eldritch Blast"]);
  await user.click(within(stop.getByRole("region", { name: "Spear target" })).getByRole("checkbox", { name: /Eldritch Blast/ }));
  expect(names(await offered("Tome cantrip"))).toEqual(["Chill Touch", "Friends"]);
  await user.click(within(stop.getByRole("region", { name: "Tome cantrip" })).getByRole("checkbox", { name: /Chill Touch/ }));
  await user.click(stop.getByRole("button", { name: "Confirm Level 2" }));

  await waitFor(() => expect(recorder.saves).toHaveLength(1));
  const [save] = recorder.saves;
  const saved = acquireAsServer(save.build, sheet.entity, save.acquire ?? [], new Map(options.map(option => [option.id, option])));
  expect(saved.spellSources.flatMap(source => source.spells).filter(spell => spell.spellId === 702)).toHaveLength(1);
  expect(save.acquire?.find(request => request.optionId === spear.id)?.selections)
    .toEqual([{ key: "cantrip", selections: [expect.objectContaining({ spellId: 702 })] }]);
});

test("a picker keeps its place and the keyboard when its question turns full and open again, and its filter stays its own", async () => {
  const user = userEvent.setup();
  const base = realSheet("humanBard");
  const invoker = catalogOption({ ...warlock, id: 965, metadata: { hitDie: { count: 1, faces: 8 } }, choices: [
    ...warlock.choices, { kind: "optionalFeature", key: "boon", label: "Boon", level: 2, count: 2, filter: { families: ["EI"] } },
  ] });
  const plain = (id: number, name: string) => catalogOption({ id, kind: "optionalFeature", name, source: "IRONVALE", origin: "homebrew", families: ["EI"] });
  const options = [invoker, plain(966, "Fiendish Vigor"), plain(967, "Mask of Faces")];
  const build: PcBuild = {
    ...base.build, startingClassId: WARLOCK, features: [], pools: [], spellSources: [],
    classes: [{ id: WARLOCK, origin: pcBuildOrigin(invoker), level: 1, hitDie: 8 }],
    levels: [{ level: 1, classId: WARLOCK, spells: [], hp: { method: "max", value: 8 } }],
  };
  const catalog = createFakeCatalog({ options });
  renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>,
    { sheet: withGrantedLevel(reprojectSheet(base, { build }), 2) });
  await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
  const stop = within(await screen.findByRole("form", { name: "Level 2" }));
  await user.click(await stop.findByRole("button", { name: "Invocations" }));
  await user.click(await stop.findByRole("checkbox", { name: "Fiendish Vigor" }));
  const second = stop.getByRole("checkbox", { name: "Mask of Faces" });
  for (const checked of [true, false]) {
    await user.click(second);
    expect(second).toHaveProperty("checked", checked);
    expect(second).toHaveFocus();
  }
  const filter = () => within(stop.getByRole("region", { name: /Invocations|Boon/ })).getByRole("searchbox");
  await user.type(filter(), "mask");
  await user.click(stop.getByRole("button", { name: "Boon" }));
  expect(filter()).toHaveValue("");
});

test("changing the feat at this stop removes its extra cantrip and invalidates a pending pick", async () => {
  const user = userEvent.setup();
  const base = realSheet("humanBard");
  const asi = catalogOption({ id: 971, name: "Ability Score Improvement", kind: "feat", source: "IRONVALE", origin: "homebrew" });
  const feature = catalogOption({ ...asi, id: 972, kind: "classFeature", level: 2, references: [{ relation: "mention", option: asi }] });
  const caster = catalogOption({ ...warlock, choices: [], references: [{ relation: "progression", option: feature, level: 2 }] });
  const feat = catalogOption({ ...asi, id: 973, name: "Extra Magic" });
  const build: PcBuild = {
    ...base.build, startingClassId: WARLOCK, features: [], pools: [], spellSources: [],
    classes: [{ id: WARLOCK, origin: pcBuildOrigin(caster), level: 1, hitDie: 8, rules: { spellcasting: casting } }],
    levels: [{ level: 1, classId: WARLOCK, spells: [], hp: { method: "max", value: 8 } }],
  };
  const sheet = withGrantedLevel(reprojectSheet(base, { build }), 2);
  const catalog = createFakeCatalog({
    options: [caster, feature, asi, feat], spells: SPELLS, spellLists: { [caster.id]: [701] },
    expandedSpells: query => query.listOwners?.some(owner => owner.kind === "feat" && owner.optionId === feat.id) ? [702, 703] : [],
  });
  const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>, { sheet });
  await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
  const stop = within(await screen.findByRole("form", { name: "Level 2" }));
  const featRow = () => within(stop.getByRole("listitem", { name: "Choose a feat" }));
  await user.click(featRow().getByRole("button", { name: "Change…" }));
  await user.click(await stop.findByRole("option", { name: /^Extra Magic/ }));
  await user.click(await stop.findByRole("button", { name: "Select Extra Magic" }));
  await user.click(stop.getByRole("button", { name: "Spells" }));
  await user.click(stop.getByRole("checkbox", { name: "Eldritch Blast" }));
  expect(stop.getByRole("checkbox", { name: "Chill Touch" })).toBeVisible();
  await user.click(featRow().getByRole("button", { name: "Use Ability Score Improvement" }));
  expect(stop.queryByRole("checkbox", { name: "Chill Touch" })).toBeNull();
  await user.click(stop.getByRole("button", { name: "Confirm Level 2" }));
  expect(await screen.findByText(/Eldritch Blast could not be read/)).toBeVisible();
  expect(recorder.saves).toHaveLength(0);
});

// C3b-R2: a class cantrip picked at this stop is one the character holds when the package default is judged.
test("a substitute grant follows the Minor Illusion picked among the class cantrips, before or after the grant", async () => {
  const user = userEvent.setup();
  const base = realSheet("humanBard");
  const asi = catalogOption({ id: 971, name: "Ability Score Improvement", kind: "feat", source: "IRONVALE", origin: "homebrew" });
  const feature = catalogOption({ ...asi, id: 972, kind: "classFeature", level: 2, references: [{ relation: "mention", option: asi }] });
  const caster = catalogOption({ ...warlock, choices: [], references: [{ relation: "progression", option: feature, level: 2 }] });
  const branch = (alternativeId: string) => ({ groupId: "granted-cantrip", alternativeId });
  const feat = catalogOption({
    ...asi, id: 973, name: "Illusion Gift",
    metadata: {
      groups: [{ id: "granted-cantrip", label: "Cantrip", alternatives: [{ id: "named", label: "Minor Illusion" }, { id: "other", label: "A different cantrip" }] }],
      spellGroups: [{ id: "named", label: "Minor Illusion", branch: branch("named") }, { id: "other", label: "Other", branch: branch("other") }],
      spellSuggestions: [{ name: "minor illusion", source: "xphb", mode: "known", spellGrant: { groupId: "named" } }],
    },
    choices: [{ kind: "spell", key: "other-known", label: "Different cantrip", count: 1, mode: "known", filter: { levels: [0] }, branch: branch("other"), spellGrant: { groupId: "other" } }],
  });
  const build: PcBuild = {
    ...base.build, startingClassId: WARLOCK, features: [], pools: [], spellSources: [],
    classes: [{ id: WARLOCK, origin: pcBuildOrigin(caster), level: 1, hitDie: 8, rules: { spellcasting: casting } }],
    levels: [{ level: 1, classId: WARLOCK, spells: [], hp: { method: "max", value: 8 } }],
  };
  const sheet = withGrantedLevel(reprojectSheet(base, { build }), 2);
  const catalog = createFakeCatalog({
    options: [caster, feature, asi, feat], spells: [...SPELLS, cantrip(705, "Minor Illusion")], spellLists: { [caster.id]: [701, 705] },
  });
  renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>, { sheet });
  await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
  const stop = within(await screen.findByRole("form", { name: "Level 2" }));
  const ordinary = async () => {
    await user.click(stop.getByRole("button", { name: "Spells" }));
    await user.click(within(stop.getByRole("group", { name: "Cantrips" })).getByRole("checkbox", { name: "Minor Illusion" }));
  };
  const other = () => stop.queryByRole("button", { name: "Different cantrip" });

  // The pick first, then the grant.
  await ordinary();
  await user.click(within(stop.getByRole("listitem", { name: "Choose a feat" })).getByRole("button", { name: "Change…" }));
  await user.click(await stop.findByRole("option", { name: /^Illusion Gift/ }));
  await user.click(await stop.findByRole("button", { name: "Select Illusion Gift" }));
  await waitFor(() => expect(other()).toBeVisible());
  // Cleared again, the grant goes back to the named cantrip; picked again, away from it.
  await ordinary();
  await waitFor(() => expect(other()).toBeNull());
  await ordinary();
  await waitFor(() => expect(other()).toBeVisible());
});

test.each([["XPHB", "WoW"], ["WoW", "XPHB"]])("a %s Rogue can choose a custom Rogue but not the %s printing", async (held, other) => {
  const user = userEvent.setup();
  const base = realSheet("humanBard");
  const id = "rogue" as PcClassId;
  const rogue = (catalogId: number, source: string, origin: "imported" | "homebrew" = "imported") =>
    catalogOption({ id: catalogId, kind: "class", name: "Rogue", source, origin, edition: "2024" });
  const first = rogue(970, held);
  const origin = held === "WoW" ? { name: "Rogue", applied: ["effect.rogue=WoW"] } : pcBuildOrigin(first);
  const build: PcBuild = {
    ...base.build, startingClassId: id, features: [], pools: [], spellSources: [],
    classes: [{ id, origin, level: 1, hitDie: 8 }],
    levels: [{ level: 1, classId: id, spells: [], hp: { method: "max", value: 8 } }],
  };
  const sheet = withGrantedLevel(reprojectSheet(base, { build }), 2);
  const catalog = createFakeCatalog({ options: [first, rogue(971, other), rogue(972, "Optional", "homebrew")] });
  renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>, { sheet });
  await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
  const stop = within(await screen.findByRole("form", { name: "Level 2" }));
  await user.click(await stop.findByRole("button", { name: "Take this level in another class…" }));
  const picker = within(await stop.findByRole("region", { name: "Take this level in another class" }));
  const options = await picker.findAllByRole("option", { name: /^Rogue\b/ });
  expect(options).toHaveLength(1);
  expect(options[0]).toHaveTextContent("Optional");
});

test.each([["XPHB", "Barbarian", "Shaman", "WoW"], ["WoW", "Shaman", "Barbarian", "XPHB"]])(
  "a %s %s can choose a custom class but not %s from %s", async (held, name, otherName, other) => {
    const user = userEvent.setup();
    const base = realSheet("humanBard");
    const id = "barbarian" as PcClassId;
    const option = (catalogId: number, label: string, source: string, origin: "imported" | "homebrew" = "imported") =>
      catalogOption({ id: catalogId, kind: "class", name: label, source, origin, edition: "2024" });
    const first = option(980, name, held);
    const origin = held === "WoW" ? { name, applied: ["effect.barbarian=WoW"] } : pcBuildOrigin(first);
    const build: PcBuild = {
      ...base.build, startingClassId: id, features: [], pools: [], spellSources: [],
      classes: [{ id, origin, level: 1, hitDie: 12 }],
      levels: [{ level: 1, classId: id, spells: [], hp: { method: "max", value: 12 } }],
    };
    const sheet = withGrantedLevel(reprojectSheet(base, { build }), 2);
    const catalog = createFakeCatalog({ options: [first, option(981, otherName, other), option(982, otherName, "Optional", "homebrew")] });
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>, { sheet });
    await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
    const stop = within(await screen.findByRole("form", { name: "Level 2" }));
    await user.click(await stop.findByRole("button", { name: "Take this level in another class…" }));
    const picker = within(await stop.findByRole("region", { name: "Take this level in another class" }));
    const options = await picker.findAllByRole("option", { name: /^(Barbarian|Shaman)\b/ });
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("Optional");
  });

test("a missing level grant blocks submission through repeated read failures and retries with the same HP draft", async () => {
  const user = userEvent.setup();
  const base = realSheet("humanBard");
  const feature = catalogOption({ id: 201, kind: "classFeature", name: "Improved Strike", level: 2, source: "HB", origin: "homebrew" });
  const caster = catalogOption({ ...warlock, choices: [], metadata: { hitDie: { count: 1, faces: 8 } },
    references: [{ relation: "progression", option: feature, level: 2 }] });
  const build: PcBuild = {
    ...base.build, startingClassId: WARLOCK, features: [], pools: [], spellSources: [],
    classes: [{ id: WARLOCK, origin: pcBuildOrigin(caster), level: 1, hitDie: 8 }],
    levels: [{ level: 1, classId: WARLOCK, spells: [], hp: { method: "max", value: 8 } }],
  };
  const sheet = withGrantedLevel(reprojectSheet(base, { build }), 2);
  const options = [caster, feature];
  const { adapter } = createFakeCatalog({ options });
  const campaign = testCampaign();
  const viewer = { userId: 1, isGm: false, campaignId: campaign.id };
  function Host() {
    const { useDetails } = useCompendiumPcCatalog({ viewer, isCurrent: () => true });
    return <PcCatalogAdapterContext.Provider value={{ ...adapter, useDetails }}><BuildHost /></PcCatalogAdapterContext.Provider>;
  }
  let retry = deferred<void>();
  let recovering = false;
  server.use(http.get("/api/dnd5e/pc-options/:id", async ({ params }) => {
    if (Number(params.id) === caster.id) return json(caster);
    if (Number(params.id) !== feature.id) return apiError(404, "Hidden");
    await retry.promise;
    return recovering ? json(feature) : apiError(503, "Read failed");
  }));
  const { recorder } = renderSheet(<Host />, { sheet, providers: { user: testUser({ isGm: false }), campaigns: [campaign] } });
  await user.click(await screen.findByRole("button", { name: /^Level up\b/ }));
  const form = await screen.findByRole("form", { name: "Level 2" });
  const stop = within(form);
  const confirm = stop.getByRole("button", { name: "Confirm Level 2" });
  await user.click(stop.getByRole("button", { name: "Hit points" }));
  await user.click(stop.getByRole("radio", { name: "Type a total" }));
  const hp = stop.getByRole("spinbutton", { name: "Maximum hit points" });
  await user.type(hp, "35");
  for (let attempt = 0; attempt < 2; attempt++) {
    retry.resolve();
    const again = await stop.findByRole("button", { name: "Retry" });
    expect(confirm).toBeDisabled();
    await user.click(confirm);
    await user.type(hp, "{Enter}");
    fireEvent.submit(form);
    expect(recorder.saves).toHaveLength(0);
    retry = deferred<void>();
    await user.click(again);
    await stop.findByText(/Reading the Compendium/);
    expect(confirm).toBeDisabled();
    fireEvent.submit(form);
    expect(recorder.saves).toHaveLength(0);
  }
  recovering = true;
  retry.resolve();
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(hp).toHaveValue(35);
  expect(recorder.saves).toHaveLength(0);
  await user.dblClick(confirm);
  expect(recorder.saves).toHaveLength(1);
  const [save] = recorder.saves;
  expect(save.entity?.hp).toBe(35);
  expect(save.build.classes[0].level).toBe(2);
  const saved = acquireAsServer(save.build, sheet.entity, save.acquire ?? [], new Map(options.map(option => [option.id, option])));
  expect(saved.features.filter(entry => entry.source.catalogId === feature.id)).toHaveLength(1);
});

test("a Wizard whose subclass added spells to the book reads each record once and confirms the next level", async () => {
  const user = userEvent.setup();
  const base = realSheet("humanBard");
  const WIZARD = "wizard" as PcClassId;
  const spellcasting: PcCatalogSpellcastingRules = { progression: "full", preparation: "prepared", ability: "int", bookByLevel: [6, 2, 2, 2], countByLevel: [4, 5, 6, 7] };
  const rules = { spellcasting };
  const wizard = catalogOption({ id: 301, kind: "class", name: "Wizard", source: "XPHB", origin: "imported", metadata: { hitDie: { count: 1, faces: 6 }, ...rules } });
  const evoker = catalogOption({ id: 302, kind: "subclass", name: "Evoker", source: "XPHB", origin: "imported", level: 3, parent: wizard,
    choices: [{ kind: "spell", destination: "book", key: "savant-3", label: "Evocation Savant", level: 3, count: 1, filter: { classes: ["Wizard"], levels: [1] } }] });
  const missile = { id: "spell-401" as PcSpellId, name: "Magic Missile", source: "XPHB", spellId: 401, level: 1, availability: "preparable" as const, inSpellbook: true as const };
  const build: PcBuild = {
    ...base.build, startingClassId: WIZARD, features: [], pools: [],
    classes: [{ id: WIZARD, origin: pcBuildOrigin(wizard), level: 3, hitDie: 6, rules, subclass: {
      ...pcBuildOrigin(evoker), choices: [{ key: "savant-3", selections: [{ key: "401", label: missile.name, spellId: 401 }] }],
      applied: [pcSpellMark(missile.id, "book", 3, "classLevel", "savant-3")],
    } }],
    levels: [1, 2, 3].map(level => ({ level, classId: WIZARD, spells: [], hp: { method: "average", value: 4 } })),
    spellSources: [{ id: "wizard-book" as PcSpellSourceId, origin: { name: wizard.name, catalogId: wizard.id }, classId: WIZARD, ability: "int", ritualFromSpellbook: true, spells: [missile] }],
  };
  const options = [wizard, evoker];
  const { adapter } = createFakeCatalog({ options });
  const campaign = testCampaign();
  const viewer = { userId: 1, isGm: false, campaignId: campaign.id };
  function Host() {
    const { useDetails } = useCompendiumPcCatalog({ viewer, isCurrent: () => true });
    return <PcCatalogAdapterContext.Provider value={{ ...adapter, useDetails }}><BuildHost /></PcCatalogAdapterContext.Provider>;
  }
  const reads: number[] = [];
  server.use(http.get("/api/dnd5e/pc-options/:id", ({ params }) => {
    reads.push(Number(params.id));
    return json(options.find(option => option.id === Number(params.id)) ?? null);
  }));
  renderSheet(<Host />, { sheet: withGrantedLevel(reprojectSheet(base, { build }), 4), providers: { user: testUser({ isGm: false }), campaigns: [campaign] } });
  await user.click(await screen.findByRole("button", { name: /^Level up\b/ }));
  const stop = within(await screen.findByRole("form", { name: "Level 4" }));
  await waitFor(() => expect(stop.getByRole("button", { name: "Confirm Level 4" })).toBeEnabled());
  expect(stop.queryByText(/Reading the Compendium/)).toBeNull();
  const settled = reads.length;
  await new Promise(resolve => { setTimeout(resolve, 200); });
  expect(reads).toHaveLength(settled);
});

const rangers = ["Ranger", "Hunter", "Demon Hunter"];
test.each(rangers.flatMap(name => [false, true].map(hidden => ({ name, hidden }))))(
  "$name excludes both other Ranger printings before and after search (hidden: $hidden)", async ({ name, hidden }) => {
    const user = userEvent.setup();
    const base = realSheet("humanBard");
    const id = "scout" as PcClassId;
    const official = rangers.map((label, index) => catalogOption({
      id: 990 + index, kind: "class", name: label, source: index ? "WoW" : "XPHB", origin: "imported", edition: "2024",
    }));
    const custom = rangers.map((label, index) => catalogOption({
      id: 993 + index, kind: "class", name: label, source: "Optional", origin: "homebrew",
    }));
    const first = official.find(row => row.name === name)!;
    const origin = hidden ? { name, applied: ["effect.ranger=" + name] } : pcBuildOrigin(first);
    const build: PcBuild = {
      ...base.build, startingClassId: id, features: [], pools: [], spellSources: [],
      classes: [{ id, origin, level: 1, hitDie: 10 }],
      levels: [{ level: 1, classId: id, spells: [], hp: { method: "max", value: 10 } }],
    };
    const sheet = withGrantedLevel(reprojectSheet(base, { build }), 2);
    const catalog = createFakeCatalog({ options: [...official, ...custom] });
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>, { sheet });
    await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
    const stop = within(await screen.findByRole("form", { name: "Level 2" }));
    await user.click(await stop.findByRole("button", { name: "Change class…" }));
    const picker = within(await stop.findByRole("region", { name: "Take this level in another class" }));
    const choices = () => picker.getAllByRole("option", { name: /^(Ranger|Hunter|Demon Hunter)\b/ });
    expect(choices()).toHaveLength(3);
    for (const option of choices()) expect(option).toHaveTextContent("Optional");
    const search = picker.getByRole("combobox", { name: "Search options" });
    await user.type(search, "hunter");
    await waitFor(() => expect(choices()).toHaveLength(2));
    for (const option of choices()) expect(option).toHaveTextContent("Optional");
    await user.clear(search);
    await user.type(search, "ranger");
    await waitFor(() => expect(choices()).toHaveLength(1));
    expect(choices()[0]).toHaveTextContent("Optional");
  });
