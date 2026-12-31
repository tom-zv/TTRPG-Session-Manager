import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { resolveEncounterSettings } from "shared/domain/encounters/dnd5e/settings.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { boundNeris } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";
import { turnLabel } from "src/test/turnLabel.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { applyButton, chooseRecipients } from "src/test/effectRecipients.js";
import { LiveEncounter } from "../LiveEncounter/LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
const socket = () => fakeSocket("/encounter");
afterEach(() => {
  vi.useRealTimers();
  resetFakeSockets();
});

const details = {
  id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01",
} as const;
const pc = { ...boundNeris.entity, name: "Seren", controllerUserIds: [2], controllerRevision: 3 };
const archer = { ...pc, name: "Archer", templateId: 202, role: "creature", ac: 27,
  conditionImmunities: [{ conditionName: "Prone", conditionNote: "Secret protection" }] };
const effect = { kind: "library", id: 42, origin: "imported", revision: 1, preset: { name: "Breeze" } };
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const select = (name: string) => screen.getByRole("checkbox", { name: "Select " + name });

async function board() {
  installLayoutApis();
  installMatchMedia(390, { pointer: "coarse" });
  const snapshot = state(4, {
    id: 7, version: 4, initiativeOrder: [0, 1, 2],
    settings: resolveEncounterSettings({ visibility: { monsterHp: "hidden" } }),
    entityStates: [
      entity({ instanceId: 0, templateId: pc.templateId }),
      ...[1, 2, 3].map(id => entity({ instanceId: id, templateId: 202, hidden: id === 2, inReserve: id === 3,
        currentHp: 93, maxHp: 105, tempHp: 26, privateLabel: "Secret name",
        displayName: "Archer " + id, displayNameSource: "automatic" })),
    ],
    roster: {
      version: 1, nextGroupId: 2, lastCopyNumber: { 202: 3 },
      groups: [{ id: 1, memberIds: [1, 2], name: "Secret squad", initiative: 20, initiativeEntered: true, rollerId: 1 }],
      schedule: { actNext: ["group:1"], remaining: [] },
    },
  });
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, archer] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [pc] })),
    http.get("/api/dnd5e/encounters/7/history", () => json({
      encounterId: 7, version: 4, phase: "running", runId: "fight", entries: [], nextCursor: null,
    })),
    http.get("/api/dnd5e/effects", () => json([effect])),
    http.get("/api/dnd5e/effects/suggestions/:id", () => json([{ effect, matchedSources: [], snapshot: { saves: [] } }])),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  socket().autoAck("pc-sheet:watch", () => ({ success: true }));
  renderWithProviders(<KeyboardShortcutsProvider>
    <LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm={false} playerBoard={{ details }} />
  </KeyboardShortcutsProvider>, {
    user: testUser({ id: 2, isGm: false }), campaigns: [testCampaign({ id: 1 })], route: "/encounter-manager/1",
  });
  await screen.findByRole("button", { name: /^My Sheet/i });
  return userEvent.setup();
}

test("holding a row selects it once, suppresses the following click and leaves ordinary taps usable", async () => {
  const user = await board();
  const target = screen.getByRole("heading", { name: "Archer" });
  vi.useFakeTimers();
  const down = () => fireEvent.pointerDown(target, { pointerType: "touch", button: 0, isPrimary: true });
  down();
  fireEvent.pointerCancel(target);
  act(() => vi.advanceTimersByTime(600));
  expect(select("Archer")).not.toBeChecked();
  down();
  act(() => vi.advanceTimersByTime(600));
  fireEvent.pointerUp(target);
  fireEvent.click(target, { detail: 1 });
  vi.useRealTimers();
  expect(select("Archer")).toBeChecked();
  expect(screen.queryByRole("dialog")).toBeNull();
  // Selecting goes on with ordinary taps until Done. After that a tap opens the row again.
  await user.click(select("Seren"));
  expect(screen.getByRole("group", { name: "Board selection" })).toHaveTextContent("2 selected");
  await user.click(button("Done selecting, 2 selected"));
  await user.click(target);
  expect(within(screen.getByRole("dialog", { name: "Archer" })).getByRole("group", { name: "Actions for Archer" })).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(select("Archer")).toBeChecked();
  await user.keyboard("{Escape}");
  expect(select("Archer")).not.toBeChecked();
});

test.each(["the list scrolls", "the finger moves"])("a hold chooses nobody once %s", async how => {
  await board();
  const target = screen.getByRole("heading", { name: "Archer" });
  vi.useFakeTimers();
  fireEvent.pointerDown(target, { pointerType: "touch", button: 0, isPrimary: true, clientX: 5, clientY: 5 });
  if (how === "the list scrolls") fireEvent.scroll(target.parentElement!);
  else fireEvent.pointerMove(target, { pointerType: "touch", isPrimary: true, clientX: 5, clientY: 25 });
  act(() => vi.advanceTimersByTime(600));
  vi.useRealTimers();
  expect(select("Archer")).not.toBeChecked();
});

test("changing recipients preserves the actor, selection and focus without showing concealed stats or granting a mixed turn", async () => {
  const user = await board();
  expect(screen.getByText(turnLabel("You're next", "Archer"))).toBeVisible();
  await user.click(select("Seren"));
  await user.click(select("Archer"));
  const launch = button("Effect");
  await user.click(launch);
  expect(screen.getByRole("dialog")).toHaveTextContent("2 targets");
  await chooseRecipients(user, { skip: ["Seren"] });
  expect(screen.getByLabelText("Effect source")).toHaveDisplayValue("Seren");
  expect(document.body).not.toHaveTextContent(/Secret|Archer [123]|93|105|26|27|⚠/);
  await user.click(button("Prone"));
  // Choosing only opens the review. Nothing goes out until the player applies it.
  expect(socket().emitsOf("encounter:request")).toHaveLength(0);
  await user.click(applyButton());
  await waitFor(() => expect(launch).toHaveFocus());
  expect(socket().emitsOf("encounter:request")).toMatchObject([[{
    requestedEvents: [{ type: "effect", values: { source: 0, targets: [{ instanceId: 1 }] } }],
  }]]);
  expect(select("Seren")).toBeChecked();
  expect(select("Archer")).toBeChecked();
  expect(document.body).not.toHaveTextContent(/Secret|93|105|26|27/);
  act(() => socket().serverEmit("encounter:operation", { encounterId: 7, operationId: "turn", version: 5,
    createdAt: details.createdAt, appliedEvents: [{ type: "nextTurn", values: {} }] }));
  await screen.findByText(turnLabel("Your turn", "Archer"));
  expect(screen.queryByRole("button", { name: "End My Turn" })).toBeNull();
});

test("the picker drops stale private suggestions on a sheet signal and disconnect and rejects a revoked watch", async () => {
  const user = await board();
  await user.click(screen.getByRole("heading", { name: "Archer" }));
  await user.click(button("Effect"));
  await screen.findByText(/^Suggested for/);
  const fresh = Promise.withResolvers<void>();
  server.use(http.get("/api/dnd5e/effects/suggestions/:id", async () => {
    await fresh.promise;
    return json([{ effect, matchedSources: [], snapshot: { saves: [] } }]);
  }));
  act(() => socket().serverEmit("pc-sheet:changed", { reason: "sheet" }));
  await waitFor(() => expect(screen.queryByText(/^Suggested for/)).toBeNull());
  fresh.resolve();
  await screen.findByText(/^Suggested for/);
  act(() => socket().serverDisconnect());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // The unsent effect is retired with the drop and the player is told, so nothing private is left to come back.
  expect(await screen.findByText("Reconnecting… Unsent actions canceled.")).toBeVisible();
  socket().autoAck("pc-sheet:watch", () => ({ success: false, unavailable: true, error: "Unavailable" }));
  act(() => socket().serverConnect());
  await waitFor(() => expect(screen.queryByText(/^Reconnecting/)).toBeNull());
  expect(screen.queryByText("Library")).toBeNull();
  expect(screen.queryByText(/^Suggested for/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Customize for Seren" })).toBeNull();
  expect(socket().emitsOf("encounter:request")).toHaveLength(0);
});

test("a failed personal save preserves the draft until the source loses control", async () => {
  const path = "/api/dnd5e/effects/42/preferences/" + pc.templateId;
  const user = await board();
  server.use(http.get(path, () => json(null)), http.put(path, () => apiError(400, "Try again")));
  await user.click(button("Conditions and effects for Archer"));
  await user.click(await screen.findByRole("button", { name: "Customize for Seren" }));
  await user.selectOptions(screen.getByLabelText("Catalog effect"), "42");
  await user.click(await screen.findByLabelText("Pin"));
  await user.click(button("Save for character"));
  await screen.findByText(/Try again/);
  expect(screen.getByLabelText("Pin")).toBeChecked();
  server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [{ ...pc, controllerUserIds: [] }, archer] })));
  act(() => socket().serverEmit("encounter:templateUpdated", { templateId: pc.templateId }));
  await waitFor(() => expect(screen.queryByLabelText("Pin")).toBeNull());
  expect(within(screen.getByRole("dialog")).getByRole("alert")).toHaveTextContent(/available source/);
});

/** Sends an effect from the picker, gets no answer, loses the connection for a moment and reviews what is left. */
async function loseEffect(from: "Suggested" | "Library") {
  const user = await board();
  if (from === "Library") server.use(http.get("/api/dnd5e/effects/suggestions/:id", () => json([])));
  await user.click(screen.getByRole("heading", { name: "Archer" }));
  await user.click(button("Effect"));
  const group = await screen.findByRole("group", { name: from === "Library" ? "All effects" : /^Suggested for/ });
  await user.click(await within(group).findByRole("button", { name: "Breeze" }));
  let answer!: (error: Error) => void;
  vi.spyOn(socket(), "timeout").mockReturnValueOnce({ emit: (event, ...args) => {
    answer = args.pop() as typeof answer;
    return socket().emit(event, ...args);
  } });
  await user.click(applyButton());
  const [[first]] = socket().emitsOf("encounter:request");
  await act(async () => answer(new Error("operation has timed out")));
  await screen.findByRole("button", { name: "Review again" });
  act(() => socket().serverDisconnect());
  act(() => socket().serverConnect());
  await waitFor(() => expect(screen.queryByText(/^Reconnecting/)).toBeNull());
  await user.click(await screen.findByRole("button", { name: "Review again" }));
  await waitFor(() => expect(document.body).not.toHaveFocus());
  return { user, first: first as { requestedEvents: object[] } };
}
const sentAgain = async (first: { requestedEvents: object[] }) => {
  await waitFor(() => expect(socket().emitsOf("encounter:request")).toHaveLength(2));
  expect(socket().emitsOf("encounter:request")[1][0]).toMatchObject({ requestedEvents: first.requestedEvents });
};

test("an effect from the library without an answer is still chosen after a drop", async () => {
  const { user, first } = await loseEffect("Library");
  expect(screen.queryByText(/could not be kept/)).toBeNull();
  await user.click(applyButton());
  await sentAgain(first);
});

test("an effect the character's sheet suggested has to be chosen again after a drop, and the player is told", async () => {
  const { user, first } = await loseEffect("Suggested");
  expect(screen.getByText("The chosen effect could not be kept. Choose it again.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Apply to/ })).toBeNull();
  await screen.findByText(/^Suggested for/);
  await user.click(screen.getAllByRole("button", { name: "Breeze" })[0]);
  expect(screen.queryByText(/could not be kept/)).toBeNull();
  await user.click(applyButton());
  await sentAgain(first);
});
