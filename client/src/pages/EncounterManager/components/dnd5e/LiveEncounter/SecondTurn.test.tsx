import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { applyRosterChange } from "shared/domain/encounters/dnd5e/combat/roster.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { resolveMembership } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { turnStatus } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { LiveEncounter } from "./LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
afterEach(() => resetFakeSockets());

const encounter = {
  id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01",
} as const;
const profile = (templateId: number, name: string, dex: number, controllerUserIds: number[] = []): DnD5eEntityDetails => ({
  templateId, name, role: controllerUserIds.length ? "pc" : "creature", controllerUserIds, controllerRevision: 3,
  createdAt: "2026-01-01", source: "homebrew", imported: false, locallyEdited: false, ac: 15, hp: 10,
  speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex, con: 10, int: 10, wis: 10, cha: 10 },
});

/** Warden at 22 and 12, Seren at 17, the Scouts together at 8. Seren acts, or Warden for the second time. */
function fight(second = false): DnD5eEncounterState {
  const member = (instanceId: number, templateId: number, name: string, initiative: number) =>
    entity({ instanceId, templateId, displayName: name, initiative, initiativeEntered: true });
  const board = normalizeDnD5eEncounterState(state(4, {
    id: 7, version: 0, currentTurn: 1, initiativeOrder: [0, 1, 2, 3],
    entityStates: [member(0, 100, "Warden", 22), member(1, 101, "Seren", 17), member(2, 102, "Scout A", 8), member(3, 102, "Scout B", 8)],
    roster: {
      version: 1, nextGroupId: 2, lastCopyNumber: {}, extraTurns: [{ instanceId: 0, initiative: 12, initiativeEntered: true }],
      groups: [{ id: 1, memberIds: [2, 3], name: "Scouts", initiative: 8, initiativeEntered: true, rollerId: 2 }],
      schedule: { actNext: [], remaining: ["extra:0", "group:1"] },
    },
  }));
  board.effects = changeEffects(board.effects!, board, { type: "apply", source: 1, targets: [{ instanceId: 0 }],
    preset: { name: "Frost Mark", duration: { kind: "nextTurn", anchor: "target", boundary: "end" } } })!;
  if (second) DnD5eEventProcessor.applyEvent(board, { type: "nextTurn", values: {} });
  return board;
}

const socket = () => fakeSocket("/encounter");
const sent = () => socket().emitsOf("encounter:request").flatMap(([request]) =>
  (request as { requestedEvents: { values: unknown }[] }).requestedEvents.map(event => event.values));
function deliver(version: number, event: DnD5eEncounterEvent) {
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: 7, operationId: `op-${version}`, version, createdAt: encounter.createdAt, appliedEvents: [event],
  }));
}

function board(snapshot = fight(), isGm = true, width = 1440, readable = () => true) {
  let version = snapshot.version;
  let histories = 0;
  installLayoutApis();
  installMatchMedia(width);
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [profile(100, "Warden", 15), profile(101, "Seren", 14, [2]), profile(102, "Scout", 16)] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
    http.get("/api/dnd5e/encounters/7/history", () => {
      if (!readable()) return new Response(null, { status: 500 });
      histories++;
      return json({ encounterId: 7, version, phase: "running", runId: "fight", entries: [], nextCursor: null });
    }),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  let reply: { success: boolean; error?: string; unconfirmed?: true } = { success: true };
  socket().autoAck("encounter:request", () => reply);
  renderWithProviders(
    <KeyboardShortcutsProvider>
      <LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm={isGm} playerBoard={isGm ? undefined : { details: encounter }} />
    </KeyboardShortcutsProvider>,
    { route: isGm ? "/encounter-manager/1/7" : "/encounter-manager/1", campaigns: [testCampaign({ id: 1 })], user: testUser({ id: isGm ? 1 : 2, isGm }) },
  );
  return {
    user: userEvent.setup(),
    /** Which run this is was read, and shown. */
    identified: async () => {
      await waitFor(() => expect(histories).toBeGreaterThan(0));
      await act(() => new Promise(resolve => setTimeout(resolve)));
    },
    refuse: () => { reply = { success: false, error: "The board changed." }; },
    accept: () => { reply = { success: true }; },
    /** The request goes out and nothing comes back. The next read of the board is this one. */
    silence: (next: DnD5eEncounterState) => {
      reply = { success: false, error: "No answer", unconfirmed: true };
      version = next.version;
      socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(next) }));
    },
  };
}

// A shared turn's score is on its header first, then on its members.
const score = async (name: string) => (await screen.findAllByRole("button", { name: new RegExp(`^Edit initiative for ${name.replace(/[()]/g, "\\$&")},`) }))[0];
const editor = () => within(screen.getByRole("dialog", { name: /^Initiative for/ }));
const total = async (user: ReturnType<typeof userEvent.setup>, value: string) => {
  await user.clear(editor().getByRole("textbox"));
  await user.type(editor().getByRole("textbox"), value);
};
const reads = (text: string) => expect(editor().getByText((_, node) => node?.tagName === "DIV" && node.textContent === text)).toBeVisible();

test("a waiting shared turn moved above the current one still acts, and the change goes out once with focus back on its score", async () => {
  const { user } = board();
  await user.click(await score("Scouts"));
  await total(user, "19");
  reads("This round · After Seren");
  reads("Next round · Before Seren");
  await user.click(editor().getByRole("button", { name: "Apply" }));
  expect(sent()).toEqual([{ expectedVersion: 0, command: { type: "initiative", instanceId: 2, initiative: 19 } }]);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Initiative for/ })).toBeNull());
  expect(await score("Scouts")).toHaveFocus();
});

test("a spent turn moved below the current one does not act again, and a refusal keeps the typed total", async () => {
  const { user, refuse } = board();
  refuse();
  await user.click(await score("Warden"));
  await total(user, "8");
  reads("This round · Already acted");
  await user.keyboard("{Enter}");
  expect(await editor().findByText(/Nothing was saved/)).toBeVisible();
  expect(editor().getByRole("textbox")).toHaveValue("8");
  await user.click(editor().getByRole("button", { name: "Cancel" }));
  expect(await score("Warden")).toHaveFocus();
  expect(sent()).toHaveLength(1);
});

test("removing the waiting second turn names the effect it moves, and a changed outcome is looked at before it is sent", async () => {
  const { user } = board();
  await user.click(await score("Warden (extra turn)"));
  await user.click(editor().getByRole("button", { name: "Remove extra turn" }));
  expect(editor().getByText("Remove 12 for the rest of combat?")).toBeVisible();
  expect(editor().getByText("Frost Mark ends at the end of the turn at 22 next round instead of 12 this round.")).toBeVisible();
  expect(editor().getByRole("button", { name: "Back" })).toHaveFocus();

  deliver(1, { type: "rosterChange", values: { type: "initiative", instanceId: 0, initiative: 11, extra: true } });
  expect(await editor().findByText(/The board changed while this was open/)).toBeVisible();
  expect(editor().getByRole("button", { name: "Remove extra turn" })).toBeDisabled();
  expect(editor().getByText("Remove 11 for the rest of combat?")).toBeVisible();
  await user.click(editor().getByRole("button", { name: "Use this timing" }));
  await user.click(editor().getByRole("button", { name: "Remove extra turn" }));
  expect(sent()).toEqual([{ expectedVersion: 1, command: { type: "removeTurn", instanceId: 0 } }]);
  await waitFor(async () => expect(await score("Warden")).toHaveFocus());
});

test("the second turn being taken has to finish before it can be removed", async () => {
  const { user } = board(fight(true));
  await user.click(await score("Warden (extra turn)"));
  reads("This round · Finishes this turn");
  await user.click(editor().getByRole("button", { name: "Remove extra turn" }));
  expect(editor().getByText("Finish this turn first")).toBeVisible();
  expect(editor().queryByRole("button", { name: "Remove extra turn" })).toBeNull();
  expect(sent()).toEqual([]);
});

test("a second turn is previewed at its first count with the reaction and named timers, and a shared turn explains the split", async () => {
  const snapshot = fight();
  delete snapshot.roster!.extraTurns;
  snapshot.roster!.schedule.remaining = ["group:1"];
  const { user } = board(snapshot);
  await user.click(await score("Warden"));
  await user.click(editor().getByRole("button", { name: "Add second turn" }));
  await user.type(editor().getByRole("textbox"), "12");
  expect(editor().getByText("First extra turn at 12 this round")).toBeVisible();
  expect(editor().getByText("Frost Mark ends at the end of the turn at 12 this round instead of 22 next round.")).toBeVisible();
  await total(user, "19");
  expect(editor().getByText("First extra turn at 19 next round")).toBeVisible();
  expect(editor().getByText("Frost Mark still ends after the turn at 22 next round.")).toBeVisible();
  await user.click(editor().getByRole("button", { name: "Add second turn" }));
  expect(sent()).toEqual([{ expectedVersion: 0, command: { type: "addTurn", instanceId: 0, initiative: 19 } }]);
});

test("the second turn is a link to the one full row: it marks the acting position and is no target of its own", async () => {
  const { user } = board(fight(true));
  await score("Warden");
  const link = document.querySelector<HTMLElement>('[data-turn-slot="extra:0"]')!;
  expect(link).toHaveAttribute("aria-current", "true");
  expect(document.querySelectorAll('[data-roster-member="0"]')).toHaveLength(1);
  expect(document.querySelector('[data-roster-member="0"]')).not.toHaveClass("active");
  expect(link.matches("[data-roster-member], [data-roster-target]")).toBe(false);
  expect(link.querySelector("[data-roster-member], [data-roster-target], [role=checkbox]")).toBeNull();
  expect(screen.getByText("Current turn: Warden (extra turn)")).toBeVisible();
  await user.click(within(link).getByRole("button", { name: /Warden Extra turn/ }));
  expect(document.activeElement?.closest("[data-roster-member]")).toHaveAttribute("data-roster-member", "0");
});

test.each([390, 1366])("a player at %ipx follows the second turn to its own place in the order", async width => {
  const { user } = board(fight(), false, width);
  await screen.findByRole("button", { name: "Following", pressed: true });
  const rows = document.querySelector<HTMLElement>("[data-player-rows]")!;
  const link = within(rows).getByRole("button", { name: "Warden, extra turn at 12. Find in roster" });
  expect(link).not.toHaveAttribute("aria-current");
  vi.spyOn(rows, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 300, 100));
  vi.spyOn(rows.querySelector<HTMLElement>('[data-entity-instance-id="0"]')!, "getBoundingClientRect")
    .mockImplementation(() => new DOMRect(0, 0 - rows.scrollTop, 300, 50));
  vi.spyOn(link, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 150 - rows.scrollTop, 300, 50));
  deliver(1, { type: "nextTurn", values: {} });
  await waitFor(() => expect(link).toHaveAttribute("aria-current", "true"));
  expect(screen.getByRole("button", { name: "Current · Extra turn · Warden · Find in roster" })).toBeVisible();
  expect(rows.scrollTop).toBe(100);
  await user.click(link);
  expect(document.activeElement?.closest("[data-roster-member]")).toHaveAttribute("data-roster-member", "0");
});

/** Nobody shares: Warden's second turn ties with Seren at 17, who acts, and the Scouts tie at 8. */
function tied() {
  const board = fight();
  board.roster!.groups = [];
  board.roster!.extraTurns = [{ instanceId: 0, initiative: 17, initiativeEntered: true, at: 2 }];
  board.roster!.schedule.remaining = ["extra:0", "actor:2", "actor:3"];
  return board;
}

test("a tie order drafted before another GM's reorder is dropped, never sent, and a fresh move keeps theirs", async () => {
  const { user } = board(tied());
  await user.click(await score("Warden (extra turn)"));
  await user.click(editor().getByRole("button", { name: "Move earlier" }));
  reads("Next round · Before Seren · DEX 15");
  // Someone's reaction is no reason to ask again.
  deliver(1, { type: "setReactionUsed", values: { targetId: 2, used: true } });
  reads("Next round · Before Seren · DEX 15");
  expect(editor().getByRole("button", { name: "Apply" })).toBeEnabled();

  deliver(2, { type: "rosterChange", values: { type: "order", positions: ["actor:0", "actor:1", "extra:0", "actor:3", "actor:2"] } });
  expect(await editor().findByRole("alert")).toHaveTextContent(/order changed.*Move this turn again/i);
  expect(editor().getByRole("button", { name: "Apply" })).toBeDisabled();
  await user.keyboard("{Enter}");
  expect(sent()).toEqual([]);
  await user.click(editor().getByRole("button", { name: "Move earlier" }));
  expect(editor().queryByRole("alert")).toBeNull();
  await user.click(editor().getByRole("button", { name: "Apply" }));
  expect(sent()).toEqual([{ expectedVersion: 2, command: { type: "order", positions: ["actor:0", "extra:0", "actor:1", "actor:3", "actor:2"] } }]);
});

test("an effect whose end moves with its own turn is named, by count and within a tie", async () => {
  const { user } = board();
  await user.click(await score("Warden (extra turn)"));
  await total(user, "4");
  expect(editor().getByText("Frost Mark ends at the end of the turn at 4 this round instead of 12 this round.")).toBeVisible();
  await user.click(editor().getByRole("button", { name: "Cancel" }));
  deliver(1, { type: "rosterChange", values: { type: "initiative", instanceId: 0, initiative: 8, extra: true } });
  await user.click(await score("Warden (extra turn)"));
  await user.click(editor().getByRole("button", { name: /^Move/ }));
  expect(editor().getByText(/^Frost Mark still ends after the turn at 8 this round, now (earlier|later) in the tie\.$/)).toBeVisible();
});

test("main and second turn at one count are told apart where an effect moves between them", async () => {
  const snapshot = fight();
  delete snapshot.roster!.extraTurns;
  snapshot.roster!.schedule.remaining = ["group:1"];
  const { user } = board(snapshot);
  await user.click(await score("Warden"));
  await user.click(editor().getByRole("button", { name: "Add second turn" }));
  await total(user, "22");
  expect(editor().getByText(/^Frost Mark (still )?ends .*the turn at 22 \((main|extra) turn\) next round/)).toBeVisible();
});

test("the last member of a leftover group takes a second turn in one request, and one with a buried mate is told to split", async () => {
  const snapshot = fight();
  delete snapshot.roster!.extraTurns;
  Object.assign(snapshot.roster!.groups[0], { memberIds: [2] });
  snapshot.roster!.schedule.remaining = ["group:1", "actor:3"];
  const { user } = board(snapshot);
  await score("Warden");
  await user.click(document.querySelector<HTMLElement>('[data-score="group:1"]')!);
  await user.click(editor().getByRole("button", { name: "Add second turn" }));
  await user.type(editor().getByRole("textbox"), "5");
  expect(editor().getByText("First extra turn at 5 this round")).toBeVisible();
  expect(editor().getByText(/leaves Scouts/i)).toBeVisible();
  await user.click(editor().getByRole("button", { name: "Add second turn" }));
  expect(sent()).toEqual([{ expectedVersion: 0, command: { type: "split", memberIds: [2] } },
    { expectedVersion: 0, command: { type: "addTurn", instanceId: 2, initiative: 5 } }]);
});

test("a second turn at the count its finished singleton reached is previewed where the server puts it, during an insert", async () => {
  // Scout A is alone in its group and has finished at 8. Scout B, at 20, is inserted behind it, and Seren is still to act at 5.
  const snapshot = fight();
  delete snapshot.roster!.extraTurns;
  Object.assign(snapshot.roster!.groups[0], { memberIds: [2] });
  Object.assign(snapshot.entityStates[3], { inReserve: true, initiative: 20 });
  Object.assign(snapshot, { initiativeOrder: [0, 2, 1], currentTurn: 1 });
  snapshot.entityStates[1].initiative = 5;
  snapshot.roster!.schedule = { actNext: [], remaining: ["actor:1"], occurrence: { id: snapshot.turnGeneration!, position: "group:1", reached: 8 } };
  after(snapshot, { type: "rosterChange", values: { type: "deploy", memberIds: [3], timing: "actNext" } }, { type: "nextTurn", values: {} });
  const { user } = board(snapshot);
  await score("Warden");
  await user.click(document.querySelector<HTMLElement>('[data-score="group:1"]')!);
  await user.click(editor().getByRole("button", { name: "Add second turn" }));
  await user.type(editor().getByRole("textbox"), "8");
  const saved = ([{ type: "split", memberIds: [2] }, { type: "addTurn", instanceId: 2, initiative: 8 }] as const).reduce<RosterState | null>((at, command) => {
    if (command.type === "addTurn") return at && applyRosterChange(at, command);
    const result = resolveMembership(at!, { ...command, memberIds: [...command.memberIds] }, new Map());
    return "board" in result ? result.board : null;
  }, rosterState(structuredClone(snapshot)));
  expect(turnStatus(saved!, "extra:2")).toBe("waiting");
  expect(editor().getByText("First extra turn at 8 this round")).toBeVisible();
});

test("a shared turn whose other member is in the grave is still refused by name", async () => {
  const snapshot = fight();
  DnD5eEventProcessor.applyEvent(snapshot, { type: "moveToGrave", values: { targetId: 3 } });
  const { user } = board(snapshot);
  await screen.findAllByRole("button", { name: /^Edit initiative for/ });
  const scores = document.querySelectorAll<HTMLElement>('[data-score="group:1"]');
  await user.click(scores[scores.length - 1]);
  await user.click(editor().getByRole("button", { name: "Add second turn" }));
  expect(editor().getByRole("alert")).toHaveTextContent(/Scout A shares a turn with Scouts\. Split Scout A from Scouts/);
  expect(sent()).toEqual([]);
});

const after = (snapshot: DnD5eEncounterState, ...events: DnD5eEncounterEvent[]) => {
  for (const event of events) DnD5eEventProcessor.applyEvent(snapshot, event);
  snapshot.version += events.length;
  return snapshot;
};
const scored = (instanceId: number, initiative: number): DnD5eEncounterEvent => ({ type: "rosterChange", values: { type: "initiative", instanceId, initiative } });
const alert = (text: RegExp) => waitFor(() => expect(editor().getByRole("alert")).toHaveTextContent(text));
/** The editor shows the board alone, and has nothing to send until the GM edits again. */
async function startsFrom(value: string) {
  expect(editor().getByRole("textbox")).toHaveValue(value);
  expect(editor().getByRole("button", { name: "Apply" })).toBeDisabled();
  const before = sent().length;
  await userEvent.type(editor().getByRole("textbox"), "{Enter}");
  expect(sent()).toHaveLength(before);
}

test("a score that got no answer closes when the board has it, and otherwise starts over from what the board shows", async () => {
  const { user, silence } = board();
  // Another GM changed it after ours was saved, so the board cannot tell what became of ours.
  silence(after(fight(), scored(2, 19), scored(2, 18)));
  await user.click(await score("Scouts"));
  await total(user, "19");
  await user.click(editor().getByRole("button", { name: "Apply" }));
  await alert(/could not be confirmed.*now shows 18/);
  expect(editor().queryByText(/did not save|Nothing was saved/)).toBeNull();
  await startsFrom("18");

  silence(after(fight(), scored(2, 19), scored(2, 18), scored(2, 9)));
  await total(user, "9");
  await user.click(editor().getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Initiative for/ })).toBeNull());
  expect(sent()).toHaveLength(2);
  expect(await score("Scouts")).toHaveFocus();
  expect(await score("Scouts")).toHaveAccessibleName(/9$/);
});

test("a second turn or a removal that got no answer starts over too, even where the board is as it was", async () => {
  const { user, silence } = board();
  silence(fight());
  await user.click(await score("Warden (extra turn)"));
  await user.click(editor().getByRole("button", { name: "Remove extra turn" }));
  await user.click(editor().getByRole("button", { name: "Remove extra turn" }));
  await alert(/could not be confirmed.*now shows 22 and 12/);
  await startsFrom("12");
  expect(sent()).toHaveLength(1);
});

test("a tie order that got no answer never undoes the order another GM made meanwhile", async () => {
  const { user, silence } = board(tied());
  await user.click(await score("Warden (extra turn)"));
  await user.click(editor().getByRole("button", { name: "Move earlier" }));
  silence(after(tied(), { type: "rosterChange", values: { type: "order", positions: ["actor:0", "actor:1", "extra:0", "actor:3", "actor:2"] } }));
  await user.click(editor().getByRole("button", { name: "Apply" }));
  await alert(/could not be confirmed/);
  await startsFrom("17");
  expect(sent()).toHaveLength(1);
  // A fresh move is made from the order of the other GM.
  await user.click(editor().getByRole("button", { name: "Move earlier" }));
  await user.click(editor().getByRole("button", { name: "Apply" }));
  expect(sent().at(-1)).toEqual({ expectedVersion: 1, command: { type: "order", positions: ["actor:0", "extra:0", "actor:1", "actor:3", "actor:2"] } });
});

async function reconnectWith(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await score("Scouts"));
  await total(user, "19");
  act(() => socket().serverDisconnect());
  expect(await editor().findByText(/cannot be changed right now/)).toBeVisible();
  await user.keyboard("{Enter}");
  expect(sent()).toEqual([]);
}

test("a typed score survives a lost connection while the board and its run stay the same", async () => {
  const { user, identified } = board();
  await identified();
  await reconnectWith(user);
  act(() => socket().serverConnect());
  await waitFor(() => expect(editor().getByRole("button", { name: "Apply" })).toBeEnabled());
  await user.click(editor().getByRole("button", { name: "Apply" }));
  expect(sent()).toEqual([{ expectedVersion: 0, command: { type: "initiative", instanceId: 2, initiative: 19 } }]);
});

test("a typed score is dropped when the connection returns to a changed board", async () => {
  const { user, identified, silence } = board();
  await identified();
  await reconnectWith(user);
  // The outcome shown would be the same. The draft is still from before.
  silence(after(fight(), { type: "setReactionUsed", values: { targetId: 1, used: true } }));
  act(() => socket().serverConnect());
  await alert(/may have changed while it was disconnected/);
  await startsFrom("8");
  expect(sent()).toHaveLength(0);
});

test("a typed score is dropped when the run was never identified before the connection was lost", async () => {
  let known = false;
  const { user } = board(fight(), true, 1440, () => known);
  await reconnectWith(user);
  known = true;
  act(() => socket().serverConnect());
  await alert(/may have changed while it was disconnected/);
  await startsFrom("8");
  expect(sent()).toHaveLength(0);
});

test("clearing a last score of zero names the effect that then ends without a score", async () => {
  const snapshot = after(fight(), { type: "rosterChange", values: { type: "initiative", instanceId: 0, initiative: 0, extra: true } });
  snapshot.version = 0;
  snapshot.roster!.blanksLast = true;
  const { user } = board(snapshot);
  await user.click(await score("Warden (extra turn)"));
  await user.clear(editor().getByRole("textbox"));
  expect(editor().getByText(/^Frost Mark ends at the end of the turn .*no score.* instead of 0 this round/)).toBeVisible();
});

test("removing a second turn says when the main one acts next, with or without an effect on it", async () => {
  const snapshot = fight();
  snapshot.effects = normalizeDnD5eEncounterState(state(4)).effects;
  const { user } = board(snapshot);
  const page = async () => {
    await user.click(await score("Warden (extra turn)"));
    await user.click(editor().getByRole("button", { name: "Remove extra turn" }));
  };
  await page();
  expect(editor().getByText(/^Warden already acted this round\. Its next turn is at 22 in round 2\./)).toBeVisible();
  expect(editor().getByText(/A turn already taken is not given again/)).toBeVisible();
  deliver(1, { type: "nextTurn", values: {} });
  deliver(2, { type: "nextTurn", values: {} });
  deliver(3, { type: "nextTurn", values: {} });
  expect(await editor().findByText(/^Warden is acting at 22 now\. Its next turn is at 22 in round 3\./)).toBeVisible();
  await user.keyboard("{Escape}");
  deliver(4, { type: "rosterChange", values: { type: "initiative", instanceId: 0, initiative: 17 } });
  await page();
  expect(editor().getByText(/next turn is at 17 in round 3, (before|after) Seren\./)).toBeVisible();
  await user.keyboard("{Escape}");
  deliver(5, { type: "rosterChange", values: { type: "initiative", instanceId: 0, initiative: null } });
  await page();
  expect(editor().getByText(/^Warden is acting now, without a score\. Its next turn comes .*in round 3/)).toBeVisible();
});

test("removing a second turn says that a main turn still to come acts this round", async () => {
  const snapshot = fight();
  Object.assign(snapshot, { currentTurn: 0, initiativeOrder: [1, 2, 3, 0] });
  snapshot.entityStates[0].initiative = 5;
  snapshot.roster!.extraTurns![0].at = 1;
  snapshot.roster!.schedule.remaining = ["extra:0", "group:1", "actor:0"];
  const { user } = board(snapshot);
  await user.click(await score("Warden (extra turn)"));
  await user.click(editor().getByRole("button", { name: "Remove extra turn" }));
  expect(editor().getByText(/^The main turn of Warden is still ahead: it acts at 5 this round\./)).toBeVisible();
});

test("a Restore goes out on the board its timing was read from, and a refusal keeps the HP but waits for a look at the new timing", async () => {
  const snapshot = fight();
  DnD5eEventProcessor.applyEvent(snapshot, { type: "moveToGrave", values: { targetId: 0 } });
  const { user, refuse, accept } = board(snapshot);
  await user.click(await screen.findByRole("button", { name: /in the grave$/ }));
  await user.click(await screen.findByRole("button", { name: "Restore Warden" }));
  const grave = () => within(screen.getByRole("region", { name: "Grave" }));
  const hp = () => grave().getByRole("textbox", { name: "Return at" });
  const submit = () => grave().getByRole("button", { name: "Return to initiative" });
  await user.clear(hp());
  await user.type(hp(), "7");
  expect(grave().getByText("First turn at 12 this round")).toBeVisible();
  refuse();
  await user.click(submit());
  expect(sent()).toEqual([{ targetId: 0, hp: 7, expectedVersion: 0 }]);
  expect(await grave().findByText(/Nothing was restored/)).toBeVisible();
  deliver(1, { type: "nextTurn", values: {} });
  accept();
  // The timing on screen is still the one the GM decided on, so it cannot go out for another board.
  expect(grave().getByText("First turn at 12 this round")).toBeVisible();
  expect(submit()).toBeDisabled();
  await user.click(grave().getByRole("button", { name: "Use current board" }));
  expect(grave().getByText("First turn at 22 next round")).toBeVisible();
  expect(hp()).toHaveValue("7");
  await user.click(submit());
  expect(sent().slice(1)).toEqual([{ targetId: 0, hp: 7, expectedVersion: 1 }]);
});
