import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { delay, http } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { SpellApi } from "../../../api/spellApi.js";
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

/** The spell server: each spell's lists, which the list endpoint replaces. */
function serveLists(initial: Record<number, number[]>) {
  const lists = new Map(Object.entries(initial).map(([id, optionIds]) => [Number(id), optionIds]));
  const writes: Array<{ id: number; optionIds: number[] }> = [];
  server.use(
    http.get("/api/dnd5e/spells", ({ request }) => {
      const listed = new URL(request.url).searchParams.get("listOptionId");
      return json({ spells: listed === null ? SPELLS : SPELLS.filter(spell => lists.get(spell.id)?.includes(Number(listed))) });
    }),
    http.get("/api/dnd5e/spells/:id/lists", async ({ params }) => {
      // Slow enough that a second change could read the lists before the first one writes them.
      await delay(20);
      return json({ optionIds: lists.get(Number(params.id)) ?? [] });
    }),
    http.put("/api/dnd5e/spells/:id/lists", async ({ params, request }) => {
      const { optionIds } = await request.json() as { optionIds: number[] };
      writes.push({ id: Number(params.id), optionIds });
      lists.set(Number(params.id), optionIds);
      return json({ optionIds });
    }),
  );
  return { lists, writes };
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
    // The spell keeps the list it was already on.
    expect(writes).toEqual([{ id: 7, optionIds: [WARDEN, RUNEGUARD] }]);
    expect(counts().getByText("3 spells")).toBeInTheDocument();
    expect(counts().getByText("Level 3: 1")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Remove Shield from the list" }));
    await waitFor(() => expect(listed()).toEqual(["Light", "Fireball"]));
    expect(writes.at(-1)).toEqual({ id: 5, optionIds: [WARDEN] });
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
});

describe("Spell list writes", () => {
  test("two changes to one spell's lists started together both stand", async () => {
    const { lists } = serveLists({ 7: [WARDEN] });
    await Promise.all([
      SpellApi.changeLists(7, { add: [RUNEGUARD] }, campaign.id),
      SpellApi.changeLists(7, { add: [41] }, campaign.id),
    ]);
    expect(lists.get(7)).toEqual([WARDEN, RUNEGUARD, 41]);
  });
});
