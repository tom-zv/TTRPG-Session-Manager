import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PcCatalogOptionSummary } from "shared/DTO/pcCatalog/types.js";
import type { Spell, SpellSummary } from "shared/domain/dnd5e/spell.js";
import type { DnD5eEntityDetails, DnD5eEntitySummary, EntitySpellcasting } from "shared/domain/encounters/dnd5e/entity.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { useItemViewer } from "../../hooks/useItemViewer.js";
import { AddToClassListDialog, AddToCreatureDialog } from "./AddSpellDialogs.js";
import { SpellLink } from "./SpellLink.js";

// "Add to class list…" and "Add to creature…" on the spell page, and which spell a stat block's
// stored id opens.

const gm = testUser({ id: 1, isGm: true });
const campaign = testCampaign({ id: 11 });
const scope = { viewer: { userId: gm.id, isGm: true, campaignId: campaign.id }, isCurrent: () => true, isCampaignCurrent: () => true };

const spell: Spell = {
  id: 7, name: "Fireball", source: "XPHB", level: 3, school: "evocation", ritual: false, concentration: false,
  castingTime: "1 action", castingUnit: "action", components: { v: true, s: true, m: false }, materialConsumed: false,
  range: "150 feet", rangeFeet: 150, duration: "Instantaneous", description: "A bright streak.", classes: [], damageTypes: [],
  saves: [], conditions: [], aliases: [], locallyEdited: false,
};

/** The spell page opens these dialogs for a signed-in GM; the providers remount their tree at sign-in. */
const SignedIn = ({ children }: { children: React.ReactNode }) => (useItemViewer() ? children : null);
const render = (ui: React.ReactElement) => renderWithProviders(<SignedIn>{ui}</SignedIn>, { user: gm, campaigns: [campaign] });
/** A dialog takes focus a frame after it opens; typing before that would lose the open list. */
const dialogFocused = () => waitFor(() => expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement));

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

describe("Add to class list", () => {
  const wizard: PcCatalogOptionSummary = { id: 31, kind: "class", name: "Wizard", source: "XPHB", origin: "imported" };

  test("adds the picked class and keeps the lists the spell is already on", async () => {
    const user = userEvent.setup();
    const saved = vi.fn();
    const onClose = vi.fn();
    server.use(
      http.get("/api/dnd5e/pc-options", () => json({ rows: [wizard], total: 1, limit: 50, offset: 0 })),
      http.get("/api/dnd5e/spells/7/lists", () => json({ optionIds: [30] })),
      http.put("/api/dnd5e/spells/7/lists", async ({ request }) => {
        const body = await request.json();
        saved(body);
        return json(body);
      }),
    );
    render(<AddToClassListDialog spell={spell} scope={scope} onClose={onClose} />);
    const add = await screen.findByRole("button", { name: "Add to list" });
    expect(add).toBeDisabled();
    await dialogFocused();
    await user.type(await screen.findByRole("combobox", { name: "Find class" }), "wiz");
    await user.click(await screen.findByRole("option", { name: /^Wizard/ }));
    await user.click(add);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(saved).toHaveBeenCalledExactlyOnceWith({ optionIds: [30, 31] });
  });
});

describe("Add to creature", () => {
  const summary: DnD5eEntitySummary = {
    templateId: 9, name: "Mage", role: "creature", hp: 40, size: "medium", featuredNpc: false, source: "MM", imported: true, locallyEdited: false,
  };
  const block: EntitySpellcasting = {
    name: "Spellcasting",
    descriptions: ["The mage is a 9th-level spellcaster."],
    levels: [{ level: 1, slots: 4, spells: [{ name: "Shield" }] }, { level: 3, slots: 3, spells: [{ name: "Fly", spellId: 70 }] }],
  };

  /** The creature's server; answers each save unless `reject` is set. */
  const serveMage = (spellcasting: EntitySpellcasting[], reject?: string) => {
    const mage: DnD5eEntityDetails = {
      templateId: 9, name: "Mage", createdAt: "2026-01-01T00:00:00.000Z", role: "creature", ac: 12, hp: 40, speeds: { walk: 30 }, size: "medium",
      alignment: "neutral", source: "MM", imported: true, locallyEdited: false,
      abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, spellcasting,
    };
    const writes: unknown[] = [];
    server.use(
      http.get("/api/dnd5e/entities/summary", () => json({ entities: [summary] })),
      http.post("/api/dnd5e/entities/batch", () => json({ entities: [mage] })),
      http.put("/api/dnd5e/entities/9", async ({ request }) => {
        writes.push(await request.json());
        return reject ? apiError(409, reject) : json({ entity: mage });
      }),
    );
    return writes;
  };
  const pickMage = async (user: ReturnType<typeof userEvent.setup>) => {
    await dialogFocused();
    await user.type(await screen.findByRole("combobox", { name: "Creature" }), "mag");
    await user.click(await screen.findByRole("option", { name: /^Mage/ }));
  };

  test("puts the spell in the list of its level and leaves the rest of the stat block alone", async () => {
    const user = userEvent.setup();
    const writes = serveMage([block]);
    const onClose = vi.fn();
    render(<AddToCreatureDialog spell={spell} scope={scope} onClose={onClose} />);
    await pickMage(user);
    expect(within(await screen.findByRole("combobox", { name: "Where in its stat block" })).getAllByRole("option")[0]).toHaveTextContent(/3rd/);
    await user.click(screen.getByRole("button", { name: "Add to creature" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(writes).toEqual([{
      data: {
        spellcasting: [{
          ...block,
          levels: [block.levels?.[0], { level: 3, slots: 3, spells: [{ name: "Fly", spellId: 70 }, { name: "Fireball", source: "XPHB" }] }],
        }],
      },
    }]);
  });

  test("a creature without spellcasting gets an at-will block", async () => {
    const user = userEvent.setup();
    const writes = serveMage([]);
    render(<AddToCreatureDialog spell={spell} scope={scope} onClose={vi.fn()} />);
    await pickMage(user);
    await screen.findByRole("combobox", { name: "Where in its stat block" });
    await user.click(screen.getByRole("button", { name: "Add to creature" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ data: { spellcasting: [{ frequencyGroups: [{ frequency: "will", spells: [{ name: "Fireball", source: "XPHB" }] }] }] } });
  });

  test("a creature that already casts the spell cannot get it twice", async () => {
    const user = userEvent.setup();
    serveMage([{ ...block, levels: [{ level: 3, spells: [{ name: "fireball" }] }] }]);
    render(<AddToCreatureDialog spell={spell} scope={scope} onClose={vi.fn()} />);
    await pickMage(user);
    expect(await screen.findByText("Mage already casts Fireball.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Add to creature" })).toBeDisabled();
  });

  test("a refused save keeps the dialog open with the reason", async () => {
    const user = userEvent.setup();
    serveMage([block], "The entity is in an encounter.");
    const onClose = vi.fn();
    render(<AddToCreatureDialog spell={spell} scope={scope} onClose={onClose} />);
    await pickMage(user);
    await screen.findByRole("combobox", { name: "Where in its stat block" });
    await user.click(screen.getByRole("button", { name: "Add to creature" }));
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
  });
});

test("a stat block's stored spell id wins over a name that another spell has", async () => {
  const user = userEvent.setup();
  const homebrew: Spell = { ...spell, id: 8, name: "Fireburst", source: "RUNE" };
  const summaries: SpellSummary[] = [spell, homebrew];
  server.use(
    http.get("/api/dnd5e/spells", () => json({ spells: summaries })),
    http.get("/api/dnd5e/spells/8", () => json({ spell: homebrew })),
  );
  render(<SpellLink name="Fireball" spellId={8} />);
  await user.click(await screen.findByRole("button", { name: "Fireball" }));
  expect(await screen.findByRole("dialog", { name: "Fireburst" })).toBeVisible();
});
