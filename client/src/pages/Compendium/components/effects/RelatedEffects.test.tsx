import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { catalogSpell, spellSummary } from "../pcSheet/testSupport/catalogFixtures.js";
import { SpellCard } from "../spells/SpellCard.js";

const base = "/api/dnd5e/effects";
const spell = { ...catalogSpell(spellSummary(3, "Remove Poison", 2, [], { concentration: true })),
  conditions: ["poisoned"], description: "Cures poison." };

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(390);
});

async function open() {
  const user = userEvent.setup();
  renderWithProviders(<SpellCard summary={spell} spell={spell} />, { user: testUser({ isGm: true }), campaigns: [] });
  const trigger = await screen.findByRole("button", { name: "Related effects" });
  trigger.focus();
  await user.keyboard("{Enter}");
  return { user, trigger };
}

test("renamed sources resolve by installed kind and ID, with variant review and keyboard return", async () => {
  const preset = { name: "Ward", sources: [{ candidateId: "opaque" }],
    variants: [{ name: "Strong", key: "strong", rules: { concentration: true } }] };
  server.use(http.get(base, () => json([
    { id: 7, preset, sourceLinks: [{ kind: "spell", id: 3 }] },
    { id: 8, preset: { name: spell.name }, sourceLinks: [{ kind: "item", id: 3 }] },
    { id: 9, preset: { name: spell.name }, sourceLinks: [{ kind: "spell", id: 4 }] },
    { id: 10, preset: { name: spell.name } },
  ])));
  const { user, trigger } = await open();
  const dialog = within(await screen.findByRole("dialog"));
  expect(await dialog.findByRole("link", { name: "Ward" })).toHaveAttribute("href", "/compendium?effect=7");
  expect(dialog.queryByRole("link", { name: spell.name })).toBeNull();
  await user.click(dialog.getByText("Preview rules and variants"));
  await user.selectOptions(dialog.getByLabelText("Variant"), "Strong");
  expect(dialog.getByText(/Manual duration/)).toHaveTextContent("Concentration");
  await user.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
});

test("review before creation carries concentration but never infers affliction from a cure tag", async () => {
  const writes: unknown[] = [];
  server.use(http.get(base, () => json([])), http.post(base, async ({ request }) => {
    writes.push(await request.json());
    return json({ id: 11 }, 201);
  }));
  const { user } = await open();
  await user.click(await screen.findByText("Create effect from Remove Poison"));
  expect(writes).toEqual([]);
  expect(screen.getAllByText("Cures poison.")).toHaveLength(1);
  await user.type(screen.getByLabelText("Name"), " ward");
  await user.click(screen.getByText("Save effect"));
  await screen.findByText("No linked effects.");
  expect(writes).toEqual([{ name: "Remove Poison ward", concentration: true, sources: [{ candidateId: "local:spell:3" }] }]);
});
