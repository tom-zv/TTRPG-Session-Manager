import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { toEffectRow, type LibraryEffect } from "shared/DTO/effects/library.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { RouterProbe, currentUrl } from "src/test/routerProbe.js";
import { Compendium } from "../Compendium.js";
import { spellSummary } from "../pcSheet/testSupport/catalogFixtures.js";

const base = "/api/dnd5e/effects";
const ward: LibraryEffect = { kind: "library", id: 7, revision: 1, origin: "homebrew", maker: { id: 1, name: "tester" }, preset: { name: "Ward" } };
const button = (name: string) => screen.findByRole("button", { name });

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  server.use(
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
    http.get("/api/campaigns/:id/party", () => json({ party: [] })),
  );
});

function open(read: () => LibraryEffect | null, isGm = false, campaign = false) {
  server.use(
    http.get(`${base}/rows`, () => json([read()].flatMap(effect => effect ? [toEffectRow(effect)] : []))),
    http.get(`${base}/7`, () => json(read(), read() ? 200 : 404)),
  );
  renderWithProviders(<><Compendium /><RouterProbe /></>, {
    route: read() ? "/compendium?effect=7" : "/compendium?section=effects",
    user: testUser({ isGm }), campaigns: campaign ? [testCampaign()] : [],
  });
  return userEvent.setup();
}

test("a phone user creates a private effect with only a name and keeps it after a failed save", async () => {
  installMatchMedia(390, { pointer: "coarse" });
  let saved: LibraryEffect | null = null;
  const inputs: unknown[] = [];
  server.use(http.post(base, async ({ request }) => {
    inputs.push(await request.json());
    if (inputs.length === 1) return json({ message: "Save interrupted" }, 503);
    saved = ward;
    return json(saved, 201);
  }));
  const user = open(() => saved);
  await user.click(await button("New effect"));
  await user.type(await screen.findByLabelText("Name"), "Ward");
  await user.click(await button("Save effect"));
  await screen.findByText("Save interrupted");
  expect(screen.getByLabelText("Name")).toHaveValue("Ward");
  await user.keyboard("{Escape}");
  await user.click(within(await screen.findByRole("dialog", { name: "Discard changes?" })).getByText("Cancel"));
  await user.click(await button("Save effect"));
  await screen.findByRole("dialog", { name: "Ward" });
  expect(inputs).toEqual([{ name: "Ward" }, { name: "Ward" }]);
  // The dialog opens with the selection. The address follows in the router's transition.
  await waitFor(() => expect(currentUrl()).toBe("/compendium?effect=7"));
});

test("a second writer can explicitly reapply a stale edit without replacing protected fields or the first writer's category", async () => {
  let current: LibraryEffect = { ...ward, preset: {
    name: "Ward", sources: [], variants: [{ key: "v", name: "Bright", rules: { concentration: false } }],
  } };
  const writes: unknown[] = [];
  server.use(http.put(`${base}/7`, async ({ request }) => {
    writes.push(await request.json());
    if (writes.length === 1) {
      current = { ...current, revision: 3, preset: { ...current.preset, category: "Protection" } };
      return json({ message: "Effect changed.", revision: 2 }, 409);
    }
    current = { ...current, revision: 4, preset: { ...current.preset, name: "Ward II" } };
    return json(current);
  }));
  const user = open(() => current);
  await user.click(await button("Edit effect"));
  screen.getByLabelText("Name").focus();
  await user.keyboard("{End} II");
  await user.click(await button("Save effect"));
  expect(await screen.findByRole("alert")).toHaveTextContent(/revision 2/);
  expect(screen.getByLabelText("Name")).toHaveValue("Ward II");
  expect(await button("Save effect")).toBeDisabled();
  await user.click(await button("Reapply my changes"));
  expect(screen.getByLabelText("Category")).toHaveValue("Protection");
  await user.click(await button("Save effect"));
  await screen.findByRole("heading", { name: "Ward II" });
  expect(await screen.findByRole("option", { name: /Ward II.*Protection/ })).toBeVisible();
  expect(writes).toEqual([1, 3].map(revision => ({ revision, patch: { name: "Ward II" } })));
});

test("editing linked defaults preserves distinct sources and explicit empty and false variant overrides", async () => {
  const current: LibraryEffect = { ...ward, preset: {
    name: "Ward", category: "Old", conditions: [{ name: "prone" }],
    sources: [{ candidateId: "import:ward", disambiguator: "staff", reference: "Staff" }],
    variants: [{ key: "stable", name: "Brief", rules: {} }],
  } };
  let body: unknown;
  server.use(
    http.get("/api/dnd5e/spells", ({ request }) => json({ spells: new URL(request.url).searchParams.get("campaignId") === "1"
      ? [spellSummary(11, "Ward", 1, [], { source: "Book", concentration: true })] : [] })),
    http.put(`${base}/7`, async ({ request }) => {
      body = await request.json();
      return json(current);
    }),
  );
  const user = open(() => current, false, true);
  await user.click(await button("Edit effect"));
  await user.clear(screen.getByLabelText("Category"));
  screen.getByLabelText("Find source").focus();
  await user.keyboard("Ward");
  await user.click(await button("Link and set concentration on"));
  await user.click(screen.getByRole("button", { name: "Brief" }));
  const variant = within(screen.getByRole("group", { name: "Variant 1" }));
  await user.selectOptions(variant.getByLabelText("Concentration"), "Off");
  await user.click(variant.getByLabelText(/Override conditions/));
  await user.click(variant.getByRole("button", { name: "Prone", pressed: true }));
  await user.click(await button("Save effect"));
  await button("Edit effect");
  expect(body).toEqual({ revision: 1, sourceProjection: '[["import:ward","staff"]]', patch: {
    category: null, concentration: true,
    sources: [...current.preset.sources!, { candidateId: "local:spell:11", reference: "Ward (Book)" }],
    variants: [{ key: "stable", name: "Brief", rules: { conditions: [], concentration: false } }],
  } });
});

test("a player can only copy an official effect", async () => {
  open(() => ({ ...ward, origin: "imported", maker: undefined }));
  await button("Make a copy");
  expect(screen.queryByText("Edit effect")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Options for/ })).toBeNull();
});

test("a GM can restore an edited official effect", async () => {
  let current: LibraryEffect = { ...ward, origin: "edited", maker: undefined, gm: { hidden: false, locallyEdited: true } };
  let body: unknown;
  server.use(http.post(`${base}/7/reset`, async ({ request }) => {
    body = await request.json();
    current = { ...current, revision: 2, origin: "imported", preset: { name: "Official ward" }, gm: { hidden: false, locallyEdited: false } };
    return json(current);
  }));
  const user = open(() => current, true);
  await user.click(await button("Options for Ward"));
  await user.click(await screen.findByRole("menuitem", { name: /Reset to official/ }));
  await user.click(await button("Reset"));
  await screen.findByRole("heading", { name: "Official ward" });
  expect(body).toEqual({ revision: 1 });
  await user.click(await button("Options for Official ward"));
  expect(screen.queryByRole("menuitem", { name: /Reset to official/ })).toBeNull();
});

test("a GM losing the current campaign through availability clears the selected effect", async () => {
  let current: LibraryEffect | null = { ...ward, origin: "imported", maker: undefined, gm: { hidden: false, locallyEdited: false } };
  let body: unknown;
  server.use(http.put(`${base}/7/campaigns`, async ({ request }) => {
    body = await request.json();
    current = null;
    return json(null);
  }));
  const user = open(() => current, true, true);
  await user.click(await button("Options for Ward"));
  await user.click(await screen.findByText("Available in…"));
  await user.click(await button("Save campaigns"));
  await screen.findByText("No effects yet.");
  await waitFor(() => expect(currentUrl()).toBe("/compendium?section=effects"));
  expect(body).toEqual({ revision: 1, campaignIds: null });
});

test("a revoked source disappears from a failed edit without losing unrelated changes", async () => {
  let current: LibraryEffect = { ...ward, preset: {
    name: "Ward", sources: [{ candidateId: "local:item:4", reference: "Private item" }], description: "Secret",
  } };
  server.use(http.put(`${base}/7`, () => {
    current = { ...ward, preset: { name: "Ward", sources: [] } };
    return json({ message: "Cannot replace protected effect fields." }, 400);
  }));
  const user = open(() => current, false, true);
  await user.click(await button("Edit effect"));
  await user.clear(screen.getByLabelText("Source reference"));
  screen.getByLabelText("Category").focus();
  await user.keyboard("Defense");
  await user.click(await button("Save effect"));
  await user.click(await button("Keep other changes and reload"));
  expect(screen.queryByDisplayValue("Secret")).toBeNull();
  expect(screen.queryByLabelText("Source reference")).toBeNull();
  expect(screen.getByLabelText("Category")).toHaveValue("Defense");
});

test.each([
  { revision: 1, restored: true },
  { revision: 2, restored: true },
  { revision: 2, restored: false },
])("reconciliation keeps revealed variant references (revision $revision, hidden link restored $restored)", async ({ revision, restored }) => {
  const visible = { candidateId: "local:item:4", reference: "Staff" };
  let current: LibraryEffect = { ...ward, preset: {
    name: "Ward", sources: [visible], variants: [{ key: "v", name: "Brief", rules: {} }],
  } };
  const writes: unknown[] = [];
  server.use(http.put(`${base}/7`, async ({ request }) => {
    writes.push(await request.json());
    current = { ...ward, revision, preset: {
      name: "Ward", sources: restored ? [visible, { candidateId: "local:spell:8", reference: "Spark" }] : [visible],
      variants: [{ key: "v", name: "Brief", rules: { reference: "Spell text" } }],
    } };
    return writes.length === 1 ? json({ message: "Effect changed.", revision }, 409) : json(current);
  }));
  const user = open(() => current, false, true);
  await user.click(await button("Edit effect"));
  screen.getByLabelText("Source reference").focus();
  await user.keyboard("{End} II");
  await user.click(await button("Brief"));
  screen.getByLabelText("Variant name").focus();
  await user.keyboard("{End} II");
  screen.getByLabelText("Category").focus();
  await user.keyboard("{End}Defense");
  await user.click(await button("Save effect"));
  await screen.findByRole("alert");
  expect(screen.queryByText("Reapply my changes")).toBeNull();
  await user.click(await button("Keep other changes and reload"));
  expect(screen.getAllByLabelText("Source reference").map(input => input.getAttribute("value")))
    .toEqual(restored ? ["Staff", "Spark"] : ["Staff"]);
  await user.click(await button("Brief"));
  expect(screen.getByDisplayValue("Spell text")).toBeVisible();
  await user.click(await button("Save effect"));
  await button("Edit effect");
  expect(writes[0]).toMatchObject({ revision: 1, sourceProjection: '[["local:item:4",null]]' });
  expect(writes[1]).toEqual({ revision, patch: { category: "Defense" } });
});

test("declining discard after a conflict and failed refresh keeps the draft for retry", async () => {
  let current = ward;
  const user = open(() => current);
  await user.click(await button("Edit effect"));
  screen.getByLabelText("Name").focus();
  await user.keyboard("{End} II");
  server.use(
    http.put(`${base}/7`, () => {
      current = { ...ward, revision: 2 };
      return json({ message: "Changed", currentRevision: 2 }, 409);
    }),
    http.get(`${base}/7`, () => json({}, 503), { once: true }),
  );
  await user.click(await button("Save effect"));
  await user.click(await button("Back to effects"));
  await user.click(within(await screen.findByRole("dialog", { name: "Discard changes?" })).getByText("Cancel"));
  await user.click(await button("Try again"));
  expect(await screen.findByRole("alert")).toHaveTextContent(/revision 2/);
  expect(screen.getByLabelText("Name")).toHaveValue("Ward II");
  expect(await button("Save effect")).toBeDisabled();
  await user.click(await button("Reapply my changes"));
  expect(screen.getByLabelText("Name")).toHaveValue("Ward II");
  expect(await button("Save effect")).toBeEnabled();
});

test("a failed availability change keeps the checked campaigns through a delayed refresh and conflict", async () => {
  let current: LibraryEffect = { ...ward, origin: "imported", maker: undefined, gm: { hidden: false, locallyEdited: false } };
  const writes: unknown[] = [];
  let release!: () => void;
  const refresh = new Promise<void>(resolve => { release = resolve; });
  const user = open(() => current, true, true);
  await user.click(await button("Options for Ward"));
  await user.click(await screen.findByText("Available in…"));
  await user.click(screen.getByLabelText("Only some campaigns"));
  server.use(
    http.get(`${base}/7`, async () => { await refresh; return json(current); }),
    http.put(`${base}/7/campaigns`, async ({ request }) => {
      writes.push(await request.json());
      if (writes.length === 1) return json({ message: "Interrupted" }, 503);
      current = { ...current, revision: 2 };
      return writes.length === 2 ? json({ message: "Changed", revision: 2 }, 409) : json(current);
    }),
  );
  await user.click(await button("Save campaigns"));
  try {
    await screen.findByText("Loading effect…");
  } finally {
    release();
  }
  expect(await screen.findByRole("alert")).toHaveTextContent("Interrupted");
  await user.click(await button("Save campaigns"));
  expect(writes).toEqual([1, 1].map(revision => ({ revision, campaignIds: [1] })));
  await user.click(await button("Reapply my selection"));
  expect(screen.getByLabelText("Only some campaigns")).toBeChecked();
  await user.click(await button("Save campaigns"));
  await button("Options for Ward");
  expect(screen.queryByText("Save campaigns")).toBeNull();
  expect(writes[2]).toEqual({ revision: 2, campaignIds: [1] });
});

test("availability survives a failed refresh and canceled discard but closes on revocation", async () => {
  const current: LibraryEffect = { ...ward, origin: "imported", maker: undefined, gm: { hidden: false, locallyEdited: false } };
  const user = open(() => current, true, true);
  await user.click(await button("Options for Ward"));
  await user.click(await screen.findByText("Available in…"));
  await user.click(screen.getByLabelText("Only some campaigns"));
  server.use(
    http.put(`${base}/7/campaigns`, () => json({ message: "Interrupted" }, 503)),
    http.get(`${base}/7`, () => json({}, 503), { once: true }),
  );
  await user.click(await button("Save campaigns"));
  await user.click(await button("Back to effects"));
  await user.click(await button("Cancel"));
  await user.click(await button("Try again"));
  expect(await screen.findByLabelText("Only some campaigns")).toBeChecked();
  server.use(http.get(`${base}/7`, () => json({}, 404), { once: true }));
  await user.click(await button("Save campaigns"));
  await user.click(await button("Try again"));
  await button("Options for Ward");
  expect(screen.queryByText("Save campaigns")).toBeNull();
});

test("choosing another effect while editing asks before the draft is lost", async () => {
  const other: LibraryEffect = { ...ward, id: 8, preset: { name: "Flame", reference: "Torch" } };
  const user = open(() => ward);
  server.use(http.get(`${base}/rows`, () => json([ward, other].map(toEffectRow))), http.get(`${base}/8`, () => json(other)));
  await user.click(await button("Edit effect"));
  // In jsdom's zero-size panes a pointer press focuses the panel separator: focus the field, press rows with mousedown.
  screen.getByLabelText("Description").focus();
  await user.keyboard("Glows");
  const chooseFlame = () => fireEvent.mouseDown(screen.getByRole("option", { name: /Flame/ }));
  chooseFlame();
  await user.click(within(await screen.findByRole("dialog", { name: "Discard changes?" })).getByText("Cancel"));
  expect(screen.getByLabelText("Description")).toHaveValue("Glows");
  chooseFlame();
  await user.click(await button("Discard changes"));
  await screen.findByRole("heading", { name: "Flame" });
  expect(screen.queryByLabelText("Description")).toBeNull();
});

test("a rule left unfinished in a variant that is not on screen stops the save and is shown", async () => {
  const current: LibraryEffect = { ...ward, preset: {
    name: "Ward", endsWhen: ["sourceDead"], variants: [{ key: "v", name: "Brief", rules: {} }, { key: "w", name: "Long", rules: {} }],
  } };
  const writes: unknown[] = [];
  server.use(http.put(`${base}/7`, async ({ request }) => {
    writes.push(await request.json());
    return json(current);
  }));
  const user = open(() => current);
  await user.click(await button("Edit effect"));
  await user.click(await button("Brief"));
  await user.click(screen.getByLabelText("Override reminders"));
  await user.click(await button("Add reminder"));
  await user.click(await button("Long"));
  await user.click(await button("Save effect"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Variant Brief");
  screen.getByLabelText("Reminder").focus();
  await user.keyboard("Glows");
  await user.click(screen.getByLabelText("Override early end"));
  await user.click(await button("Dies"));
  await user.click(await button("Save effect"));
  await button("Edit effect");
  expect(writes).toEqual([{ revision: 1, sourceProjection: "[]", patch: { variants: [
    { key: "v", name: "Brief", rules: { reminders: [{ context: "active", text: "Glows" }], endsWhen: [] } },
    { key: "w", name: "Long", rules: {} },
  ] } }]);
});
