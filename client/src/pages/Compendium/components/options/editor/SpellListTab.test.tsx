import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import type { SpellListsChange, SpellSummary } from "shared/domain/dnd5e/spell.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { useItemViewer } from "../../../hooks/useItemViewer.js";
import { SpellListTab } from "./SpellListTab.js";

const gm = testUser({ id: 1, isGm: true });
const campaign = testCampaign({ id: 11 });
const RUNEGUARD = 90;
const WARDEN = 30;

const summary = (id: number, name: string, level: number): SpellSummary => ({
  id, name, source: "XPHB", level, school: "evocation", ritual: false, concentration: false, castingTime: "1 action", castingUnit: "action",
  components: { v: true, s: true, m: false }, classes: [], damageTypes: [], saves: [], aliases: [], origin: "imported",
});
const SPELLS = [summary(4, "Light", 0), summary(5, "Shield", 1), summary(7, "Fireball", 3)];

/** The spell server: each spell's lists, which a change adds to or takes from. */
function serveLists(initial: Record<number, number[]>) {
  const lists = new Map(Object.entries(initial).map(([id, optionIds]) => [Number(id), optionIds]));
  const writes: Array<{ id: number } & SpellListsChange> = [];
  server.use(
    http.get("/api/dnd5e/spells", ({ request }) => {
      const listed = new URL(request.url).searchParams.get("listOptionId");
      return json({ spells: listed === null ? SPELLS : SPELLS.filter(spell => lists.get(spell.id)?.includes(Number(listed))) });
    }),
    http.patch("/api/dnd5e/spells/:id/lists", async ({ params, request }) => {
      const id = Number(params.id);
      const change = await request.json() as SpellListsChange;
      writes.push({ id, ...change });
      const optionIds = [...(lists.get(id) ?? []).filter(optionId => !change.remove?.includes(optionId)), ...change.add ?? []];
      lists.set(id, optionIds);
      return json({ optionIds });
    }),
  );
  return { writes };
}

const SignedIn = () => {
  const viewer = useItemViewer();
  return viewer ? <SpellListTab optionId={RUNEGUARD} name="Runeguard" viewer={viewer} /> : null;
};
const counts = () => within(screen.getByRole("list", { name: "Spells per level" }));
const listed = () => within(screen.getByRole("list", { name: "Spells on the list" })).getAllByRole("listitem").map(item => item.firstChild?.textContent);

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

describe("Spell list tab", () => {
  test("adding and removing a spell write its lists and update the counts per level", async () => {
    const user = userEvent.setup();
    const { writes } = serveLists({ 4: [RUNEGUARD], 5: [RUNEGUARD, WARDEN], 7: [WARDEN] });
    renderWithProviders(<SignedIn />, { user: gm, campaigns: [campaign] });
    expect(await screen.findByRole("list", { name: "Spells on the list" })).toBeInTheDocument();
    expect(listed()).toEqual(["Light", "Shield"]);
    expect(counts().getByText("2 spells")).toBeInTheDocument();
    expect(counts().getByText("Cantrips: 1")).toBeInTheDocument();

    await user.type(screen.getByRole("combobox", { name: "Add a spell to Runeguard list" }), "Fire");
    await user.click(await screen.findByRole("option", { name: "Fireball (XPHB)" }));
    await waitFor(() => expect(listed()).toEqual(["Light", "Shield", "Fireball"]));
    // Only this list is named, so another GM's change to the spell's other lists stays.
    expect(writes).toEqual([{ id: 7, add: [RUNEGUARD] }]);
    expect(counts().getByText("3 spells")).toBeInTheDocument();
    expect(counts().getByText("Level 3: 1")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Remove Shield from the list" }));
    await waitFor(() => expect(listed()).toEqual(["Light", "Fireball"]));
    expect(writes.at(-1)).toEqual({ id: 5, remove: [RUNEGUARD] });
    expect(counts().getByText("2 spells")).toBeInTheDocument();
    expect(counts().queryByText(/^Level 1/)).not.toBeInTheDocument();
  });

  test("the level filter shows one level's spells, and a spell already listed is not added twice", async () => {
    const user = userEvent.setup();
    const { writes } = serveLists({ 4: [RUNEGUARD], 5: [RUNEGUARD] });
    renderWithProviders(<SignedIn />, { user: gm, campaigns: [campaign] });
    await screen.findByRole("list", { name: "Spells on the list" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Show" }), "cantrips (1)");
    expect(listed()).toEqual(["Light"]);
    await user.type(screen.getByRole("combobox", { name: "Add a spell to Runeguard list" }), "Shi");
    await user.click(await screen.findByRole("option", { name: "Shield (XPHB)" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Shield is already on the list.");
    expect(writes).toEqual([]);
  });

  test("a failed change is named and can be tried again, also when another spell was changed meanwhile", async () => {
    const user = userEvent.setup();
    serveLists({ 4: [RUNEGUARD], 5: [RUNEGUARD] });
    let refuse = () => {};
    const held = new Promise<void>(resolve => { refuse = resolve; });
    server.use(http.patch("/api/dnd5e/spells/4/lists", async () => {
      await held;
      return apiError(500, "The database is away.");
    }));
    renderWithProviders(<SignedIn />, { user: gm, campaigns: [campaign] });
    await screen.findByRole("list", { name: "Spells on the list" });
    await user.click(screen.getByRole("button", { name: "Remove Light from the list" }));
    await user.click(screen.getByRole("button", { name: "Remove Shield from the list" }));
    await waitFor(() => expect(listed()).toEqual(["Light"]));
    refuse();
    expect(await screen.findByRole("alert")).toHaveTextContent("Light was not removed");
    expect(screen.getByRole("button", { name: "Remove Light from the list" })).toBeEnabled();
  });

  test("a change that fails while the list cannot be read again still names the spell", async () => {
    const user = userEvent.setup();
    serveLists({ 4: [RUNEGUARD] });
    renderWithProviders(<SignedIn />, { user: gm, campaigns: [campaign] });
    await screen.findByRole("list", { name: "Spells on the list" });
    server.use(
      http.get("/api/dnd5e/spells", () => apiError(500, "The database is away.")),
      http.patch("/api/dnd5e/spells/:id/lists", () => apiError(500, "The database is away.")),
    );
    await user.click(screen.getByRole("button", { name: "Remove Light from the list" }));
    expect(await screen.findByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Light was not removed");
  });
});
