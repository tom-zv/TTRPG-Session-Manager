import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import type { Item, ItemEffect, ItemInput, ItemListResult } from "shared/domain/dnd5e/item.js";
import type { ItemUse } from "shared/domain/dnd5e/itemUse.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { ITEM_LISTS, apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { Compendium } from "../../Compendium.js";

const gm = testUser({ id: 1, username: "gm", isGm: true });

const runeBlade: Item = {
  id: 40,
  kind: "concrete",
  origin: "homebrew",
  name: "Rune Blade",
  source: "IRONVALE",
  category: "melee weapon",
  rarity: "uncommon",
  requiresAttunement: false,
  aliases: [],
  details: { damage: { dice: "1d8", type: "slashing" } },
};

/** One item, its PUT (recorded), and a spell index holding Fireball. */
function serveItem(start: Item) {
  let stored = start;
  const writes: ItemInput[] = [];
  const summary = () => {
    const summary: Partial<Item> = { ...stored };
    delete summary.details;
    delete summary.page;
    return summary;
  };
  server.use(
    http.get(ITEM_LISTS, () => json({
      items: [summary()], total: 1, offset: 0, limit: null,
      facets: { kinds: ["concrete"], categories: [], origins: ["homebrew"], rarities: [], sources: [] },
    } as unknown as ItemListResult)),
    http.get("/api/dnd5e/items/:id", ({ params }) => (Number(params.id) === stored.id ? json({ item: stored }) : apiError(404, "Item not found"))),
    http.get("/api/dnd5e/items/:id/members", () => json({ relation: null, members: [], total: 0, offset: 0, limit: 50 })),
    http.get("/api/dnd5e/items/:id/usage", () => json({ entities: [], items: [], spells: [], options: [], characters: [] })),
    http.put("/api/dnd5e/items/:id", async ({ request }) => {
      const body = (await request.json()) as ItemInput;
      writes.push(body);
      const update: Partial<ItemInput> = { ...body };
      delete update.baseItemId;
      stored = { ...stored, ...update } as Item;
      return json({ item: stored });
    }),
    http.get("/api/dnd5e/spells", () => json({
      spells: [{ id: 12, name: "Fireball", source: "XPHB", level: 3, school: "evocation" } as unknown as SpellSummary],
    })),
    http.get("/api/dnd5e/entities/summary", () => json({ entities: [] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
  );
  return writes;
}

const renderItem = (item: Item) => {
  localStorage.setItem("test-user-id", String(gm.id));
  return renderWithProviders(<Compendium />, { route: `/compendium?item=${item.id}`, user: gm, campaigns: [testCampaign()] });
};

const toolbar = () => within(screen.getByRole("toolbar", { name: "Editing" }));
const sheet = () => within(screen.getByRole("toolbar", { name: "Editing" }).closest("article")!);
const popover = (name: string) => within(screen.getByRole("dialog", { name }));

async function startEditing(name: string) {
  const reader = await within(await screen.findByLabelText("Item details")).findByRole("article", { name });
  await userEvent.click(await within(reader).findByRole("button", { name: /^Actions for/ }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
  await screen.findByRole("toolbar", { name: "Editing" });
  return sheet();
}

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
});

test("a weapon without a category shows an empty choice, so its first category can be chosen", async () => {
  const user = userEvent.setup();
  const writes = serveItem(runeBlade);
  renderItem(runeBlade);
  const fields = await startEditing("Rune Blade");

  await user.selectOptions(fields.getByRole("combobox", { name: "Add a stat" }), "weaponCategory");
  const category = fields.getByRole("combobox", { name: "Weapon category" });
  expect(category).toHaveDisplayValue("+ category");
  await user.selectOptions(category, "Simple");
  await user.click(toolbar().getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].details.weaponCategory).toBe("simple");
});

describe("Item effects in the item editor", () => {
  test("an AC bonus and a spell cast for charges are sent as the item's details.effects and read back in words", async () => {
    const user = userEvent.setup();
    const writes = serveItem(runeBlade);
    renderItem(runeBlade);
    const fields = await startEditing("Rune Blade");

    await user.click(fields.getByRole("button", { name: "+ effect" }));
    const armor = popover("Edit effect");
    expect(armor.getByRole("combobox", { name: "Effect" })).toHaveValue("change");
    await user.click(armor.getByRole("button", { name: "Done" }));
    expect(fields.getByRole("button", { name: "Edit Effect, AC +1 while equipped" })).toBeVisible();

    await user.click(fields.getByRole("button", { name: "+ effect" }));
    const spell = popover("Edit effect");
    await user.selectOptions(spell.getByRole("combobox", { name: "Effect" }), "spell");
    const search = spell.getByRole("combobox", { name: "Spell" });
    act(() => search.focus());
    await user.type(search, "Fire", { skipClick: true });
    await user.click(await screen.findByRole("option", { name: "Fireball (XPHB)" }));
    await user.clear(spell.getByRole("textbox", { name: "Charges per cast" }));
    await user.type(spell.getByRole("textbox", { name: "Charges per cast" }), "3");
    await user.selectOptions(spell.getByRole("combobox", { name: "Counts" }), "attuned");
    await user.click(spell.getByRole("button", { name: "Done" }));
    expect(fields.getByRole("button", { name: "Edit Effect, Fireball, 3 charges while attuned" })).toBeVisible();

    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].details.effects).toEqual([
      { kind: "add", to: "ac", amount: 1 },
      { kind: "spell", name: "Fireball", source: "XPHB", cost: { kind: "charges", amount: 3 }, requires: "attuned" },
    ]);
    const page = await within(await screen.findByLabelText("Item details")).findByRole("article", { name: "Rune Blade" });
    const effects = within(page).getByRole("region", { name: "Effects" });
    expect(effects).toHaveTextContent("AC +1 while equipped");
    expect(effects).toHaveTextContent("Fireball, 3 charges while attuned");
  });

  test("an effect with a missing value is refused with the field's message and never reaches the draft", async () => {
    const user = userEvent.setup();
    const writes = serveItem({ ...runeBlade, details: { ...runeBlade.details, effects: [{ kind: "add", to: "save", amount: 1 }] } });
    renderItem(runeBlade);
    const fields = await startEditing("Rune Blade");

    await user.click(fields.getByRole("button", { name: "+ effect" }));
    const editor = popover("Edit effect");
    await user.clear(editor.getByRole("textbox", { name: "Number" }));
    await user.click(editor.getByRole("button", { name: "Done" }));
    expect(editor.getByRole("alert")).toHaveTextContent("Enter a whole number from −30 to 30, but not 0.");
    expect(editor.getByRole("textbox", { name: "Number" })).toHaveAttribute("aria-invalid", "true");

    await user.selectOptions(editor.getByRole("combobox", { name: "Effect" }), "abilityScore");
    await user.click(editor.getByRole("button", { name: "Done" }));
    expect(editor.getByRole("alert")).toHaveTextContent("Ability score is required.");
    await user.click(editor.getByRole("button", { name: "Cancel" }));
    expect(toolbar().getByRole("button", { name: "Save" })).toBeDisabled();

    // Removing the stored effect sends an empty list, which clears it.
    await user.click(fields.getByRole("button", { name: "Remove effect +1 to saving throws" }));
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].details.effects).toEqual([]);
  });

  test("editing the bonus of Bracers of Defense keeps the condition it counts under", async () => {
    const user = userEvent.setup();
    const bonus = { kind: "add", to: "ac", amount: 2, needs: "noArmorOrShield" } as const;
    const bracers: Item = { ...runeBlade, details: { ...runeBlade.details, effects: [bonus] } };
    const writes = serveItem(bracers);
    renderItem(bracers);
    const fields = await startEditing("Rune Blade");

    await user.click(fields.getByRole("button", { name: /^Edit Effect, AC \+2 without armor or a Shield/ }));
    const editor = within(screen.getByRole("dialog", { name: /^Edit Effect/ }));
    await user.clear(editor.getByRole("textbox", { name: "Number" }));
    await user.type(editor.getByRole("textbox", { name: "Number" }), "3");
    await user.click(editor.getByRole("button", { name: "Done" }));
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].details.effects).toEqual([{ ...bonus, amount: 3 }]);
  });

  test("a sword gets a bonus to both rolls, cold damage against Fiends, and one save for its bearer", async () => {
    const user = userEvent.setup();
    const writes = serveItem(runeBlade);
    renderItem(runeBlade);
    const fields = await startEditing("Rune Blade");
    const add = async (what: string, fill: (editor: ReturnType<typeof popover>) => Promise<void>) => {
      await user.click(fields.getByRole("button", { name: "+ effect" }));
      const editor = popover("Edit effect");
      await user.selectOptions(editor.getByRole("combobox", { name: "What changes" }), what);
      await fill(editor);
      await user.click(editor.getByRole("button", { name: "Done" }));
    };
    await add("Attack rolls", async editor => {
      await user.click(editor.getByRole("checkbox", { name: "The same for its damage" }));
      expect(editor.getByText("Attack and damage +1 with this weapon")).toBeVisible();
    });
    await add("Damage", async editor => {
      await user.clear(editor.getByRole("textbox", { name: "Number or dice" }));
      await user.type(editor.getByRole("textbox", { name: "Number or dice" }), "1d6");
      await user.selectOptions(editor.getByRole("combobox", { name: "Damage type" }), "Cold");
      await user.type(editor.getByRole("textbox", { name: "Only when, in your own words" }), "against Fiends");
      expect(editor.getByText("Damage +1d6 Cold with this weapon, against Fiends")).toBeVisible();
    });
    await add("Saving throws", editor => user.selectOptions(editor.getByRole("combobox", { name: "Only for" }), "Constitution"));
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    const only = { with: ["this"] };
    expect(writes[0].details.effects).toEqual([
      { kind: "add", to: "attack", amount: 1, only }, { kind: "add", to: "damage", amount: 1, only },
      { kind: "add", to: "damage", amount: { count: 1, sides: 6 }, only, type: "cold", when: "against Fiends" },
      { kind: "add", to: "save", amount: 1, only: { abilities: ["con"] } },
    ]);
  });

  test.each([
    ["a Save DC of one kind", { kind: "add", to: "dc", amount: 2, when: "Turn Undead" }, "Save DC"],
    ["a bonus to spell attacks", { kind: "add", to: "attack", amount: 2, only: { with: ["spell"] } }, "Attack rolls"],
  ] as [string, ItemEffect, string][])("%s is still about the same after a look at another number", async (_, effect, name) => {
    const user = userEvent.setup();
    const sickle: Item = { ...runeBlade, details: { ...runeBlade.details, effects: [effect] } };
    const writes = serveItem(sickle);
    renderItem(sickle);
    const fields = await startEditing("Rune Blade");
    await user.click(fields.getByRole("button", { name: /^Edit Effect/ }));
    const editor = within(screen.getByRole("dialog", { name: /^Edit Effect/ }));
    const what = editor.getByRole("combobox", { name: "What changes" });
    await user.selectOptions(what, "Armor Class");
    await user.clear(editor.getByRole("textbox", { name: "Number" }));
    await user.type(editor.getByRole("textbox", { name: "Number" }), "3");
    // The form goes away and comes back with what it remembers.
    await user.selectOptions(editor.getByRole("combobox", { name: "Effect" }), "spell");
    await user.selectOptions(editor.getByRole("combobox", { name: "Effect" }), "change");
    await user.selectOptions(editor.getByRole("combobox", { name: "What changes" }), name);
    await user.click(editor.getByRole("button", { name: "Done" }));
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].details.effects).toEqual([{ ...effect, amount: 3 }]);
  });

  test("editing a spell's cost keeps the save DC and attack bonus its item prints", async () => {
    const user = userEvent.setup();
    const fireball = { kind: "spell", name: "Fireball", source: "XPHB", saveDc: 15, attackBonus: 5, cost: { kind: "charges", amount: 3 } } as const;
    const wand: Item = { ...runeBlade, details: { ...runeBlade.details, effects: [fireball] } };
    const writes = serveItem(wand);
    renderItem(wand);
    const fields = await startEditing("Rune Blade");

    await user.click(fields.getByRole("button", { name: /^Edit Effect, Fireball, attack \+5, save DC 15, 3 charges/ }));
    const editor = within(screen.getByRole("dialog", { name: /^Edit Effect, Fireball/ }));
    await user.clear(editor.getByRole("textbox", { name: "Charges per cast" }));
    await user.type(editor.getByRole("textbox", { name: "Charges per cast" }), "2");
    await user.click(editor.getByRole("button", { name: "Done" }));
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].details.effects).toEqual([{ ...fireball, cost: { kind: "charges", amount: 2 } }]);
  });
});

describe("Uses in the item editor", () => {
  test("a use is named, priced by charges and given its DC, then saved with its steps in the item's details.uses", async () => {
    const user = userEvent.setup();
    const flash: ItemUse = { key: "flash", name: "Flash", dc: 15, cost: { charges: 1 },
      steps: [{ targets: { who: "creatures", count: { base: 1 } }, test: { kind: "save", ability: "con" }, results: [{ on: "landed", kind: "effect" }] }],
      effect: { duration: { kind: "manual" }, conditions: [{ name: "blinded" }] } };
    const lamp: Item = { ...runeBlade, name: "Sun Lamp", details: { charges: 6, uses: [flash] } };
    const writes = serveItem(lamp);
    renderItem(lamp);
    const fields = await startEditing("Sun Lamp");
    const own = () => within(fields.getByRole("group", { name: "Flash" }));

    // A click would go to the handle between the panes, which takes the whole page without a layout.
    const enter = async (field: HTMLElement, text: string) => {
      await user.clear(field);
      await user.type(field, `${text}{Enter}`, { skipClick: true });
    };

    await enter(own().getByRole("textbox", { name: "Flash save DC" }), "Dex");
    await user.selectOptions(own().getByRole("combobox", { name: "Flash takes" }), "bonus action");
    await enter(own().getByRole("textbox", { name: "Flash charges" }), "2");

    await enter(fields.getByRole("textbox", { name: "Add a use" }), "Glow");
    await user.selectOptions(within(fields.getByRole("group", { name: "Glow" })).getByRole("combobox", { name: "Glow costs" }), "one");

    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].details.uses).toEqual([
      { ...flash, dc: "dex", timing: "bonus action", cost: { charges: 2 } },
      { key: expect.any(String), name: "Glow", steps: [], cost: { one: true } },
    ]);
    const page = await within(await screen.findByLabelText("Item details")).findByRole("article", { name: "Sun Lamp" });
    expect(page).toHaveTextContent(/2 charges.*DC 8 \+ Dex \+ proficiency/);
  });
});
