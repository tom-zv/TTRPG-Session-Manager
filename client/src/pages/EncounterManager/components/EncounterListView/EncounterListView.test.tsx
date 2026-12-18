import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { BoardLibrary } from "../dnd5e/Shared/Prep/CompositionLibrary.js";
import type { CampaignDTO } from "shared/DTO/campaigns/types.js";
import type { DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import EncounterListView from "./EncounterListView.js";

beforeEach(() => sessionStorage.clear());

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

function servePatrol() {
  server.use(
    http.get("/api/dnd5e/encounters/library", () => json([{ id: 42, name: "Patrol", kind: "template", campaignId: 11,
      revision: 3, changed: false, members: [{ key: "a", templateId: 9, templateName: "Scout", role: "creature" }] }])),
    http.get("/api/dnd5e/encounters/prep", () => json({ templates: [{ templateId: 9, name: "Scout", role: "creature" }] })),
    http.get("/api/dnd5e/effects", () => json([])),
  );
}

test("a lost creation response offers refreshed IDs even for identically named encounters and never creates on resume", async () => {
  const user = userEvent.setup();
  servePatrol();
  const onOpen = vi.fn();
  const creates: unknown[] = [];
  server.use(
    http.post("/api/dnd5e/encounters", async ({ request }) => {
      creates.push(await request.json());
      return HttpResponse.error();
    }),
    http.get("/api/dnd5e/encounters/summaries", ({ request }) =>
      json({ encounters: new URL(request.url).searchParams.get("campaignId") === "11"
        ? [301, 302].map(id => ({ ...ambush, name: "Patrol", id })) : [] })),
  );
  const view = () => <EncounterListView system="dnd5e" campaign={campaign} setSystem={vi.fn()} onOpen={onOpen}
    userId={91} encounterSummaries={[]} isGm showStats={false} />;
  const { rerender } = renderWithProviders(view(), { user: testUser({ id: 91 }) });
  await user.click(screen.getByRole("button", { name: "Encounter library" }));
  await user.click(await screen.findByRole("button", { name: "Create encounter" }));
  const create = await screen.findByRole("button", { name: "Create and review setup" });
  await waitFor(() => expect(create).toBeEnabled());
  await user.click(create);
  await screen.findByRole("button", { name: /Check #301/ });
  expect(onOpen).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: /Check #302/ }));
  expect(onOpen).toHaveBeenCalledWith(302);
  rerender(<></>);
  rerender(view());
  await user.click(screen.getByRole("button", { name: "Resume creation" }));
  await user.click(await screen.findByRole("button", { name: "Rejoin encounter #302" }));
  expect(onOpen.mock.calls).toEqual([[302], [302]]);
  expect(creates).toEqual([{ campaignId: 11, data: expect.objectContaining({ name: "Patrol" }) }]);
});

test.each(["completed", "replaced", "applying"])("a late response cannot change the receipt after remount (%s, same revision)", async outcome => {
  const user = userEvent.setup();
  servePatrol();
  const onOpen = vi.fn();
  const post = Promise.withResolvers<void>();
  const application = Promise.withResolvers<boolean>();
  const applyComposition = vi.fn(() => application.promise);
  const stored = () => sessionStorage.getItem("pendingComposition.91.11");
  const button = (name: string | RegExp) => screen.findByRole("button", { name });
  const list = <EncounterListView system="dnd5e" campaign={campaign} setSystem={vi.fn()} onOpen={onOpen}
    userId={91} encounterSummaries={[]} isGm showStats={false} />;
  const board = <BoardLibrary campaignId={11} userId={91} disabled={false} prep={{ applyComposition }}
    encounter={{ ...ambush, ...state(0, { id: 301, phase: "setup" }), entities: [] }} />;
  let created = 0;
  server.use(
    http.post("/api/dnd5e/encounters", async () => {
      const insertId = 301 + created++;
      if (insertId === 301 && outcome !== "applying") await post.promise;
      return json({ insertId });
    }),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [{ ...ambush, entityCount: 0 }] })),
  );
  async function start() {
    await user.click(await button("Encounter library"));
    await user.click(await button("Create encounter"));
    const create = await button("Create and review setup");
    await waitFor(() => expect(create).toBeEnabled());
    await user.click(create);
  }
  const { rerender, queryClient } = renderWithProviders(list, { user: testUser({ id: 91 }) });
  try {
    await start();
    if (outcome !== "applying") {
      await screen.findByText(/Creating encounter/);
      await user.keyboard("{Escape}");
      rerender(<></>);
      rerender(list);
      await user.click(await button("Resume creation"));
      await screen.findByText(/Creating encounter/);
      await user.click(await button("Check campaign list"));
      await user.click(await button(/Check #301/));
    }
    await waitFor(() => expect(onOpen.mock.calls).toEqual([[301]]));
    rerender(board);
    await user.click(await button("Apply to empty encounter"));
    expect(applyComposition).toHaveBeenCalledWith(0, { id: 42, revision: 3 });
    if (outcome === "applying") {
      rerender(<></>);
      rerender(board);
      await user.click(await button("Keep current board"));
    } else {
      await act(async () => application.resolve(true));
    }
    await waitFor(() => expect(stored()).toBeNull());
    rerender(list);
    if (outcome !== "completed") {
      await start();
      await waitFor(() => expect(onOpen.mock.calls).toEqual([[301], [302]]));
    }
    await act(async () => {
      application.resolve(true);
      post.resolve();
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    });
    rerender(<></>);
    rerender(list);
    if (outcome === "completed") {
      expect(stored()).toBeNull();
      expect(await button("Encounter library")).toBeEnabled();
      expect(onOpen.mock.calls).toEqual([[301]]);
    } else {
      expect(JSON.parse(stored() ?? "null")).toMatchObject({ id: 42, revision: 3, encounterId: 302 });
      await user.click(await button("Resume creation"));
      expect(await button("Rejoin encounter #302")).toBeEnabled();
      expect(onOpen.mock.calls).toEqual([[301], [302]]);
    }
  } finally {
    post.resolve();
    application.resolve(true);
  }
});
