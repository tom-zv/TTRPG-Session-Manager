import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { StrictMode } from "react";
import { beforeEach, describe, expect, test } from "vitest";
import type { ItemRef, ItemSummary } from "shared/domain/dnd5e/item.js";
import type { Spell, SpellInput } from "shared/domain/dnd5e/spell.js";
import type { SpellEffect } from "shared/domain/dnd5e/spellCast.js";
import type { UseStep } from "shared/domain/dnd5e/useRules.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { ITEM_LISTS, apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser, testCampaign } from "src/test/render.js";
import { RouterProbe, currentUrl, go } from "src/test/routerProbe.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { Compendium } from "../Compendium.js";

const gm = testUser({ id: 1, username: "gm", isGm: true });

const fireball: Spell = {
  id: 7,
  name: "Fireball",
  source: "XPHB",
  page: 241,
  level: 3,
  school: "evocation",
  ritual: false,
  concentration: false,
  castingTime: "1 action",
  castingUnit: "action",
  components: { v: true, s: true, m: true },
  material: "a ball of bat guano and sulfur",
  materialConsumed: false,
  range: "150 feet",
  rangeFeet: 150,
  duration: "Instantaneous",
  description: "A bright streak flashes from you.",
  higherLevels: "The damage increases by 1d6.",
  classes: ["Sorcerer", "Wizard"],
  damageTypes: ["fire"],
  saves: ["dexterity"],
  conditions: [],
  aliases: [],
  cast: { steps: [] },
  revision: 1,
  locallyEdited: false,
};

const raiseDead: Spell = {
  ...fireball,
  id: 9,
  name: "Raise Dead",
  page: 311,
  level: 5,
  school: "necromancy",
  castingTime: "1 hour",
  castingUnit: "hour",
  material: "a diamond worth 500+ GP",
  materialCostCp: 50000,
  materialConsumed: true,
  range: "Touch",
  rangeFeet: undefined,
  description: "You return a dead creature to life.",
  higherLevels: undefined,
  classes: ["Bard", "Cleric"],
  damageTypes: [],
  saves: [],
};

// Stored before the shared rules: a level the sheet's choice does not offer.
const oldWish: Spell = { ...fireball, id: 11, name: "Old Wish", source: "homebrew", page: undefined, level: 12, higherLevels: undefined };

/** The PUT a Fireball edit sends: the full snapshot, with the derived fields recomputed. */
const fireballInput = (patch: Partial<SpellInput> = {}): SpellInput => ({
  name: "Fireball",
  source: "XPHB",
  page: 241,
  level: 3,
  school: "evocation",
  ritual: false,
  concentration: false,
  castingTime: "1 action",
  castingUnit: "action",
  range: "150 feet",
  rangeFeet: 150,
  components: { v: true, s: true, m: true },
  material: "a ball of bat guano and sulfur",
  materialConsumed: false,
  duration: "Instantaneous",
  description: "A bright streak flashes from you.",
  higherLevels: "The damage increases by 1d6.",
  classes: ["Sorcerer", "Wizard"],
  damageTypes: ["fire"],
  saves: ["dexterity"],
  conditions: [],
  aliases: [],
  cast: { steps: [] },
  ...patch,
});

type Library = {
  stored: Map<number, Spell>;
  writes: Array<{ method: string; id?: number; body: SpellInput }>;
};

// The spell API: a full snapshot per write, which the server marks as edited (spells.md). `holdWrite`,
// when set, delays each create and PUT answer until it settles.
function serveSpells(spells: Spell[], options: { rejectPut?: WriteIssue[]; casters?: Record<number, string[]>; holdWrite?: Promise<void> } = {}): Library {
  const library: Library = { stored: new Map(spells.map(spell => [spell.id, spell])), writes: [] };
  let nextId = 100;
  const fromInput = (id: number, input: SpellInput): Spell => ({ revision: 2, ...input, id, locallyEdited: true });
  server.use(
    http.get("/api/dnd5e/spells", () => json({ spells: [...library.stored.values()] })),
    http.get("/api/dnd5e/spells/:id", ({ params }) => {
      const spell = library.stored.get(Number(params.id));
      return spell ? json({ spell }) : apiError(404, "Spell not found");
    }),
    http.get("/api/dnd5e/spells/:id/usage", ({ params }) =>
      json({ entities: (options.casters?.[Number(params.id)] ?? []).map((name, index) => ({ id: index + 1, name })) })),
    http.post("/api/dnd5e/spells", async ({ request }) => {
      const body = (await request.json()) as SpellInput;
      library.writes.push({ method: "POST", body });
      const created = fromInput(nextId++, body);
      library.stored.set(created.id, created);
      await options.holdWrite;
      return json({ spell: created }, 201);
    }),
    // A "Duplicate as homebrew" draft's full input, saved as a copy of :id (SpellDuplicateRequest).
    http.post("/api/dnd5e/spells/:id/duplicate", async ({ params, request }) => {
      const id = Number(params.id);
      const body = (await request.json()) as SpellInput;
      library.writes.push({ method: "DUPLICATE", id, body });
      const created = { ...fromInput(nextId++, body), derivedFromId: id };
      library.stored.set(created.id, created);
      return json({ spell: created }, 201);
    }),
    http.put("/api/dnd5e/spells/:id", async ({ params, request }) => {
      const id = Number(params.id);
      const body = (await request.json()) as SpellInput;
      library.writes.push({ method: "PUT", id, body });
      if (options.rejectPut) return json({ message: "Invalid spell data.", details: options.rejectPut }, 400);
      const saved = fromInput(id, body);
      library.stored.set(id, saved);
      await options.holdWrite;
      return json({ spell: saved });
    }),
    // The other tabs stay mounted; they are covered in their own tests.
    http.get("/api/dnd5e/entities/summary", () => json({ entities: [] })),
    http.get(ITEM_LISTS, () =>
      json({ items: [], total: 0, offset: 0, limit: 50, facets: { kinds: [], categories: [], origins: [], rarities: [], sources: [] } })),
  );
  return library;
}

const renderAsGm = (route: string, strict = false) =>
  renderWithProviders(
    <StrictModeMount strict={strict}>
      <Compendium />
      <RouterProbe />
    </StrictModeMount>,
    { route, user: gm, campaigns: [testCampaign()] },
  );

// The shell's campaign menu, reduced to one button per campaign.
const CampaignMenu = () => {
  const { campaigns, select } = useCampaignSelection();
  return <>{campaigns?.map(campaign => <button key={campaign.id} type="button" onClick={() => select(campaign.id)}>Open {campaign.name}</button>)}</>;
};

const StrictModeMount = ({ strict, children }: { strict: boolean; children: React.ReactNode }) =>
  strict ? <StrictMode>{children}</StrictMode> : <>{children}</>;

type EventUser = ReturnType<typeof userEvent.setup>;
const spellList = () => screen.findByRole("listbox", { name: "Spells" });
const card = async (name: string) => within(await screen.findByLabelText("Spell details")).findByRole("article", { name });
const toolbar = () => within(screen.getByRole("toolbar", { name: "Editing" }));
const saveButton = () => toolbar().getByRole("button", { name: "Save" });
// The editing sheet, wherever the reader is (the pane, or the narrow dialog).
const sheet = () => within(screen.getByRole("toolbar", { name: "Editing" }).closest("article")!);
// A target's popover editor, named "Edit <its label>".
const popover = (name: string) => within(screen.getByRole("dialog", { name }));
// See Compendium.test.tsx: in the desktop split pane, press rows with the mousedown they listen for.
const pressRow = (row: HTMLElement) => act(() => void fireEvent.mouseDown(row));

async function chooseSpellAction(name: string, action: string) {
  const user = userEvent.setup();
  // The menu comes with the full spell, which can land after the card (14-E17: the pane is drawn before the list arrives).
  await user.click(await within(await card(name)).findByRole("button", { name: `Options for ${name}` }));
  await user.click(screen.getByRole("menuitem", { name: action }));
}

/** Opens a spell's sheet in edit mode from its options menu, once the full spell has loaded. */
async function startEditing(name: string) {
  await chooseSpellAction(name, "Edit");
  await screen.findByRole("toolbar", { name: "Editing" });
  return sheet();
}

// A pointer press in jsdom's zero-size panes focuses the panel separator (react-resizable-panels),
// which would blur the field; focus fields directly and type without the click.
const typeInto = async (user: EventUser, field: HTMLElement, text: string) => {
  act(() => field.focus());
  await user.type(field, text, { skipClick: true });
};
const retype = async (user: EventUser, field: HTMLElement, text: string) => {
  await user.clear(field);
  await typeInto(user, field, text);
};

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
});

// The spell sheet is the edit surface (step 05). With a mouse on a wide pane its values are inputs;
// on touch or a narrow pane each value opens its own editor. Both draw the same field specs.
describe("GM editing on the spell sheet", () => {
  test("a new spell gets a save for half from its four fields, with a problem shown at its field", async () => {
    const user = userEvent.setup();
    const library = serveSpells([{ ...fireball, damageTypes: ["fire", "cold"] }]);
    renderAsGm(`/compendium?spell=${fireball.id}`);
    const fields = await startEditing("Fireball");
    await user.click(fields.getByRole("button", { name: "+ save" }));
    const editor = popover("Edit save");
    expect(editor.getByRole("combobox", { name: "Targets" })).toHaveDisplayValue("Area");
    expect(editor.getByRole("combobox", { name: "Roll" })).toHaveDisplayValue("Dexterity save");
    expect(editor.getByRole("checkbox", { name: "Half damage on a success" })).toBeChecked();
    await user.selectOptions(editor.getByRole("combobox", { name: "damage type" }), "Fire");
    await user.click(editor.getByRole("button", { name: "Done" }));
    expect(editor.getByRole("textbox", { name: "Damage" })).toHaveAccessibleDescription("Expected dice, a number or what is added to it.");
    await typeInto(user, editor.getByRole("textbox", { name: "Damage" }), "8d6");
    await typeInto(user, editor.getByRole("textbox", { name: "Damage added per slot level" }), "1d6");
    await user.click(editor.getByRole("button", { name: "Done" }));
    expect(fields.getByRole("button", { name: /^Edit Step 1, Area · Dexterity save · 8d6 fire/ })).toBeVisible();

    await user.click(saveButton());
    await waitFor(() => expect(library.writes).toHaveLength(1));
    expect(library.writes[0].body).toEqual(fireballInput({
      damageTypes: ["fire", "cold"],
      cast: { steps: [{
        targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" },
        results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 8, sides: 6, perLevel: 1 } }, half: true }],
      }] },
    }));
  });

  test("a spell of two steps with an effect keeps the rest when one step and the effect change", async () => {
    const user = userEvent.setup();
    const bolt: UseStep = {
      targets: { who: "creatures", count: { base: 1 } }, test: { kind: "attack", reach: "ranged" },
      results: [{ on: "landed", kind: "damage", damageTypes: ["cold"], amount: { dice: { base: 1, sides: 10 } } }],
    };
    const chill: UseStep = {
      targets: { who: "creatures", count: null }, test: { kind: "save", ability: "con" }, results: [{ on: "landed", kind: "effect" }],
    };
    const spell: Spell = {
      ...fireball, damageTypes: ["cold", "fire"], saves: ["constitution"], attack: "ranged",
      cast: { steps: [bolt, chill], effect: { duration: { kind: "manual" }, conditions: [{ name: "restrained" }] } },
    };
    const library = serveSpells([spell]);
    renderAsGm(`/compendium?spell=${fireball.id}`);
    expect(await within(await card("Fireball")).findByText("Area · Constitution save · Restrained on a failed save")).toBeVisible();
    // The steps say the rest of its tags.
    expect(within(await card("Fireball")).getByText("Fire damage")).toBeVisible();
    const fields = await startEditing("Fireball");
    await user.click(fields.getByRole("button", { name: /^Edit Step 2/ }));
    const step = within(screen.getByRole("dialog"));
    await user.selectOptions(step.getByRole("combobox", { name: "Roll" }), "Wisdom save");
    await user.click(step.getByRole("button", { name: "Done" }));
    await user.click(fields.getByRole("button", { name: /^Edit Effect/ }));
    const effect = within(screen.getByRole("dialog"));
    expect(effect.queryByRole("checkbox", { name: "Needs concentration" })).toBeNull();
    await user.click(effect.getByRole("button", { name: "Prone" }));
    await user.click(effect.getByRole("button", { name: "Done" }));
    await user.click(fields.getByRole("button", { name: "Move step 2 up" }));
    await user.click(saveButton());
    await waitFor(() => expect(library.writes).toHaveLength(1));
    expect(library.writes[0].body).toMatchObject({
      // Only the tag that no step says is sent. The server adds the others.
      damageTypes: ["fire"], saves: [],
      cast: {
        steps: [{ ...chill, test: { kind: "save", ability: "wis" } }, bolt],
        effect: { duration: { kind: "manual" }, conditions: [{ name: "restrained" }, { name: "prone" }] },
      },
    });
  });

  test("a note can be added to a cast without steps, refused when too long, and removed", async () => {
    const user = userEvent.setup();
    const library = serveSpells([fireball]);
    renderAsGm(`/compendium?spell=${fireball.id}`);
    const fields = await startEditing("Fireball");
    await user.click(fields.getByRole("button", { name: "+ note for the table" }));
    const editor = within(screen.getByRole("dialog"));
    const text = () => editor.getByRole("textbox", { name: "Note" });
    fireEvent.change(text(), { target: { value: "x".repeat(301) } });
    await user.click(editor.getByRole("button", { name: "Done" }));
    expect(editor.getByText(/1 to 300 characters/)).toBeVisible();
    await retype(user, text(), " Constructs save with Disadvantage. ");
    await user.click(editor.getByRole("button", { name: "Done" }));
    await user.click(saveButton());
    await waitFor(() => expect(library.writes).toHaveLength(1));
    expect(library.writes[0].body.cast).toEqual({ steps: [], note: "Constructs save with Disadvantage." });
    expect(await within(await card("Fireball")).findByText("Constructs save with Disadvantage.")).toBeVisible();
    const again = await startEditing("Fireball");
    await user.click(again.getByRole("button", { name: "Edit Note, Constructs save with Disadvantage." }));
    await user.clear(within(screen.getByRole("dialog")).getByRole("textbox", { name: "Note" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Done" }));
    await user.click(saveButton());
    await waitFor(() => expect(library.writes).toHaveLength(2));
    expect(library.writes[1].body.cast).toEqual({ steps: [] });
  });

  test("slot levels of an effect can be edited, added and removed", async () => {
    const user = userEvent.setup();
    const lasts = (count: number) => ({ kind: "minutes", count, anchor: "source", boundary: "start" }) as const;
    const effect: SpellEffect = {
      duration: lasts(60), variants: [{ key: "mark", name: "Mark", rules: {} }], bySlot: [{ from: 5, duration: lasts(480) }, { from: 7, duration: lasts(1440) }],
    };
    const library = serveSpells([{ ...fireball, cast: { steps: [], effect } }]);
    renderAsGm(`/compendium?spell=${fireball.id}`);
    const fields = await startEditing("Fireball");
    await user.click(fields.getByRole("button", { name: /^Edit Effect/ }));
    const editor = within(screen.getByRole("dialog"));
    const slots = () => editor.getAllByRole("spinbutton", { name: "From slot level" });
    await user.clear(slots()[1]);
    await user.type(slots()[1], "5");
    // The problem is with the base, wherever Done was pressed.
    await user.click(editor.getByRole("button", { name: "Mark" }));
    await user.click(editor.getByRole("button", { name: "Done" }));
    expect(editor.getAllByText("Expected rising slot levels up to 9.")[0]).toBeVisible();
    await user.clear(slots()[1]);
    await user.type(slots()[1], "8");
    const add = editor.getByRole("button", { name: "Add slot level" });
    await user.click(add);
    expect(slots().map(input => (input as HTMLInputElement).value)).toEqual(["5", "8", "9"]);
    expect(add).toBeDisabled();
    await user.click(editor.getAllByRole("checkbox", { name: "Needs no concentration" })[2]);
    await user.click(editor.getAllByRole("button", { name: "Remove slot level" })[0]);
    await user.click(editor.getByRole("button", { name: "Done" }));
    expect(fields.getByRole("button", { name: "Edit Effect, 1 hour · Mark · 1 day from slot level 8 · no concentration from slot level 9" })).toBeVisible();
    await user.click(saveButton());
    await waitFor(() => expect(library.writes).toHaveLength(1));
    expect(library.writes[0].body.cast.effect).toEqual({ ...effect, bySlot: [{ from: 8, duration: lasts(1440) }, { from: 9, concentration: false }] });
  });

  test("Move, Remove and removing the effect keep what an open editor holds", async () => {
    const user = userEvent.setup();
    const strike = (type: string): UseStep => ({
      targets: { who: "creatures", count: { base: 1 } }, test: null, results: [{ on: "always", kind: "damage", damageTypes: [type], amount: { flat: { base: 5 } } }],
    });
    const library = serveSpells([{ ...fireball, cast: { steps: [strike("fire"), strike("cold"), strike("acid")], effect: { duration: { kind: "manual" } } } }]);
    renderAsGm(`/compendium?spell=${fireball.id}`);
    const fields = await startEditing("Fireball");
    // By keyboard, so no press outside commits the editor first.
    const editThen = async (step: number, amount: string, button: string) => {
      await user.click(fields.getByRole("button", { name: new RegExp(`^Edit Step ${step},`) }));
      await retype(user, within(screen.getByRole("dialog")).getByRole("textbox", { name: "Damage" }), amount);
      act(() => fields.getByRole("button", { name: button }).focus());
      await user.keyboard("{Enter}");
      expect(screen.queryByRole("dialog")).toBeNull();
    };
    await editThen(1, "6", "Move step 2 up");
    await editThen(1, "7", "Remove step 3");
    await editThen(2, "8", "Remove the effect");
    await user.click(saveButton());
    await waitFor(() => expect(library.writes).toHaveLength(1));
    const hits = (type: string, base: number) => ({ ...strike(type), results: [{ ...strike(type).results[0], amount: { flat: { base } } }] });
    expect(library.writes[0].body.cast).toEqual({ steps: [hits("cold", 7), hits("fire", 8)] });
  });

  test.each(["fine", "coarse"] as const)(
    "editing an imported spell's range and duration saves the full snapshot with feet and concentration derived (%s pointer)",
    async pointer => {
      installMatchMedia(1280, { pointer });
      const user = userEvent.setup();
      const library = serveSpells([fireball, raiseDead]);
      renderAsGm(`/compendium?spell=${fireball.id}`);
      const fields = await startEditing("Fireball");
      expect(currentUrl()).toBe(`/compendium?spell=${fireball.id}&edit=1`);

      // Live, the values are the inputs; on touch, each value is a target that opens its editor.
      expect(fields.queryByRole("button", { name: "Edit Range, 150 feet" }) === null).toBe(pointer === "fine");
      const setText = async (label: string, shown: string, text: string) => {
        if (pointer === "fine") {
          await retype(user, fields.getByRole("combobox", { name: label }), text);
          await user.keyboard("{Enter}");
          return;
        }
        const target = `Edit ${label}, ${shown}`;
        await user.click(fields.getByRole("button", { name: target }));
        await retype(user, popover(target).getByLabelText(label), text);
        await user.click(popover(target).getByRole("button", { name: "Done" }));
      };
      await setText("Range", "150 feet", "120 feet");
      await setText("Duration", "Instantaneous", "Concentration, up to 1 minute");
      expect(toolbar().getByText("Editing · 2 changes")).toBeVisible();
      await user.click(saveButton());

      await waitFor(() => expect(library.writes).toHaveLength(1));
      expect(library.writes[0]).toEqual({
        method: "PUT",
        id: fireball.id,
        body: fireballInput({ range: "120 feet", rangeFeet: 120, duration: "Concentration, up to 1 minute", concentration: true }),
      });
      await waitFor(() => expect(currentUrl()).toBe(`/compendium?spell=${fireball.id}`));
      const page = await card("Fireball");
      expect(within(page).getByText("XPHB, page 241 · edited")).toBeVisible();
      expect(within(page).getByText("Concentration, up to 1 minute")).toBeVisible();
    },
  );

  test.each(["fine", "coarse"] as const)("turning M off leaves the material, its cost and consumed out of the request (%s pointer)", async pointer => {
    installMatchMedia(1280, { pointer });
    const user = userEvent.setup();
    const library = serveSpells([fireball, raiseDead]);
    renderAsGm(`/compendium?spell=${raiseDead.id}`);
    const fields = await startEditing("Raise Dead");

    const target = "Edit Components, V, S, M (a diamond worth 500+ GP)";
    // Live, M is a toggle drawn as its letter; on touch, the components editor holds it.
    const turnOffM = pointer === "fine"
      ? () => user.click(fields.getByRole("button", { name: "Material component", pressed: true }))
      : async () => {
        await user.click(fields.getByRole("button", { name: target }));
        await user.selectOptions(popover(target).getByRole("combobox", { name: "Material component" }), "no");
        await user.click(popover(target).getByRole("button", { name: "Done" }));
      };
    await turnOffM();
    // The material's fields go with it.
    expect(fields.queryByRole("textbox", { name: "Material cost (gp)" })).not.toBeInTheDocument();
    expect(fields.queryByRole("button", { name: "Edit Components, V, S" }) !== null).toBe(pointer === "coarse");
    expect(fields.queryByRole("button", { name: "Material component", pressed: false }) !== null).toBe(pointer === "fine");
    await user.click(saveButton());

    await waitFor(() => expect(library.writes).toHaveLength(1));
    const { body } = library.writes[0];
    expect(body.components).toEqual({ v: true, s: true, m: false });
    expect(body.materialConsumed).toBe(false);
    expect(body).not.toHaveProperty("material");
    expect(body).not.toHaveProperty("materialCostCp");
  });

  test.each(["fine", "coarse"] as const)("a stored invalid level is an issue at Save whose jump reaches the level; nothing is sent (%s pointer)", async pointer => {
    installMatchMedia(1280, { pointer });
    const user = userEvent.setup();
    const library = serveSpells([fireball, oldWish]);
    renderAsGm(`/compendium?spell=${oldWish.id}`);
    const fields = await startEditing("Old Wish");

    if (pointer === "fine") {
      await retype(user, fields.getByRole("textbox", { name: "Name" }), "Older Wish");
      await user.keyboard("{Enter}");
    } else {
      await user.click(fields.getByRole("button", { name: "Edit Name, Old Wish" }));
      await retype(user, screen.getByRole("textbox", { name: "Name" }), "Older Wish");
      await user.keyboard("{Enter}");
    }
    await user.click(saveButton());

    expect(await screen.findByText("Not saved. Fix 1 issue first.")).toBeVisible();
    const issues = within(screen.getByRole("list", { name: "Issues" }));
    expect(issues.getByRole("button", { name: "Level: Level must be a whole number from 0 (cantrip) to 9." })).toBeVisible();
    // Live, the level choice itself; on touch, the level and school editor opens on it.
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Level" })).toHaveFocus());
    expect(fields.queryByRole("button", { name: "Edit Level and school, Level 12 Evocation" })?.getAttribute("aria-expanded") ?? null)
      .toBe(pointer === "coarse" ? "true" : null);
    expect(library.writes).toEqual([]);
  });

  test.each(["fine", "coarse"] as const)("a server 400 on rangeFeet places its issue on the range (%s pointer)", async pointer => {
    installMatchMedia(1280, { pointer });
    const user = userEvent.setup();
    const library = serveSpells([fireball], { rejectPut: [{ path: "rangeFeet", message: "Range in feet must be a whole number." }] });
    renderAsGm(`/compendium?spell=${fireball.id}`);
    const fields = await startEditing("Fireball");
    if (pointer === "fine") {
      await user.selectOptions(fields.getByRole("combobox", { name: "School" }), "conjuration");
    } else {
      const target = "Edit Level and school, Level 3 Evocation";
      await user.click(fields.getByRole("button", { name: target }));
      await user.selectOptions(popover(target).getByRole("combobox", { name: "School" }), "conjuration");
      await user.click(popover(target).getByRole("button", { name: "Done" }));
    }
    await user.click(saveButton());

    await waitFor(() => expect(library.writes).toHaveLength(1));
    expect(await within(screen.getByRole("list", { name: "Issues" })).findByRole("button", { name: "Range: Range in feet must be a whole number." })).toBeVisible();
    // Live, the range field; on touch, the range editor opens on it.
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Range" })).toHaveFocus());
    expect(fields.queryByRole("button", { name: "Edit Range, 150 feet" })?.getAttribute("aria-expanded") ?? null)
      .toBe(pointer === "coarse" ? "true" : null);
    expect(screen.getByText("Invalid spell data.")).toBeVisible();
  });

  test.each([
    { width: 1280, presentation: "touch popover" },
    { width: 700, presentation: "narrow inline editor" },
  ])("R1: a grouped editor focuses the exact server issue field in a $presentation", async ({ width }) => {
    installMatchMedia(width, { pointer: "coarse" });
    const user = userEvent.setup();
    const library = serveSpells([fireball], {
      rejectPut: [{ path: "materialCostCp", message: "Review fixture error." }],
    });
    renderAsGm(`/compendium?spell=${fireball.id}&edit=1`, true);
    await screen.findByRole("toolbar", { name: "Editing" });
    const fields = sheet();
    const headerName = "Edit Level and school, Level 3 Evocation";
    const header = fields.getByRole("button", { name: headerName });
    await user.click(header);
    const headerEditor = within(screen.getByRole(width <= 800 ? "group" : "dialog", { name: headerName }));
    await user.selectOptions(headerEditor.getByRole("combobox", { name: "School" }), "conjuration");
    await user.click(headerEditor.getByRole("button", { name: "Done" }));
    await user.click(saveButton());

    await waitFor(() => expect(library.writes).toHaveLength(1));
    const issue = await within(screen.getByRole("list", { name: "Issues" }))
      .findByRole("button", { name: "Material cost: Review fixture error." });
    const materialCost = screen.getByRole("textbox", { name: "Material cost (gp)" });
    await waitFor(() => expect(materialCost).toHaveFocus());
    expect(fields.getByRole("button", { name: /Edit Components,/ })).toHaveAttribute("aria-expanded", "true");

    await user.click(screen.getByRole("combobox", { name: "Verbal component" }));
    expect(screen.getByRole("combobox", { name: "Verbal component" })).toHaveFocus();
    await user.click(issue);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Material cost (gp)" })).toHaveFocus());

    const componentsName = /Edit Components,/;
    let editor = within(screen.getByRole(width <= 800 ? "group" : "dialog", { name: componentsName }));
    await user.click(editor.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(fields.getByRole("button", { name: componentsName })).toHaveFocus());
    await user.click(issue);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Material cost (gp)" })).toHaveFocus());

    editor = within(screen.getByRole(width <= 800 ? "group" : "dialog", { name: componentsName }));
    await user.click(editor.getByRole("button", { name: "Cancel" }));
    const otherGroup = fields.getByRole("button", { name: /^Edit Level and school,/ });
    await user.click(otherGroup);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Level" })).toHaveFocus());
    await user.click(issue);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Material cost (gp)" })).toHaveFocus());
  });

  test("Duplicate as homebrew opens ?spell=new&from=<id> as homebrew without a page and creates on Save", async () => {
    const user = userEvent.setup();
    const library = serveSpells([fireball, raiseDead]);
    renderAsGm(`/compendium?spell=${fireball.id}`);
    const list = await spellList();

    await chooseSpellAction("Fireball", "Duplicate as homebrew");
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?spell=new&from=${fireball.id}`));
    const fields = await screen.findByRole("toolbar", { name: "Editing" }).then(() => sheet());
    expect(toolbar().getByText("New spell")).toBeVisible();
    expect(fields.getByRole("combobox", { name: "Source" })).toHaveValue("homebrew");
    expect(fields.getByRole("textbox", { name: "Page" })).toHaveValue("");
    await retype(user, fields.getByRole("textbox", { name: "Name" }), "Ember Ball");
    await user.keyboard("{Enter}");
    await user.click(saveButton());

    await waitFor(() => expect(currentUrl()).toBe("/compendium?spell=100"));
    expect(library.writes).toHaveLength(1);
    // A duplicate defaults to the current campaign only, hidden, and is saved through the original's
    // duplicate endpoint, which records where the copy came from.
    expect(library.writes[0]).toEqual({
      method: "DUPLICATE",
      id: fireball.id,
      body: { ...fireballInput({ name: "Ember Ball", source: "homebrew", page: undefined }), placement: { campaignIds: [1], hidden: true } },
    });
    expect(library.writes[0].body).not.toHaveProperty("page");
    expect(await card("Ember Ball")).toBeVisible();
    await waitFor(() => expect(within(list).getByRole("option", { name: /^Ember Ball/ })).toBeVisible());
  });

  test("a right click on another spell's row selects it and opens its own menu once it has loaded", async () => {
    const user = userEvent.setup();
    serveSpells([fireball, raiseDead]);
    renderAsGm(`/compendium?spell=${fireball.id}`);
    await card("Fireball");

    const row = within(await spellList()).getByRole("option", { name: /^Raise Dead/ });
    pressRow(row);
    fireEvent.contextMenu(row, { button: 2, clientX: 20, clientY: 20 });

    const menu = within(await screen.findByRole("menu", { name: "Options for Raise Dead" }));
    expect(currentUrl()).toBe(`/compendium?spell=${raiseDead.id}`);
    await user.click(menu.getByRole("menuitem", { name: "Edit" }));
    expect(await screen.findByRole("toolbar", { name: "Editing" })).toBeVisible();
    expect(sheet().getByRole("textbox", { name: "Name" })).toHaveValue("Raise Dead");
  });

  test("New spell needs a description; the created spell is then selected", async () => {
    const user = userEvent.setup();
    const library = serveSpells([fireball]);
    renderAsGm("/compendium?section=spells");
    await spellList();

    await user.click(screen.getByRole("button", { name: "New spell" }));
    expect(currentUrl()).toBe("/compendium?spell=new");
    const fields = await screen.findByRole("toolbar", { name: "Editing" }).then(() => sheet());
    await typeInto(user, fields.getByRole("textbox", { name: "Name" }), "Glimmer");
    await user.keyboard("{Enter}");
    await user.click(saveButton());
    expect(await within(screen.getByRole("list", { name: "Issues" })).findByRole("button", { name: "Description: Description is required." })).toBeVisible();
    await waitFor(() => expect(fields.getByRole("textbox", { name: "Description" })).toHaveFocus());
    await user.type(fields.getByRole("textbox", { name: "Description" }), "A mote of light.", { skipClick: true });
    await user.click(saveButton());

    await waitFor(() => expect(currentUrl()).toBe("/compendium?spell=100"));
    expect(library.writes).toHaveLength(1);
    expect(library.writes[0].body).toMatchObject({ name: "Glimmer", source: "homebrew", description: "A mote of light.", level: 1 });
    expect(await card("Glimmer")).toBeVisible();
  });

  test("unapplied text survives selecting another spell and Resume", async () => {
    const user = userEvent.setup();
    const library = serveSpells([fireball, raiseDead]);
    renderAsGm(`/compendium?spell=${fireball.id}`);
    const list = await spellList();
    const fields = await startEditing("Fireball");

    const page = fields.getByRole("textbox", { name: "Page" });
    await retype(user, page, "abc");
    await user.keyboard("{Enter}");
    expect(page).toHaveAttribute("aria-invalid", "true");

    pressRow(within(list).getByRole("option", { name: /^Raise Dead/ }));
    expect(await card("Raise Dead")).toBeVisible();
    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    expect(bar).toHaveTextContent("Unsaved changes to Fireball");
    await user.click(within(bar).getByRole("button", { name: "Resume" }));

    await waitFor(() => expect(currentUrl()).toBe(`/compendium?spell=${fireball.id}&edit=1`));
    const resumed = (await screen.findByRole("toolbar", { name: "Editing" })) && sheet().getByRole("textbox", { name: "Page" });
    expect(resumed).toHaveValue("abc");
    expect(resumed).toHaveAccessibleDescription("Page must be a whole number of at least 1.");
    expect(saveButton()).toBeDisabled();
    expect(library.writes).toEqual([]);
  });

  test("valid text left typed in a field that no longer has focus is part of the save", async () => {
    const user = userEvent.setup();
    const library = serveSpells([fireball, raiseDead]);
    renderAsGm(`/compendium?spell=${fireball.id}`);
    const fields = await startEditing("Fireball");

    // Typed without Enter, then Back: the field never blurs, so the text is not in the draft.
    await retype(user, fields.getByRole("textbox", { name: "Page" }), "242");
    await go(-1);
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?spell=${fireball.id}`));
    await user.click(within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole("button", { name: "Resume" }));
    await screen.findByRole("toolbar", { name: "Editing" });
    const page = sheet().getByRole("textbox", { name: "Page" });
    expect(page).toHaveValue("242");
    expect(page).not.toHaveFocus();
    expect(toolbar().queryByText(/change/)).not.toBeInTheDocument();

    await user.click(saveButton());
    await waitFor(() => expect(library.writes).toHaveLength(1));
    expect(library.writes[0]).toEqual({ method: "PUT", id: fireball.id, body: fireballInput({ page: 242 }) });
  });

  test("discarding a change to Fireball's school returns to its page without saving or parking a draft", async () => {
    const user = userEvent.setup();
    const library = serveSpells([fireball, raiseDead]);
    renderAsGm(`/compendium?spell=${fireball.id}`);
    const fields = await startEditing("Fireball");
    await user.selectOptions(fields.getByRole("combobox", { name: "School" }), "conjuration");

    expect(toolbar().getByText("Editing · 1 change")).toBeVisible();
    await user.click(toolbar().getByRole("button", { name: "Cancel" }));
    const prompt = within(screen.getByRole("group", { name: "Discard unsaved changes?" }));
    expect(prompt.getByText(/Fireball/)).toBeVisible();
    expect(prompt.getByRole("button", { name: "Keep editing" })).toHaveFocus();
    await user.click(prompt.getByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?spell=${fireball.id}`));
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument();
    expect(library.writes).toEqual([]);
  });

  test("renaming a spell that creatures name says that saving changes them too", async () => {
    const user = userEvent.setup();
    serveSpells([fireball], { casters: { [fireball.id]: ["Archmage", "Mage"] } });
    renderAsGm(`/compendium?spell=${fireball.id}`);
    const fields = await startEditing("Fireball");

    expect(fields.queryByText(/creatures name this spell/)).not.toBeInTheDocument();
    await retype(user, fields.getByRole("textbox", { name: "Name" }), "Flame Ball");
    await user.keyboard("{Enter}");
    expect(fields.getByText(/creatures name this spell/)).toHaveTextContent("2 creatures name this spell as “Fireball”.");
  });
});

describe("A spell save that lands late", () => {
  test("a save that lands after the GM selected another spell keeps that selection", async () => {
    const user = userEvent.setup();
    let release = () => {};
    const library = serveSpells([fireball, raiseDead], { holdWrite: new Promise<void>(resolve => { release = resolve; }) });
    const { queryClient } = renderAsGm(`/compendium?spell=${fireball.id}`);
    const list = await spellList();

    try {
      const fields = await startEditing("Fireball");
      await retype(user, fields.getByRole("textbox", { name: "Name" }), "Flame Ball");
      await user.keyboard("{Enter}");
      await user.click(saveButton());
      await waitFor(() => expect(library.writes).toHaveLength(1));

      pressRow(within(list).getByRole("option", { name: /^Raise Dead/ }));
      expect(await card("Raise Dead")).toBeVisible();
      expect(screen.getByRole("region", { name: "Unsaved changes" })).toHaveTextContent("Unsaved changes to Flame Ball");

      await act(async () => release());
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      await waitFor(() => expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument());
      expect(currentUrl()).toBe(`/compendium?spell=${raiseDead.id}`);
      expect(await card("Raise Dead")).toBeVisible();
      expect(await within(list).findByRole("option", { name: /^Flame Ball/ })).toBeVisible();
    } finally {
      release();
    }
  });

  test("a create that lands after the GM opened another campaign leaves edit mode without selecting the new spell", async () => {
    const user = userEvent.setup();
    let release = () => {};
    const library = serveSpells([fireball], { holdWrite: new Promise<void>(resolve => { release = resolve; }) });
    const ashes = testCampaign({ id: 21, name: "Ashes" });
    const brine = testCampaign({ id: 22, name: "Brine" });
    localStorage.setItem(`ttrpg.lastCampaign.${gm.id}`, String(ashes.id));
    renderWithProviders(<><Compendium /><RouterProbe /><CampaignMenu /></>, { route: "/compendium?section=spells", user: gm, campaigns: [ashes, brine] });
    await spellList();

    try {
      await user.click(screen.getByRole("button", { name: "New spell" }));
      const fields = await screen.findByRole("toolbar", { name: "Editing" }).then(() => sheet());
      await typeInto(user, fields.getByRole("textbox", { name: "Name" }), "Glimmer");
      await user.keyboard("{Enter}");
      await typeInto(user, fields.getByRole("textbox", { name: "Description" }), "A mote of light.");
      await user.click(saveButton());
      await waitFor(() => expect(library.writes).toHaveLength(1));

      await user.click(screen.getByRole("button", { name: "Open Brine" }));
      expect(await screen.findByText("Return to Ashes to continue this draft, or discard it.")).toBeVisible();
      expect(screen.getByRole("region", { name: "Unsaved changes" })).toHaveTextContent("Unsaved changes to Glimmer (Ashes)");
      expect(currentUrl()).toBe("/compendium?spell=new");

      await act(async () => release());
      await waitFor(() => expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument());
      await waitFor(() => expect(currentUrl()).toBe("/compendium?section=spells"));
    } finally {
      release();
    }
  });
});

// Step 07: the `{` reference menu in a spell's rich text (see Items.test.tsx for the full key set).
describe("The { reference menu in a spell's higher levels", () => {
  const bagOfHolding: ItemSummary = { id: 6, kind: "concrete", origin: "imported", name: "Bag of Holding", source: "DMG", rarity: "uncommon", requiresAttunement: false, aliases: [] };
  // The item catalog search and item link resolution, with one item.
  const serveBag = () =>
    server.use(
      http.get(ITEM_LISTS, ({ request }) => {
        const q = new URL(request.url).searchParams.get("q")?.toLowerCase() ?? "";
        const items = q && bagOfHolding.name.toLowerCase().includes(q) ? [bagOfHolding] : [];
        return json({ items, total: items.length, offset: 0, limit: 20, facets: { kinds: [], categories: [], origins: [], rarities: [], sources: [] } });
      }),
      http.post("/api/dnd5e/items/resolve", async ({ request }) => {
        const { refs } = (await request.json()) as { refs: ItemRef[] };
        return json({ results: refs.map(ref => ({ ref, item: ref.name === bagOfHolding.name ? bagOfHolding : null })) });
      }),
    );
  const higherLevels = () => sheet().getByRole("textbox", { name: "Using a Higher-Level Spell Slot" }) as HTMLTextAreaElement;
  /** Types at the end of the stored text, as after clicking past its last line. */
  const typeAtEnd = async (user: EventUser, field: HTMLTextAreaElement, typed: string) => {
    act(() => field.focus());
    const end = field.value.length;
    await user.type(field, typed, { skipClick: true, initialSelectionStart: end, initialSelectionEnd: end });
  };

  test.each(["fine", "coarse"] as const)("{ s Space fireb Enter inserts the tag; { i bag adds an item; view mode links both (%s pointer)", async pointer => {
    installMatchMedia(1280, { pointer });
    const user = userEvent.setup();
    const library = serveSpells([fireball, raiseDead]);
    serveBag();
    renderAsGm(`/compendium?spell=${fireball.id}`);
    await startEditing("Fireball");
    const text = higherLevels();

    await typeAtEnd(user, text, " {{s fireb");
    expect(text).not.toHaveAttribute("role");
    expect(text).not.toHaveAttribute("aria-expanded");
    expect(text).toHaveAttribute("aria-autocomplete", "list");
    expect(text).toHaveAttribute("aria-haspopup", "listbox");
    expect(text).toHaveAttribute("aria-controls", screen.getByRole("listbox", { name: "References" }).id);
    expect(within(text.parentElement!).getByRole("status", { name: "Reference menu status" })).toHaveAttribute("aria-live", "polite");
    await screen.findByRole("option", { name: "Fireball (XPHB)" });
    expect(text).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: "Fireball (XPHB)" }).id);
    await user.keyboard("{Enter}");
    const withSpell = "The damage increases by 1d6. {@spell Fireball|XPHB}";
    expect(text).toHaveValue(withSpell);
    expect(text.selectionStart).toBe(withSpell.length);

    await user.keyboard(" in a {{i bag");
    // The catalog answers after typing pauses; until then a row holds the results' place.
    expect(screen.getByRole("option", { name: "Searching…" })).toHaveAttribute("aria-disabled", "true");
    await screen.findByRole("option", { name: "Bag of Holding (DMG)" });
    await user.keyboard("{Enter}");
    expect(text).toHaveValue(`${withSpell} in a {@item Bag of Holding|DMG}`);

    act(() => text.blur());
    await user.click(saveButton());
    await waitFor(() => expect(library.writes).toHaveLength(1));
    expect(library.writes[0].body).toEqual(fireballInput({ higherLevels: `${withSpell} in a {@item Bag of Holding|DMG}` }));
    const section = within(within(await card("Fireball")).getByRole("heading", { name: "Using a Higher-Level Spell Slot" }).parentElement!);
    expect(section.getByRole("link", { name: "Fireball" })).toBeVisible();
    expect(await section.findByRole("button", { name: "Bag of Holding" })).toBeVisible();
  });

  test("Escape closes the menu first and reverts the text second", async () => {
    const user = userEvent.setup();
    serveSpells([fireball]);
    renderAsGm(`/compendium?spell=${fireball.id}`);
    await startEditing("Fireball");
    const text = higherLevels();

    await typeAtEnd(user, text, " {{i");
    expect(screen.getByRole("listbox", { name: "References" })).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox", { name: "References" })).not.toBeInTheDocument();
    expect(text).toHaveValue("The damage increases by 1d6. {i");
    await user.keyboard("{Escape}");
    expect(text).toHaveValue("The damage increases by 1d6.");
  });
});

// The order of the book, then the app's own notes. `inDocumentOrder` returns the nodes as the page has them.
const inDocumentOrder = (nodes: HTMLElement[]) =>
  [...nodes].sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));

describe("Spell page order", () => {
  test("the printed entry comes first, then the spell lists, tags, origin and usage", async () => {
    serveSpells([fireball], { casters: { [fireball.id]: ["Lich"] } });
    renderAsGm(`/compendium?spell=${fireball.id}`);
    const page = within(await card("Fireball"));
    const order = [
      page.getByRole("heading", { level: 2, name: "Fireball" }),
      page.getByText("XPHB, page 241"),
      page.getByText("Casting Time"),
      await page.findByText("A bright streak flashes from you."),
      page.getByRole("heading", { level: 3, name: "Using a Higher-Level Spell Slot" }),
      page.getByText("Spell lists · Sorcerer, Wizard"),
      page.getByText("Fire damage · Dexterity save"),
      page.getByTestId("provenance-note"),
      await page.findByText("Lich"),
    ];
    expect(inDocumentOrder(order)).toEqual(order);
  });

  test.each(["fine", "coarse"] as const)("editing keeps the reading order (%s pointer)", async pointer => {
    installMatchMedia(1280, { pointer });
    serveSpells([fireball]);
    renderAsGm(`/compendium?spell=${fireball.id}`);
    const fields = await startEditing("Fireball");
    const order = [
      fields.getByRole("heading", { level: 2 }),
      fields.getByText("Casting Time"),
      fields.getAllByText("A bright streak flashes from you.")[0],
      fields.getByRole("heading", { level: 3, name: "Using a Higher-Level Spell Slot" }),
      fields.getByText("Classes"),
    ];
    expect(inDocumentOrder(order)).toEqual(order);
  });
});

describe("List states", () => {
  const player = testUser({ id: 2, username: "player", isGm: false });
  const renderAsPlayer = (route: string) =>
    renderWithProviders(<><Compendium /><RouterProbe /></>, { route, user: player, campaigns: [testCampaign()] });

  test("09-E5: a failed spell list read offers Retry, which reads again", async () => {
    const user = userEvent.setup();
    serveSpells([fireball]);
    let available = false;
    server.use(http.get("/api/dnd5e/spells", () => (available ? json({ spells: [fireball] }) : apiError(500, "Spells are unavailable"))));
    renderAsGm("/compendium?section=spells");
    expect(await screen.findByRole("alert")).toHaveTextContent("Spells are unavailable");

    available = true;
    await user.click(screen.getByRole("button", { name: "Retry spells" }));
    expect(await within(await spellList()).findByRole("option", { name: /^Fireball/ })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("09-E6: an open spell the filters hide is named, and Show in list clears the filters", async () => {
    const user = userEvent.setup();
    serveSpells([fireball, raiseDead]);
    renderAsGm(`/compendium?spell=${fireball.id}`);
    await spellList();

    fireEvent.change(screen.getByRole("searchbox", { name: "Search spells by name" }), { target: { value: "raise" } });
    expect(await screen.findByText("Fireball is hidden by the current filters.")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Show in list" }));
    expect(screen.getByRole("searchbox", { name: "Search spells by name" })).toHaveValue("");
    expect(await within(await spellList()).findByRole("option", { name: /^Fireball/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("button", { name: "Show in list" })).not.toBeInTheDocument();
  });

  // The toolbar a GM sees with rows: search, filters and New spell, once each.
  const expectToolbar = () => {
    expect(screen.getByRole("searchbox", { name: "Search spells by name" })).toBeVisible();
    expect(screen.getByRole("button", { name: /^Filters/ })).toBeVisible();
    expect(screen.getAllByRole("button", { name: "New spell" })).toHaveLength(1);
  };

  test("14-E17: the toolbar stays while the spell list loads, has failed or the catalog is empty", async () => {
    const user = userEvent.setup();
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let available = false;
    serveSpells([]);
    server.use(http.get("/api/dnd5e/spells", async () => {
      await gate;
      return available ? json({ spells: [] }) : apiError(500, "Spells are unavailable");
    }));
    renderAsGm("/compendium?section=spells");

    expect(await screen.findByRole("searchbox", { name: "Search spells by name" })).toBeVisible();
    expect(screen.getByText("Loading spells…")).toBeVisible();
    expectToolbar();
    // A list that is loading or failed has no count (as Items): no "0 spells" in the live label.
    expect(screen.queryByText(/^\d+ spells$/)).not.toBeInTheDocument();

    release();
    expect(await screen.findByRole("alert")).toHaveTextContent("Spells are unavailable");
    expectToolbar();
    expect(screen.queryByText(/^\d+ spells$/)).not.toBeInTheDocument();

    available = true;
    await user.click(screen.getByRole("button", { name: "Retry spells" }));
    expect(await screen.findByText("No spells have been imported yet.")).toBeVisible();
    expectToolbar();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("0 spells")).toBeVisible();
  });

  test("16-E21: a spell opened by its address shows while the list loads, after it has failed, and when a refetch fails over it", async () => {
    const user = userEvent.setup();
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let available = false;
    serveSpells([fireball]);
    server.use(http.get("/api/dnd5e/spells", async () => {
      await gate;
      return available ? json({ spells: [fireball] }) : apiError(500, "Spells are unavailable");
    }));
    const { queryClient } = renderAsGm(`/compendium?spell=${fireball.id}`);

    expect(await card("Fireball")).toBeVisible();
    expect(screen.getByText("Loading spells…")).toBeVisible();
    // The record's own read carries its actions.
    expect(await within(await card("Fireball")).findByRole("button", { name: "Options for Fireball" })).toBeVisible();

    release();
    expect(await screen.findByRole("alert")).toHaveTextContent("Spells are unavailable");
    expect(await card("Fireball")).toBeVisible();

    available = true;
    await user.click(screen.getByRole("button", { name: "Retry spells" }));
    expect(await within(await spellList()).findByRole("option", { name: /^Fireball/ })).toBeVisible();

    available = false;
    await act(() => queryClient.refetchQueries({ predicate: query => query.queryKey[0] === "spells" && query.queryKey.includes("index") }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Spells are unavailable");
    expect(await card("Fireball")).toBeVisible();
  });

  test("16-E21: with the list failed, Resume opens the unsaved spell's editor", async () => {
    const user = userEvent.setup();
    serveSpells([fireball, raiseDead]);
    const { queryClient } = renderAsGm(`/compendium?spell=${fireball.id}`);
    const list = await spellList();
    const fields = await startEditing("Fireball");
    await retype(user, fields.getByRole("textbox", { name: "Page" }), "242");
    await user.keyboard("{Enter}");
    pressRow(within(list).getByRole("option", { name: /^Raise Dead/ }));
    expect(await card("Raise Dead")).toBeVisible();

    server.use(http.get("/api/dnd5e/spells", () => apiError(500, "Spells are unavailable")));
    await act(() => queryClient.resetQueries({ predicate: query => query.queryKey[0] === "spells" && query.queryKey.includes("index") }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Spells are unavailable");

    await user.click(within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?spell=${fireball.id}&edit=1`));
    expect((await screen.findByRole("toolbar", { name: "Editing" })) && sheet().getByRole("textbox", { name: "Page" })).toHaveValue("242");
  });

  test("16-E23: one spell reads \"1 spell\"; a filtered count keeps the plural of the total", async () => {
    serveSpells([fireball, raiseDead]);
    const { unmount } = renderAsGm("/compendium?section=spells");
    await spellList();
    expect(screen.getByText("2 spells")).toBeVisible();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search spells by name" }), { target: { value: "fire" } });
    expect(await screen.findByText("1 of 2 spells")).toBeVisible();
    unmount();

    serveSpells([fireball]);
    renderAsGm("/compendium?section=spells");
    await spellList();
    expect(screen.getByText("1 spell")).toBeVisible();
  });

  test("09-E7: the empty spell list shows the server's import command to a GM and not to a player", async () => {
    serveSpells([]);
    const { unmount } = renderAsGm("/compendium?section=spells");
    expect(await screen.findByText("No spells have been imported yet.")).toBeVisible();
    expect(screen.getByText("npm run import:5etools:spells")).toBeVisible();
    unmount();

    renderAsPlayer("/compendium?section=spells");
    expect(await screen.findByText("No spells have been imported yet.")).toBeVisible();
    expect(screen.queryByText(/npm run/)).not.toBeInTheDocument();
  });
});
