import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { knight, PALADIN_ID } from "shared/domain/encounters/dnd5e/pcPaladin/fixtures.testSupport.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { PALADIN_MARK } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { testUser } from "src/test/render.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { BuildView } from "../build/BuildView.js";
import { catalogOption, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { newPc, reprojectSheet, withGrantedLevel } from "../testSupport/fixtures.js";

const parent = catalogOption({ id: 1, kind: "class", origin: "imported", name: "Paladin", source: "XPHB",
  metadata: { paladin: "paladin", subclassEntryLevel: 3 } });
const devotion = catalogOption({ id: 2, kind: "subclass", parent, name: "Oath of Devotion", level: 3,
  source: "XPHB", origin: "imported", metadata: { paladin: "devotion" } });
const broken = catalogOption({ ...devotion, id: 3, source: "DMG", name: "Oathbreaker", metadata: { paladin: "oathbreaker" } });
const older = catalogOption({ ...devotion, id: 4, source: "PHB", name: "Oath of the Ancients", metadata: { paladin: "supersededOath" } });
const button = (name: string) => screen.findByRole("button", { name });

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
});

test("Level 1 keeps the Death Knight choice open until the player confirms DM permission", async () => {
  const user = userEvent.setup();
  const sheet = reprojectSheet(newPc, { entity: { ...newPc.entity, templateId: 88051 } });
  const hero = catalogOption({ id: 31, kind: "class", origin: "imported", name: "Death Knight", source: "WoW",
    metadata: { paladin: "deathKnight", hitDie: { count: 1, faces: 10 }, subclassEntryLevel: 3 } });
  const ebon = catalogOption({ id: 32, kind: "subclass", parent: hero, origin: "imported", name: "Oath of the Ebon Blade",
    source: "WoW", level: 3, metadata: { paladin: "ebon" } });
  const catalog = createFakeCatalog({ options: [hero, ebon] });
  renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}>
    <BuildView onClose={() => {}} layout="wide" />
  </PcCatalogAdapterContext.Provider>, { sheet });
  await user.click(await button("Level 1"));
  await user.click(await button("Choose a class…"));
  await user.click(await screen.findByRole("option", { name: /^Death Knight\b/ }));
  await user.click(await button("Select Death Knight"));
  const row = await button("Class");
  const approve = await screen.findByRole("checkbox", { name: /My DM approved/ });
  expect(row).toHaveAccessibleDescription(/Pending Death Knight 1 Confirm DM permission/);
  expect(await button("Confirm Level 1")).toBeDisabled();
  await user.click(approve);
  expect(row).toHaveAccessibleDescription("Done Death Knight 1");
  expect(await button("Confirm Level 1")).toBeEnabled();
  await user.click(approve);
  expect(row).toHaveAccessibleDescription(/Pending Death Knight 1/);
  expect(await button("Confirm Level 1")).toBeDisabled();
});

async function character(mode: "devotion" | "oathbreaker" | "trial" | "earlier", alignment: string, trial: number | "unavailable" = devotion.id, advancing = false) {
  const user = userEvent.setup();
  const sheet = knight(advancing ? 19 : 3);
  const held = mode === "devotion" ? devotion : broken;
  const build = sheet.build;
  build.story.alignment = alignment;
  build.startingClassId = PALADIN_ID;
  build.features = [];
  build.pools = [];
  build.spellSources = [];
  build.levels = Array.from({ length: build.classes[0].level }, (_, index) => ({
    level: index + 1, classId: PALADIN_ID, hp: { method: "average", value: 6 }, spells: [],
  }));
  if (mode === "earlier") {
    delete build.classes[0].origin.applied;
    delete build.classes[0].subclass;
  } else if (mode === "trial") {
    delete build.classes[0].subclass;
    build.paladinAtonement = { classId: PALADIN_ID, trial, deity: "Tyr" };
  } else build.classes[0].subclass = { ...pcBuildOrigin(held), applied: [PALADIN_MARK + mode] };
  const options = [parent, devotion, broken, older];
  const catalog = createFakeCatalog({ options });
  const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}>
    <BuildView onClose={() => {}} layout="wide" />
  </PcCatalogAdapterContext.Provider>, { sheet: advancing ? withGrantedLevel(sheet, 20) : sheet, providers: { user: testUser() } });
  await user.click(within(screen.getByRole("navigation", { name: "Build track" })).getByRole("button", { name: advancing ? "Level 20" : "Level 3" }));
  if (mode !== "trial" && mode !== "earlier") await user.click(await button("Change subclass…"));
  const preview = async (name: string) => user.click(await screen.findByRole("option", { name: new RegExp(`^${name}\\b`) }));
  const pick = async (name: string) => {
    await preview(name);
    await user.click(await button(`Select ${name}`));
    await screen.findByRole("heading", { name: "Change preview" });
  };
  return { user, recorder, preview, pick };
}

test("a superseded printing can be read. Oathbreaker requires an explicit alignment change and table approval", async () => {
  const { user, recorder, preview, pick } = await character("devotion", "Lawful Good");
  await preview(older.name);
  expect(await screen.findByText(/oath was replaced/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: `Select ${older.name}` })).toBeNull();
  await pick(broken.name);
  await user.click(screen.getByLabelText("My DM approved this choice."));
  expect(await button("Confirm change")).toBeDisabled();
  await user.selectOptions(screen.getByLabelText(/current alignment Lawful Good/), "Neutral Evil");
  await user.click(await button("Confirm change"));
  expect(recorder.saves[0]).toMatchObject({ paladinOath: { kind: "fall", approved: true }, build: { story: { alignment: "Neutral Evil" } } });
});

test("a pre-Update Paladin filling the earlier subclass stop can confirm the DM's approval", async () => {
  const { user, recorder, preview } = await character("earlier", "Neutral Evil");
  await user.click(await button("Choose…"));
  await preview(broken.name);
  await user.click(await button(`Select ${broken.name}`));
  expect(await button("Save answers")).toBeDisabled();
  await user.click(await screen.findByLabelText("My DM approved this choice."));
  await user.click(await button("Save answers"));
  expect(recorder.saves[0].paladinOath).toEqual({ kind: "fall", approved: true });
});

test("atonement saves the replacement only as a future oath, with a non-evil alignment and chosen deity", async () => {
  const { user, recorder, pick } = await character("oathbreaker", "LE");
  await pick(devotion.name);
  await user.selectOptions(screen.getByLabelText("Reason for changing Oathbreaker"), "atone");
  await user.selectOptions(await screen.findByLabelText(/current alignment LE/), "Lawful Good");
  await user.type(screen.getByLabelText("Chosen deity"), "Tyr");
  await user.click(screen.getByLabelText(/shown my change/));
  await user.click(screen.getByLabelText(/DM approved atonement/));
  await user.click(await button("Confirm change"));
  expect(recorder.saves[0]).toMatchObject({ paladinOath: { kind: "atone", deity: "Tyr", replacement: devotion.id },
    build: { story: { alignment: "Lawful Good" } } });
  expect(recorder.saves[0].build.classes[0].subclass).toBeUndefined();
});

test("taking the next Paladin level during a trial keeps the original oath decision open", async () => {
  const { user, recorder } = await character("trial", "Neutral Good", devotion.id, true);
  const row = await button("Oath trial");
  expect(row).toHaveAccessibleDescription("In progress Oath of Devotion");
  expect(screen.queryByText(/Subclass · arrives at Paladin 20/)).toBeNull();
  expect(screen.queryByText(/choice left blank/)).toBeNull();
  await user.click(await button("Confirm Level 20"));
  expect(recorder.saves[0].build.classes[0].subclass).toBeUndefined();
  expect(recorder.saves[0].build.paladinAtonement?.trial).toBe(devotion.id);
});

test("the pending trial can be completed at the original subclass stop, for the agreed oath only", async () => {
  const { user, recorder } = await character("trial", "Neutral Good");
  expect(await button("Oath trial")).toHaveAccessibleDescription("In progress Oath of Devotion");
  await user.click(await button("Complete trial…"));
  expect(await button("Save answers")).toBeDisabled();
  await user.click(await screen.findByLabelText(/completed the quest/));
  await user.click(await button("Save answers"));
  expect(recorder.saves[0]).toMatchObject({ paladinOath: { kind: "trial", completed: true }, build: { classes: [{ subclass: { catalogId: devotion.id } }] } });
});

test("a player can agree a replacement for an unavailable trial oath without taking it", async () => {
  const { user, recorder, preview } = await character("trial", "Neutral Good", "unavailable");
  expect(await button("Oath trial")).toHaveAccessibleDescription("In progress Awaiting the chosen oath");
  expect(screen.queryByRole("button", { name: "Complete trial…" })).toBeNull();
  await user.click(await button("Change trial oath…"));
  await preview(devotion.name);
  await user.click(await button(`Select ${devotion.name}`));
  expect(await screen.findByText(/Ask the DM to restore/)).toBeInTheDocument();
  expect(await button("Save answers")).toBeDisabled();
  await user.click(await screen.findByLabelText(/DM approved changing the pending oath/));
  await user.click(await button("Save answers"));
  expect(recorder.saves[0].paladinOath).toEqual({ kind: "replaceTrial", replacement: devotion.id, approved: true });
  expect(recorder.saves[0].build.classes[0].subclass).toBeUndefined();
});

test("a mistaken trial can restore Oathbreaker only with confirmation, alignment and DM approval", async () => {
  const { user, recorder, preview } = await character("trial", "Neutral Good");
  await user.click(await button("Change trial oath…"));
  await preview(broken.name);
  await user.click(await button(`Select ${broken.name}`));
  await user.selectOptions(screen.getByLabelText(/current alignment Neutral Good/), "Lawful Evil");
  await user.click(screen.getByLabelText("My DM approved this choice."));
  expect(await button("Save answers")).toBeDisabled();
  await user.click(screen.getByLabelText(/started this trial in error/));
  await user.click(await button("Save answers"));
  expect(recorder.saves[0]).toMatchObject({
    paladinOath: { kind: "cancelTrial", approved: true, mistaken: true },
    build: { story: { alignment: "Lawful Evil" }, classes: [{ subclass: { catalogId: broken.id } }] },
  });
});
