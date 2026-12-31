import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { toEffectRow, type EffectSourceKind, type EffectSuggestion, type LibraryEffect } from "shared/DTO/effects/library.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { Compendium } from "../Compendium.js";

const base = "/api/dnd5e/effects";
const [gm, dana, alex] = [{ id: 1, name: "gm", isGm: true as const }, { id: 2, name: "Dana" }, { id: 3, name: "Alex" }];

const official = (id: number, name: string, kind?: EffectSourceKind): LibraryEffect => ({
  kind: "library", id, revision: 1, origin: "imported", preset: { name, ...(kind && { sources: [{ candidateId: `record:${id}` }] }) },
  ...(kind && { sourceLinks: [{ kind, id }] }),
});
const homebrew = (id: number, name: string, maker: LibraryEffect["maker"], kind?: EffectSourceKind): LibraryEffect =>
  ({ ...official(id, name, kind), origin: "homebrew", maker });
/** As the server suggests an effect: through the records on the sheet that grant it, or given by a GM. */
const has = (effect: LibraryEffect, given?: true): EffectSuggestion =>
  ({ effect, matchedSources: given ? [] : effect.preset.sources ?? [], snapshot: null, ...(given && { given }) });

type Person = { id: number; name: string; runBy: { id: number; name: string }; effects: EffectSuggestion[] };
const party = (people: Person[]) => people.map(({ id, name, runBy }) =>
  ({ entityId: id, name, controllers: [{ userId: runBy.id, username: runBy.name, member: true }] }));

function open({ library, people, viewer, phone = false }: { library: LibraryEffect[]; people: Person[]; viewer: { id: number; isGm?: boolean }; phone?: boolean }) {
  installMatchMedia(phone ? 390 : 1280);
  server.use(
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: people.filter(person => person.runBy.id === viewer.id)
      .map(({ id, name }) => ({ templateId: id, name })) })),
    http.get("/api/campaigns/:id/party", () => json({ party: party(people) })),
    http.get(`${base}/rows`, () => json(library.map(toEffectRow))),
    http.get(`${base}/suggestions/:id`, ({ params }) => json(people.find(({ id }) => id === Number(params.id))!.effects)),
    http.get(`${base}/:id`, ({ params }) => json(library.find(({ id }) => id === Number(params.id))!)),
  );
  renderWithProviders(<Compendium />, {
    route: "/compendium?section=effects", user: testUser({ id: viewer.id, isGm: !!viewer.isGm }), campaigns: [testCampaign()],
  });
  return userEvent.setup();
}

/** Each section heading with the effects under it. */
async function sections() {
  await screen.findByRole("listbox", { name: "Effects" });
  return Object.fromEntries(screen.getAllByRole("group").filter(group => within(group).queryAllByRole("option").length > 0)
    .map(group => [group.getAttribute("aria-label"), within(group).getAllByRole("option").map(row => row.textContent)]));
}

beforeEach(() => installLayoutApis());

const rage = official(10, "Rage", "option");
const copy = homebrew(12, "Faerie Fire", dana, "entity");
const library = [official(11, "Faerie Fire", "entity"), rage, copy, homebrew(13, "Hangover", dana), homebrew(14, "Moonlit", gm),
  homebrew(15, "Whispering curse", gm), official(16, "Fly", "entity")];
const bram: Person = { id: 101, name: "Bram", runBy: dana, effects: [has(rage), has(copy), has(library[5], true)] };

test("a player opens on what their character has and their homebrew, and a search reaches the whole library with those first", async () => {
  const user = open({ library, people: [bram], viewer: dana, phone: true });
  expect(await sections()).toEqual({
    "Other": ["Faerie FireHomebrewYours"],
    "Features": ["Rage"],
    "Given by the GM": ["Whispering curseHomebrewby gm"],
    "Your homebrew": ["HangoverHomebrewYours"],
    "Shared by the GM": ["MoonlitHomebrewby gm"],
  });
  await user.type(screen.getByRole("searchbox"), "f");
  await waitFor(async () => expect(await sections()).toEqual({
    "Bram": ["Faerie FireHomebrewYours"],
    "Library": ["Faerie Fire", "Fly"],
  }));
  await user.clear(screen.getByRole("searchbox"));
  expect(Object.keys(await sections())).toContain("Features");
});

test("a player's page for one character leaves out what a copy stands in for and what only another character was given", async () => {
  const shared = homebrew(18, "Lantern glow", gm, "item");
  const mine: LibraryEffect = { ...homebrew(19, "Lantern glow", dana, "item"), basedOn: { id: 18, name: "Lantern glow" } };
  const seren: Person = { id: 102, name: "Seren", runBy: dana, effects: [has(mine)] };
  const user = open({ library: [...library, shared, mine], people: [bram, seren], viewer: dana, phone: true });
  expect(await sections()).toMatchObject({ "Items": ["Lantern glowHomebrewSerenYours"], "Shared by the GM": ["MoonlitHomebrewby gm"] });
  await user.click(screen.getByRole("button", { name: "Seren" }));
  expect(await sections()).toEqual({
    "Items": ["Lantern glowHomebrewYours"],
    "Your homebrew": ["Faerie FireHomebrewYours", "HangoverHomebrewYours"],
    "Shared by the GM": ["MoonlitHomebrewby gm"],
  });
});

test("a GM sees who has what across the party, and one character without the other players' homebrew", async () => {
  const seren: Person = { id: 102, name: "Seren", runBy: alex, effects: [has(rage)] };
  open({ library: [...library, homebrew(17, "Sea legs", alex)], people: [bram, seren], viewer: { id: 1, isGm: true } });
  expect(await sections()).toEqual({
    "Other": ["Faerie FireHomebrewBramby Dana"],
    "Features": ["RageBram, Seren"],
    "Given by the GM": ["Whispering curseHomebrewBramYours"],
    "Homebrew": ["HangoverHomebrewby Dana", "MoonlitHomebrewYours", "Sea legsHomebrewby Alex"],
  });
  fireEvent.click(within(screen.getByRole("group", { name: "Character" })).getByRole("button", { name: "Seren" }));
  expect(await sections()).toEqual({ "Features": ["Rage"], "Homebrew": ["Sea legsHomebrewby Alex"] });
});

test("a character whose effects fail to load leaves the others listed and can be retried", async () => {
  const seren: Person = { id: 102, name: "Seren", runBy: dana, effects: [has(library[6])] };
  const user = open({ library, people: [bram, seren], viewer: dana, phone: true });
  server.use(http.get(`${base}/suggestions/102`, () => json({}, 503), { once: true }));
  const failure = await screen.findByRole("alert");
  expect((await sections()).Features).toEqual(["RageBram"]);
  await user.click(within(failure).getByRole("button", { name: "Try again" }));
  await waitFor(async () => expect((await sections()).Other).toEqual(["Faerie FireHomebrewBramYours", "FlySeren"]));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a player without a character is told what would show and can still search", async () => {
  const user = open({ library: [rage], people: [], viewer: dana, phone: true });
  await screen.findByText(/You have no character in this campaign yet/);
  await user.type(screen.getByRole("searchbox"), "rage");
  expect(await screen.findByRole("option", { name: "Rage" })).toBeVisible();
});

test("a GM edits, shares and deletes a player's homebrew", async () => {
  let hangover: LibraryEffect = { ...library[3], sharing: { campaign: false, characterIds: [] } };
  const writes: unknown[] = [];
  const user = open({ library, people: [bram], viewer: { id: 1, isGm: true } });
  server.use(
    http.get(`${base}/13`, () => json(hangover)),
    http.put(`${base}/13/share`, async ({ request }) => {
      writes.push(await request.json());
      hangover = { ...hangover, revision: 2, sharing: { campaign: true, characterIds: [101] } };
      return json(hangover);
    }),
    http.delete(`${base}/13`, async ({ request }) => {
      writes.push(await request.json());
      return new Response(null, { status: 204 });
    }),
  );
  fireEvent.mouseDown(await screen.findByRole("option", { name: /Hangover/ }));
  await screen.findByText("Made by Dana. Not shared in this campaign.");
  await screen.findByRole("button", { name: "Edit effect" });
  await user.click(screen.getByRole("button", { name: "Options for Hangover" }));
  await user.click(await screen.findByRole("menuitem", { name: "Share…" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Share Hangover" }));
  await user.click(dialog.getByRole("checkbox", { name: /Everyone in/ }));
  await user.click(await dialog.findByRole("checkbox", { name: "Bram (Dana)" }));
  await user.click(dialog.getByRole("button", { name: "Save" }));
  await screen.findByText("Made by Dana. Everyone in this campaign can use it. Given to Bram.");
  await user.click(screen.getByRole("button", { name: "Options for Hangover" }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete…" }));
  await screen.findByText(/made by Dana. It is deleted for them/);
  await user.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(writes).toEqual([{ revision: 1, campaign: true, characterIds: [101] }, { revision: 2 }]));
});

test("a GM gives an official effect to a character without a campaign choice", async () => {
  const fly: LibraryEffect = { ...library[6], sharing: { characterIds: [] }, gm: { hidden: true, locallyEdited: false } };
  let body: unknown;
  const user = open({ library: [fly], people: [bram], viewer: { id: 1, isGm: true } });
  server.use(http.put(`${base}/16/share`, async ({ request }) => {
    body = await request.json();
    return json(fly);
  }));
  (await screen.findByRole("searchbox")).focus();
  await user.keyboard("fly");
  fireEvent.mouseDown(await screen.findByRole("option", { name: "Fly" }));
  await user.click(await screen.findByRole("button", { name: "Options for Fly" }));
  await user.click(await screen.findByRole("menuitem", { name: "Give to a character…" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Give Fly" }));
  await user.click(await dialog.findByRole("checkbox", { name: "Bram (Dana)" }));
  expect(dialog.getAllByRole("checkbox")).toHaveLength(1);
  await user.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(body).toEqual({ revision: 1, characterIds: [101] }));
});
