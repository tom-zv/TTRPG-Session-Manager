import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { describe, expect, test, vi } from "vitest";
import type { CampaignDTO } from "shared/DTO/campaigns/types.js";
import type { DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders } from "src/test/render.js";
import EncounterListView from "./EncounterListView.js";

const campaign: CampaignDTO = { id: 11, name: "Ashes", description: "", driveUrl: null, archived: false };
const ambush: DnD5eEncounterSummary = {
  id: 301, campaignId: campaign.id, name: "Ambush at the ford", system: "dnd5e", description: "", status: "planned",
  location: "", difficulty: "medium", createdAt: "2026-11-01T00:00:00.000Z", entityCount: 2,
};

const listView = (encounterSummaries: DnD5eEncounterSummary[]) => (
  <EncounterListView
    system="dnd5e" campaign={campaign} setSystem={vi.fn()} onOpen={vi.fn()}
    encounterSummaries={encounterSummaries} isGm showStats={false}
  />
);

const renderList = (encounterSummaries: DnD5eEncounterSummary[] = [ambush]) => {
  const deleted: string[] = [];
  server.use(
    http.delete("/api/dnd5e/encounters/:id", ({ params }) => {
      deleted.push(String(params.id));
      return json({ success: true });
    }),
  );
  const view = renderWithProviders(listView(encounterSummaries));
  return { deleted, rerender: (next: DnD5eEncounterSummary[]) => view.rerender(listView(next)) };
};

describe("deleting an encounter", () => {
  test("asks first and deletes only after the GM confirms", async () => {
    const user = userEvent.setup();
    const { deleted } = renderList();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    const question = await screen.findByRole("dialog", { name: "Delete encounter?" });
    expect(question).toHaveTextContent("Delete this encounter? This cannot be undone.");
    expect(deleted).toEqual([]);

    await user.click(within(question).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(deleted).toEqual(["301"]));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("Cancel and Escape delete nothing, and focus starts on Cancel", async () => {
    const user = userEvent.setup();
    const { deleted } = renderList();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(deleted).toEqual([]);
  });

  test("an encounter that leaves the list while the question is open is not deleted", async () => {
    const user = userEvent.setup();
    const { deleted, rerender } = renderList();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    await screen.findByRole("dialog", { name: "Delete encounter?" });

    rerender([]);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(deleted).toEqual([]);
  });
});
