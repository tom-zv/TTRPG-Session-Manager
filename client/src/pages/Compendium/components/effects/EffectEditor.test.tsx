import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { toEffectRow, type LibraryEffect } from "shared/DTO/effects/library.js";
import type { StatChange } from "shared/domain/dnd5e/statChange.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { RouterProbe, currentUrl } from "src/test/routerProbe.js";
import { Compendium } from "../Compendium.js";
import { spellSummary } from "../pcSheet/testSupport/catalogFixtures.js";

const base = "/api/dnd5e/effects";
const ward: LibraryEffect = { kind: "library", id: 7, revision: 1, maker: { id: 1, name: "tester" }, preset: { name: "Ward" } };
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
    sources: [{ candidateId: "import:ward", reference: "Staff" }],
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
  expect(body).toEqual({ revision: 1, sourceProjection: '["import:ward"]', patch: {
    category: null, concentration: true,
    sources: [...current.preset.sources!, { candidateId: "local:spell:11", reference: "Ward (Book)" }],
    variants: [{ key: "stable", name: "Brief", rules: { conditions: [], concentration: false } }],
  } });
});

test.each([
  ["an emptied number", { kind: "add", to: "ac", amount: 2 }, "Number"],
  ["an emptied level", { kind: "add", to: "damage", amount: { by: "classLevel", steps: [[1, 2]] } }, "Amount from class level 1"],
] as const)("a variant added beside %s says that the base is unfinished, and the change is still there", async (_, row, label) => {
  const current: LibraryEffect = { ...ward, preset: { name: "Ward", changes: [row as StatChange] } };
  const user = open(() => current);
  await user.click(await button("Edit effect"));
  await user.click(screen.getByRole("button", { name: /^Edit (AC|Damage) \+2$/ }));
  await user.clear(screen.getByRole("textbox", { name: label }));
  await user.click(screen.getByRole("button", { name: "Add variant" }));
  expect(screen.getByText("As in the base rules: Unfinished change")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Base" }));
  expect(screen.getByRole("button", { name: "Edit Unfinished change" })).toBeVisible();
});

test("a Save DC of one class is still that after a look at another number, and nothing else is sent", async () => {
  const druid = { kind: "add", to: "dc", amount: 1, only: { purpose: "druid" } } as const;
  const current: LibraryEffect = { ...ward, preset: { name: "Ward", changes: [{ kind: "add", to: "ac", amount: 2 }, druid] } };
  let body: unknown;
  server.use(http.put(`${base}/7`, async ({ request }) => {
    body = await request.json();
    return json(current);
  }));
  const user = open(() => current);
  await user.click(await button("Edit effect"));
  await user.click(screen.getByRole("button", { name: /^Edit .*DC/ }));
  await user.selectOptions(screen.getByRole("combobox", { name: "What changes" }), "Initiative");
  await user.clear(screen.getByRole("textbox", { name: "Number or dice" }));
  screen.getByRole("textbox", { name: "Number or dice" }).focus();
  await user.keyboard("2");
  // The open one moves up in the list and is remembered all the same.
  await user.click(screen.getByRole("button", { name: "Remove AC +2" }));
  await user.selectOptions(screen.getByRole("combobox", { name: "What changes" }), "Save DC");
  await user.click(await button("Save effect"));
  await button("Edit effect");
  expect(body).toMatchObject({ patch: { changes: [{ ...druid, amount: 2 }] } });
  expect(JSON.stringify(body)).not.toMatch(/memory|given/);
});

test("a change that replaced the open one after a conflict knows nothing of the discarded one", async () => {
  let current: LibraryEffect = { ...ward, preset: { name: "Ward", changes: [{ kind: "add", to: "dc", amount: 1, only: { purpose: "druid" } }] } };
  const writes: unknown[] = [];
  server.use(http.put(`${base}/7`, async ({ request }) => {
    writes.push(await request.json());
    if (writes.length > 1) return json(current);
    current = { ...current, revision: 2, preset: { name: "Ward", changes: [{ kind: "add", to: "ac", amount: 4 }] } };
    return json({ message: "Effect changed.", revision: 2 }, 409);
  }));
  const user = open(() => current);
  await user.click(await button("Edit effect"));
  await user.click(screen.getByRole("button", { name: /^Edit .*DC/ }));
  await user.selectOptions(screen.getByRole("combobox", { name: "What changes" }), "Initiative");
  await user.click(await button("Save effect"));
  await user.click(await button("Discard and reload"));
  const replaced = await button("Edit AC +4");
  if (replaced.getAttribute("aria-expanded") !== "true") await user.click(replaced);
  await user.selectOptions(screen.getByRole("combobox", { name: "What changes" }), "Save DC");
  await user.click(await button("Save effect"));
  await button("Edit effect");
  expect(writes[1]).toEqual({ revision: 2, patch: { changes: [{ kind: "add", to: "dc", amount: 4 }] } });
});

test("a distance and a number of the bearer are never offered together", async () => {
  const current: LibraryEffect = { ...ward, preset: { name: "Ward", changes: [{ kind: "add", to: "ac", amount: 2 }] } };
  const user = open(() => current);
  await user.click(await button("Edit effect"));
  await user.click(screen.getByRole("button", { name: "Edit AC +2" }));
  const how = () => screen.getByRole("combobox", { name: "How much" }), distance = { name: /Also for others/ };
  screen.getByRole("spinbutton", distance).focus();
  await user.keyboard("10");
  expect(within(how()).getAllByRole("option").map(option => option.textContent)).toEqual(["a number", "typed when it is used"]);
  await user.clear(screen.getByRole("spinbutton", distance));
  await user.selectOptions(how(), "the Charisma modifier");
  expect(screen.queryByRole("spinbutton", distance)).not.toBeInTheDocument();
});

test("a grant of training has no field for a condition or a distance, which would take it away", async () => {
  const current: LibraryEffect = { ...ward, preset: { name: "Ward", changes: [{ kind: "add", to: "initiative", amount: { of: "proficiency" }, rank: "full" }] } };
  const user = open(() => current);
  await user.click(await button("Edit effect"));
  await user.click(screen.getByRole("button", { name: /^Edit Initiative/ }));
  expect(screen.queryByRole("textbox", { name: /Only when/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("spinbutton", { name: /Also for others/ })).not.toBeInTheDocument();
  await user.selectOptions(screen.getByRole("combobox", { name: "How much" }), "the Charisma modifier");
  expect(screen.getByRole("textbox", { name: /Only when/ })).toBeVisible();
});

test("a player can only copy what another made", async () => {
  open(() => ({ ...ward, maker: { id: 9, name: "gm", isGm: true } }));
  await button("Make a copy");
  expect(screen.queryByText("Edit effect")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Options for/ })).toBeNull();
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
  expect(writes[0]).toMatchObject({ revision: 1, sourceProjection: '["local:item:4"]' });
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

test("a failed share keeps what was checked through a delayed refresh and conflict", async () => {
  let current: LibraryEffect = { ...ward, sharing: { campaign: false, characterIds: [] } };
  const writes: unknown[] = [];
  let release!: () => void;
  const refresh = new Promise<void>(resolve => { release = resolve; });
  const user = open(() => current, true, true);
  await user.click(await button("Options for Ward"));
  await user.click(await screen.findByText("Share…"));
  await user.click(screen.getByLabelText(/^Everyone in/));
  server.use(
    http.get(`${base}/7`, async () => { await refresh; return json(current); }),
    http.put(`${base}/7/share`, async ({ request }) => {
      writes.push(await request.json());
      if (writes.length === 1) return json({ message: "Interrupted" }, 503);
      current = { ...current, revision: 2 };
      return writes.length === 2 ? json({ message: "Changed", revision: 2 }, 409) : json(current);
    }),
  );
  await user.click(await button("Save"));
  try {
    await screen.findByText("Loading effect…");
  } finally {
    release();
  }
  expect(await screen.findByRole("alert")).toHaveTextContent("Interrupted");
  await user.click(await button("Save"));
  expect(writes).toEqual([1, 1].map(revision => ({ revision, campaign: true, characterIds: [] })));
  await user.click(await button("Reapply my selection"));
  expect(screen.getByLabelText(/^Everyone in/)).toBeChecked();
  await user.click(await button("Save"));
  await button("Options for Ward");
  expect(screen.queryByRole("dialog", { name: "Share Ward" })).toBeNull();
  expect(writes[2]).toEqual({ revision: 2, campaign: true, characterIds: [] });
});

test("a share under review survives a failed refresh and canceled discard but closes on revocation", async () => {
  const current: LibraryEffect = { ...ward, sharing: { campaign: false, characterIds: [] } };
  const user = open(() => current, true, true);
  await user.click(await button("Options for Ward"));
  await user.click(await screen.findByText("Share…"));
  await user.click(screen.getByLabelText(/^Everyone in/));
  server.use(
    http.put(`${base}/7/share`, () => json({ message: "Interrupted" }, 503)),
    http.get(`${base}/7`, () => json({}, 503), { once: true }),
  );
  await user.click(await button("Save"));
  await user.click(await button("Back to effects"));
  await user.click(await button("Cancel"));
  await user.click(await button("Try again"));
  expect(await screen.findByLabelText(/^Everyone in/)).toBeChecked();
  server.use(http.get(`${base}/7`, () => json({}, 404), { once: true }));
  await user.click(await button("Save"));
  await user.click(await button("Try again"));
  await button("Options for Ward");
  expect(screen.queryByRole("dialog", { name: "Share Ward" })).toBeNull();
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

test("every change to a number is listed as the table reads it, and one is made, limited and saved", async () => {
  const changes = [{ kind: "add", to: "save", amount: 1, rule: "aura" }, { kind: "add", to: "hpMax", amount: 5 }, { kind: "add", to: "speed", amount: 10 }] as const;
  let current: LibraryEffect = { ...ward, preset: { name: "Ward", changes: [...changes] } };
  const writes: { patch: { changes: unknown[] } }[] = [];
  server.use(http.put(`${base}/7`, async ({ request }) => {
    const body = await request.json() as typeof writes[number];
    writes.push(body);
    current = { ...current, revision: 2 };
    return json(current);
  }));
  const user = open(() => current);
  // A click lands on the divider of the panels here, so the field is focused by itself.
  const typeIn = (label: string, text: string) => {
    screen.getByLabelText(label).focus();
    return user.keyboard(text);
  };
  await user.click(await button("Edit effect"));
  for (const text of ["+1 to saving throws", "Hit Point maximum +5", "Speed +10 ft"]) expect(screen.getByRole("button", { name: `Edit ${text}` })).toBeVisible();

  // A limit that has no field stays, and the person is told.
  await user.click(screen.getByRole("button", { name: "Edit +1 to saving throws" }));
  expect(screen.getByText(/They stay as they are/)).toBeVisible();
  await user.clear(screen.getByLabelText("Number or dice"));
  await user.click(await button("Save effect"));
  expect(screen.getAllByRole("alert").map(alert => alert.textContent)).toContain("Finish each change to a number, or remove it.");
  expect(screen.getByLabelText("Number or dice")).toHaveAccessibleDescription(/whole number from −30 to 30/);
  await typeIn("Number or dice", "-1d4");
  await user.click(screen.getByRole("button", { name: "Close" }));

  await user.click(await button("Add a change"));
  await user.selectOptions(screen.getByLabelText("What changes"), "Damage");
  await user.clear(screen.getByLabelText("Number or dice"));
  await typeIn("Number or dice", "1d6");
  await user.selectOptions(screen.getByLabelText("Damage type"), "Cold");
  await typeIn("Only when, in your own words", "against Fiends");
  await user.selectOptions(screen.getByLabelText("Only with"), "melee weapons");
  expect(screen.getByRole("button", { name: "Edit Damage +1d6 Cold with a melee weapon, against Fiends" })).toBeVisible();
  await user.click(await button("Save effect"));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].patch.changes).toEqual([
    { ...changes[0], amount: { count: -1, sides: 4 } }, changes[1], changes[2],
    { kind: "add", to: "damage", amount: { count: 1, sides: 6 }, type: "cold", when: "against Fiends", only: { with: ["meleeWeapon"] } },
  ]);
});
