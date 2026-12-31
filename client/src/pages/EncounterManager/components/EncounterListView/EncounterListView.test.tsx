import { defaultScheduler, notifyManager, onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { BoardLibrary } from "../dnd5e/Shared/Prep/CompositionLibrary.js";
import type { CampaignDTO } from "shared/DTO/campaigns/types.js";
import type { EncounterDuplicateReview } from "shared/DTO/encounterDuplicate.js";
import type { DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import type { PlayerSelectionState, useEncounterListState } from "../../api/dnd5e/encounters/query/useEncounterListState.js";
import { EncounterListView, useEncounterListPlace } from "./EncounterListView.js";

beforeEach(() => {
  sessionStorage.clear();
  installLayoutApis();
});

const campaign: CampaignDTO = { id: 11, name: "Ashes", description: "", driveUrl: null, archived: false };
const ambush: DnD5eEncounterSummary = {
  id: 301, campaignId: campaign.id, name: "Ambush at the ford", system: "dnd5e", description: "", status: "planned",
  location: "", difficulty: "medium", createdAt: "2026-11-01T00:00:00.000Z", entityCount: 2,
};

type ListState = ReturnType<typeof useEncounterListState>;
const listed = (encounters: DnD5eEncounterSummary[], selection: PlayerSelectionState = { status: "waiting" }): ListState =>
  ({ summaries: { status: "ready", encounters }, selection, retry: async () => {} });

/** The list with its own place, as CampaignPrep holds it. */
function List({ list, onOpen = vi.fn(), userId }: { list: ListState; onOpen?: (id: number) => void; userId?: number }) {
  return <EncounterListView system="dnd5e" campaign={campaign} setSystem={vi.fn()} onOpen={onOpen}
    list={list} place={useEncounterListPlace()} userId={userId} isGm showStats={false} />;
}

const chooseDelete = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: `More actions for ${ambush.name}` }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete encounter…" }));
};

const renderList = (encounterSummaries: DnD5eEncounterSummary[] = [ambush]) => {
  const deleted: string[] = [];
  server.use(
    http.get("/api/dnd5e/encounters/:id/lifecycle", () => json({
      encounterId: ambush.id, campaignId: campaign.id, name: ambush.name, action: "deleteEncounter", phase: "setup",
      selected: null, sheets: [], review: "prep",
    })),
    http.delete("/api/dnd5e/encounters/:id", async ({ params, request }) => {
      expect(await request.json()).toEqual({ campaignId: campaign.id, review: "prep" });
      deleted.push(String(params.id));
      return json({ success: true });
    }),
  );
  const view = renderWithProviders(<List list={listed(encounterSummaries)} />, { user: testUser({ isGm: true }) });
  return { deleted, rerender: (next: DnD5eEncounterSummary[]) => view.rerender(<List list={listed(next)} />) };
};

describe("deleting an encounter", () => {
  test("asks first and deletes only after the GM confirms", async () => {
    const user = userEvent.setup();
    const { deleted } = renderList();

    await chooseDelete(user);
    const question = await screen.findByRole("dialog", { name: "Delete Ambush at the ford?" });
    expect(await within(question).findByText(/GM notes/)).toHaveTextContent("This removes the encounter and its GM notes. You can’t undo this.");
    expect(deleted).toEqual([]);

    await user.click(within(question).getByRole("button", { name: "Delete encounter" }));

    await waitFor(() => expect(deleted).toEqual(["301"]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("Cancel and Escape delete nothing, and focus starts on Cancel", async () => {
    const user = userEvent.setup();
    const { deleted } = renderList();

    await chooseDelete(user);
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    await chooseDelete(user);
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(deleted).toEqual([]);
  });

  test("an encounter that leaves the list while the question is open is not deleted", async () => {
    const user = userEvent.setup();
    const { deleted, rerender } = renderList();

    await chooseDelete(user);
    await screen.findByRole("dialog", { name: "Delete Ambush at the ford?" });

    rerender([]);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(deleted).toEqual([]);
  });
});

describe("answering a Delete", () => {
  const twin: DnD5eEncounterSummary = { ...ambush, id: 302, phase: "running" };
  /** Two fights with one name. `reply` answers each DELETE in turn, null drops the connection. */
  function twins(reply: (count: number) => Promise<number | null> | number | null, notesRevision = () => 0) {
    const sent: string[] = [];
    const read: string[] = [];
    server.use(
      http.get("/api/dnd5e/encounters/:id/lifecycle", ({ params }) => {
        read.push(String(params.id));
        return json({ encounterId: Number(params.id), campaignId: campaign.id, name: ambush.name, action: "deleteEncounter",
          phase: "running", selected: null, sheets: [], notesRevision: notesRevision(), review: `${String(params.id)}/${notesRevision()}` });
      }),
      http.delete("/api/dnd5e/encounters/:id", async ({ params, request }) => {
        sent.push(`${String(params.id)} ${(await request.json() as { review: string }).review}`);
        const status = await reply(sent.length);
        return status === null ? HttpResponse.error() : status === 200 ? json({ success: true }) : apiError(status, "Refused");
      }),
    );
    renderWithProviders(<List list={listed([ambush, twin])} />, { user: testUser({ isGm: true }) });
    return { sent, read };
  }
  const openSecond = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(within(screen.getByRole("region", { name: /Running/ })).getByRole("button", { name: `More actions for ${ambush.name}` }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete encounter…" }));
    const question = within(await screen.findByRole("dialog", { name: `Delete ${ambush.name}?` }));
    await question.findByText("Saved templates stay in the Library.");
    return question;
  };

  test("a double click or a held Enter sends one Delete, for the namesake that was chosen", async () => {
    const user = userEvent.setup();
    const reply = Promise.withResolvers<number>();
    const { sent, read } = twins(() => reply.promise);
    const question = await openSecond(user);
    expect(question.getByText("Ashes · Running")).toBeVisible();
    const confirm = question.getByRole("button", { name: "Delete encounter" });
    confirm.focus();
    await user.keyboard("{Enter>3/}");
    await user.dblClick(confirm);
    await waitFor(() => expect(sent).toEqual(["302 302/0"]));
    // While it is on its way nothing closes the question.
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    reply.resolve(200);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent).toHaveLength(1);
    expect(read).toEqual(["302"]);
  });

  test("a Delete that got no reply says so, reads the details again and is not sent twice", async () => {
    const user = userEvent.setup();
    const { sent, read } = twins(() => null);
    const question = await openSecond(user);
    await user.click(question.getByRole("button", { name: "Delete encounter" }));
    expect(await question.findByText("No reply. Check the latest details before trying again.")).toBeVisible();
    expect(question.queryByText(/No changes were applied/)).toBeNull();
    expect(read).toEqual(["302", "302"]);
    expect(sent).toHaveLength(1);
  });

  test("a note saved meanwhile is named, and only the next answer covers it", async () => {
    const user = userEvent.setup();
    let revision = 0;
    const { sent } = twins(count => count === 1 ? 409 : 200, () => revision);
    const question = await openSecond(user);
    revision = 1;
    await user.click(question.getByRole("button", { name: "Delete encounter" }));
    expect(await question.findByText(`The GM notes changed during review. Check them before you delete ${ambush.name}.`)).toBeVisible();
    expect(sent).toEqual(["302 302/0"]);
    await user.click(question.getByRole("button", { name: "Delete encounter" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent).toEqual(["302 302/0", "302 302/1"]);
  });
});

const creationBody = (name: string) => ({
  campaignId: campaign.id,
  data: { name, system: "dnd5e", status: "planned", description: "", location: "",
    gmNotes: { text: "", timestamp: expect.any(String) } },
});

test.each([400, 404])("after %i creation keeps the complete draft on local and server refusal and sends only the trimmed name with defaults", async status => {
  const user = userEvent.setup();
  const creates: unknown[] = [];
  const reply = Promise.withResolvers<void>();
  const onOpen = vi.fn();
  server.use(http.get("/api/campaigns/11/party", () => json({ party: [] })));
  server.use(http.post("/api/dnd5e/encounters", async ({ request }) => {
    creates.push(await request.json());
    await reply.promise;
    if (creates.length > 1) return json({ insertId: 777 });
    return HttpResponse.json({ message: "Campaign not found" }, { status });
  }));
  renderWithProviders(<List list={listed([])} userId={91} onOpen={onOpen} />, { user: testUser({ id: 91 }) });
  await user.click(screen.getByRole("button", { name: "New Encounter" }));
  const dialog = within(await screen.findByRole("dialog", { name: "New encounter in Ashes" }));
  const field = dialog.getByRole("textbox");
  await waitFor(() => expect(field).toHaveFocus());
  expect(field).toHaveValue("");
  expect(dialog.getByText(/D&D 5e/i)).toBeVisible();
  expect(dialog.getByText(/players.*Start/i)).toBeVisible();
  await user.keyboard("   {Enter}");
  expect(dialog.getByRole("alert")).toHaveTextContent(/name/i);
  const name = "🦉".repeat(128);
  await user.paste(name + "x");
  await user.keyboard("{Enter}");
  expect(field).toHaveValue("   " + name + "x");
  expect(dialog.getByRole("alert")).toHaveTextContent(/128/);
  expect(creates).toEqual([]);
  await user.keyboard("{Backspace} {Enter}");
  await waitFor(() => expect(creates).toHaveLength(1));
  expect(dialog.getByText(/no party yet/)).toBeVisible();
  expect(dialog.queryByRole("checkbox")).toBeNull();
  await user.keyboard("{Enter}{Escape}");
  expect(field).toHaveFocus();
  reply.resolve();
  expect(await dialog.findByRole("alert")).toHaveTextContent("Campaign not found");
  expect(field).toHaveValue("   " + name + " ");
  expect(field).toHaveFocus();
  expect(creates).toEqual([creationBody(name)]);
  await user.clear(field);
  await user.keyboard("Ford{Enter}");
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith(777, false));
  expect(creates).toEqual([creationBody(name), creationBody("Ford")]);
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
        ? [301, 302].map(id => ({ ...ambush, name: "🦉".repeat(128), id })) : [] })),
  );
  const view = () => <List list={listed([])} onOpen={onOpen} userId={91} />;
  const { rerender } = renderWithProviders(view(), { user: testUser({ id: 91 }) });
  await user.click(screen.getByRole("button", { name: "Encounter library" }));
  const create = await screen.findByRole("button", { name: "Create & prepare" });
  const field = screen.getByRole("textbox", { name: /^New encounter name/ });
  await user.click(field);
  await user.paste("  ");
  expect(create).toBeDisabled();
  await user.paste("x".repeat(129));
  expect(field).toHaveValue("  " + "x".repeat(129));
  expect(screen.getByRole("alert")).toHaveTextContent(/128/);
  await user.keyboard("{Enter}");
  expect(sessionStorage.getItem("pendingComposition.91.11")).toBeNull();
  expect(creates).toEqual([]);
  await user.clear(field);
  await user.paste("  " + "🦉".repeat(128) + "  ");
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
  expect(creates).toEqual([creationBody("🦉".repeat(128))]);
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
  const list = <List list={listed([])} onOpen={onOpen} userId={91} />;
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
    const create = await button("Create & prepare");
    await user.type(screen.getByRole("textbox", { name: /^New encounter name/ }), "Ford");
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
    await user.click(await button("Add the setup"));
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
    const completed = outcome === "completed";
    const navigation = completed ? [[301]] : [[301], [302]];
    if (!completed) await start();
    await waitFor(() => expect(onOpen.mock.calls).toEqual(navigation));
    await act(async () => {
      application.resolve(true);
      post.resolve();
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    });
    rerender(<></>);
    rerender(list);
    expect(JSON.parse(stored() ?? "null")).toEqual(completed ? null : { id: 42, revision: 3, name: "Ford", encounterId: 302 });
    if (!completed) await user.click(await button("Resume creation"));
    expect(await button(completed ? "Encounter library" : "Rejoin encounter #302")).toBeEnabled();
    expect(onOpen.mock.calls).toEqual(navigation);
  } finally {
    post.resolve();
    application.resolve(true);
  }
});

describe("finding an encounter", () => {
  const row = (id: number, name: string, overrides: Partial<DnD5eEncounterSummary> = {}): DnD5eEncounterSummary =>
    ({ ...ambush, id, name, phase: "setup", createdAt: `2026-12-${id}T12:00:00.000Z`, ...overrides });
  const bridge = row(19, "Bridge Patrol", { entityCount: 1 });
  const vault = row(14, "The Lantern Vault", { location: "Abbey" });
  const ford = row(12, "Blackwater Ford", { phase: "running" });
  const mine = row(11, "Copper Mine", { phase: "running", description: "Below the abbey" });
  const tower = row(10, "The Flooded Tower", { phase: "ended" });
  const all = [mine, vault, tower, ford, bridge];
  const sees = (summary: DnD5eEncounterSummary): PlayerSelectionState =>
    ({ status: "selected", encounter: summary, summary, phase: summary.phase ?? null });
  const pinned = () => within(screen.getByRole("region", { name: "Players see" }));
  /** Each group's heading with the open controls shown under it. */
  const groups = () => within(screen.getByRole("group", { name: "Encounters in Ashes" })).queryAllByRole("region").map(group => [
    within(group).getByRole("heading").textContent,
    ...within(group).queryAllByRole("button", { name: /^(Open|Prepare) / }).map(button => button.getAttribute("aria-label")),
  ]);
  const search = () => screen.getByRole("searchbox", { name: "Search encounters" });

  test("preparation comes first, newest created first, with the fight players see pinned once and ended fights closed", async () => {
    const user = userEvent.setup();
    renderWithProviders(<List list={listed(all, sees(ford))} />);
    expect(pinned().getByRole("heading", { name: "Blackwater Ford" })).toBeVisible();
    expect(screen.queryByText(/difficulty/i)).toBeNull();
    expect(pinned().getByText("Running")).toBeVisible();
    expect(groups()).toEqual([
      ["In prep2", "Prepare Bridge Patrol", "Prepare The Lantern Vault"],
      ["Also running1", "Open Copper Mine"],
      ["Ended1"],
    ]);
    expect(screen.getByRole("button", { name: "Prepare Bridge Patrol" })).toHaveAccessibleDescription(/1 combatant Created .*2026/);
    await user.click(screen.getByRole("button", { name: /^Ended/ }));
    expect(groups()[2]).toEqual(["Ended1", "Open The Flooded Tower"]);
  });

  test("a missing phase or count is not guessed from the status label", () => {
    const old = row(9, "Old skirmish", { phase: null, status: "active", entityCount: undefined });
    renderWithProviders(<List list={listed([old, mine])} />);
    expect(groups()).toEqual([["Running1", "Open Copper Mine"], ["Phase unknown1", "Open Old skirmish"]]);
    expect(screen.getByRole("button", { name: "Open Old skirmish" })).not.toHaveAccessibleDescription(/combatant/);
  });

  test("a search opens matching ended fights, looks in description and location, and closes them again when cleared", async () => {
    const user = userEvent.setup();
    renderWithProviders(<List list={listed(all, sees(ford))} />);
    await user.type(search(), "tower");
    expect(groups()).toEqual([["Ended1", "Open The Flooded Tower"]]);
    await user.keyboard("{Escape}");
    expect(groups().at(-1)).toEqual(["Ended1"]);
    await user.type(search(), "abbey");
    expect(groups()).toEqual([["In prep1", "Prepare The Lantern Vault"], ["Also running1", "Open Copper Mine"]]);
  });

  test("the only fight, standing in the banner, is followed by a line that says there is no other", async () => {
    const user = userEvent.setup();
    renderWithProviders(<List list={listed([ford], sees(ford))} />, { user: testUser({ isGm: true }) });
    expect(screen.getByText("No other encounters.")).toBeVisible();
    await user.type(search(), "nowhere");
    expect(screen.queryByText("No other encounters.")).toBeNull();
  });

  test("a search for the fight players see points to it above, also once it has ended", async () => {
    const user = userEvent.setup();
    const ended = { ...ford, phase: "ended" as const };
    renderWithProviders(<List list={listed([ended, tower, mine], sees(ended))} />);
    expect(pinned().getByText("Ended")).toBeVisible();
    expect(groups()).toEqual([["Running1", "Open Copper Mine"], ["Other ended encounters1"]]);
    await user.type(search(), "blackwater");
    expect(screen.getByText("Find Blackwater Ford above under Players see.")).toBeVisible();
    await user.type(search(), " nowhere");
    expect(screen.getByText("No encounters match your filters.")).toBeVisible();
    expect(pinned().getByRole("button", { name: "Open Blackwater Ford as GM" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(search()).toHaveFocus();
    expect(search()).toHaveValue("");
  });

  test("an unconfirmed board or list never reads as a wait or an empty campaign, and Retry keeps focus in its part", async () => {
    const user = userEvent.setup();
    const retry = vi.fn(async () => {});
    const show = (summaries: ListState["summaries"], selection: PlayerSelectionState) => <List list={{ summaries, selection, retry }} />;
    const error = new Error("Database is down");
    const { rerender } = renderWithProviders(show({ status: "pending" }, { status: "pending" }));
    const neverAbsent = () => {
      expect(screen.queryByText("Players are waiting")).toBeNull();
      expect(screen.queryByText("No encounters yet")).toBeNull();
    };
    expect(screen.getByText("Loading encounters…")).toBeVisible();
    neverAbsent();

    // An empty list from before is not a fresh answer either.
    rerender(show({ status: "error", error, encounters: [] }, { status: "error", error }));
    neverAbsent();
    expect(screen.getByText("Could not load the encounters.")).toBeVisible();
    await user.click(pinned().getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledOnce();
    rerender(show({ status: "pending", encounters: all }, { status: "pending" }));
    expect(pinned().getByText(/Checking which encounter/)).toBeVisible();
    expect(screen.getByRole("region", { name: "Players see" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Open Blackwater Ford" })).toBeVisible();

    // Only the list failed: its last rows stay usable, and the selection has no known phase.
    rerender(show({ status: "error", error, encounters: all }, { status: "selected", encounter: ford, phase: null }));
    expect(screen.getByRole("alert")).toHaveTextContent(/may be out of date/);
    expect(pinned().getByText("Phase unknown")).toBeVisible();
    rerender(show({ status: "ready", encounters: [] }, { status: "waiting" }));
    expect(screen.getByText("Players are waiting")).toBeVisible();
    expect(screen.getByText("No encounters yet")).toBeVisible();
  });

  test("lost access shows neither encounters nor a Retry that cannot help", () => {
    const gone = { status: "unavailable" as const, reason: "access" as const, error: new Error("Campaign not found") };
    renderWithProviders(<List list={{ ...listed([]), summaries: gone, selection: gone }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Ashes is no longer available to you.");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByText("No encounters yet")).toBeNull();
  });

  test("J and K move through the shown encounters and Enter opens the focused one", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    renderWithProviders(<KeyboardShortcutsProvider><List list={listed(all, sees(ford))} onOpen={onOpen} /></KeyboardShortcutsProvider>);
    await user.keyboard("j");
    expect(screen.getByRole("button", { name: "Open Blackwater Ford as GM" })).toHaveFocus();
    await user.keyboard("jjjjj");
    expect(screen.getByRole("button", { name: "Open Copper Mine" })).toHaveFocus();
    await user.keyboard("k{Enter}");
    expect(onOpen.mock.calls).toEqual([[vault.id]]);
  });

  test("focus follows an encounter that moves into the pinned entry and lands on the heading when it is deleted", async () => {
    const list = (state: ListState) => <List list={state} />;
    const { rerender } = renderWithProviders(list(listed(all)));
    act(() => screen.getByRole("button", { name: "Open Copper Mine" }).focus());
    rerender(list(listed(all, sees(mine))));
    expect(screen.getByRole("button", { name: "Open Copper Mine as GM" })).toHaveFocus();
    rerender(list(listed([ford])));
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });
});

test.each(["select", "retry"])("lost ordinary reply requires fresh rows before %s", async choice => {
  const user = userEvent.setup();
  const onOpen = vi.fn();
  const refresh = Promise.withResolvers<void>();
  const posts: unknown[] = [];
  server.use(
    http.get("/api/campaigns/11/party", () => json({ party: [] })),
    http.post("/api/dnd5e/encounters", async ({ request }) => {
      posts.push(await request.json());
      return posts.length === 1 ? HttpResponse.error() : json({ insertId: 303 });
    }),
    http.get("/api/dnd5e/encounters/summaries", async ({ request }) => {
      await refresh.promise;
      return json({ encounters: new URL(request.url).searchParams.get("campaignId") === "11"
        ? [ambush, { ...ambush, id: 302 }] : [] });
    }),
  );
  renderWithProviders(<List list={listed([])} userId={91} onOpen={onOpen} />, { user: testUser({ id: 91 }) });
  await user.click(screen.getByRole("button", { name: "New Encounter" }));
  await user.type(screen.getByLabelText("Encounter name"), ambush.name + "{Enter}");
  const back = await screen.findByRole("button", { name: "Return to draft" });
  expect(back).toBeDisabled();
  refresh.resolve();
  const row = await screen.findByRole("button", { name: /Open #302/ });
  expect(screen.getByRole("button", { name: /Open #301/ })).toBeVisible();
  expect(onOpen).not.toHaveBeenCalled();
  expect(posts).toHaveLength(1);
  if (choice === "select") {
    await user.click(row);
  } else {
    await user.click(back);
    await screen.findByDisplayValue(ambush.name);
    await user.click(screen.getByRole("button", { name: "Create & prepare" }));
  }
  await waitFor(() => expect(onOpen.mock.calls).toEqual(choice === "select" ? [[302]] : [[303, false]]));
  expect(posts).toHaveLength(choice === "select" ? 1 : 2);
});

test("a creation with no answer moves focus to the notice, where Refresh keeps it", async () => {
  const user = userEvent.setup();
  let reads = 0;
  const reread = Promise.withResolvers<void>();
  server.use(
    http.get("/api/campaigns/11/party", () => json({ party: [] })),
    http.post("/api/dnd5e/encounters", () => HttpResponse.error()),
    http.get("/api/dnd5e/encounters/summaries", async () => {
      if (++reads > 1) await reread.promise;
      return json({ encounters: [ambush] });
    }),
  );
  renderWithProviders(<List list={listed([])} userId={91} />, { user: testUser({ id: 91 }) });
  await user.click(screen.getByRole("button", { name: "New Encounter" }));
  await user.type(await screen.findByLabelText("Encounter name"), "Ford{Enter}");

  expect(await screen.findByRole("alert")).toHaveFocus();
  const refresh = screen.getByRole("button", { name: "Refresh list" });
  await screen.findByRole("button", { name: /Open #301/ });
  await user.click(refresh);
  expect(refresh).toHaveFocus();
  reread.resolve();
});

test("a party retry keeps focus while it reads and hands it to the party choice", async () => {
  const user = userEvent.setup();
  let reads = 0;
  const second = Promise.withResolvers<void>();
  server.use(http.get("/api/campaigns/11/party", async () => {
    if (++reads === 1) return HttpResponse.json({ message: "Down" }, { status: 500 });
    await second.promise;
    return json({ party: [{ templateId: 1, name: "Seren" }] });
  }));
  renderWithProviders(<List list={listed([])} userId={91} />, { user: testUser({ id: 91 }) });
  await user.click(screen.getByRole("button", { name: "New Encounter" }));
  const retry = await screen.findByRole("button", { name: "Retry party lookup" });
  await user.click(retry);

  await waitFor(() => expect(reads).toBe(2));
  expect(retry).toHaveFocus();
  second.resolve();
  await waitFor(() => expect(screen.getByRole("checkbox")).toHaveFocus());
});

test("leaving a saved encounter and starting another begins with an empty name", async () => {
  const user = userEvent.setup();
  server.use(
    http.get("/api/campaigns/11/party", () => json({ party: [] })),
    http.post("/api/dnd5e/encounters", () => json({ insertId: 303 })),
  );
  renderWithProviders(<List list={listed([])} userId={91} />, { user: testUser({ id: 91 }) });
  await user.click(screen.getByRole("button", { name: "New Encounter" }));
  await user.type(await screen.findByLabelText("Encounter name"), "Ford{Enter}");
  await user.click(await screen.findByRole("button", { name: "Leave saved and start another" }));

  const name = screen.getByLabelText("Encounter name");
  expect(name).toHaveValue("");
  expect(name).toHaveFocus();
});

describe("duplicating an ended fight", () => {
  const siege: DnD5eEncounterSummary = { ...ambush, id: 310, name: "Siege of the mill", phase: "ended" };
  const RECEIPT = "duplicateEncounter.91.11";
  const reviewed = (more: Partial<EncounterDuplicateReview> = {}): EncounterDuplicateReview => ({
    encounterId: siege.id, campaignId: campaign.id, name: siege.name, description: "", location: "",
    field: [{ name: "Mira", count: 1 }, { name: "Guard", count: 2 }], reserve: [{ name: "Archer", count: 3 }],
    reminders: [{ text: "Sound the horn", round: 3, repeat: false, count: null, side: "start" }, { text: "Rain", round: 1, repeat: true, count: 12, side: "end" }],
    review: "first", ...more,
  });
  const receipt = () => JSON.parse(sessionStorage.getItem(RECEIPT) ?? "null") as unknown;

  /** `reviews` answers each read in turn, the last one from then on. `reply` answers each POST. */
  function mill({ reviews = [reviewed()], reply = () => json({ insertId: 777 }, 201), summaries = [siege], selection }: {
    reviews?: (EncounterDuplicateReview | number)[];
    reply?: (count: number) => Response | Promise<Response>;
    summaries?: DnD5eEncounterSummary[];
    selection?: PlayerSelectionState;
  } = {}) {
    const sent: unknown[] = [];
    const others: string[] = [];
    let reads = 0;
    const onOpen = vi.fn();
    const onCreated = vi.fn();
    server.use(
      http.get("/api/dnd5e/encounters/310/duplicate", () => {
        const next = reviews[Math.min(reads++, reviews.length - 1)];
        return typeof next === "number" ? apiError(next, "Only an ended fight can be duplicated.") : json(next);
      }),
      http.post("/api/dnd5e/encounters/310/duplicate", async ({ request }) => { sent.push(await request.json()); return reply(sent.length); }),
      http.post("/api/dnd5e/encounters", ({ request }) => { others.push(request.url); return json({ insertId: 1 }); }),
      http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [{ ...siege, id: 777, name: "Copy of Siege of the mill", phase: "setup" }, siege, ambush] })),
    );
    const Shown = ({ isShown = true }: { isShown?: boolean }) => <EncounterListView system="dnd5e" campaign={campaign} setSystem={vi.fn()}
      onOpen={onOpen} onCreated={onCreated} onLibraryCreated={onCreated} list={listed(summaries, selection)} place={useEncounterListPlace()}
      userId={91} isGm showStats={false} isShown={isShown} />;
    const view = renderWithProviders(<Shown />, { user: testUser({ id: 91 }) });
    return { sent, onOpen, onCreated, others, reads: () => reads, show: (isShown: boolean) => view.rerender(<Shown isShown={isShown} />),
      remount: () => { view.rerender(<></>); view.rerender(<Shown />); }, queryClient: view.queryClient };
  }
  const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
    const group = screen.getByRole("button", { name: /^Ended/ });
    if (group.getAttribute("aria-expanded") === "false") await user.click(group);
    await user.click(screen.getByRole("button", { name: `More actions for ${siege.name}` }));
    await user.click(await screen.findByRole("menuitem", { name: "Duplicate…" }));
    return within(await screen.findByRole("dialog", { name: /^Duplicate / }));
  };
  const ready = async (dialog: ReturnType<typeof within>) => {
    await waitFor(() => expect(dialog.getByRole("button", { name: "Duplicate" })).toBeEnabled());
    return dialog.getByRole("button", { name: "Duplicate" });
  };

  test("is offered by click and right click on a fight whose stored phase is ended, also the pinned one, and on no other", async () => {
    const user = userEvent.setup();
    const pinned = { ...siege, id: 311, name: "Last stand" };
    const rows = [siege, ambush, { ...ambush, id: 302, name: "Bridge", phase: "running" as const }, { ...ambush, id: 303, name: "Cave", phase: "setup" as const },
      // Its label says it is over. Its board does not.
      { ...ambush, id: 304, name: "Old", phase: null, status: "completed" as const }, pinned];
    mill({ summaries: rows, selection: { status: "selected", encounter: pinned, summary: pinned, phase: "ended" } });
    await user.click(screen.getByRole("button", { name: /^Other ended/ }));
    const offered: string[] = [];
    for (const { name } of rows) {
      const more = screen.getByRole("button", { name: `More actions for ${name}` });
      for (const target of [more, screen.getByRole("button", { name: name === pinned.name ? /as GM/ : new RegExp(`^(Open|Prepare) ${name}$`) })]) {
        await user.pointer({ target, keys: target === more ? "[MouseLeft]" : "[MouseRight]" });
        await screen.findByRole("menu");
        if (screen.queryByRole("menuitem", { name: "Duplicate…" })) offered.push(name);
        await user.keyboard("{Escape}");
      }
    }
    expect(offered).toEqual([siege.name, siege.name, pinned.name, pinned.name]);
  });

  test("shows the lineup with its name selected, and Cancel or Escape writes nothing and returns to the row", async () => {
    const user = userEvent.setup();
    const { sent, others } = mill();
    let dialog = await openMenu(user);
    const field = dialog.getByRole<HTMLInputElement>("textbox", { name: "Encounter name" });
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveValue("Copy of Siege of the mill");
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length]);
    await ready(dialog);
    expect(within(dialog.getByRole("region", { name: "On the field · 3" })).getAllByRole("listitem").map(item => item.textContent)).toEqual(["Mira", "Guard × 2"]);
    expect(within(dialog.getByRole("region", { name: "In reserve · 3" })).getByRole("listitem")).toHaveTextContent("Archer × 3");
    expect(dialog.getByText("This is the lineup as the fight ended. Anyone who fell is back on the field.")).toBeVisible();
    expect(dialog.getByText("Copied with today’s character sheets and campaign settings. HP changes, initiative, effects and notes stay behind.")).toBeVisible();
    expect(dialog.getByRole("checkbox", { name: "Bring planned reminders (2)" })).not.toBeChecked();
    expect(within(dialog.getByRole("list", { name: "Planned reminders" })).getAllByRole("listitem").map(item => item.textContent)).toEqual([
      "Round 3 · Start of round · Sound the horn", "Round 1 · Initiative 12 · End · Every round · Rain"]);
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    const row = screen.getByRole("button", { name: `More actions for ${siege.name}` }).closest("li");
    await waitFor(() => expect(row).toContainElement(document.activeElement as HTMLElement));

    // From a right click too.
    await user.pointer({ target: screen.getByRole("button", { name: `Open ${siege.name}` }), keys: "[MouseRight]" });
    await user.click(await screen.findByRole("menuitem", { name: "Duplicate…" }));
    dialog = within(await screen.findByRole("dialog"));
    await waitFor(() => expect(dialog.getByRole("textbox")).toHaveFocus());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(row).toContainElement(document.activeElement as HTMLElement));
    expect(sent).toEqual([]);
    expect(others).toEqual([]);
    expect(receipt()).toBeNull();
  });

  test("one confirmation sends the reviewed choice once and opens the copy plainly", async () => {
    const user = userEvent.setup();
    const reply = Promise.withResolvers<void>();
    const { sent, onOpen, onCreated, others } = mill({ reply: async () => { await reply.promise; return json({ insertId: 777 }, 201); } });
    const dialog = await openMenu(user);
    await ready(dialog);
    await user.click(dialog.getByRole("checkbox"));
    await user.click(dialog.getByRole("textbox"));
    await user.keyboard("{Enter>3/}{Escape}");
    await user.dblClick(dialog.getByRole("button", { name: "Duplicate" }));
    expect(dialog.getByRole("button", { name: "Duplicate" })).toBeDisabled();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(receipt()).toEqual({ sourceId: 310, sourceName: siege.name, name: "Copy of Siege of the mill" });
    await act(async () => reply.resolve());
    await waitFor(() => expect(onOpen.mock.calls).toEqual([[777]]));
    expect(sent).toEqual([{ campaignId: 11, name: "Copy of Siege of the mill", review: "first", includeReminders: true }]);
    // Neither arrival step of the other creations, and it waits for its join.
    expect(onCreated).not.toHaveBeenCalled();
    expect(others).toEqual([]);
    expect(receipt()).toMatchObject({ encounterId: 777 });
  });

  test("an overlong suggestion stays for correction, and its fixed name is what is sent", async () => {
    const user = userEvent.setup();
    const name = "🦉".repeat(128);
    const { sent } = mill({ reviews: [reviewed({ name })] });
    const dialog = await openMenu(user);
    await ready(dialog);
    const field = dialog.getByRole("textbox");
    expect(field).toHaveValue(`Copy of ${name}`);
    await user.click(field);
    await user.keyboard("{Enter}");
    expect(dialog.getByRole("alert")).toHaveTextContent(/128/);
    expect(field).toHaveValue(`Copy of ${name}`);
    expect(sent).toEqual([]);
    await user.clear(field);
    await user.type(field, "Owls{Enter}");
    await waitFor(() => expect(sent).toMatchObject([{ name: "Owls" }]));
  });

  test("a fight that cannot be copied says why, and broken links hold back only the reminders", async () => {
    const user = userEvent.setup();
    const { sent } = mill({ reviews: [409, reviewed({ blocked: "No longer available: Archer." }), reviewed({ remindersBlocked: "Ambush was split." })] });
    let dialog = await openMenu(user);
    expect(await dialog.findByRole("alert")).toHaveTextContent("Only an ended fight can be duplicated.");
    await user.click(dialog.getByRole("button", { name: "Check again" }));
    expect(await dialog.findByText("No longer available: Archer.")).toBeVisible();
    expect(dialog.getByRole("button", { name: "Duplicate" })).toBeDisabled();
    await user.type(dialog.getByRole("textbox"), "{Enter}");
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    dialog = await openMenu(user);
    await user.click(await ready(dialog));
    expect(sent).toEqual([expect.objectContaining({ includeReminders: false })]);
  });

  test("a changed fight is read again and needs a second confirmation, with the draft kept", async () => {
    // As in a browser, the answer is slow enough for the dialog to know its receipt, and the dialog can paint before
    // it is told that the receipt is gone.
    notifyManager.setScheduler(callback => setTimeout(callback, 30));
    onTestFinished(() => notifyManager.setScheduler(defaultScheduler));
    const user = userEvent.setup();
    const { sent, onOpen } = mill({
      reviews: [reviewed(), reviewed({ review: "second", field: [{ name: "Mira", count: 1 }] })],
      reply: async count => {
        await delay(80);
        return count === 1 ? apiError(409, "Changed") : json({ insertId: 777 }, 201);
      },
    });
    const dialog = await openMenu(user);
    await ready(dialog);
    const field = dialog.getByRole("textbox");
    await user.clear(field);
    // Enter is still held when the second lineup arrives.
    await user.type(dialog.getByRole("textbox"), "Second wave{Enter>}");
    const notice = await dialog.findByText("The fight changed. Check the lineup again.");
    expect(notice).toBeVisible();
    await dialog.findByRole("region", { name: "On the field · 1" });
    await waitFor(() => expect(notice).toHaveFocus());
    await ready(dialog);
    await user.keyboard("{Enter>3/}");
    // The same form stood there all along. A recovery view in between would have put a Close button under that key.
    expect(dialog.getByRole("textbox")).toBe(field);
    expect(field).toHaveValue("Second wave");
    expect(receipt()).toBeNull();
    expect(sent).toHaveLength(1);
    await user.click(await ready(dialog));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(777));
    expect(sent).toMatchObject([{ review: "first" }, { review: "second", name: "Second wave" }]);
  });

  test("a confirmation while offline is sent at once or not at all, never kept for a later sign-in", async () => {
    const user = userEvent.setup();
    const { sent } = mill({ reply: () => HttpResponse.error() });
    const button = await ready(await openMenu(user));
    act(() => onlineManager.setOnline(false));
    try {
      await user.click(button);
      expect(await screen.findByText(/unconfirmed/)).toBeVisible();
      expect(sent).toHaveLength(1);
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    expect(sent).toHaveLength(1);
  });

  test.each([400, 404])("a %i leaves the draft and no receipt", async status => {
    const user = userEvent.setup();
    const { onOpen } = mill({ reply: () => apiError(status, "Refused") });
    const dialog = await openMenu(user);
    await user.click(await ready(dialog));
    expect(await dialog.findByRole("alert")).toHaveTextContent("Refused");
    expect(dialog.getByRole("textbox")).toHaveValue("Copy of Siege of the mill");
    expect(receipt()).toBeNull();
    await ready(dialog);
    expect(onOpen).not.toHaveBeenCalled();
  });

  test.each(["dropped", "500"])("a lost answer (%s) is settled by the GM in the refreshed list and never sent again", async how => {
    const user = userEvent.setup();
    const { sent, onOpen, remount } = mill({ reply: () => how === "500" ? apiError(500, "Broken") : HttpResponse.error() });
    await user.click(await ready(await openMenu(user)));
    const dialog = within(screen.getByRole("dialog"));
    expect(await dialog.findByRole("alert")).toHaveTextContent(/unconfirmed/);
    // The fight itself cannot be its copy.
    await waitFor(() => expect(dialog.getAllByRole("button", { name: /^Open #/ }).map(row => row.textContent?.match(/#\d+/)?.[0])).toEqual(["#777", "#301"]));
    expect(onOpen).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: /^Open #777/ }));
    expect(onOpen.mock.calls).toEqual([[777]]);
    // It was not joined, so the list still leads back to that one.
    remount();
    await user.click(screen.getByRole("button", { name: "Review duplicate" }));
    await user.click(await screen.findByRole("button", { name: "Open encounter #777" }));
    expect(onOpen.mock.calls).toEqual([[777], [777]]);
    expect(sent).toHaveLength(1);
  });

  test("starting over after a lost answer is explicit and returns to the draft", async () => {
    const user = userEvent.setup();
    const { sent } = mill({ reply: () => HttpResponse.error() });
    const dialog = await openMenu(user);
    await user.click(await ready(dialog));
    const back = await dialog.findByRole("button", { name: "Return to draft" });
    await waitFor(() => expect(back).toBeEnabled());
    await user.click(back);
    expect(await dialog.findByRole("textbox")).toHaveValue("Copy of Siege of the mill");
    await ready(dialog);
    expect(sent).toHaveLength(1);
    expect(receipt()).toBeNull();
  });

  test.each(["left the list", "signed out"])("a late answer opens nothing once the GM %s, and keeps the copy's ID", async how => {
    const user = userEvent.setup();
    const reply = Promise.withResolvers<void>();
    const { onOpen, show, queryClient } = mill({ reply: async () => { await reply.promise; return json({ insertId: 777 }, 201); } });
    await user.click(await ready(await openMenu(user)));
    await waitFor(() => expect(receipt()).not.toBeNull());
    if (how === "signed out") localStorage.setItem("sessionToken", "another");
    else show(false);
    await act(async () => reply.resolve());
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    await waitFor(() => expect(receipt()).toMatchObject({ encounterId: 777 }));
    expect(onOpen).not.toHaveBeenCalled();
  });

  test("a waiting copy belongs to one account and leaves the other creations free", async () => {
    sessionStorage.setItem("duplicateEncounter.92.11", JSON.stringify({ sourceId: 310, sourceName: siege.name, name: "Theirs", encounterId: 5 }));
    const user = userEvent.setup();
    const { remount } = mill();
    expect(screen.queryByRole("button", { name: "Review duplicate" })).toBeNull();
    await user.click(await ready(await openMenu(user)));
    await waitFor(() => expect(receipt()).toMatchObject({ encounterId: 777 }));
    remount();
    expect(screen.getByRole("button", { name: "Review duplicate" })).toBeVisible();
    expect(screen.getByRole("button", { name: "New Encounter" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Encounter library" })).toBeVisible();
  });
});
