import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { effectSlice, projectBoard } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { afterDamage, finishBoundary, pendingForTurn, resolveSaves, triggerBoundary } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import { LiveEncounter } from "../LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
afterEach(() => resetFakeSockets());

const encounter = {
  id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01",
} as const;
const button = (name: string | RegExp) => screen.getByRole("button", { name });

async function openBoard(boundary: "start" | "end" | "none", gm = true, duplicate = false, expire = false, concentration = false, named?: string) {
  installLayoutApis();
  installMatchMedia(1440);
  const board = normalizeDnD5eEncounterState(state(8, { id: 7, version: 3 }));
  const save = { ability: "wis", dc: { kind: "fixed", value: 15 }, boundary: boundary === "none" ? "end" : boundary, anchor: named ? { instanceId: 0 } : "source",
    onSuccess: "endRecipient", onFailure: "continue" } as const;
  const effects = changeEffects(board.effects!, board, {
    type: "apply", source: named ? 1 : 0, preset: { name: named ?? "Binding", concentration, saves: boundary === "none" ? [] : duplicate ? [save, save] : [save],
      duration: expire ? { kind: "nextTurn", anchor: { instanceId: 1 }, boundary: "start" } : undefined },
    targets: board.entityStates.slice(0, 6).map(({ instanceId }) => ({ instanceId })),
  })!;
  if (named) board.entityStates.find(m => m.instanceId === 1)!.hidden = true;
  projectBoard(board, triggerBoundary(effects, { board, boundary: "start", slot: currentSlot(board)! }, board));
  if (concentration) projectBoard(board, afterDamage(board.effects!, 0, 4, false));
  const entities = board.entityStates.map(({ instanceId, templateId }) => ({
    templateId, name: "Scout " + instanceId, role: "creature", controllerUserIds: instanceId ? [] : [2],
    controllerRevision: 3, hp: 10, ac: 15, speeds: { walk: 30 }, saves: instanceId ? {} : { wis: "+5" },
    abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 8, cha: 10 },
  }));
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities })),
    http.get("/api/dnd5e/encounters/7/history", () => json({
      encounterId: 7, version: board.version, phase: "running", runId: "fight", entries: [], nextCursor: null,
    })),
  );
  const socket = fakeSocket("/encounter");
  socket.autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(board) }));
  socket.autoAck("encounter:leave", () => ({ success: true }));
  socket.autoAck("encounter:request", () => ({ success: true }));
  const { queryClient } = renderWithProviders(
    <KeyboardShortcutsProvider>
      <LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm={gm}
        playerBoard={gm ? undefined : { details: encounter }} />
    </KeyboardShortcutsProvider>,
    { route: gm ? "/encounter-manager/1/7" : "/encounter-manager/1", campaigns: [testCampaign({ id: 1 })],
      user: testUser({ id: gm ? 1 : 2, isGm: gm }) },
  );
  // The first board of the file also loads its modules, which takes longer than the default wait on a busy machine.
  await waitFor(() => expect(button(gm ? /Next Turn/ : /^End My Turn/)).toBeEnabled(), { timeout: 4000 });
  return { user: userEvent.setup(), board, entities, queryClient,
    requests: () => socket.emitsOf("encounter:request").map(args => args[0]) };
}

test("six outgoing saves use one reviewed turn, with two passes over the filled failures", async () => {
  const { board, user, requests } = await openBoard("end");
  // Not asked for yet, so nothing is counted.
  expect(button("Pending")).toBeVisible();
  await user.keyboard("t");
  await user.click(button("Fail remaining (6)"));
  const checks = screen.getAllByRole("group", { name: /Binding save/ });
  expect(checks).toHaveLength(6);
  expect(checks[0]).toHaveTextContent("+5");
  expect(checks[1]).toHaveTextContent("-1");
  for (const i of [1, 4]) await user.click(within(checks[i]).getByRole("button", { name: "Pass" }));
  await user.click(button("Resolve & advance to Scout 1"));
  const due = pendingForTurn(board);
  expect(requests()).toMatchObject([{ baseVersion: 3, requestedEvents: [{ type: "advanceTurn", values: {
    pendingIds: due.map(p => String(p.id)), defer: false,
    resolutions: due.map((p, i) => ({ pendingId: p.id, revision: 1, outcome: [1, 4].includes(i) ? "success" : "failure" })),
  } }] }]);
});

test("a competing save retires only its pick, says so and leaves the rest for the new version", async () => {
  const { board, user, requests, queryClient } = await openBoard("start");
  await user.click(button(/Next Turn/));
  for (const pass of screen.getAllByRole("button", { name: "Pass" })) await user.click(pass);
  const [first, ...remaining] = board.effects!.pending;
  const updated = { ...board, version: 4 };
  projectBoard(updated, resolveSaves(board.effects!, [{ pendingId: first.id, revision: 1, outcome: "success" }])!.state);
  act(() => { queryClient.setQueryData(ENCOUNTER_KEYS.state(7), { encounterState: updated }); });
  expect(await screen.findByText("A save was settled or is gone.")).toBeVisible();
  expect(screen.getAllByRole("button", { name: "Pass", pressed: true })).toHaveLength(5);
  await user.click(screen.getAllByRole("button", { name: "Pass" })[0]);
  expect(screen.getByText("1 save to Pending")).toBeVisible();
  await user.click(button("Resolve 4, defer 1 & advance to Scout 1"));
  expect(requests()).toMatchObject([{ baseVersion: 4, requestedEvents: [{ values: {
    pendingIds: remaining.map(p => String(p.id)), defer: true,
    resolutions: remaining.slice(1).map(p => ({ pendingId: p.id, revision: 1, outcome: "success" })),
  } }] }]);
});

test("a player sees only controlled checks, resolves a specific duplicate and loses access with control", async () => {
  const { board, user, requests, queryClient, entities } = await openBoard("start", false, true);
  await user.click(button("2 pending saves"));
  const dialog = screen.getByRole("dialog");
  expect(dialog).not.toHaveTextContent(/Scout 1|Fail remaining|check #/);
  const second = board.effects!.pending[1];
  await user.click(within(screen.getByRole("group", { name: /Binding save.* · 2 of 2$/ })).getByRole("button", { name: /^Pass/ }));
  await user.click(button("Apply selected"));
  expect(requests()).toMatchObject([{ baseVersion: 3, requestedEvents: [{ type: "effect", values: {
    type: "resolve", resolutions: [{ pendingId: second.id, revision: 1, outcome: "success" }],
  } }] }]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(button("2 pending saves"));
  act(() => { queryClient.setQueriesData({ queryKey: ENCOUNTER_KEYS.entityTemplates(7) },
    Object.fromEntries(entities.map(m => [m.templateId, { ...m, controllerUserIds: [], controllerRevision: 4 }]))); });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("button", { name: /pending/i })).toBeNull();
  expect(document.body).not.toHaveTextContent(/Binding save/);
});

test("a player's turn settles its own prompts and leaves other actors' checks due", async () => {
  const { board, user, requests } = await openBoard("end", false);
  await user.click(button("End My Turn · Review saves"));
  expect(screen.getByRole("dialog")).toHaveTextContent("Unanswered saves stay pending.");
  await user.click(button(/^Fail/));
  await user.click(button("Apply & end turn"));
  const due = pendingForTurn(board);
  expect(requests()).toMatchObject([{ baseVersion: 3, requestedEvents: [{ type: "advanceTurn", values: {
    pendingIds: [String(due[0].id)], defer: false,
    resolutions: [{ pendingId: due[0].id, revision: 1, outcome: "failure" }],
  } }] }]);
});

test.each([true, false])("a changed loss policy clears the answer to a pending check and is shown before it is sent (GM %s)", async gm => {
  const { board, queryClient, user, requests } = await openBoard("none", gm, false, false, true);
  const save = gm ? "Save results" : "Apply selected";
  await user.click(button(gm ? "1 pending" : "1 pending save"));
  expect(screen.getByText(/A failure ends concentration/)).toBeVisible();
  await user.click(button(/^Fail(?! remaining)/));
  const updated = structuredClone(board);
  updated.version++;
  updated.settings = { ...updated.settings, automation: { ...updated.settings.automation, concentrationLoss: false } };
  act(() => { queryClient.setQueryData(ENCOUNTER_KEYS.state(7), { encounterState: updated }); });
  const place = () => gm ? screen.getByRole("region", { name: "Pending" }) : screen.getByRole("dialog");
  await waitFor(() => expect(place()).toHaveTextContent("A failure does not end concentration"));
  expect(place()).toHaveTextContent(/changed/i);
  expect(document.body).not.toHaveTextContent("A failure ends concentration");
  expect(within(place()).queryByRole("button", { pressed: true })).toBeNull();
  expect(button(save)).toBeDisabled();
  await user.click(button(/^Fail(?! remaining)/));
  await user.click(button(save));
  expect(requests()).toMatchObject([{ baseVersion: 4, requestedEvents: [{ type: "effect", values: {
    type: "resolve", resolutions: [{ outcome: "failure" }],
  } }] }]);
});

test("failure with loss off does not hide expiry at the incoming boundary", async () => {
  const { board, queryClient } = await openBoard("none", true, false, true, true);
  const updated = structuredClone(board);
  updated.settings = { ...updated.settings, automation: { ...updated.settings.automation, concentrationLoss: false } };
  updated.version++;
  act(() => { queryClient.setQueryData(ENCOUNTER_KEYS.state(7), { encounterState: updated }); });
  await waitFor(() => expect(button(/Next Turn/)).toBeEnabled());
  const [end, start] = scheduledBoundaries(updated, { type: "advance" });
  const [check] = pendingForTurn(updated);
  const finished = finishBoundary(updated.effects!, end, [String(check.id)], [
    { pendingId: check.id, revision: 1, outcome: "failure" },
  ], false)!;
  const after = triggerBoundary(finished.state, start, start.board);
  const keys = { applications: [1], pending: [check.id], manualConcentration: [], fallenProne: [], legacy: [] };
  act(() => fakeSocket("/encounter").serverEmit("encounter:operation", {
    encounterId: 7, version: 5, operationId: "turn", appliedEvents: [
      { type: "nextTurn", values: {} },
      { type: "effectChange", values: { kind: "turn", keys, resolved: effectSlice(after, keys),
        nextId: after.nextId, results: finished.results, affectedIds: [0, 1, 2, 3, 4, 5], references: [0] } },
    ],
  }));
  expect(await screen.findByText(/Expired · Binding #1 ×6/, { selector: "span" })).toBeVisible();
});

test("grouped expiry after a turn excludes the target whose successful save ended the effect", async () => {
  const { board } = await openBoard("end", true, false, true);
  const [end, start] = scheduledBoundaries(board, { type: "advance" });
  const due = pendingForTurn(board);
  const finished = finishBoundary(board.effects!, end, due.map(p => String(p.id)), [
    { pendingId: due[0].id, revision: 1, outcome: "success" },
  ], true)!;
  const after = triggerBoundary(finished.state, start, start.board);
  const keys = { applications: [1], pending: [], manualConcentration: [], fallenProne: [], legacy: [] };
  act(() => fakeSocket("/encounter").serverEmit("encounter:operation", {
    encounterId: 7, version: 4, operationId: "turn", appliedEvents: [
      { type: "nextTurn", values: {} },
      { type: "effectChange", values: { kind: "turn", keys, resolved: effectSlice(after, keys),
        nextId: after.nextId, results: finished.results, affectedIds: [0, 1, 2, 3, 4, 5], references: [0] } },
    ],
  }));
  expect(await screen.findByText(/Expired · Binding #1 ×5/, { selector: "span" })).toBeInTheDocument();
  await userEvent.setup().click(button(/Reminders/));
  expect(screen.getByText(/Expired · Binding #1 ×5/)).toHaveTextContent("Scout 1, Scout 2, Scout 3, Scout 4, Scout 5");
  expect(screen.queryByRole("button", { name: /\d pending/ })).toBeNull();
});

test("refused results rejoin once, are not sent again by themselves and stay marked", async () => {
  const { user, requests } = await openBoard("start");
  const socket = fakeSocket("/encounter");
  const joins = socket.emitsOf("encounter:join").length;
  socket.autoAck("encounter:request", () => ({ success: false, error: "Conflict" }));
  await user.click(button("6 pending"));
  await user.click(button("Fail remaining (6)"));
  await user.click(button("Save results"));
  await waitFor(() => expect(socket.emitsOf("encounter:join")).toHaveLength(joins + 1));
  expect(await screen.findByText(/^Not saved\. Your answers are still here/)).toBeVisible();
  // Said once, in the place it happened.
  expect(screen.queryByText(/^Action failed/)).toBeNull();
  expect(requests()).toHaveLength(1);
  socket.autoAck("encounter:request", () => ({ success: true }));
  await user.click(button("Save results"));
  expect(requests()).toHaveLength(2);
  expect(requests()[1]).toMatchObject({ baseVersion: 3, requestedEvents: [{ type: "effect", values: {
    type: "resolve", resolutions: Array.from({ length: 6 }, () => ({ outcome: "failure" })),
  } }] });
});

test("an earlier request that times out during a refused save's refresh does not turn the refusal into no answer", async () => {
  const { user, board: joined } = await openBoard("start");
  const socket = fakeSocket("/encounter");
  // Requests are answered by hand from here on.
  (socket as unknown as { responders: Map<string, unknown> }).responders.delete("encounter:request");
  const waiting = () => socket.emitted.filter(entry => entry.event === "encounter:request" && entry.ack);
  await user.click(screen.getAllByRole("button", { name: /^Reaction ready/ }).at(-1)!);
  await waitFor(() => expect(waiting()).toHaveLength(1));
  const [earlier] = waiting();
  // The earlier request gets no answer while the refused save is refreshing the board.
  socket.autoAck("encounter:join", () => {
    earlier.ack?.(undefined);
    return { success: true, encounterState: structuredClone(joined) };
  });
  await user.click(button("6 pending"));
  await user.click(button("Fail remaining (6)"));
  await user.click(button("Save results"));
  await waitFor(() => expect(waiting()).toHaveLength(2));
  waiting()[1].ack?.({ success: false, error: "Conflict" });
  expect(await screen.findByText(/^Not saved/)).toBeInTheDocument();
  expect(screen.queryByText(/^No answer\./)).toBeNull();
});

/** Adds a creature whose details take a while, checks what the open review does meanwhile, then answers. */
async function addNewcomer({ entities, user, requests }: Awaited<ReturnType<typeof openBoard>>, meanwhile: () => void) {
  const load = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  server.use(http.post("/api/dnd5e/entities/batch", async () => {
    started.resolve();
    await load.promise;
    return json({ entities: [...entities, { ...entities[1], templateId: 900, name: "Newcomer" }] });
  }));
  act(() => fakeSocket("/encounter").serverEmit("encounter:operation", {
    encounterId: 7, version: 4, operationId: "add",
    appliedEvents: [{ type: "addEntity", values: { templateId: 900, name: "Newcomer", hp: 10 } }],
  }));
  await started.promise;
  try {
    meanwhile();
    expect(screen.queryByText("Connecting to encounter...")).toBeNull();
    expect(document.body).not.toHaveTextContent("Newcomer");
    await user.keyboard("t");
    expect(requests()).toHaveLength(0);
  } finally {
    await act(async () => load.resolve());
  }
  await waitFor(() => expect(document.body).toHaveTextContent("Newcomer"));
}
const failed = () => screen.getAllByRole("button", { name: "Fail", pressed: true });

test.each(["Pending", "Next Turn"])("%s keeps its picks on screen while a newcomer's details load, sends nothing, and then sends them all", async mode => {
  const session = await openBoard("start");
  const { user, requests, board } = session;
  const advance = mode === "Next Turn";
  await user.click(button(advance ? /Next Turn/ : "6 pending"));
  await user.click(button("Fail remaining (6)"));

  const send = () => button(advance ? "Resolve & advance to Scout 1" : "Save results");
  await addNewcomer(session, () => {
    expect(failed()).toHaveLength(6);
    expect(send()).toBeDisabled();
    fireEvent.click(send());
  });
  expect(failed()).toHaveLength(6);
  await user.click(send());
  expect(requests()).toMatchObject([{ baseVersion: 4, requestedEvents: [{
    type: advance ? "advanceTurn" : "effect",
    values: { resolutions: board.effects!.pending.map(p => ({ pendingId: p.id, revision: 1, outcome: "failure" })) },
  }] }]);
});

test("a controller change while a newcomer loads retires only that creature's pick once the board moves on", async () => {
  const session = await openBoard("start");
  await session.user.click(button(/Next Turn/));
  await session.user.click(button("Fail remaining (6)"));
  await addNewcomer(session, () => {
    expect(failed()).toHaveLength(6);
    session.entities[0].controllerRevision++;
    act(() => fakeSocket("/encounter").serverEmit("encounter:templateUpdated", { templateId: session.entities[0].templateId }));
  });
  expect(await screen.findByText("A save changed. Check it again.")).toBeVisible();
  expect(failed()).toHaveLength(5);
  expect(screen.getByText("1 save to Pending")).toBeVisible();
  expect(session.requests()).toHaveLength(0);
});

test.each(["double click", "held T"])("%s cannot advance twice after fast acceptance, but a fresh gesture can", async mode => {
  const { requests } = await openBoard("none");
  const activate = (repeat: boolean) => {
    if (mode === "double click") fireEvent.click(button(/Next Turn/), { detail: repeat ? 2 : 1 });
    else fireEvent.keyDown(document, { key: "t", repeat });
  };
  activate(false);
  await waitFor(() => expect(requests()).toMatchObject([{ baseVersion: 3 }]));
  act(() => fakeSocket("/encounter").serverEmit("encounter:operation", {
    encounterId: 7, version: 4, operationId: "turn",
    appliedEvents: [{ type: "nextTurn", values: {} }],
  }));
  expect(await screen.findByText("Current turn: Scout 1")).toBeVisible();
  await waitFor(() => expect(button(/Next Turn/)).toBeEnabled());
  activate(true);
  expect(requests()).toHaveLength(1);
  activate(false);
  await waitFor(() => expect(requests()).toMatchObject([{ baseVersion: 3 }, {
    baseVersion: 4, requestedEvents: [{ type: "advanceTurn", values: { token: { turnGeneration: 1 } } }],
  }]));
});

test("a player's selected check survives revealing its hidden source, which only changes the name shown", async () => {
  const { board, user, queryClient } = await openBoard("start", false, false, false, false, "Carrion Crawler \u2014 Paralyzing Tentacles");
  await user.click(button("1 pending save"));
  expect(screen.getByRole("dialog")).toHaveTextContent("Paralyzing Tentacles");
  expect(document.body).not.toHaveTextContent("Carrion Crawler");
  await user.click(button(/^Fail/));
  expect(screen.getByRole("dialog")).toHaveTextContent("1 of 1 selected");
  const updated = structuredClone(board);
  updated.version++;
  updated.entityStates.find(m => m.instanceId === 1)!.hidden = false;
  act(() => { queryClient.setQueryData(ENCOUNTER_KEYS.state(7), { encounterState: updated }); });
  await waitFor(() => expect(document.body).toHaveTextContent("Carrion Crawler \u2014 Paralyzing Tentacles"));
  expect(screen.getByRole("dialog")).toHaveTextContent("1 of 1 selected");
});
