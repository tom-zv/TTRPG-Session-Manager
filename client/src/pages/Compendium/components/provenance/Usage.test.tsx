import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import type { RecordUsage } from "shared/domain/dnd5e/references.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { RenameNotice, repairedBy } from "./RenameNotice.js";
import { UsagePanel } from "./UsagePanel.js";

const none: RecordUsage = { entities: [], items: [], spells: [], options: [], characters: [] };
const renderPanel = (usage: RecordUsage) => renderWithProviders(
  <UsagePanel usage={usage} loading={false} />, { user: testUser(), campaigns: [testCampaign()], route: "/compendium?item=3" },
);

describe("Used by", () => {
  test("each entry links to the record that uses this one", () => {
    renderPanel({
      ...none,
      characters: [{ id: 1, name: "Wren" }],
      entities: [{ id: 2, name: "Bandit" }],
      options: [{ id: 4, kind: "feat", name: "Blade Adept", source: "RUNE" }],
      spells: [{ id: 6, name: "Arc Blade", source: "RUNE" }],
    });
    const target = (list: string, name: string) => {
      const href = within(screen.getByRole("list", { name: list })).getByRole("link", { name }).getAttribute("href") ?? "";
      return Object.fromEntries(new URL(href, "http://localhost").searchParams);
    };
    expect(target("Characters", "Wren")).toMatchObject({ entity: "1" });
    expect(target("Creatures", "Bandit")).toMatchObject({ entity: "2" });
    expect(target("Classes and options", "Blade Adept")).toMatchObject({ option: "4" });
    expect(target("Spells", "Arc Blade")).toMatchObject({ spell: "6" });
    expect(screen.queryByRole("list", { name: "Items" })).not.toBeInTheDocument();
  });

  test("a long list is cut short until the GM asks for all of it", async () => {
    const user = userEvent.setup();
    renderPanel({ ...none, entities: Array.from({ length: 40 }, (_, index) => ({ id: index + 1, name: `Mage ${index + 1}` })) });
    const list = screen.getByRole("list", { name: "Creatures" });
    expect(within(list).getAllByRole("listitem").length).toBeLessThan(40);
    await user.click(screen.getByRole("button", { name: "Show all 40" }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(40);
  });
});

describe("The rename notice", () => {
  const counts = { entities: 2, items: 0, spells: 0, options: 0, characters: 1, total: 3 };

  test("says how many references a save repaired, and where", () => {
    renderWithProviders(<RenameNotice repaired={repairedBy("Fireburst", counts)} onDismiss={vi.fn()} />);
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent(/Fireburst.*3 references.*2 creatures, 1 character\b/);
    expect(notice).not.toHaveTextContent(/item/);
  });

  test("a rename that nothing referred to shows no notice", () => {
    renderWithProviders(<RenameNotice repaired={repairedBy("Fireburst", { ...counts, entities: 0, characters: 0, total: 0 })} onDismiss={vi.fn()} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
