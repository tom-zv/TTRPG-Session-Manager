import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import { toEffectRow, type LibraryEffect } from "shared/DTO/effects/library.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia, setViewportWidth } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { RouterProbe, currentUrl, go } from "src/test/routerProbe.js";
import { Compendium } from "../Compendium.js";

const base = "/api/dnd5e/effects";
const frost: LibraryEffect = {
  kind: "library", id: 7, revision: 1, origin: "homebrew", maker: { id: 1, name: "tester" },
  preset: { name: "Frost", variants: [
    { key: "ice", name: "Ice", rules: { concentration: false } }, { key: "snow", name: "Snow", rules: { concentration: true } },
  ] },
};
const flame: LibraryEffect = { ...frost, id: 8, preset: { name: "Flame", reference: "Torch" } };

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  server.use(
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
    http.get("/api/campaigns/:id/party", () => json({ party: [] })),
    http.get(`${base}/rows`, () => json([frost, flame].map(toEffectRow))),
    http.get(`${base}/7`, () => json(frost)),
    http.get(`${base}/8`, () => json(flame)),
  );
});

function SwitchCampaign() {
  const { select, selected } = useCampaignSelection();
  return <>{[1, 2, 3].map(id => <button key={id} aria-pressed={selected?.id === id} onClick={() => select(id)}>Campaign {id}</button>)}</>;
}

/** Signs another GM in while the page stays mounted. */
function SwitchAccount() {
  const { login } = useAuth();
  const user = testUser({ id: 2, username: "other" });
  return <button onClick={() => {
    server.use(http.post("/api/auth/login", () =>
      json({ user, session: { token: "other", createdAt: user.createdAt, expiresAt: "2999-01-01T00:00:00.000Z" } })));
    void login({ username: user.username, password: "secret" });
  }}>Sign in as other</button>;
}

/** Opens Frost from Spells, so Back leads there. The maker opens it, as a GM or as a player. */
async function openFrost(campaigns = [testCampaign()], isGm = true) {
  localStorage.setItem("ttrpg.lastCampaign.1", "1");
  renderWithProviders(<KeyboardShortcutsProvider><SwitchCampaign /><SwitchAccount /><Compendium /><RouterProbe /></KeyboardShortcutsProvider>, {
    route: "/compendium?section=spells", user: testUser({ isGm }), campaigns,
  });
  await go("/compendium?effect=7");
  await screen.findByRole("button", { name: "Edit effect" });
  return userEvent.setup();
}

const tab = (name: string) => screen.getByRole("tab", { name });
const shows = (name: string) => expect(tab(name)).toHaveAttribute("aria-selected", "true");
const question = () => screen.findByRole("dialog", { name: "Discard changes?" });
const asksNothing = () => expect(screen.queryByRole("dialog")).toBeNull();
const variantName = () => screen.getByLabelText("Variant name");

// The split pane's handle takes every press in jsdom (see Compendium.test.tsx), so a click moves no focus.
const focus = (element: HTMLElement) => act(() => element.focus());

/** Renames the second variant, and leaves the focus in its field. */
async function renameSnow(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Edit effect" }));
  await user.click(screen.getByRole("button", { name: "Snow" }));
  focus(variantName());
  await user.keyboard(" storm");
  expect(variantName()).toHaveValue("Snow storm");
}

const ways = [
  ["a section tab", (user: ReturnType<typeof userEvent.setup>) => {
    focus(tab("Spells"));
    return user.click(tab("Spells"));
  }],
  ["a shortcut", async (user: ReturnType<typeof userEvent.setup>) => {
    act(() => variantName().blur());
    await user.keyboard("1");
  }],
  ["Back", () => go(-1)],
] as const;

test.each(ways)("leaving a changed effect by %s asks once: Cancel keeps the edit and its focus, Discard goes on", async (_way, leave) => {
  const user = await openFrost();
  await renameSnow(user);

  await leave(user);
  await user.click(within(await question()).getByRole("button", { name: "Cancel" }));
  asksNothing();
  shows("Effects");
  await waitFor(() => expect(currentUrl()).toBe("/compendium?effect=7"));
  expect(variantName()).toHaveValue("Snow storm");
  await waitFor(() => expect(variantName()).toHaveFocus());
  expect(screen.getByRole("button", { name: "Ice" })).toBeVisible();

  await leave(user);
  await user.click(within(await question()).getByRole("button", { name: "Discard changes" }));
  asksNothing();
  shows("Spells");
  await waitFor(() => expect(currentUrl()).toBe("/compendium?section=spells"));

  await user.click(tab("Effects"));
  await user.click(await screen.findByRole("button", { name: "Edit effect" }));
  expect(screen.getByRole("button", { name: "Snow" })).toBeVisible();
  asksNothing();
});

test.each(ways)("an effect opened for editing and not changed is left by %s without a question", async (_way, leave) => {
  const user = await openFrost();
  await user.click(screen.getByRole("button", { name: "Edit effect" }));
  await user.click(screen.getByRole("button", { name: "Snow" }));

  await leave(user);
  expect(screen.queryByRole("dialog")).toBeNull();
  shows("Spells");
});

test("a link to another effect asks before it replaces the one being edited", async () => {
  const user = await openFrost();
  await renameSnow(user);

  await go("/compendium?effect=8");
  await user.click(within(await question()).getByRole("button", { name: "Discard changes" }));
  await screen.findByText("Torch");
  expect(currentUrl()).toBe("/compendium?effect=8");
  expect(screen.queryByLabelText("Variant name")).toBeNull();
});

test("returning to the edited effect's own address takes the question back", async () => {
  const user = await openFrost();
  await renameSnow(user);

  await go(-1);
  await question();
  await go(1);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  shows("Effects");
  expect(variantName()).toHaveValue("Snow storm");
});

test("narrowing the window under Back's question keeps it above the editor's new dialog, and Cancel puts the address back", async () => {
  const user = await openFrost();
  await renameSnow(user);
  await go(-1);
  await question();

  act(() => setViewportWidth(390));
  await user.click(within(await question()).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(currentUrl()).toBe("/compendium?effect=7"));
  expect(await screen.findByRole("dialog", { name: "Effect editor" })).toBeVisible();
  expect(variantName()).toHaveValue("Snow storm");
  expect(screen.queryByRole("dialog", { name: "Discard changes?" })).toBeNull();
});

test("while a changed effect is being saved, leaving does nothing and asks nothing; saved, it is left at once", async () => {
  let finish = () => {};
  const saving = new Promise<void>(resolve => { finish = resolve; });
  server.use(http.put(`${base}/7`, async () => {
    await saving;
    return json({ ...frost, revision: 2 });
  }));
  const user = await openFrost();
  await renameSnow(user);
  await user.click(screen.getByRole("button", { name: "Save effect" }));

  await user.click(tab("Spells"));
  await go(-1);
  expect(screen.queryByRole("dialog")).toBeNull();
  shows("Effects");
  await waitFor(() => expect(currentUrl()).toBe("/compendium?effect=7"));

  finish();
  await screen.findByRole("button", { name: "Edit effect" });
  await go(-1);
  expect(screen.queryByRole("dialog")).toBeNull();
  shows("Spells");
});

// The other pages stay mounted beside the Compendium in the app; here only the address tells them apart.
const fight = "/encounter-manager/1/1";
const twoCampaigns = () => [testCampaign({ id: 1 }), testCampaign({ id: 2 })];
const inCampaign = (id: number) => screen.getByRole("button", { name: `Campaign ${id}`, hidden: true, pressed: true });
const switchTo = (user: ReturnType<typeof userEvent.setup>, id: number) => user.click(screen.getByRole("button", { name: `Campaign ${id}` }));
const answer = async (user: ReturnType<typeof userEvent.setup>, name: "Cancel" | "Discard changes") =>
  user.click(within(await question()).getByRole("button", { name }));

/** Frost's editor, asked for again, shows what is stored. */
async function expectDiscarded(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Edit effect" }));
  expect(screen.getByRole("button", { name: "Snow" })).toBeVisible();
}

describe("another page", () => {
  test.each([
    { isGm: true, width: 1280 }, { isGm: false, width: 1280 }, { isGm: false, width: 390 },
  ])("leaves a changed effect open and asks nothing (GM $isGm, $width px)", async ({ isGm, width }) => {
    installMatchMedia(width);
    const user = await openFrost(undefined, isGm);
    await renameSnow(user);

    await go(fight);
    asksNothing();
    expect(screen.queryByLabelText("Variant name")).toBeNull();
    await go("/compendium");
    expect(await screen.findByLabelText("Variant name")).toHaveValue("Snow storm");
    await go(fight);
    await go(-1);
    expect(await screen.findByLabelText("Variant name")).toHaveValue("Snow storm");
    expect(currentUrl()).toBe("/compendium?effect=7");

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await answer(user, "Discard changes");
    await expectDiscarded(user);
  });

  test("a new effect waits there too", async () => {
    const user = await openFrost();
    await user.click(screen.getByRole("button", { name: "New effect" }));
    focus(screen.getByLabelText("Name"));
    await user.keyboard("Ember");
    await go(fight);
    asksNothing();
    await go("/compendium");
    expect(await screen.findByLabelText("Name")).toHaveValue("Ember");
  });

  test.each([
    { to: "/compendium?spell=3", opened: () => shows("Spells") },
    { to: "/compendium?effect=8", opened: async () => expect(await screen.findByText("Torch")).toBeVisible() },
  ])("a link from it to $to asks: Cancel returns to the page, Discard follows it", async ({ to, opened }) => {
    server.use(http.get("/api/dnd5e/spells/3", () => json({ message: "Not found" }, 404)));
    const user = await openFrost();
    await renameSnow(user);
    await go(fight);

    await go(to);
    await answer(user, "Cancel");
    await waitFor(() => expect(currentUrl()).toBe(fight));
    asksNothing();
    await go(to);
    await answer(user, "Discard changes");
    await opened();
    expect(currentUrl()).toBe(to);
    asksNothing();
  });

  test("a link from it to another effect replaces one opened for editing and not changed", async () => {
    const user = await openFrost();
    await user.click(screen.getByRole("button", { name: "Edit effect" }));
    await go(fight);
    await go("/compendium?effect=8");
    expect(await screen.findByText("Torch")).toBeVisible();
    asksNothing();
  });

  test("leaving for it takes back a question asked about a section tab", async () => {
    const user = await openFrost();
    await renameSnow(user);
    await user.click(tab("Spells"));
    await question();
    await go(fight);
    asksNothing();
    await go("/compendium");
    asksNothing();
    expect(await screen.findByLabelText("Variant name")).toHaveValue("Snow storm");
  });
});

/** Saves the changed Frost and leaves for a fight before the answer. */
async function saveThenFight(status = 200) {
  let finish = () => {};
  const saving = new Promise<void>(resolve => { finish = resolve; });
  let stored = frost;
  server.use(
    http.get(`${base}/7`, () => json(stored)),
    http.put(`${base}/7`, async ({ request }) => {
      const { patch } = await request.json() as { patch: Partial<LibraryEffect["preset"]> };
      await saving;
      if (status !== 200) return json({ message: "The effect was refused." }, status);
      stored = { ...frost, revision: 2, preset: { ...frost.preset, ...patch } };
      return json(stored);
    }),
  );
  const user = await openFrost(twoCampaigns());
  await renameSnow(user);
  await user.click(screen.getByRole("button", { name: "Save effect" }));
  await go(fight);
  asksNothing();
  return { user, finish };
}

describe("a save still running as its page is left", () => {
  test("ends the edit once stored, and closes a question the campaign menu asked meanwhile", async () => {
    const { user, finish } = await saveThenFight();
    await switchTo(user, 2);
    await question();
    // The browser's own Back moves the page under the question.
    await go("/compendium?effect=7");
    finish();
    await waitFor(asksNothing);
    expect(inCampaign(1)).toBeVisible();
    await user.click(await screen.findByRole("button", { name: "Edit effect" }));
    expect(screen.getByRole("button", { name: "Snow storm" })).toBeVisible();
    await switchTo(user, 2);
    asksNothing();
    await waitFor(() => expect(inCampaign(2)).toBeVisible());
  });

  test("keeps the edit and the reason once refused", async () => {
    const { finish } = await saveThenFight(400);
    finish();
    await go("/compendium");
    expect(await screen.findByText("The effect was refused.")).toBeVisible();
    expect(variantName()).toHaveValue("Snow storm");
  });
});

describe("switching campaign", () => {
  test.each([true, false])("asks: Cancel keeps the edit and its focus, Discard switches (GM %s)", async isGm => {
    const user = await openFrost(twoCampaigns(), isGm);
    await renameSnow(user);

    await switchTo(user, 2);
    await answer(user, "Cancel");
    expect(inCampaign(1)).toBeVisible();
    expect(variantName()).toHaveValue("Snow storm");
    await waitFor(() => expect(variantName()).toHaveFocus());

    await switchTo(user, 2);
    await answer(user, "Discard changes");
    await waitFor(() => expect(inCampaign(2)).toBeVisible());
    await expectDiscarded(user);
    await switchTo(user, 1);
    asksNothing();
    await waitFor(() => expect(inCampaign(1)).toBeVisible());
    await expectDiscarded(user);
  });

  test("an effect not changed asks nothing", async () => {
    const user = await openFrost(twoCampaigns());
    await user.click(screen.getByRole("button", { name: "Edit effect" }));
    await switchTo(user, 2);
    asksNothing();
    await waitFor(() => expect(inCampaign(2)).toBeVisible());
  });

  test("from another page it asks there, by the menu and by an address in the other campaign", async () => {
    const user = await openFrost(twoCampaigns());
    await renameSnow(user);
    await go(fight);
    await switchTo(user, 2);
    await answer(user, "Cancel");
    expect(currentUrl()).toBe(fight);
    expect(inCampaign(1)).toBeVisible();

    await go("/encounter-manager/2/7");
    await question();
    expect(inCampaign(1)).toBeInTheDocument();
    await answer(user, "Cancel");
    await waitFor(() => expect(currentUrl()).toBe(fight));
    await go("/compendium");
    expect(await screen.findByLabelText("Variant name")).toHaveValue("Snow storm");

    // Straight from the editor, too.
    await go("/encounter-manager/2/7");
    await answer(user, "Discard changes");
    await waitFor(() => expect(inCampaign(2)).toBeVisible());
    expect(currentUrl()).toBe("/encounter-manager/2/7");
    asksNothing();
    await go("/compendium?effect=7");
    await expectDiscarded(user);
  });

  test("a second address asked about before the first is answered stays where it leads", async () => {
    const user = await openFrost([...twoCampaigns(), testCampaign({ id: 3 })]);
    await renameSnow(user);
    await go(fight);
    await go("/encounter-manager/2/7");
    await question();
    await go("/encounter-manager/3/9");
    await question();
    expect(currentUrl()).toBe("/encounter-manager/3/9");
    await answer(user, "Discard changes");
    await waitFor(() => expect(inCampaign(3)).toBeVisible());
    expect(currentUrl()).toBe("/encounter-manager/3/9");
  });
});

test("another account signed in meanwhile never gets the changed effect", async () => {
  const user = await openFrost();
  await renameSnow(user);
  await go(fight);
  await go("/compendium");
  expect(await screen.findByLabelText("Variant name")).toHaveValue("Snow storm");
  await go(fight);
  await user.click(screen.getByText("Sign in as other"));
  await go("/compendium?effect=7");
  await user.click(await screen.findByRole("button", { name: "Edit effect" }));
  expect(screen.getByRole("button", { name: "Snow" })).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
});
