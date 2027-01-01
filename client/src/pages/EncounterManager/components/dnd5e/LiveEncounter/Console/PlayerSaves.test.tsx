import { creatureRolls } from "shared/domain/encounters/dnd5e/combat/rollsNow.js";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import type { HistoryEntry } from "shared/DTO/encounterHistory.js";
import { projectBoard } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { replayTurn } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { afterDamage, finishBoundary, pendingForTurn, resolveSaves, triggerBoundary } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import { LiveEncounter } from "../LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
afterEach(() => resetFakeSockets());

const encounter = { id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01" } as const;
const [SEREN, MIRA, HALE, WRAITH] = [0, 1, 2, 3];
const NAMES = ["Seren", "Mira", "Hale", "Wraith"];
const widths = [390, 1440];
const socket = () => fakeSocket("/encounter");
type Request = { baseVersion: number; requestedEvents: { type: string; values: Record<string, unknown> }[] };
const requests = () => socket().emitsOf("encounter:request").map(args => args[0] as Request);
const sent = () => requests().map(({ requestedEvents: [{ values }] }) => values);

type Fight = DnD5eEncounterState & RosterState;
const save = (ability: "wis" | "dex", dc = 14) => ({ ability, dc: { kind: "fixed", value: dc }, anchor: "target", boundary: "end", onSuccess: "endRecipient", onFailure: "continue" }) as const;
const apply = (board: Fight, source: number | "manual", targets: number[], preset: Partial<EffectPreset> & { name: string }) => {
  projectBoard(board, changeEffects(board.effects!, board, { type: "apply", source, targets: targets.map(instanceId => ({ instanceId })), preset })!);
  return board;
};
/** Seren and Mira, both the player's, share the first turn. Hale and a hidden Wraith follow. */
function fight({ web = true, bless = true, hit = true, members = [SEREN, MIRA] } = {}) {
  const board = normalizeDnD5eEncounterState(state(4, { id: 7, version: 3 }));
  board.entityStates.forEach((member, index) => Object.assign(member, { displayName: NAMES[index], initiative: [20, 20, 12, 8][index], initiativeEntered: true, hidden: index === WRAITH }));
  if (members.length > 1) board.roster!.groups = [{ id: 1, memberIds: members, name: "ZZ pair", initiative: 20, initiativeEntered: true, rollerId: SEREN }];
  const live = rosterState(board);
  live.currentTurn = 0;
  live.turnGeneration = 1;
  live.roster.schedule = { ...live.roster.schedule, occurrence: { id: 1, position: "group:1", reached: 20 }, remaining: [HALE, WRAITH].filter(id => !members.includes(id)).map(id => `actor:${id}` as const) };
  const next = live as Fight;
  if (bless) apply(next, SEREN, [SEREN, HALE], { name: "Bless", concentration: true });
  if (web) apply(next, HALE, [MIRA], { name: "Web", conditions: [{ name: "restrained" }], saves: [save("dex")] });
  if (hit && bless) projectBoard(next, afterDamage(next.effects!, SEREN, 8, false, next.settings.automation));
  return next;
}
const then = (board: Fight, change: (effects: EffectsState) => EffectsState) => {
  const next = structuredClone(board);
  next.version++;
  projectBoard(next, change(next.effects!));
  return next;
};
const hitAgain = (board: Fight) => then(board, effects => afterDamage(effects, SEREN, 4, false, board.settings.automation));
/** The same effect with another DC, as the GM corrects it. */
const revised = (board: Fight, dc: number) => then(board, effects => ({ ...effects, applications: effects.applications.map(app =>
  ({ ...app, snapshot: { ...app.snapshot, saves: app.snapshot.saves.map(rule => ({ ...rule, dc })) } })) }));
const settled = (board: Fight, id: number, outcome: "success" | "failure") => then(board, effects =>
  resolveSaves(effects, [{ pendingId: id, revision: effects.pending.find(p => p.id === id)!.revision, outcome }])!.state);
const advanced = (board: Fight) => {
  const live = rosterState(board), [end, start] = scheduledBoundaries(live, { type: "advance" });
  const ids = pendingForTurn(live).map(p => String(p.id));
  const finished = finishBoundary(live.effects!, end, ids, [], ids.length > 0)!;
  const next = { ...replayTurn(live)!.state, version: board.version + 1 } as Fight;
  projectBoard(next, triggerBoundary(finished.state, start, start.board));
  return next;
};

async function open(board: DnD5eEncounterState, width = 390, { controls = [SEREN, MIRA], rows = [] as HistoryEntry[] } = {}) {
  installLayoutApis();
  installMatchMedia(width);
  let shown = board, list = rows, gate: () => Promise<Response | undefined> | undefined = () => undefined;
  const templates = (now: number[], revision = 3) => board.entityStates.map(({ templateId, instanceId }) => ({
    templateId, name: NAMES[instanceId], role: instanceId < 2 ? "pc" : "creature", controllerUserIds: now.includes(instanceId) ? [2] : [9], controllerRevision: now.includes(instanceId) === controls.includes(instanceId) ? 3 : revision, createdAt: "2026-01-01", source: "MM",
    hp: 10, ac: 15, speeds: { walk: 30 }, saves: { dex: "+2", con: "+2", wis: "+4" }, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 12, cha: 10 } }));
  server.use(
    http.get("/api/dnd5e/encounters/7/numbers", () => json({ members: templates(controls).slice(0, 2).map((template, instanceId) =>
      ({ instanceId, ac: template.ac, rolls: creatureRolls(template) })) })),
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: templates(controls) })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
    http.get("/api/campaigns/1/encounter-history", () => json({ encounters: [] })),
    http.get("/api/dnd5e/encounters/7/history", async ({ request }) => {
      const query = new URL(request.url).searchParams;
      // Only Activity asks for originals. The board reads the run by the same route.
      const stopped = query.has("mine") ? await gate() : undefined;
      return stopped ?? json({ encounterId: 7, version: shown.version, phase: "running", runId: "fight", entries: list, nextCursor: null });
    }),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(shown) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  const { queryClient } = renderWithProviders(<KeyboardShortcutsProvider>
    <LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm={false} playerBoard={{ details: encounter }} />
  </KeyboardShortcutsProvider>, { route: "/encounter-manager/1", campaigns: [testCampaign({ id: 1 })], user: testUser({ id: 2, isGm: false }) });
  await screen.findAllByText(/^(Seren|Twin)$/, undefined, { timeout: 4000 });
  return {
    user: userEvent.setup(),
    /** What the server holds from now on, read by a rejoin. */
    holds: (next: DnD5eEncounterState) => { shown = next; },
    lists: (next: HistoryEntry[]) => { list = next; },
    gate: (next: typeof gate) => { gate = next; },
    show: async (next: DnD5eEncounterState) => {
      shown = next;
      await act(async () => {
        queryClient.setQueryData(ENCOUNTER_KEYS.state(7), { encounterState: structuredClone(next) });
        await new Promise(resolve => setTimeout(resolve, 20));
      });
    },
    controls: (next: number[]) => act(async () => {
      queryClient.setQueriesData({ queryKey: ENCOUNTER_KEYS.entityTemplates(7) }, Object.fromEntries(templates(next, 4).map(row => [row.templateId, row])));
      await new Promise(resolve => setTimeout(resolve, 20));
    }),
  };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const END = "End shared turn · Review saves";
const review = () => within(screen.getByRole("dialog", { name: "End shared turn" }));
const check = (name: RegExp) => within(review().getByRole("group", { name }));
const web = () => check(/^Mira .*Web/), concentration = () => check(/^Seren .*Concentration/);
const roll = async (user: ReturnType<typeof userEvent.setup>, row: ReturnType<typeof web>, text: string) => {
  if (!row.queryByRole("textbox")) await user.click(row.getByRole("button", { name: /^Roll entry/ }));
  await user.clear(row.getByRole("textbox"));
  await user.type(row.getByRole("textbox"), text);
};
const reachesEnd = (name = END) => waitFor(() => expect(button(name)).toBeEnabled(), { timeout: 4000 });
const pressed = () => within(screen.getByRole("dialog")).queryAllByRole("button", { pressed: true }).map(one => one.textContent);

test.each(widths)("a typed roll decides, a pressed result overrides it, and a changed DC clears that answer alone and says why (%i)", async width => {
  const board = fight(), { user, show } = await open(board, width);
  await reachesEnd();
  await user.click(button(END));
  expect(review().getByText("Seren, Mira", { selector: "strong" })).toBeVisible();
  expect(web().getByText("Turn end")).toBeVisible();
  expect(concentration().getByText("Due now")).toBeVisible();
  expect(web().getByText("DEX +2 · DC 14")).toBeVisible();
  await user.click(concentration().getByRole("button", { name: /^Pass/ }));
  await roll(user, web(), "12");
  expect(web().getByText("14 · Pass · Web ends here")).toBeVisible();
  expect(review().getByText("2 to apply · 0 for later")).toBeVisible();
  await user.click(web().getByRole("button", { name: /^Fail/ }));
  expect(web().getByRole("textbox")).toHaveValue("");
  expect(web().getByText("Web continues")).toBeVisible();
  await roll(user, web(), "12");

  await show(revised(board, 16));
  expect(review().getByText("Web save changed from DC 14 to 16. Check Mira’s result again.")).toBeVisible();
  expect(pressed()).toEqual(["Pass"]);
  expect(concentration().getByRole("button", { name: /^Pass/ })).toHaveAttribute("aria-pressed", "true");
  expect(review().getByText("1 to apply · 1 for later")).toBeVisible();
  await user.click(review().getByRole("button", { name: "Apply & end turn" }));
  const [mine] = board.effects!.pending;
  expect(sent()).toMatchObject([{ defer: true, resolutions: [{ pendingId: mine.id, outcome: "success" }] }]);
  expect(requests()).toHaveLength(1);
});

test.each(widths)("Back keeps the answers and a typed roll, also through a hit, and what changed meanwhile is said on return (%i)", async width => {
  const board = fight(), { user, show } = await open(board, width);
  await reachesEnd();
  await user.click(button(END));
  await user.click(concentration().getByRole("button", { name: /^Pass/ }));
  await roll(user, web(), "12");
  await user.click(review().getByRole("button", { name: "Back" }));
  const struck = structuredClone(board);
  struck.entityStates[HALE].currentHp -= 2;
  struck.version++;
  await show(struck);
  await user.click(button(END));
  expect(web().getByText("14 · Pass · Web ends here")).toBeVisible();
  await user.click(web().getByRole("button", { name: /^Roll entry/ }));
  expect(web().getByRole("textbox")).toHaveValue("12");
  await user.click(review().getByRole("button", { name: "Back" }));
  await show(revised(struck, 16));
  await user.click(button(END));
  expect(review().getByText("Web save changed from DC 14 to 16. Check Mira’s result again.")).toBeVisible();
  expect(pressed()).toEqual(["Pass"]);
});

test("Back returns the keyboard to what opened the saves, and Apply goes on to what is left of them", async () => {
  const { user, show } = await open(hitAgain(fight()));
  await reachesEnd();
  await user.click(button(END));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(button(END)).toHaveFocus());
  await user.click(button("2 pending saves"));
  await waitFor(() => expect(button("Back")).toHaveFocus());
  await user.click(button("Back"));
  await waitFor(() => expect(button("2 pending saves")).toHaveFocus());
  // The turn, and with it its button, goes while the review is open.
  await user.click(button(END));
  await show(advanced(fight()));
  await waitFor(() => expect(button("2 pending saves")).toHaveFocus());
});

test.each(widths)("a pending save leaves the reminder line where it is (%i)", async width => {
  const { user } = await open(fight(), width);
  expect(await screen.findByRole("button", { name: "1 pending save" })).toBeVisible();
  await user.click(button(/^Reminders/));
  expect(screen.getByText(/^Seren · Concentrating/)).toBeVisible();
  expect(screen.queryByText(/1 save pending/)).toBeNull();
});

test("a new check comes in blank, and a roll that is none holds the turn", async () => {
  const board = fight(), { user, show } = await open(board);
  await reachesEnd();
  await user.click(button(END));
  await user.click(concentration().getByRole("button", { name: /^Pass/ }));
  await show({ ...apply(structuredClone(board), HALE, [SEREN], { name: "Dread gaze", saves: [save("wis", 15)] }), version: 4 });
  expect(review().getByText("New turn-end save for Seren. Other answers kept.")).toBeVisible();
  expect(pressed()).toEqual(["Pass"]);
  await roll(user, web(), "21");
  expect(review().getByText("Enter a roll from 1 to 20.")).toBeVisible();
  expect(review().getByText("Check the d20 roll before continuing.")).toBeVisible();
  expect(review().getByRole("button", { name: /end turn/i })).toBeDisabled();
});

test("two effects and two characters of one name keep their own answers, and each line speaks of its own", async () => {
  const board = fight({ web: false, bless: false });
  for (const id of [SEREN, MIRA]) board.entityStates[id].displayName = "Twin";
  apply(apply(board, HALE, [SEREN], { name: "Web", saves: [save("dex")] }), HALE, [MIRA], { name: "Web", saves: [save("dex")] });
  const due = pendingForTurn(rosterState(board));
  const { user } = await open(board);
  await reachesEnd();
  await user.click(button(END));
  const rows = review().getAllByRole("group", { name: /Web/ });
  expect(rows).toHaveLength(2);
  expect(new Set(rows.map(row => row.getAttribute("aria-label"))).size).toBe(2);
  await user.click(within(rows[1]).getByRole("button", { name: /^Pass/ }));
  expect(rows[1]).toHaveTextContent("Web ends here");
  expect(rows[0]).toHaveTextContent("A pass ends this target’s effect");
  await user.click(review().getByRole("button", { name: "Apply & end turn" }));
  expect(sent()).toMatchObject([{ resolutions: [{ pendingId: due[1].id, outcome: "success" }] }]);
});

test.each(widths)("without a check the shared turn ends at once, and one held key ends it once (%i)", async width => {
  const { user } = await open(fight({ web: false, bless: false }), width);
  await reachesEnd("End shared turn");
  button("End shared turn").focus();
  await user.keyboard("{Enter>5/}");
  expect(requests()).toHaveLength(1);
  expect(sent()).toMatchObject([{ pendingIds: [], defer: false }]);
});

test("a held key on End shared turn opens the review and goes no further, and one on the confirm sends once", async () => {
  const { user } = await open(fight());
  await reachesEnd();
  button(END).focus();
  await user.keyboard("{Enter>5/}");
  expect(review().getByText("Unanswered saves stay pending.")).toBeVisible();
  expect(requests()).toHaveLength(0);
  review().getByRole("button", { name: "End turn · defer 2" }).focus();
  await user.keyboard("{Enter>5/}");
  expect(requests()).toHaveLength(1);
});

test("a deferred check waits in Saves without another Later, is not asked for again, and is settled without moving the turn", async () => {
  const board = then(fight(), effects => ({ ...effects, pending: effects.pending.map(row => ({ ...row, status: "deferred" as const })) }));
  const { user } = await open(board);
  await reachesEnd();
  await user.click(button(END));
  expect(review().getAllByRole("group")).toHaveLength(1);
  await user.click(review().getByRole("button", { name: "Back" }));
  await user.click(button("1 pending save"));
  const dialog = within(screen.getByRole("dialog", { name: "Pending saves" }));
  expect(dialog.getByText("Deferred")).toBeVisible();
  expect(dialog.queryByRole("button", { name: /^Later/ })).toBeNull();
  expect(dialog.getByRole("button", { name: "Apply selected" })).toBeDisabled();
  await user.click(dialog.getByRole("button", { name: /^Fail/ }));
  expect(dialog.getByText("Seren loses concentration. Bless ends for Seren and Hale.")).toBeVisible();
  await user.dblClick(dialog.getByRole("button", { name: "Apply selected" }));
  expect(sent()).toMatchObject([{ type: "resolve", resolutions: [{ pendingId: board.effects!.pending[0].id, outcome: "failure" }] }]);
  expect(requests()).toHaveLength(1);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("Dismiss is explained before it is sent", async () => {
  const { user } = await open(fight());
  await reachesEnd();
  await user.click(button(END));
  await user.click(web().getByRole("button", { name: /^Roll entry/ }));
  await user.click(web().getByRole("button", { name: /^Dismiss/ }));
  expect(web().getByText("Remove this check without a result.")).toBeVisible();
  await user.click(web().getByRole("button", { name: /^Later/ }));
  expect(web().getByText("Keep in Saves for later.")).toBeVisible();
});

test.each(widths)("an ended turn closes the review, says how many answers were not sent and sends none (%i)", async width => {
  const board = fight(), { user, show } = await open(board, width);
  await reachesEnd();
  await user.click(button(END));
  await user.click(concentration().getByRole("button", { name: /^Fail/ }));
  await user.click(web().getByRole("button", { name: /^Pass/ }));
  await show(advanced(board));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("Seren, Mira’s turn moved on. 2 marked saves were not sent.")).toBeVisible();
  // Both were put off with the turn, so each is asked again.
  await user.click(button("2 pending saves"));
  expect(pressed()).toEqual([]);
  expect(requests()).toHaveLength(0);
});

test.each(widths)("the end of the fight takes the review, its answers and Saves away, and leaves no way to end a turn (%i)", async width => {
  const board = fight(), { user, show } = await open(board, width);
  await reachesEnd();
  await user.click(button(END));
  await user.click(web().getByRole("button", { name: /^Pass/ }));
  server.use(http.get("/api/dnd5e/encounters/7/stats", () => json({ stats: null })));
  await show({ ...board, version: board.version + 1, phase: "ended" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("button", { name: /pending save|^End / })).toBeNull();
  expect(sent()).toEqual([]);
});

test("a check answered in another tab leaves the review with its answer, and the other answer stays", async () => {
  const board = fight(), { user, show } = await open(board);
  await reachesEnd();
  await user.click(button(END));
  await user.click(concentration().getByRole("button", { name: /^Pass/ }));
  await user.click(web().getByRole("button", { name: /^Fail/ }));
  await show(settled(board, board.effects!.pending[0].id, "success"));
  expect(review().getAllByRole("group")).toHaveLength(1);
  expect(web().getByRole("button", { name: /^Fail/ })).toHaveAttribute("aria-pressed", "true");
  await user.click(review().getByRole("button", { name: "Apply & end turn" }));
  expect(requests()).toHaveLength(1);
  expect(JSON.stringify(sent())).not.toContain('"success"');
});

test.each(widths)("losing one of the two characters takes End and the review away without a reason, and keeps the other's answer (%i)", async width => {
  const { user, controls } = await open(fight(), width);
  await reachesEnd();
  await user.click(button(END));
  await user.click(concentration().getByRole("button", { name: /^Pass/ }));
  await controls([SEREN]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("button", { name: /^End/ })).toBeNull();
  expect(document.body).not.toHaveTextContent(/lost|control|another player/i);
  await user.click(button("1 pending save"));
  expect(pressed()).toEqual(["Pass"]);
  await controls([]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("button", { name: /pending save/ })).toBeNull();
});

test("a hidden combatant in the turn takes End away without a word, and nothing of them or their saves shows", async () => {
  const board = fight({ members: [SEREN, MIRA, WRAITH] });
  apply(board, WRAITH, [WRAITH], { name: "ZZ hex", saves: [save("wis")] });
  const { user } = await open(board);
  await user.click(await screen.findByRole("button", { name: "1 pending save" }));
  expect(within(screen.getByRole("dialog")).getAllByRole("group")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: /^End/, hidden: true })).toBeNull();
  expect(document.body.innerHTML).not.toMatch(/Wraith|ZZ|[Hh]idden (member|combatant in)|cannot end/);
});

test.each([["the effect of a hidden creature", WRAITH], ["an effect with a hidden recipient", HALE]])("%s is neither named nor counted by its save and what follows", async (_, source) => {
  const board = fight({ web: false, bless: false });
  apply(board, SEREN, [SEREN, WRAITH], { name: "Bless", concentration: true });
  apply(board, source, [MIRA, WRAITH], { name: "Web", saves: [{ ...save("dex"), onSuccess: "endApplication" }] });
  projectBoard(board, afterDamage(board.effects!, SEREN, 8, false, board.settings.automation));
  const { user } = await open(board);
  await reachesEnd();
  await user.click(button(END));
  await user.click(concentration().getByRole("button", { name: /^Fail/ }));
  await user.click(web().getByRole("button", { name: /^Pass/ }));
  expect(review().getByText("Seren loses concentration. Bless ends for Seren.")).toBeVisible();
  expect(document.body.innerHTML).not.toMatch(/Wraith|Unavailable combatant/);
});

/** Sends, and the reply never comes. The server holds `then` by the time it is asked again. */
async function unanswered(session: Awaited<ReturnType<typeof open>>, press: () => Promise<void>, then: DnD5eEncounterState) {
  const answer = Promise.withResolvers<unknown>();
  const joins = socket().emitsOf("encounter:join").length;
  vi.spyOn(socket(), "timeout").mockReturnValueOnce({
    emit: (event, ...args) => {
      const ack = args.pop() as (error: Error) => void;
      void answer.promise.then(() => ack(new Error("operation has timed out")));
      return socket().emit(event, ...args);
    },
  });
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(then) }));
  await press();
  session.holds(then);
  await act(async () => { answer.resolve(undefined); await new Promise(done => setTimeout(done, 20)); });
  await waitFor(() => expect(socket().emitsOf("encounter:join").length).toBeGreaterThan(joins));
}

test("a shared advance without a reply that landed says whose turn it is, and promises nothing of Activity", async () => {
  const board = fight(), session = await open(board), { user } = session;
  await reachesEnd();
  await user.click(button(END));
  await user.click(web().getByRole("button", { name: /^Pass/ }));
  await unanswered(session, () => user.click(review().getByRole("button", { name: "Apply & end turn" })), advanced(board));
  expect(await screen.findByText("Seren, Mira’s turn moved on, and no answer came for it. It is Hale’s turn now.")).toBeVisible();
  expect(document.body).not.toHaveTextContent(/not sent|not recorded|Activity shows/);
  expect(requests()).toHaveLength(1);
});

test("a direct advance without a reply that went to a hidden combatant is told as the board shows it", async () => {
  const board = fight({ web: false, bless: false });
  Object.assign(board.entityStates[HALE], { hidden: true, displayName: "ZZ lurker" });
  const session = await open(board);
  await reachesEnd("End shared turn");
  await unanswered(session, () => session.user.click(button("End shared turn")), advanced(board));
  expect(await screen.findByText(/^Seren, Mira’s turn moved on, and no answer came for it\. It is Hidden combatant’s turn now\.$/)).toBeVisible();
  expect(document.body).not.toHaveTextContent(/ZZ|Hale/);
  expect(requests()).toHaveLength(1);
});

test("an advance without a reply that never arrived leaves the review, its answers and the turn, and sends nothing again", async () => {
  const board = fight(), session = await open(board), { user } = session;
  await reachesEnd();
  await user.click(button(END));
  await user.click(web().getByRole("button", { name: /^Pass/ }));
  await unanswered(session, () => user.click(review().getByRole("button", { name: "Apply & end turn" })), board);
  expect(await screen.findByText("No answer came. The turn has not moved. Your answers are still here.")).toBeVisible();
  expect(pressed()).toEqual(["Pass"]);
  expect(requests()).toHaveLength(1);
});

test.each([["landed", true], ["never arrived", false]])("saved results without a reply that %s are told by the checks that still wait", async (_, landed) => {
  const board = fight({ web: false }), session = await open(board), { user } = session;
  await user.click(await screen.findByRole("button", { name: "1 pending save" }));
  const dialog = () => within(screen.getByRole("dialog", { name: "Pending saves" }));
  await user.click(dialog().getByRole("button", { name: /^Pass/ }));
  await unanswered(session, () => user.click(dialog().getByRole("button", { name: "Apply selected" })), landed ? settled(board, board.effects!.pending[0].id, "success") : board);
  expect(await screen.findByText(landed ? "No answer came. None of these saves waits any more." : "No answer came. These saves still wait. Your answers are still here.")).toBeVisible();
  expect(document.body).not.toHaveTextContent(/Nothing was sent|went with its save/);
  expect(requests()).toHaveLength(1);
});

test("a refused advance says so in the review and keeps the answers", async () => {
  const { user } = await open(fight());
  await reachesEnd();
  await user.click(button(END));
  await user.click(web().getByRole("button", { name: /^Pass/ }));
  socket().autoAck("encounter:request", () => ({ success: false, error: "Conflict" }));
  await user.click(review().getByRole("button", { name: "Apply & end turn" }));
  expect(await screen.findByText(/^The turn was not ended\. Your answers are still here\./)).toBeVisible();
  expect(pressed()).toEqual(["Pass"]);
});

const row: HistoryEntry = { operationId: "hit", version: 2, summary: "Damage 4", source: "player", actorUserId: 2, round: 1, createdAt: "", isEffective: true, reversal: null,
  affected: [{ instanceId: HALE, name: "Hale" }], results: [],
  correction: { ok: true, preview: { encounterId: 7, runId: "fight", version: 3, kind: "undo", anchorOperationId: "hit", targets: [{ operationId: "hit", expectedLastReversalId: null }] },
    review: true, outcomes: [{ kind: "hp", instanceId: HALE, name: "Hale", before: 6, after: 10 }] } };
type Loss = [string, (board: Fight) => void];
const shownHp = ({ settings }: Fight, monsterHp: "exact" | "status") => ({ ...settings, visibility: { ...settings.visibility, monsterHp } });
const losses: Loss[] = [
  ["hidden", board => { board.entityStates[HALE].hidden = true; }],
  ["disguised", board => { Object.assign(board.entityStates[HALE], { displayName: "Cloaked figure", displayNameSource: "explicit" }); }],
  ["shown by Status alone", board => { board.settings = shownHp(board, "status"); }],
];
test.each(losses.flatMap(([name, change]) => widths.flatMap(width => (["slow", "failed"] as const).map(how => ({ name, change, width, how })))))(
  "a combatant that is $name takes the rows and an open review of them away at once, through a $how read ($width)", async ({ change, width, how }) => {
    const board = fight({ web: false, bless: false });
    board.settings = shownHp(board, "exact");
    const { user, show, gate, lists } = await open(board, width, { rows: [row] });
    await user.click(button("Activity"));
    await user.click(await screen.findByRole("button", { name: /^Review Undo/ }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Hale");
    const wait = Promise.withResolvers<void>();
    gate(async () => { await wait.promise; return how === "failed" ? apiError(500, "Down") : undefined; });
    const next = structuredClone(board);
    next.version++;
    change(next);
    lists([]);
    await show(next);
    const activity = screen.getByRole("dialog", { name: "Activity" });
    const gone = () => expect(activity).not.toHaveTextContent(/Hale|6|10/);
    gone();
    // A harmless change does not bring them back either.
    await show({ ...structuredClone(next), version: next.version + 1 });
    gone();
    wait.resolve();
    expect(await within(activity).findByText(how === "failed" ? "Retry" : "No activity yet.")).toBeVisible();
    gone();
  });

/** The turn went on and the check that the player had answered is over. */
const over = (board: Fight, change: (next: Fight) => void = () => {}) => {
  const next = advanced(board);
  projectBoard(next, { ...next.effects!, pending: [] });
  change(next);
  return next;
};
/** Hale acts, and the player has marked the one check that waits for Seren. */
async function markedInHalesTurn() {
  const board = advanced(fight({ web: false })), session = await open(board);
  await session.user.click(await screen.findByRole("button", { name: "1 pending save" }));
  await session.user.click(button(/^Pass/));
  return { ...session, board };
}
const UNNAMED = "The turn moved on. One marked save was not sent.";
test.each(losses.slice(0, 2))("the line about marked saves stops naming a combatant that is %s after it, in the same step or during a dropped connection", async (_, change) => {
  const first = await markedInHalesTurn(), next = over(first.board);
  await first.show(next);
  expect(await screen.findByText("Hale’s turn moved on. One marked save was not sent.")).toBeVisible();
  const later = structuredClone(next);
  later.version++;
  change(later);
  await first.show(later);
  expect(screen.getByText(UNNAMED)).toBeVisible();
  expect(document.body).not.toHaveTextContent("Hale");
});
test.each(losses.slice(0, 2).flatMap(([name, change]) => [false, true].map(dropped => ({ name, change, dropped }))))(
  "nor does it name one that is $name by the time the turn moved on (reconnect $dropped)", async ({ change, dropped }) => {
    const { board, show, holds } = await markedInHalesTurn(), next = over(board, change);
    if (dropped) {
      act(() => socket().serverDisconnect());
      holds(next);
      act(() => socket().serverConnect());
    } else await show(next);
    expect(await screen.findByText(UNNAMED, undefined, { timeout: 4000 })).toBeVisible();
    expect(document.body).not.toHaveTextContent("Hale");
  });

test("the line about a turn that still stands names whom the board shows, and nobody who left sight since", async () => {
  const board = fight(), session = await open(board), { user, show } = session;
  await reachesEnd();
  await user.click(button(END));
  await unanswered(session, () => user.click(review().getByRole("button", { name: /^End turn/ })), board);
  await user.click(await screen.findByRole("button", { name: "Back" }));
  expect(await screen.findByText("No answer came for it. It is still Seren, Mira’s turn.")).toBeVisible();
  // Mira is another player's now, and then hidden.
  await session.controls([SEREN]);
  const hidden = structuredClone(board);
  hidden.version++;
  hidden.entityStates[MIRA].hidden = true;
  await show(hidden);
  expect(await screen.findByText("No answer came for it. It is still Seren’s turn.")).toBeVisible();
  expect(document.body).not.toHaveTextContent("Mira");
});

/** Two presses before the page has drawn anything. */
const twice = (one: HTMLElement) => act(async () => { fireEvent.click(one); fireEvent.click(one); await Promise.resolve(); });
test("two presses in one step end a turn once", async () => {
  await open(fight({ web: false, bless: false }));
  await reachesEnd("End shared turn");
  await twice(button("End shared turn"));
  expect(requests()).toHaveLength(1);
});
test("two presses in one step send a review once", async () => {
  const { user } = await open(fight());
  await reachesEnd();
  await user.click(button(END));
  await twice(button(/^End turn · defer/));
  expect(requests()).toHaveLength(1);
});
