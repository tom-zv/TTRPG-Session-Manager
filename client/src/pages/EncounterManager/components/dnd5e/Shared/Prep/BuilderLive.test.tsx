import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { diceRolls, previewAdditions } from "shared/domain/encounters/dnd5e/combat/additions.js";
import { placeChange } from "shared/domain/encounters/dnd5e/combat/openingOrder.js";
import { advance, east1, east2, east3, east4, hawk, HOUND, reserveFacts, reserveFight, rook, SCOUT, settle } from "shared/domain/encounters/dnd5e/combat/testing/reserveBoard.js";
import type { PrepPick } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { RosterChange, RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { insertTarget } from "shared/domain/encounters/dnd5e/combat/reserves.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { LiveEncounter } from "../../LiveEncounter/LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
beforeEach(() => localStorage.clear());
afterEach(() => resetFakeSockets());

const encounter = {
  id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01",
} as const;
const profiles: DnD5eEntityDetails[] = [...reserveFacts].map(([templateId, { name, role, dexterity }]) => ({
  templateId, name, role, controllerUserIds: [], controllerRevision: 1, createdAt: "2026-01-01", source: "MM", imported: true,
  locallyEdited: false, ac: 15, hp: 10, speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex: dexterity!, con: 10, int: 10, wis: 10, cha: 10 },
}));
const templates = profiles.map((row): EncounterPrepTemplate => ({
  templateId: row.templateId, name: row.name, role: row.role, source: row.source, hp: row.hp, size: row.size, imported: true, locallyEdited: false,
  partyMember: row.role === "pc", creatureType: null, featuredNpc: false, cr: row.role === "pc" ? null : "1/2", pcLevel: row.role === "pc" ? 4 : null,
  hpFormula: row.role === "pc" ? null : "2d6 + 2", dexterity: row.abilityScores.dex,
}));

const socket = () => fakeSocket("/encounter");
/** Each request with its picks. One request is one entry in the journal. */
const sent = () => socket().emitsOf("encounter:request").map(([request]) => {
  const { requestedEvents } = request as { requestedEvents: { values: { expectedVersion: number; command: PrepPick } }[] };
  return { versions: [...new Set(requestedEvents.map(event => event.values.expectedVersion))], picks: requestedEvents.map(event => event.values.command) };
});
/** When the open entry first acts. */
const arrives = (text: string) => expect(picker().getAllByText(text)[0]).toBeVisible();

/** The whole GM board with the picker open. What it reads next is set before the connection or the answer is lost. */
async function open(start: RosterState | DnD5eEncounterState = reserveFight()) {
  const saved = (board: RosterState | DnD5eEncounterState, version: number) =>
    normalizeDnD5eEncounterState({ ...state(0), ...structuredClone(board), id: 7, version } as DnD5eEncounterState);
  let shown = saved(start, 0);
  installLayoutApis();
  installMatchMedia(1440);
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.get("/api/dnd5e/encounters/prep", () => json({ campaignId: 1, templates })),
    http.post("/api/dnd5e/entities/batch", async ({ request }) => {
      const { entityIds } = await request.json() as { entityIds: number[] };
      return json({ entities: [...profiles, { ...profiles[4], templateId: 900, name: "Wyrm" }].filter(row => entityIds.includes(row.templateId)) });
    }),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
    http.get("/api/dnd5e/encounters/7/history", () =>
      json({ encounterId: 7, version: shown.version, phase: "running", runId: "fight", entries: [], nextCursor: null })),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(shown) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  renderWithProviders(<KeyboardShortcutsProvider><LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm /></KeyboardShortcutsProvider>,
    { route: "/encounter-manager/1/7", campaigns: [testCampaign({ id: 1 })], user: testUser({ id: 1, isGm: true }) });
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: /Add combatants/ }));
  await picker().findByRole("button", { name: /^Pick one Scout/ });
  // The run has been read, so a return to the same version is known to be the same fight.
  await act(() => new Promise(resolve => setTimeout(resolve, 20)));
  return { user, start, next: (board: RosterState) => { shown = saved(board, 1); },
    /** Another change of the board, as everyone receives it. */
    pass: () => act(() => socket().serverEmit("encounter:operation", {
      encounterId: 7, operationId: "turn", version: 1, createdAt: encounter.createdAt, appliedEvents: [{ type: "nextTurn", values: {} }],
    })),
    /** What another GM does to the roster, as everyone receives it. */
    other: (...changes: RosterChange[]) => {
      let at = start as RosterState;
      const values = changes.map(change => {
        const placed = placeChange(at, change, reserveFacts);
        at = settle(at, change);
        return placed;
      });
      act(() => socket().serverEmit("encounter:operation", {
        encounterId: 7, operationId: "other", version: 1, createdAt: encounter.createdAt, appliedEvents: values.map(value => ({ type: "rosterChange", values: value })),
      }));
    } };
}
const picker = () => within(screen.getByRole("dialog", { name: "Add combatants" }));
const button = (name: string | RegExp) => picker().getByRole("button", { name });

type User = ReturnType<typeof userEvent.setup>;
/** Two scouts with one turn at a typed total. */
async function pickScouts(user: User, total = "8") {
  await user.click(button(/^Pick one Scout/));
  await user.click(button(/^Add one Scout/));
  await user.click(button(/^Picks & options/));
  await user.selectOptions(picker().getByLabelText("Turns"), "One shared turn");
  await user.selectOptions(picker().getByLabelText("Initiative"), "Enter");
  await user.type(picker().getByLabelText("Initiative total"), total);
}

test("two scouts at 18 wait for round 4 and at 8 act after Elara, and only Act next sends them ahead", async () => {
  const { user, start } = await open(reserveFight({ riders: true }));
  expect(picker().getByText("Round 3 · Elara’s turn")).toBeVisible();
  await pickScouts(user, "18");
  arrives("First turn in round 4");
  await user.click(picker().getByRole("checkbox", { name: /Act next/ }));
  arrives("Next after Watch riders");
  // Another way of taking turns gives the priority up.
  await user.selectOptions(picker().getByLabelText("Turns"), "Independent");
  await user.selectOptions(picker().getByLabelText("Turns"), "One shared turn");
  expect(picker().getByRole("checkbox", { name: /Act next/ })).not.toBeChecked();
  await user.clear(picker().getByLabelText("Initiative total"));
  await user.type(picker().getByLabelText("Initiative total"), "8");
  arrives("First turn this round");
  await user.click(picker().getByRole("checkbox", { name: /Act next/ }));
  expect(sent()).toEqual([]);
  await user.click(button("Add 2 to combat"));
  expect(sent()).toHaveLength(1);
  expect(sent()[0].versions).toEqual([0]);
  expect(sent()[0].picks).toEqual([
    expect.objectContaining({ inReserve: false, hidden: false, initiative: 8, actNext: insertTarget(start as RosterState)!.id, group: expect.objectContaining({ kind: "new" }) }),
    expect.objectContaining({ group: { kind: "same", pickIndex: 0 } }),
  ]);
});

test("an arrival rolls on Add, a reserve starts blank, and a choice made by hand stays through both", async () => {
  const { user } = await open();
  await user.click(button(/^Pick one Hound/));
  expect(button("Roll & add 1 to combat")).toBeEnabled();
  await user.click(button(/^Picks & options/));
  arrives("First turn depends on the roll");
  await user.selectOptions(picker().getByLabelText("Placement"), "Reserves");
  expect(picker().getByLabelText("Initiative")).toHaveDisplayValue("Blank");
  expect(button("Add 1 to reserves")).toBeEnabled();
  await user.selectOptions(picker().getByLabelText("Placement"), "In combat");
  await user.selectOptions(picker().getByLabelText("Initiative"), "Blank");
  await user.selectOptions(picker().getByLabelText("Placement"), "Reserves");
  await user.selectOptions(picker().getByLabelText("Placement"), "In combat");
  expect(picker().getByLabelText("Initiative")).toHaveDisplayValue("Blank");
  expect(picker().queryByRole("checkbox", { name: /Act next/ })).toBeNull();
});

test("a turn that passes meanwhile clears Act next and has to be looked at before anything is sent", async () => {
  const { user, pass } = await open();
  await pickScouts(user);
  await user.click(picker().getByRole("checkbox", { name: /Act next/ }));
  pass();
  const warning = await picker().findByRole("alert");
  expect(warning).toHaveTextContent(/The turn passed to Orin.*Act next was cleared/);
  expect(picker().queryByRole("button", { name: /^Add 2/ })).toBeNull();
  expect(picker().getByLabelText("Initiative total")).toHaveValue("8");
  expect(sent()).toEqual([]);
  await user.click(button("Use updated order"));
  expect(picker().getByRole("checkbox", { name: /Act next/ })).not.toBeChecked();
  arrives("First turn in round 4");
  await user.click(button("Add 2 to combat"));
  expect(sent()).toHaveLength(1);
  expect(sent()[0]).toMatchObject({ versions: [1], picks: [{ initiative: 8 }, {}] });
  expect(sent()[0].picks[0]).not.toHaveProperty("actNext");
});

test.each([["is ready again on the same board", false], ["asks for a fresh look on another one", true]])(
  "the picker stays open and read-only without a connection, and its draft %s", async (_, changed) => {
    const { user, start, next } = await open();
    await pickScouts(user);
    act(() => socket().serverDisconnect());
    expect(await picker().findByText(/cannot be changed right now/)).toBeVisible();
    expect(button("Add 2 to combat")).toBeDisabled();
    expect(picker().getByLabelText("Initiative total")).toBeDisabled();
    // Looking around needs no board.
    await user.type(picker().getByRole("searchbox", { name: "Search by name" }), "hound");
    if (changed) next(advance(start as RosterState));
    act(() => socket().serverConnect());
    await user.click(button(/^Picks & options/));
    if (changed) await user.click(await picker().findByRole("button", { name: "Use updated order" }));
    await waitFor(() => expect(button("Add 2 to combat")).toBeEnabled());
    expect(picker().getByLabelText("Initiative total")).toHaveValue("8");
    expect(sent()).toEqual([]);
  });

/** Sends one scout and gets no answer. The next read shows the board with the addition, or without it. */
async function loseAnswer(saved: boolean) {
  const { user, start, next } = await open();
  await user.click(button(/^Pick one Scout/));
  socket().autoAck("encounter:request", () => {
    const result = previewAdditions(start as RosterState, sent()[0].picks,
      new Map(templates.map(row => [row.templateId, row])), reserveFacts, diceRolls(() => 3));
    if ("refused" in result) throw new Error(result.refused);
    next(saved ? result.board : advance(start as RosterState));
    return { success: false, error: "No answer", unconfirmed: true };
  });
  await user.click(button("Roll & add 1 to combat"));
  return user;
}

test("a lost answer closes the picker once the board shows the addition, and nothing is sent again", async () => {
  await loseAnswer(true);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add combatants" })).toBeNull());
  expect(localStorage.getItem("encounter.recent.1.1")).toBe("[102]");
  expect(sent()).toHaveLength(1);
});

test("a lost answer keeps the picks for a fresh review when the board does not show them, and nothing is sent again", async () => {
  const user = await loseAnswer(false);
  await user.click(await picker().findByRole("button", { name: "Review the board" }));
  expect(picker().getByRole("alert")).toHaveTextContent(/No answer came, and the board does not show this addition/);
  expect(picker().queryByRole("button", { name: /^Roll & add/ })).toBeNull();
  expect(localStorage.getItem("encounter.recent.1.1")).toBeNull();
  expect(sent()).toHaveLength(1);
});

test("a character in reserve is found there with the picks put aside, and the picker comes back with them", async () => {
  const { user } = await open();
  await user.click(button(/^Pick one Scout/));
  expect(picker().queryByRole("button", { name: /^Pick one Rook/ })).toBeNull();
  await user.click(button(/^In reserves · Rook/));
  await user.click(button("Find in Reserves"));
  expect(screen.queryByRole("dialog", { name: "Add combatants" })).toBeNull();
  await waitFor(() => expect(within(screen.getByRole("region", { name: "Reserves" })).getByRole("button", { name: /^Rook/ })).toHaveFocus());
  await user.click(screen.getByRole("button", { name: /Add combatants/ }));
  expect(button("Roll & add 1 to combat")).toBeEnabled();
  expect(sent()).toEqual([]);
});

test("in a running fight that nobody is in, the first arrival starts its turn at once", async () => {
  const { user } = await open(state(0, { phase: "running", currentRound: 1 }));
  expect(picker().getByText("Round 1 · Nobody is acting")).toBeVisible();
  await user.click(button(/^Pick one Hound/));
  await user.click(button(/^Picks & options/));
  arrives("Starts its turn now");
  expect(picker().queryByRole("checkbox", { name: /Act next/ })).toBeNull();
  // Two that both roll cannot say yet which of them it is.
  await user.click(button("Preview"));
  await user.click(button(/^Pick one Scout/));
  await user.click(button(/^Picks & options/));
  arrives("One turn starts now");
});

const arrival = (templateId: number, inReserve: boolean, initiative?: number) => ({ type: "add" as const, inReserve, partyMember: false,
  name: reserveFacts.get(templateId)!.name!, initiativeEntered: initiative !== undefined, member: entity({ templateId, initiative: initiative ?? 0 }) });

test("P26-R1: another GM’s unrelated arrival in the reserves asks for nothing, and Add names the new version", async () => {
  const { user, other } = await open();
  await pickScouts(user);
  other(arrival(HOUND, true));
  await user.click(button("Add 2 to combat"));
  expect(sent()).toEqual([expect.objectContaining({ versions: [1] })]);
});

test("P26-R1: another GM’s arrival on the same total shows whom the tie follows now before Add", async () => {
  const { user, other } = await open();
  await pickScouts(user);
  other(arrival(HOUND, false, 8));
  expect(await picker().findByRole("alert")).toHaveTextContent(/The roster changed.*Tied/);
  expect(picker().queryByRole("button", { name: /^Add 2/ })).toBeNull();
  await user.click(button("Use updated order"));
  await user.click(button("Add 2 to combat"));
  expect(sent()).toHaveLength(1);
});

test("P26-R2: Act next is given up when another turn of the same name is queued, and asks for a look", async () => {
  const start = reserveFight({ riders: true });
  start.roster.groups[0].name = "Watch riders";
  const { user, other } = await open(start);
  await pickScouts(user);
  await user.click(picker().getByRole("checkbox", { name: /Act next/ }));
  arrives("Next after Watch riders");
  other({ type: "deploy", memberIds: [east1, east2, east3, east4], timing: "actNext" });
  expect(await picker().findByRole("alert")).toHaveTextContent(/Act next was cleared/);
  expect(picker().queryByRole("button", { name: /^Add 2/ })).toBeNull();
  await user.click(button("Use updated order"));
  expect(picker().getByRole("checkbox", { name: /Act next/ })).not.toBeChecked();
  expect(sent()).toEqual([]);
});

test("P26-R3: a held key or a double click reviews a passed turn without adding", async () => {
  const { user, pass } = await open();
  await pickScouts(user);
  pass();
  const review = await picker().findByRole("button", { name: "Use updated order" });
  act(() => review.focus());
  await user.keyboard("{Enter>5/}");
  expect(button("Add 2 to combat")).toHaveFocus();
  expect(sent()).toEqual([]);
  await user.keyboard("{Enter}");
  expect(sent()).toHaveLength(1);
});

test("P26-R4: nothing puts the picker aside while its request is out, and the answer closes it", async () => {
  const { user } = await open();
  await user.click(button(/^Pick one Scout/));
  await user.click(button(/^In reserves · Rook/));
  await user.click(button("Roll & add 1 to combat"));
  expect(button("Find in Reserves")).toBeDisabled();
  await user.click(button("Find in Reserves"));
  await user.keyboard("{Escape}");
  expect(button("Adding…")).toBeDisabled();
  await act(async () => { socket().ack("encounter:request", { success: true }); });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add combatants" })).toBeNull());
  await user.click(screen.getByRole("button", { name: /Add combatants/ }));
  expect(button("Add to combat")).toBeDisabled();
  expect(button("Close picker")).toBeEnabled();
});

test("P26-R4: after a lost answer and a discard, a late sign of the addition leaves a new picker alone", async () => {
  const { user, start } = await open();
  await user.click(button(/^Pick one Scout/));
  await user.click(button(/^In reserves · Rook/));
  await user.click(button("Roll & add 1 to combat"));
  socket().autoAck("encounter:join", () => ({ success: false, error: "Down" }));
  await act(async () => { socket().ack("encounter:request", { success: false, error: "No answer", unconfirmed: true }); });
  expect(await picker().findByRole("button", { name: "Read the board again" })).toBeVisible();
  expect(button("Find in Reserves")).toBeDisabled();
  await user.click(button("Close picker"));
  expect(picker().getByRole("alertdialog")).toHaveTextContent(/got no answer, so check the roster/);
  await user.click(button("Discard picks"));
  await user.click(screen.getByRole("button", { name: /Add combatants/ }));
  await user.click(button(/^Pick one Hound/));
  // The addition was saved after all, and everyone hears of it.
  act(() => socket().serverEmit("encounter:operation", { encounterId: 7, operationId: "late", version: 1, createdAt: encounter.createdAt,
    appliedEvents: [{ type: "rosterChange", values: placeChange(start as RosterState, arrival(SCOUT, false, 12), reserveFacts) }] }));
  expect(await within(screen.getByRole("dialog", { name: "Add combatants" })).findByText("Hound", { selector: "b" })).toBeVisible();
  expect(button("Roll & add 1 to combat")).toBeEnabled();
  expect(sent()).toHaveLength(1);
});

test("P26-R6: during an inserted turn the roll’s cutoff is the count the round reached", async () => {
  const { user } = await open(advance(settle(reserveFight(), { type: "deploy", memberIds: [hawk], timing: "actNext" })));
  expect(picker().getByText("Initiative 8")).toBeVisible();
  await user.click(button(/^Pick one Scout/));
  await user.click(button(/^Picks & options/));
  expect(picker().getByText(/Totals above 10 wait until round 4/)).toBeVisible();
});

test("P26-R7: Find in Grave unfolds the section and puts focus on the row, with nothing restored", async () => {
  localStorage.setItem("grave-collapsed:7", "1");
  const start = reserveFight();
  start.entityStates.find(row => row.instanceId === rook)!.inReserve = false;
  start.entityStates.find(row => row.instanceId === rook)!.inGrave = true;
  const { user } = await open(start);
  await user.click(button(/^Pick one Scout/));
  await user.click(button(/^In grave · Rook/));
  await user.click(button("Find in Grave"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Rook, in the grave" })).toHaveFocus());
  expect(sent()).toEqual([]);
  await user.click(screen.getByRole("button", { name: /Add combatants/ }));
  expect(button("Roll & add 1 to combat")).toBeEnabled();
});

test("P26-R8: what players will see stays beside Add after a review", async () => {
  const { user, pass } = await open();
  await user.click(button(/^Pick one Scout/));
  await user.click(button(/^Picks & options/));
  await user.click(picker().getByLabelText("Hide from players"));
  expect(picker().getByText("1 hidden")).toBeVisible();
  pass();
  await user.click(await picker().findByRole("button", { name: "Use updated order" }));
  await user.click(button("Preview"));
  expect(picker().getByText("1 hidden")).toBeVisible();
  expect(button("Roll & add 1 to combat")).toBeEnabled();
});

test("P26-R1: an arrival whose stat block is still being read takes the board away for a moment and asks for nothing", async () => {
  const { user, other } = await open();
  await pickScouts(user);
  other({ ...arrival(HOUND, true), name: "Wyrm", member: entity({ templateId: 900 }) });
  await waitFor(() => expect(button("Add 2 to combat")).toBeEnabled());
  await user.click(button("Add 2 to combat"));
  expect(sent()).toEqual([expect.objectContaining({ versions: [1] })]);
});
