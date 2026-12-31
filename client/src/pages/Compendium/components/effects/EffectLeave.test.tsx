import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { toEffectRow, type LibraryEffect } from "shared/DTO/effects/library.js";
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
  const { select } = useCampaignSelection();
  return <>{[1, 2].map(id => <button key={id} onClick={() => select(id)}>Campaign {id}</button>)}</>;
}

/** Opens Frost from Spells, so Back leads there. */
async function openFrost(campaigns = [testCampaign()]) {
  renderWithProviders(<KeyboardShortcutsProvider><SwitchCampaign /><Compendium /><RouterProbe /></KeyboardShortcutsProvider>, {
    route: "/compendium?section=spells", user: testUser({ isGm: true }), campaigns,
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
  // The editor starts on the base rules in its new place.
  await user.click(screen.getByRole("button", { name: "Snow storm" }));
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

test("a changed effect does not follow the GM into another campaign and back", async () => {
  const user = await openFrost([testCampaign({ id: 1 }), testCampaign({ id: 2 })]);
  await user.click(screen.getByText("Campaign 1"));
  await screen.findByRole("button", { name: "Edit effect" });
  await renameSnow(user);

  await user.click(screen.getByText("Campaign 2"));
  await screen.findByRole("button", { name: "Edit effect" });
  await user.click(screen.getByText("Campaign 1"));
  await user.click(await screen.findByRole("button", { name: "Edit effect" }));
  expect(screen.getByRole("button", { name: "Snow" })).toBeVisible();

  // Nor does the question about it.
  await user.click(tab("Spells"));
  asksNothing();
  shows("Spells");
});
