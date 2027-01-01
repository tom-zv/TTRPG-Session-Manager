import { useState } from "react";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import type { ItemRef } from "shared/domain/dnd5e/item.js";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcChangeRemoval } from "shared/DTO/pcSheets/changePlan.js";
import type { PcClassId, PcFeature, PcFeatureId, PcLevelRecord, PcManualPoolId, PcSheet, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin, pcCatalogOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { testUser } from "src/test/render.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { boundNeris, reprojectSheet } from "../testSupport/fixtures.js";
import { acquireAsServer, realCatalog, realOption, realOptions, realSheet } from "../testSupport/realShapes.js";
import { renderSheet, saveLocally, type RenderSheetOptions } from "../testSupport/renderSheet.js";
import { BuildChip } from "./BuildChip.js";
import { BuildView } from "./BuildView.js";
import { removalNotes } from "./useChangePlan.js";

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  // Items the option text links are looked up in the library; none are in it, so each shows its plain name.
  server.use(http.post("/api/dnd5e/items/resolve", async ({ request }) => {
    const { refs } = (await request.json()) as { refs: ItemRef[] };
    return json({ results: refs.map(ref => ({ ref, item: null })) });
  }));
});

// A second college alongside the imported College of Lore. Its second feature arrives three levels later.
const lore = realOption("subclass", "College of Lore");
const feature = realOption("subclassFeature", "Cutting Words");
const verse = { ...feature, id: 9511, name: "First Verse" };
const chorus = { ...feature, id: 9512, name: "Chorus", level: 6 };
const refrain = { ...feature, id: 9513, name: "Refrain" };
const song: PcCatalogOptionDetail = {
  ...lore, id: 9510, name: "College of Song", choices: [],
  references: [verse, chorus, refrain].map(option => ({ relation: "progression", option, level: option.level })),
};
const performer: PcCatalogOptionDetail = {
  ...realOption("background", "Entertainer"), id: 9514, name: "Performer", choices: [], references: [],
  metadata: { proficiencies: [{ kind: "skill", value: "performance", label: "Performance" }] },
};
const branch = (alternativeId: string) => ({ groupId: "granted-cantrip", alternativeId });
const glamer: PcCatalogOptionDetail = {
  ...lore, id: 9520, name: "College of Glamer", references: [],
  metadata: {
    ...lore.metadata,
    groups: [{ id: "granted-cantrip", label: "Cantrip", alternatives: [{ id: "named", label: "Minor Illusion" }, { id: "other", label: "A different cantrip" }] }],
    spellGroups: [{ id: "named", label: "Minor Illusion", branch: branch("named") }, { id: "other", label: "Other", branch: branch("other") }],
    spellSuggestions: [{ name: "minor illusion", source: "xphb", mode: "known", spellGrant: { groupId: "named" } }],
  },
  choices: [{ kind: "spell", key: "other-known", label: "Different cantrip", count: 1, mode: "known", filter: { levels: [0] }, branch: branch("other"), spellGrant: { groupId: "other" } }],
};
const options = [...realCatalog(), song, verse, chorus, refrain, performer, glamer];
const bard = "class-1" as PcClassId;
const monk = "class-2" as PcClassId;
const pool = "pool-verse" as PcManualPoolId;
const spell = "spell-verse" as PcSpellId;

function singer() {
  const sheet = realSheet("humanBard");
  const levels: PcLevelRecord[] = [1, 2, 3, 4, 5, 6].map(level => ({ level, classId: bard, hp: { method: "average", value: 5 }, spells: [] }));
  const features = [verse, chorus, refrain].map((option): PcFeature => ({
    id: `feature-${option.id}` as PcFeatureId, classId: bard, source: pcCatalogOrigin(option), name: option.name,
    category: "subclass", level: option.level, acquiredAtLevel: option === chorus ? undefined : option.level, choices: [], paragraphs: ["My verse"],
    ...(option === refrain ? { sourceParagraphs: ["Original"] } : {}),
  }));
  return reprojectSheet(sheet, {
    build: {
      ...sheet.build, levels, classes: [{ ...sheet.build.classes[0], level: 6, subclass: pcBuildOrigin(song) }],
      features: [...sheet.build.features, ...features],
      pools: [...sheet.build.pools, { id: pool, label: "Verses", capacity: 2, source: pcCatalogOrigin(verse), resourceKey: "verse", scaling: { kind: "fixed", amount: 2 }, recovery: [] }],
      spellSources: [...sheet.build.spellSources, {
        id: "source-verse" as PcSpellSourceId, featureId: features[0].id, origin: pcCatalogOrigin(verse),
        spells: [{ id: spell, name: "Lullaby", availability: "preparable", level: 1 }],
      }],
    },
    play: { ...sheet.play, spent: { [pool]: 1 }, preparedSpellIds: [spell] },
  });
}

function BuildHost() {
  const [open, setOpen] = useState(true);
  return open ? <BuildView onClose={() => setOpen(false)} layout="wide" /> : <BuildChip onOpen={() => setOpen(true)} />;
}

function renderBuild(sheet: PcSheet, saveBuild?: RenderSheetOptions["saveBuild"]) {
  const catalog = createFakeCatalog({ options });
  const { recorder } = renderSheet(
    <PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>,
    { sheet, providers: { user: testUser() }, saveBuild: saveBuild ?? ((change, current) => saveLocally(current, {
      ...change, build: acquireAsServer(change.build, current.entity, change.acquire ?? [], realOptions(options)),
    })) },
  );
  return { user: userEvent.setup(), recorder, catalog };
}

type User = ReturnType<typeof userEvent.setup>;
const track = (name: string) => within(screen.getByRole("navigation", { name: "Build track" })).getByRole("button", { name });
const button = (name: string) => screen.getByRole("button", { name });
const group = (name: string) => screen.getByRole("region", { name });
async function pick(user: User, stop: string, kind: string, name: string) {
  await user.click(track(stop));
  await user.click(await screen.findByRole("button", { name: `Change ${kind}…` }));
  await user.click(await screen.findByRole("option", { name: new RegExp(`^${name}\\b`) }));
  await user.click(await screen.findByRole("button", { name: `Select ${name}` }));
  await screen.findByRole("heading", { name: "Change preview" });
}
const chooseLore = (user: User) => pick(user, "Level 3", "subclass", lore.name);

test("changing the subclass at level 3 shows both levels, keeps edited text, and saves removals and additions together", async () => {
  const { user, recorder } = renderBuild(singer());
  await chooseLore(user);
  expect(group("Removes")).toHaveTextContent("First Verse");
  expect(group("Removes")).toHaveTextContent("Chorus");
  expect(group("Keeps")).toHaveTextContent("Refrain");
  expect(group("Adds")).toHaveTextContent("Cutting Words");
  expect(track("Level 6")).toHaveAccessibleDescription(/Changed by this/);
  expect(recorder.saves).toEqual([]);
  await user.click(button("Confirm change"));
  expect(recorder.saves).toHaveLength(1);
  const save = recorder.saves[0];
  expect(save.build.classes[0].subclass?.catalogId).toBe(lore.id);
  expect(save.build.features.filter(entry => entry.category === "subclass").map(entry => entry.name)).toEqual(["Refrain"]);
  const root = realOption("subclassFeature", "College of Lore");
  expect(save.acquire ?? []).toContainEqual(expect.objectContaining({ optionId: lore.id, classId: bard, keys: [`${lore.id}:feature:${root.id}`] }));
  expect(await screen.findByText(/Lullaby.*Verses/)).toBeVisible();
  expect(track("Level 6")).toHaveAccessibleDescription(/2 open/);
  const counts = within(screen.getByRole("navigation", { name: "Build track" })).getAllByText(/^\d+ open$/);
  const total = counts.reduce((sum, el) => sum + parseInt(el.textContent), 0);
  expect(screen.getByText(`${total} open`)).toBeVisible();
});

test("cancel shows the previous subclass without a save", async () => {
  const { user, recorder } = renderBuild(singer());
  await chooseLore(user);
  await user.click(button("Cancel change"));
  expect(button("Subclass")).toHaveAccessibleDescription(/College of Song/);
  expect(recorder.saves).toEqual([]);
  expect(track("Level 6")).not.toHaveAccessibleDescription(/Changed by this/);
});

test("a refused addition marks the line and leaves the old subclass and its features intact", async () => {
  const { user, recorder, catalog } = renderBuild(singer(), () => {
    catalog.update(rows => rows.filter(row => row.id !== lore.id));
    return { kind: "invalid", issues: [{ path: "acquire.0.keys.0", message: "No longer visible" }] };
  });
  await chooseLore(user);
  await user.click(button("Confirm change"));
  await waitFor(() => expect(group("Adds")).toHaveTextContent(/College of Lore.*No longer visible/));
  expect(group("Removes")).toHaveTextContent("Chorus");
  expect(button("Confirm change")).toBeDisabled();
  await user.click(button("Cancel change"));
  expect(button("Subclass")).toHaveAccessibleDescription(/College of Song/);
  const summary = screen.getByText(/^What this level added/);
  await user.click(summary);
  expect(summary.closest("details")).toHaveTextContent("First Verse");
  expect(recorder.saves).toHaveLength(1);
});

test("a conflict rebuilds the preview around a newly customized feature and waits for another confirmation", async () => {
  const sheet = singer();
  const newer = reprojectSheet(sheet, {
    revisions: { ...sheet.revisions, build: 7 },
    build: { ...sheet.build, features: sheet.build.features.map(entry => entry.name === "Chorus" ? { ...entry, sourceParagraphs: ["Edited"] } : entry) },
  });
  const { user, recorder } = renderBuild(sheet, change => change.expectedRevision === 7
    ? saveLocally(newer, change) : { kind: "conflict", reason: "Changed", sheet: newer });
  await chooseLore(user);
  await user.click(button("Confirm change"));
  await waitFor(() => expect(group("Keeps")).toHaveTextContent("Chorus"));
  expect(group("Removes")).not.toHaveTextContent("Chorus");
  expect(recorder.saves).toHaveLength(1);
  await user.click(button("Confirm change"));
  expect(recorder.saves[1].expectedRevision).toBe(7);
  expect(recorder.saves[1].build.features.some(entry => entry.name === "Chorus")).toBe(true);
});

test("changing an Elf to Human removes the lineage and darkvision with the full held catalog", async () => {
  const elf = realSheet("highElfHeld");
  const { classes, levels } = realSheet("humanBard").build;
  const { user, recorder } = renderBuild(reprojectSheet(elf, { build: { ...elf.build, classes, levels } }));
  await pick(user, "Origin", "species", "Human");
  expect(group("Removes")).toHaveTextContent("Darkvision");
  expect(group("Removes")).toHaveTextContent("High Elf Lineage");
  await user.click(button("Confirm change"));
  expect(recorder.saves[0].entity?.senses).toEqual([]);
  expect(recorder.saves[0].build.features).toEqual([]);
  expect(recorder.saves[0].build.species?.name).toBe("Human");
});

test.each(["Entertainer", "Urban Bounty Hunter"])("a customized Entertainer replaced by %s sends the scores without its increases", async name => {
  const sheet = realSheet("humanBard");
  const before = sheet.entity.abilityScores;
  const custom = { abilities: [{ ability: "str" as const, amount: 2 as const }, { ability: "dex" as const, amount: 1 as const }] };
  const { user, recorder } = renderBuild(reprojectSheet(sheet, {
    build: { ...sheet.build, background: { ...sheet.build.background!, custom }, lineage: "Moonshadow" },
    entity: { ...sheet.entity, abilityScores: { ...before, str: before.str + 2, dex: before.dex + 1 } },
  }));
  await pick(user, "Origin", "background", name);
  expect(group("Removes")).toHaveTextContent("STR +2");
  await user.click(button("Confirm change"));
  expect(recorder.saves[0].entity?.abilityScores).toEqual(before);
  expect(recorder.saves[0].build.background?.name).toBe(name);
  expect(recorder.saves[0].build.background?.custom).toBeUndefined();
  expect(recorder.saves[0].build.lineage).toBe("Moonshadow");
});

test("a different background keeps Bard Expertise only for the skill it grants again", async () => {
  const sheet = singer();
  const expertise = realOption("classFeature", "Expertise");
  const { user, recorder } = renderBuild(reprojectSheet(sheet, { build: {
    ...sheet.build,
    skills: { ...sheet.build.skills, performance: { rank: "expertise" }, acrobatics: { rank: "expertise" } },
    features: [...sheet.build.features, {
      id: "bard-expertise" as PcFeatureId, category: "class", classId: bard, acquiredAtLevel: 2,
      name: expertise.name, source: pcCatalogOrigin(expertise), paragraphs: [],
      choices: [{ key: expertise.choices[0].key, rank: "expertise", selections: [
        { key: "performance", label: "Performance" }, { key: "acrobatics", label: "Acrobatics" },
      ] }],
    }],
  } }));
  await pick(user, "Origin", "background", performer.name);
  expect(group("Removes")).not.toHaveTextContent("Performance");
  expect(group("Adds")).not.toHaveTextContent("Performance");
  expect(group("Keeps")).toHaveTextContent("Performance");
  expect(group("Removes")).toHaveTextContent("Acrobatics Expertise");
  await user.click(button("Confirm change"));
  expect(recorder.saves[0].build.skills).toMatchObject({ performance: { rank: "expertise" }, acrobatics: { rank: "none" } });
});

test("changing to a typed background leaves the unconfirmed language choice for its own save", async () => {
  const { user, recorder } = renderBuild(realSheet("humanBard"));
  await user.click(track("Origin"));
  await user.click(button("Languages"));
  await user.click(await screen.findByRole("button", { name: /^Dwarvish/ }));
  await user.click(button("Change background…"));
  await user.click(button("Custom…"));
  await user.type(screen.getByRole("textbox", { name: "Custom name" }), "Bell ringer");
  await user.click(button("Use this name"));
  await user.click(button("Confirm change"));
  expect(recorder.saves[0].build.background).toEqual({ name: "Bell ringer" });
  expect(recorder.saves[0].build.training.languages).not.toContain("Dwarvish");
  await user.click(button("Confirm Origin"));
  expect(recorder.saves[1].build.training.languages).toContain("Dwarvish");
  expect(recorder.saves[1].build.background?.name).toBe("Bell ringer");
});

function multi() {
  const sheet = realSheet("humanBard");
  const extra = { ...realSheet("bountyHunterMonk").build.classes[0], id: monk };
  return reprojectSheet(sheet, {
    entity: { ...sheet.entity, hp: 18 },
    build: { ...sheet.build, classes: [...sheet.build.classes, extra],
      levels: [...sheet.build.levels!, { level: 2, classId: monk, hp: { method: "average", value: 5 }, spells: [] }] },
  });
}

test("the starting class cannot move, moving the second level rewrites its record and asks for hit points again", async () => {
  const { user, recorder } = renderBuild(multi());
  await user.click(track("Level 1"));
  expect(await screen.findByText(/starting class/i)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Change class…" })).toBeNull();
  await user.click(track("Level 2"));
  await user.click(button("Change class…"));
  await user.click(button("Bard"));
  await user.click(await screen.findByRole("button", { name: "Confirm change" }));
  expect(recorder.saves[0].build.levels?.[1]).toEqual({ level: 2, classId: bard, spells: [], rollOwed: true });
  expect(recorder.saves[0].entity!.hp).toBeLessThan(18);
  expect(button("Hit points")).toHaveAccessibleDescription(/Not recorded/);
  await user.click(button("Hit points"));
  expect(await screen.findByRole("radio", { name: /Average/ })).toBeVisible();
});

test("in an encounter a move that lowers hit points is blocked but a subclass can change without writing HP", async () => {
  const sheet = singer();
  const extra = multi().build.classes[1];
  const { user, recorder } = renderBuild(reprojectSheet(sheet, { context: boundNeris.context, build: {
    ...sheet.build, classes: [...sheet.build.classes, extra], levels: [...sheet.build.levels!, { level: 7, classId: monk, spells: [] }],
  } }));
  await user.click(track("Level 3"));
  await user.click(button("Change class…"));
  await user.click(button("Monk"));
  expect(await screen.findByText(/encounter controls hit points/i)).toBeVisible();
  expect(button("Confirm change")).toBeDisabled();
  await user.click(button("Cancel change"));
  await chooseLore(user);
  await user.click(button("Confirm change"));
  expect(recorder.saves[0].entity).not.toHaveProperty("hp");
});

function monkSix() {
  const sheet = realSheet("bountyHunterMonk");
  const entry = sheet.build.classes[0];
  const boon: PcFeature = {
    id: "feature-boon" as PcFeatureId, name: "GM boon", category: "feat", source: pcCatalogOrigin(verse),
    choices: [], acquiredAtLevel: 6, paragraphs: [],
  };
  return reprojectSheet(sheet, {
    entity: { ...sheet.entity, hp: 45, abilityScores: { ...sheet.entity.abilityScores, con: 14 } },
    play: { ...sheet.play, grantedLevel: 6 },
    build: {
      ...sheet.build, classes: [{ ...entry, level: 6 }],
      levels: [1, 2, 3, 4, 5, 6].map(level => ({
        level, classId: entry.id, hp: { method: "average", value: 5 }, spells: level === 6 ? [42, 43] : [],
      })),
      features: [...sheet.build.features, boon, { ...boon, id: "feature-strike" as PcFeatureId, name: "Strike", classId: entry.id }],
      spellSources: [{
        id: "source-monk" as PcSpellSourceId, origin: entry.origin, classId: entry.id, spells: [
          { id: spell, name: "Lullaby", spellId: 42, level: 1, availability: "learned" },
          { id: "spell-swap" as PcSpellId, name: "Replacement", spellId: 44, level: 1, availability: "learned" },
        ],
      }],
    },
  });
}

test("undo only the last Monk level, keeping an independent boon, a swapped spell, scores and the grant", async () => {
  const sheet = monkSix();
  const { user, recorder } = renderBuild(sheet);
  await user.click(track("Level 5"));
  expect(screen.queryByRole("button", { name: "Undo this level" })).toBeNull();
  await user.click(track("Level 6"));
  await user.click(button("Undo this level"));
  expect(group("Removes")).toHaveTextContent("Strike");
  expect(group("Removes")).toHaveTextContent("Lullaby");
  expect(group("Keeps")).toHaveTextContent("GM boon");
  await user.click(button("Cancel change"));
  expect(recorder.saves).toEqual([]);
  await user.click(button("Undo this level"));
  await user.click(button("Confirm change"));
  expect(recorder.saves).toHaveLength(1);
  const [save] = recorder.saves;
  expect(save.expectedRevision).toBe(sheet.revisions.build);
  expect(save.acquire).toBeUndefined();
  expect(save.entity).toMatchObject({ hp: 38, abilityScores: sheet.entity.abilityScores });
  expect(save.build.classes).toEqual([{ ...sheet.build.classes[0], level: 5 }]);
  expect(save.build.levels).toEqual(sheet.build.levels?.slice(0, 5));
  expect(save.build.features.map(row => row.name)).toContain("GM boon");
  expect(save.build.features.map(row => row.name)).not.toContain("Strike");
  expect(save.build.spellSources[0].spells.map(row => row.name)).toEqual(["Replacement"]);
  const counts = within(screen.getByRole("navigation", { name: "Build track" })).getAllByText(/^\d+ open$/);
  const total = counts.reduce((sum, el) => sum + parseInt(el.textContent), 0);
  expect(screen.getByText(`${total} open`)).toBeVisible();
  await user.click(button("Back to sheet"));
  expect(screen.getByRole("button", { name: /^Level up/ })).toBeVisible();
});

test("undo says which row of one name is the feature and which the book entry", async () => {
  const sheet = monkSix();
  const { build } = sheet;
  const { user } = renderBuild(reprojectSheet(sheet, { build: {
    ...build,
    features: build.features.map(feature => feature.name === "Strike" ? { ...feature, name: "Lullaby" } : feature),
    spellSources: build.spellSources.map(source => ({ ...source, spells: source.spells.map(spell => ({ ...spell, availability: "preparable" as const, inSpellbook: true })) })),
  } }));
  await user.click(track("Level 6"));
  await user.click(button("Undo this level"));
  const rows = within(group("Removes")).getAllByRole("listitem").map(row => row.textContent);
  // A name said once needs no word beside it.
  expect(rows).toEqual(["LullabyFeature", "LullabyIn the spellbook", "Level 6"]);
});

test("a granted spell, its free cast and the book entry of one name are told apart, and two grants by who gave them", () => {
  const spell = (id: string, patch: object) => ({ id: id as PcSpellId, name: "Haste", level: 3, availability: "alwaysPrepared" as const, ...patch });
  const source = (id: string, name: string, ...spells: ReturnType<typeof spell>[]) => ({ id: id as PcSpellSourceId, origin: { name }, spells });
  const pool = (id: string) => ({ id: id as PcManualPoolId, source: { name: "Any" }, label: "Haste", capacity: 1, recovery: [] });
  const build = { ...monkSix().build, pools: [pool("spell-use-spell-a"), pool("typed")], spellSources: [
    source("wizard", "Wizard", spell("book", { availability: "preparable", inSpellbook: true })), source("signature", "Signature Spells", spell("given", {})), source("boon", "Boon", spell("other", {})),
  ] };
  const row = (what: PcChangeRemoval["what"], id: string, label = "Haste") => ({ what, id, label });
  const [cast, uses, book, given, other] = [row("pool", "spell-use-spell-a"), row("pool", "typed"), row("spell", "book"), row("spell", "given"), row("spell", "other")];
  expect(removalNotes([cast, uses, book, given, row("feature", "x", "Fly")], build)).toEqual(["Free cast", "Uses", "In the spellbook", "Granted by Signature Spells", undefined]);
  expect(removalNotes([given, other], build)).toEqual(["Granted by Signature Spells", "Granted by Boon"]);
  // A subclass often has a feature of its own name, and a class a spell list.
  expect(removalNotes([row("feature", "c", "Champion"), row("subclass", "s", "Champion"), row("spellSource", "l", "Cleric"), row("class", "k", "Cleric")], build))
    .toEqual(["Feature", "Subclass", "Spell list", "Class"]);
});

test("a bound character cannot undo even a level without hit points", async () => {
  const sheet = monkSix();
  const { user, recorder } = renderBuild(reprojectSheet(sheet, {
    context: boundNeris.context, build: { ...sheet.build, levels: sheet.build.levels?.map(row => ({ ...row, hp: undefined })) },
  }));
  await user.click(track("Level 6"));
  expect(button("Undo this level")).toBeDisabled();
  expect(screen.getByText(/Undo this level after the encounter/)).toBeVisible();
  expect(recorder.saves).toEqual([]);
});

test("a conflict recalculates the loss and waits for confirmation on the new revision", async () => {
  const sheet = monkSix();
  const newer = reprojectSheet(sheet, { entity: { ...sheet.entity, hp: 54 }, revisions: { ...sheet.revisions, build: 7 } });
  const { user, recorder } = renderBuild(sheet, change => change.expectedRevision === 7
    ? saveLocally(newer, change) : { kind: "conflict", reason: "Changed", sheet: newer });
  await user.click(track("Level 6"));
  await user.click(button("Undo this level"));
  expect(screen.getByText(/Max HP 45 → 38/)).toBeVisible();
  await user.click(button("Confirm change"));
  expect(await screen.findByText(/Max HP 54 → 47/)).toBeVisible();
  expect(recorder.saves).toHaveLength(1);
  await user.click(button("Confirm change"));
  expect(recorder.saves[1]).toMatchObject({ expectedRevision: 7, entity: { hp: 47 } });
});

test("a newer last level cannot turn one undo into two", async () => {
  const sheet = monkSix();
  const entry = sheet.build.classes[0];
  const newer = reprojectSheet(sheet, {
    revisions: { ...sheet.revisions, build: 7 },
    build: { ...sheet.build, classes: [{ ...entry, level: 7 }], levels: [...sheet.build.levels ?? [], { level: 7, classId: entry.id, spells: [] }] },
  });
  const { user, recorder } = renderBuild(sheet, () => ({ kind: "conflict", reason: "Changed", sheet: newer }));
  await user.click(track("Level 6"));
  await user.click(button("Undo this level"));
  await user.click(button("Confirm change"));
  expect(await screen.findByText(/The last level changed/)).toBeVisible();
  expect(button("Confirm change")).toBeDisabled();
  expect(recorder.saves).toHaveLength(1);
});

// C3b-R3: the change preview has no control for a grant's package, so no default is applied there.
test.each([["held already", "Minor Illusion"], ["not held", "Dancing Lights"]])(
  "a subclass changed to a substitute grant, the cantrip %s, saves the package unanswered and asks it at the level", async (_case, held) => {
    const sheet = singer();
    const mine = { id: "own" as PcSpellSourceId, origin: { name: "Mine" }, spells: [{ id: "held" as PcSpellId, name: held, level: 0, availability: "learned" as const }] };
    const { user, recorder } = renderBuild(reprojectSheet(sheet, { build: { ...sheet.build, spellSources: [...sheet.build.spellSources, mine] } }));
    await pick(user, "Level 3", "subclass", glamer.name);
    await user.click(button("Confirm change"));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect((recorder.saves[0].acquire ?? []).flatMap(request => request.selections ?? [])).toEqual([]);
    await user.click(track("Level 3"));
    const stop = within(await screen.findByRole("form", { name: /Level 3$/ }));
    await user.click(await stop.findByRole("button", { name: "Cantrip" }));
    await user.click(await stop.findByText("A different cantrip"));
    // The pick is asked at once, and stays open when the answers are saved without it.
    expect(await stop.findByRole("button", { name: "Different cantrip" })).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    expect(await stop.findByRole("button", { name: "Different cantrip" })).toBeVisible();
    expect(track("Level 3")).toHaveAccessibleDescription(/open/);
  });
