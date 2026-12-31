import { act, fireEvent, screen } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { applyButton, chooseRecipients } from "src/test/effectRecipients.js";
import { LiveEncounter } from "../../LiveEncounter/LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const campaign = testCampaign({ id: 1 });
const encounter = {
  id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01",
} as const;
const scout: DnD5eEntityDetails = {
  templateId: 100, name: "Scout", role: "pc", controllerUserIds: [2], controllerRevision: 3,
  createdAt: "2026-01-01", source: "homebrew", imported: false, locallyEdited: false, ac: 15, hp: 10,
  speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
};
const seren = { ...scout, name: "Seren", templateId: 101 };
const socket = () => fakeSocket("/encounter");
afterEach(() => resetFakeSockets());
const button = (name: string) => screen.getByRole("button", { name });
const save = { ability: "wis", boundary: "end", anchor: "target", onSuccess: "endRecipient", onFailure: "continue" };
const effect = { kind: "library", id: 42, revision: 3, origin: "imported", preset: { name: "Sleep", reference: "Book",
  saves: [{ ...save, dc: { kind: "sourceDC" } }] } };

async function board(firstRead?: () => Promise<Response>) {
  installLayoutApis();
  installMatchMedia(1440);
  const snapshot = state(9, { id: 7, currentTurn: 0, initiativeOrder: [0, 4],
    entityStates: [entity({ instanceId: 0, templateId: 101 }), entity({ instanceId: 4, templateId: 100 })] });
  server.use(
    // The GM inspector opens the selected PC's sheet by itself; these tests do not read it.
    http.get("/api/dnd5e/entities/:id/pc-sheet", () => HttpResponse.json({ error: "No sheet" }, { status: 404 })),
    http.get("/api/dnd5e/effects", () => json([effect])),
    http.get("/api/dnd5e/effects/suggestions/:id", ({ params }) =>
      json([{ effect, matchedSources: [], snapshot: { saves: [{ ...save, dc: params.id === "101" ? 17 : 12 }] } }])),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [scout, seren] })),
    http.get("/api/dnd5e/encounters/7/history", () => json({
      encounterId: 7, version: snapshot.version, phase: "running", runId: "fight", entries: [], nextCursor: null,
    })),
  );
  if (firstRead) server.use(http.get("/api/dnd5e/effects/suggestions/101", firstRead, { once: true }));
  socket().autoAck("pc-sheet:watch", () => ({ success: true }));
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  renderWithProviders(
    <KeyboardShortcutsProvider>
      <LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm />
    </KeyboardShortcutsProvider>,
    { route: "/encounter-manager/1/7", campaigns: [campaign], user: testUser({ id: 1, isGm: true }) },
  );
  const user = userEvent.setup();
  await user.click(await screen.findByLabelText("Conditions and effects for Seren"));
  if (!firstRead) await screen.findByText(/^Suggested for/);
  return user;
}

const pickSleep = async (user: UserEvent) => {
  await user.click(screen.getAllByText("Sleep")[0]);
  expect(screen.getByLabelText("WIS DC")).toHaveValue(17);
};

test("a new source keeps what was changed and gives everything else its own value", async () => {
  const user = await board();
  await pickSleep(user);
  await user.click(screen.getByText("Adjust tracking for this use"));
  await user.selectOptions(screen.getByRole("combobox", { name: "Duration" }), "rounds");
  await user.selectOptions(screen.getByLabelText("Effect source"), "4");
  await vi.waitFor(() => expect(screen.getByLabelText("WIS DC")).toHaveValue(12));
  expect(screen.getByRole("combobox", { name: "Duration" })).toHaveValue("rounds");
  fireEvent.change(screen.getByLabelText("WIS DC"), { target: { value: "19" } });
  await user.selectOptions(screen.getByLabelText("Effect source"), "0");
  await vi.waitFor(() => expect(screen.getByLabelText("WIS DC")).toHaveValue(19));
  expect(screen.getByRole("combobox", { name: "Duration" })).toHaveValue("rounds");
});

test("an effect the new source has no use of leaves its name and timing for a one-off", async () => {
  const user = await board();
  const own = { ...effect, id: 77, preset: { name: "Own hymn", duration: { kind: "rounds", count: 4, anchor: "source", boundary: "end" } } };
  server.use(http.get("/api/dnd5e/effects/suggestions/101", () => json([{ effect: own, matchedSources: [], snapshot: { saves: [] } }])));
  await user.click(button("Refresh"));
  await user.click(await screen.findByText("Own hymn"));
  await user.selectOptions(screen.getByLabelText("Effect source"), "4");
  expect(await screen.findByText(/Own hymn is not available for this source/)).toBeVisible();
  await user.click(button("use its name and timing as a one-off"));
  expect(screen.getByLabelText("Effect name")).toHaveValue("Own hymn");
  expect(screen.getByLabelText("Rounds")).toHaveValue(4);
});

test("while a new source cannot be read the effect is kept, and nothing can be applied", async () => {
  const user = await board();
  await pickSleep(user);
  server.use(http.get("/api/dnd5e/effects/suggestions/100", () => HttpResponse.json({ error: "Down" }, { status: 500 }), { once: true }));
  await user.selectOptions(screen.getByLabelText("Effect source"), "4");
  expect(await screen.findByText(/Could not check what this source may use. Sleep is kept/, {}, { timeout: 8000 })).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Apply to/ })).toBeNull();
  await user.click(button("Try again"));
  await vi.waitFor(() => expect(screen.getByLabelText("WIS DC")).toHaveValue(12));
  expect(applyButton()).toBeEnabled();
}, 15_000);

test("changing recipients keeps the casting PC, switching casters replaces DC and revoked access blocks review", async () => {
  const user = await board();
  await user.click(screen.getAllByText("Sleep")[0]);
  expect(screen.getByLabelText("WIS DC")).toHaveValue(17);
  await chooseRecipients(user, { add: ["4"], skip: ["Seren"] });
  expect(screen.getByLabelText("WIS DC")).toHaveValue(17);
  await user.selectOptions(screen.getByLabelText("Effect source"), "4");
  await vi.waitFor(() => expect(screen.getByLabelText("WIS DC")).toHaveValue(12));
  server.use(http.get("/api/dnd5e/effects/suggestions/100", () => json([])));
  act(() => socket().serverEmit("pc-sheet:changed", { reason: "sheet" }));
  await screen.findByText(/Effect or source changed/);
  expect(screen.queryByLabelText("WIS DC")).toBeNull();
});

test("disconnect removes the private review until a new watch is admitted", async () => {
  const user = await board();
  await user.click(screen.getAllByText("Sleep")[0]);
  expect(screen.getByLabelText("WIS DC")).toHaveValue(17);
  act(() => socket().serverDisconnect());
  expect(screen.queryByLabelText("WIS DC")).toBeNull();
});

test("character defaults preserve clears, hide beats pin and reset deletes only the actor choice", async () => {
  const user = await board();
  const path = "/api/dnd5e/effects/42/preferences/101";
  const overrides = { concentration: false, saves: [], reference: null };
  let choice: { pinned?: boolean; hidden?: boolean; overrides: typeof overrides } | null = { pinned: true, overrides };
  const writes: unknown[] = [];
  server.use(
    http.get(path, () => json(choice)),
    http.put(path, async ({ request }) => {
      const body = await request.json() as { choice: typeof choice };
      writes.push([new URL(request.url).search, body]);
      choice = body.choice;
      return new HttpResponse(null, { status: 204 });
    }),
    http.get("/api/dnd5e/effects/suggestions/101", () => json(choice?.hidden ? [] : [{ effect, choice, snapshot: { saves: [] } }])),
  );
  await user.click(button("Customize for Seren"));
  await user.selectOptions(screen.getByLabelText("Catalog effect"), "42");
  await user.click(await screen.findByLabelText("Hide from suggestions"));
  await user.click(button("Save for character"));
  await screen.findByText("Character preferences saved.");
  expect(writes).toEqual([["?campaignId=1", { choice: { hidden: true, pinned: true, overrides } }]]);
  await user.click(button("Back to library"));
  expect(screen.queryByText(/^Suggested for/)).toBeNull();
  await user.click(button("Customize for Seren"));
  await user.click(await screen.findByRole("button", { name: "Reset character preferences" }));
  await screen.findByText("Character preferences saved.");
  expect(writes.at(-1)).toEqual(["?campaignId=1", { choice: null }]);
  expect(socket().emitsOf("encounter:request")).toEqual([]);
});

test("only a changed save needs its DC again, and no live change writes character preferences", async () => {
  const user = await board();
  await user.click(screen.getAllByText("Sleep")[0]);
  expect(screen.getByLabelText("WIS DC")).toHaveValue(17);
  await user.click(screen.getByText("Adjust tracking for this use"));
  await user.click(screen.getByLabelText("Concentration"));
  expect(screen.getByLabelText("WIS DC")).toHaveValue(17);
  expect(applyButton()).toBeEnabled();
  await user.click(screen.getByLabelText(/Override saves/));
  expect(screen.getByLabelText("WIS DC")).toHaveValue(null);
  expect(applyButton()).toBeDisabled();
  await user.click(button("Back to library"));
  await user.click(screen.getAllByText("Sleep")[0]);
  expect(screen.getByLabelText("WIS DC")).toHaveValue(17);
});

test.each(["sheet", "reconnect"])("%s during initial load requires fresh suggestions before review", async reason => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const result = (dc: number) => json([{ effect, matchedSources: [], snapshot: { saves: [{ ...save, dc }] } }]);
  const user = await board(async () => {
    started.resolve();
    await release.promise;
    return result(17);
  });
  await started.promise;
  const fresh = Promise.withResolvers<void>();
  server.use(http.get("/api/dnd5e/effects/suggestions/101", async () => {
    await fresh.promise;
    return result(12);
  }));
  act(() => {
    if (reason === "sheet") socket().serverEmit("pc-sheet:changed", { reason });
    else {
      socket().serverDisconnect();
      socket().serverConnect();
    }
  });
  await act(async () => release.resolve());
  expect(screen.queryByText(/^Suggested for/)).toBeNull();
  fresh.resolve();
  await screen.findByText(/^Suggested for/);
  await user.click(screen.getAllByText("Sleep")[0]);
  expect(screen.getByLabelText("WIS DC")).toHaveValue(12);
});

test("a refresh and rejected save preserve the draft for retry until access is revoked", async () => {
  const user = await board();
  const path = "/api/dnd5e/effects/42/preferences/101";
  const writes: unknown[] = [];
  const reread = Promise.withResolvers<void>();
  server.use(
    http.get(path, async () => {
      if (writes.length === 1) await reread.promise;
      return json(null);
    }),
    http.put(path, async ({ request }) => {
      writes.push(await request.json());
      return writes.length === 1 ? HttpResponse.json({ message: "Try again" }, { status: 400 })
        : new HttpResponse(null, { status: 204 });
    }),
  );
  await user.click(button("Customize for Seren"));
  await user.selectOptions(screen.getByLabelText("Catalog effect"), "42");
  await user.click(await screen.findByLabelText("Pin"));
  const release = Promise.withResolvers<void>();
  server.use(http.get("/api/dnd5e/effects", async () => {
    await release.promise;
    return json([effect]);
  }));
  const changed = () => act(() => socket().serverEmit("pc-sheet:changed", { reason: "sheet" }));
  changed();
  await screen.findByText("Checking access…");
  expect(screen.queryByLabelText("Pin")).toBeNull();
  release.resolve();
  expect(await screen.findByLabelText("Pin")).toBeChecked();
  await user.click(button("Save for character"));
  await screen.findByText("Checking defaults…");
  expect(screen.queryByLabelText("Pin")).toBeNull();
  reread.resolve();
  await screen.findByText("Try again");
  expect(screen.getByLabelText("Pin")).toBeChecked();
  await user.click(button("Save for character"));
  await screen.findByText("Character preferences saved.");
  expect(writes).toEqual([{ choice: { pinned: true } }, { choice: { pinned: true } }]);
  await user.click(screen.getByLabelText("Hide from suggestions"));
  expect(screen.getByLabelText("Hide from suggestions")).toBeChecked();
  socket().autoAck("pc-sheet:watch", () => ({ success: false, unavailable: true, error: "Unavailable" }));
  changed();
  await screen.findByText("Character preferences unavailable.");
  expect(screen.queryByLabelText("Hide from suggestions")).toBeNull();
  socket().autoAck("pc-sheet:watch", () => ({ success: true }));
  await user.click(button("Refresh"));
  expect(await screen.findByLabelText("Hide from suggestions")).not.toBeChecked();
});

test("a denied preference reread discards the rejected draft before access returns", async () => {
  const user = await board();
  const path = "/api/dnd5e/effects/42/preferences/101";
  server.use(http.get(path, () => json(null)));
  await user.click(button("Customize for Seren"));
  await user.selectOptions(screen.getByLabelText("Catalog effect"), "42");
  await user.click(await screen.findByLabelText("Pin"));
  server.use(
    http.put(path, () => new HttpResponse(null, { status: 404 })),
    http.get(path, () => new HttpResponse(null, { status: 404 }), { once: true }),
  );
  await user.click(button("Save for character"));
  await user.click(await screen.findByRole("button", { name: "Retry" }));
  expect(await screen.findByLabelText("Pin")).not.toBeChecked();
});

test("a vitals signal neither re-keys nor refetches suggestions, while a sheet change does", async () => {
  const user = await board();
  let reads = 0;
  server.use(http.get("/api/dnd5e/effects/suggestions/101", () => {
    reads++;
    return json([{ effect, matchedSources: [], snapshot: { saves: [{ ...save, dc: 17 }] } }]);
  }));
  act(() => socket().serverEmit("pc-sheet:changed", { reason: "live-vitals" }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(reads).toBe(0);
  expect(screen.getByText(/^Suggested for/)).toBeInTheDocument();
  expect(user).toBeDefined();
  act(() => socket().serverEmit("pc-sheet:changed", { reason: "sheet" }));
  await vi.waitFor(() => expect(reads).toBe(1));
  await screen.findByText(/^Suggested for/);
});
