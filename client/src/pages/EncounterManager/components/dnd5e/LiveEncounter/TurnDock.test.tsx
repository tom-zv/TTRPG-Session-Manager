import { act, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { LiveEncounter } from "./LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
afterEach(() => resetFakeSockets());

test("T and the turn button both require explicit defer and keep the review open over an unrelated change", async () => {
  installLayoutApis();
  installMatchMedia(1440);
  const user = userEvent.setup();
  const board = normalizeDnD5eEncounterState(state(1, { id: 7 }));
  board.effects = changeEffects(board.effects!, board, {
    type: "apply", source: "manual", targets: [{ instanceId: 0 }],
    preset: { name: "Binding", saves: [{ ability: "wis", dc: { kind: "manual" }, anchor: "target", boundary: "end",
      onSuccess: "endRecipient", onFailure: "continue" }] },
  })!;
  server.use(
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [
      { id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active" },
    ] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [{
      templateId: 100, name: "Scout", role: "creature", controllerUserIds: [], controllerRevision: 3,
      hp: 10, ac: 15, speeds: { walk: 30 }, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
    }] })),
    http.get("/api/dnd5e/encounters/7/history", () => json({
      encounterId: 7, version: board.version, phase: "running", runId: "fight", entries: [], nextCursor: null,
    })),
  );
  const socket = fakeSocket("/encounter");
  socket.autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(board) }));
  socket.autoAck("encounter:leave", () => ({ success: true }));
  socket.autoAck("encounter:request", () => ({ success: true }));
  renderWithProviders(
    <KeyboardShortcutsProvider>
      <LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm />
    </KeyboardShortcutsProvider>,
    { route: "/encounter-manager/1/7", campaigns: [testCampaign({ id: 1 })], user: testUser({ id: 1, isGm: true }) },
  );
  const next = await screen.findByRole("button", { name: /Next Turn/ });
  await waitFor(() => expect(next).toBeEnabled());
  await user.keyboard("t");
  expect(await screen.findByRole("button", { name: "Back" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  expect(next).toHaveFocus();
  await user.click(next);
  act(() => socket.serverEmit("encounter:operation", { encounterId: 7, version: 1, operationId: "changed",
    appliedEvents: [{ type: "damage", values: { targetId: 0, amount: 1 } }] }));
  await screen.findByText("9");
  expect(socket.emitsOf("encounter:request")).toHaveLength(0);
  expect(screen.getByText("1 save to Pending")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Defer 1 & advance to Scout" }));
  expect(socket.emitsOf("encounter:request").map(args => args[0])).toMatchObject([{ baseVersion: 1,
    requestedEvents: [{ type: "advanceTurn", values: {
      pendingIds: [String(board.effects.nextId + 1)], defer: true,
      controllers: [{ controllerUserIds: [], controllerRevision: 3 }],
    } }],
  }]);
});

test("Next Turn pressed with Enter has the keyboard again once it is enabled", async () => {
  installLayoutApis();
  installMatchMedia(1440);
  const user = userEvent.setup();
  const board = normalizeDnD5eEncounterState(state(2, { id: 7 }));
  server.use(
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [
      { id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active" },
    ] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [100, 101].map(templateId => ({
      templateId, name: `Scout ${templateId}`, role: "creature", controllerUserIds: [], controllerRevision: 3,
      hp: 10, ac: 15, speeds: { walk: 30 }, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
    })) })),
    http.get("/api/dnd5e/encounters/7/history", () => json({
      encounterId: 7, version: board.version, phase: "running", runId: "fight", entries: [], nextCursor: null,
    })),
  );
  const socket = fakeSocket("/encounter");
  socket.autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(board) }));
  socket.autoAck("encounter:leave", () => ({ success: true }));
  renderWithProviders(
    <KeyboardShortcutsProvider>
      <LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm />
    </KeyboardShortcutsProvider>,
    { route: "/encounter-manager/1/7", campaigns: [testCampaign({ id: 1 })], user: testUser({ id: 1, isGm: true }) },
  );
  const next = await screen.findByRole("button", { name: /Next Turn/ });
  await waitFor(() => expect(next).toBeEnabled());
  next.focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(next).toBeDisabled());
  // A browser drops focus to the page when the pressed button is disabled; jsdom leaves it there.
  act(() => next.blur());
  expect(document.body).toHaveFocus();
  await act(async () => {
    socket.serverEmit("encounter:operation", { encounterId: 7, version: board.version + 1, operationId: "turn",
      appliedEvents: [{ type: "nextTurn", values: {} }] });
    socket.ack("encounter:request", { success: true });
  });
  await waitFor(() => expect(next).toHaveFocus());
});
