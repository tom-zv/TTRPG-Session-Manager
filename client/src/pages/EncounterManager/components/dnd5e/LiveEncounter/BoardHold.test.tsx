import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { resolveEncounterSettings } from "shared/domain/encounters/dnd5e/settings.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { boundNeris } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";
import { turnLabel } from "src/test/turnLabel.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { notesRead } from "src/test/msw/prepReads.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { PlayerEncounter } from "../../PlayerEncounter.js";
import { LiveEncounter } from "./LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const player = testUser({ id: 2, isGm: false });
const campaign = testCampaign();
const encounter: CurrentEncounterDTO = {
  id: 7, system: "dnd5e", campaignId: campaign.id, name: "Ford", description: "", location: "",
  difficulty: "", status: "active", createdAt: "2026-11-01T00:00:00.000Z",
};
const run = "00000000-0000-4000-8000-000000000001";
const seren = { ...boundNeris.entity, name: "Seren", controllerRevision: 0, controllerUserIds: [player.id] };
const goblin = { ...seren, templateId: 202, role: "creature", name: "Goblin", controllerUserIds: [] };
const ogre = { ...goblin, templateId: 205, name: "Ogre" };
const troll = { ...goblin, templateId: 300, name: "Secret Troll" };
const wisp = { ...goblin, templateId: 301, name: "Secret Wisp" };
const SEREN = 3, GOBLIN = 4, OGRE = 7, TROLL = 8;

const fight = () => state(3, {
  id: encounter.id, version: 41, currentTurn: 1,
  settings: resolveEncounterSettings({ visibility: { monsterHp: "hidden" } }),
  initiativeOrder: [SEREN, GOBLIN, OGRE], nextInstanceId: TROLL,
  entityStates: [
    entity({ instanceId: SEREN, templateId: seren.templateId, maxHp: 40, currentHp: 33 }),
    entity({ instanceId: GOBLIN, templateId: goblin.templateId, maxHp: 7, currentHp: 6 }),
    entity({ instanceId: OGRE, templateId: ogre.templateId, maxHp: 59, currentHp: 59 }),
  ],
});

let snapshot: DnD5eEncounterState;
/** The run the server's history names, and who gets a table prompt instead of their defenses. */
let runId: string;
let concealed: number[];
let templates: (typeof goblin)[];
/** The newcomers' reads that wait for the test, oldest first. `true` answers, `false` fails. */
let reads: PromiseWithResolvers<boolean>[];
const newcomers = [troll.templateId, wisp.templateId];
const socket = () => fakeSocket("/encounter");

beforeEach(() => {
  installLayoutApis();
  snapshot = fight();
  runId = run;
  concealed = [];
  templates = [seren as typeof goblin, goblin, ogre, troll, wisp];
  reads = [];
  server.use(
    notesRead,
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/campaigns/1/current-encounter", () => json({ encounter })),
    http.get("/api/campaigns/1/encounter-history", () => json({ encounters: [] })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [seren] })),
    http.get("/api/dnd5e/encounters/7/history", () => json({
      encounterId: 7, version: snapshot.version, phase: snapshot.phase, runId, entries: [], nextCursor: null,
    })),
    http.post("/api/dnd5e/entities/batch", async ({ request }) => {
      const { entityIds } = await request.json() as { entityIds: number[] };
      if (entityIds.some(id => newcomers.includes(id))) {
        const read = Promise.withResolvers<boolean>();
        reads.push(read);
        if (!await read.promise) return apiError(500, "Secret Troll 300 could not be read");
      }
      return json({ entities: templates.filter(template => entityIds.includes(template.templateId)) });
    }),
    http.get("/api/dnd5e/encounters/7/damage-preview", ({ request }) => {
      const query = new URL(request.url).searchParams;
      const member = (instanceId: number) => ({
        instanceId, templateId: snapshot.entityStates.find(candidate => candidate.instanceId === instanceId)!.templateId,
      });
      const source = query.get("sourceId");
      return json({
        encounterId: 7, version: snapshot.version, runId: run, source: source === "none" ? null : member(Number(source)),
        recipients: query.get("targetIds")!.split(",").map(Number).map(targetId => (
          { recipient: member(targetId), facts: concealed.includes(targetId) ? { targetId, status: "settled" } : { targetId, status: "known", defenses: [] } })),
      });
    }),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  socket().autoAck("pc-sheet:watch", () => ({ success: true }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetFakeSockets();
});

type Seat = "player on a phone" | "player on a desktop" | "GM";
const seats: Seat[] = ["player on a phone", "player on a desktop", "GM"];

async function open(seat: Seat) {
  if (seat === "player on a phone") installMatchMedia(390, { pointer: "coarse" });
  else installMatchMedia(1440);
  const gm = seat === "GM";
  const view = renderWithProviders(
    <KeyboardShortcutsProvider>
      {gm ? <LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm /> : <PlayerEncounter />}
    </KeyboardShortcutsProvider>,
    { user: gm ? testUser({ id: 1, isGm: true }) : player, campaigns: [campaign], route: gm ? "/encounter-manager/1/7" : "/encounter-manager/1" },
  );
  // The first board of the file also loads its modules, which takes longer than the default wait on a busy machine.
  if (gm) await screen.findByRole("button", { name: "Deal damage to Seren" }, { timeout: 4000 });
  else await screen.findByText(turnLabel(/^(Your|Current) turn$/), undefined, { timeout: 4000 });
  return { ...view, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const requests = () => socket().emitsOf("encounter:request");
const events = (...appliedEvents: object[]) => {
  const version = snapshot.version + 1;
  snapshot = { ...snapshot, version };
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: 7, operationId: `op-${version}`, version, createdAt: encounter.createdAt, appliedEvents,
  }));
};
const add = (template: typeof goblin, values: object = {}) =>
  ({ type: "addEntity", values: { templateId: template.templateId, name: template.name, hp: 84, ...values } });
/** The server's own copy after the added creature, for a preview or a join that comes later. */
const arrived = (template: typeof goblin, instanceId = TROLL) => {
  snapshot = { ...snapshot, nextInstanceId: instanceId + 1, initiativeOrder: [...snapshot.initiativeOrder, instanceId],
    entityStates: [...snapshot.entityStates, entity({ instanceId, templateId: template.templateId, maxHp: 84, currentHp: 84 })] };
};
const waiting = (count = 1) => waitFor(() => expect(reads).toHaveLength(count));
const answer = (index: number, found: boolean) => act(async () => reads[index].resolve(found));
const shows = (name: string) => document.body.textContent.includes(name);
/** The board's own loading and connection screens, which a held board never falls back to. */
const lostText = /Connecting to encounter|Failed to load|connection|reconnect/i;

async function startAction(user: ReturnType<typeof userEvent.setup>, name: string, action: "Damage" | "Heal") {
  const rows = screen.getAllByRole("button", { name: new RegExp(name) })
    .filter(row => row.hasAttribute("aria-pressed") && !/^My sheet/i.test(row.getAttribute("aria-label") ?? ""));
  await user.click(rows[0]);
  await user.click(await screen.findByRole("button", { name: action }));
}

/** Opens damage on Seren and types the first digit of a final amount. */
async function typing(seat: Seat) {
  const session = await open(seat);
  const { user } = session;
  if (seat === "GM") await user.click(button("Deal damage to Seren"));
  else await startAction(user, "Seren", "Damage");
  await user.keyboard("16");
  await user.click(await screen.findByRole("button", { name: /Adjust damage/ }));
  await user.click(button("Set final damage"));
  const field = screen.getByLabelText("Final damage for Seren");
  await user.keyboard("1");
  const openForm = () => screen.getByRole("form", { name: seat === "GM" ? "Action targets" : "Damage" });
  const form = openForm();
  const submit = () => [...openForm().querySelectorAll<HTMLButtonElement>("button")].find(candidate => candidate.type === "submit");
  const send = async () => {
    await user.click(button("Done"));
    await waitFor(() => expect(submit()).toBeEnabled());
    await user.click(submit()!);
    expect(requests()).toMatchObject([[{ baseVersion: snapshot.version, requestedEvents: [{ type: "reviewDamage", values: {
      expression: "16", recipients: [{ recipient: { instanceId: SEREN }, finalAmount: 12 }],
    } }] }]]);
  };
  return { ...session, field, form, submit, send };
}

test.each(seats)("a final amount being typed survives the first creature of a kind, sends nothing until its details are in, then sends 16 with 12 (%s)", async seat => {
  const { user, field, form, submit, send } = await typing(seat);
  events(add(troll));
  arrived(troll);
  await waiting();
  await user.keyboard("2");
  expect(field).toHaveFocus();
  expect(field).toHaveValue("12");
  expect(document.body).not.toHaveTextContent(lostText);
  expect(submit()?.disabled ?? true).toBe(true);
  await act(async () => { fireEvent.submit(form); });
  expect(requests()).toHaveLength(0);
  expect(shows("Secret Troll")).toBe(false);

  await answer(0, true);
  await waitFor(() => expect(shows("Secret Troll")).toBe(true));
  expect(field).toHaveFocus();
  expect(field).toHaveValue("12");
  await send();
});

test.each(seats)("a final amount being typed survives the last creature of a kind leaving, which reads nothing (%s)", async seat => {
  const { user, field, send } = await typing(seat);
  let batches = 0;
  server.use(http.post("/api/dnd5e/entities/batch", () => { batches++; return apiError(500, "Unexpected"); }));
  events({ type: "removeEntity", values: { instanceId: OGRE } });
  // The board has moved on in the same step: nothing was held.
  expect(shows("Ogre")).toBe(false);
  await user.keyboard("2");
  expect(field).toHaveFocus();
  expect(field).toHaveValue("12");
  await send();
  expect(batches).toBe(0);
});

test.each(seats)("a failed read keeps the draft, says so without a creature, and Retry reads only the details again (%s)", async seat => {
  const { user, field, form, send } = await typing(seat);
  await user.keyboard("2");
  events(add(troll));
  arrived(troll);
  await waiting();
  await answer(0, false);
  const alert = (await screen.findAllByText("The board could not be updated."))[0];
  expect(alert.closest("[role=alert]")).toHaveTextContent(/^The board could not be updated\. ?Retry$/);
  expect(document.body.innerHTML).not.toMatch(/Secret/);
  expect(document.body).not.toHaveTextContent(lostText);
  await act(async () => { fireEvent.submit(form); });
  expect(requests()).toHaveLength(0);
  expect(field).toHaveValue("12");

  const joins = socket().emitsOf("encounter:join").length;
  await user.click(screen.getAllByRole("button", { name: "Retry" })[0]);
  await waiting(2);
  expect(document.body.innerHTML).not.toMatch(/Secret/);
  await answer(1, true);
  await waitFor(() => expect(shows("Secret Troll")).toBe(true));
  expect(screen.queryByText("The board could not be updated.")).toBeNull();
  expect(socket().emitsOf("encounter:join")).toHaveLength(joins);
  expect(requests()).toHaveLength(0);
  expect(field).toHaveValue("12");
  await send();
});

test("while the board is held the GM's Next Turn and its key send nothing, and work again once it moves on", async () => {
  const { user } = await open("GM");
  events(add(troll));
  await waiting();
  expect(button(/Next Turn/)).toBeDisabled();
  await user.keyboard("t");
  fireEvent.click(button(/Next Turn/));
  expect(requests()).toHaveLength(0);
  await answer(0, true);
  await waitFor(() => expect(button(/Next Turn/)).toBeEnabled());
  await user.keyboard("t");
  await waitFor(() => expect(requests()).toMatchObject([[{ baseVersion: 42, requestedEvents: [{ type: "advanceTurn" }] }]]));
});

test.each(seats)("Activity does not name a newcomer before the board shows them (%s)", async seat => {
  const { user } = await open(seat);
  server.use(http.get("/api/dnd5e/encounters/7/history", () => json({
    encounterId: 7, version: snapshot.version, phase: "running", runId: run, nextCursor: null, entries: [
      { operationId: "b", version: 42, summary: "Combatant added", affected: [{ instanceId: TROLL, name: "Secret Troll" }] },
      { operationId: "a", version: 41, summary: "Earlier action", affected: [] },
    ].map(row => ({ ...row, round: 1, createdAt: encounter.createdAt, actorUserId: null, source: "gm", results: [], isEffective: true, reversal: null, correction: null })),
  })));
  events(add(troll));
  await waiting();
  await user.click(button(/^Activity/));
  expect((await screen.findAllByText(/Earlier action/)).length).toBeGreaterThan(0);
  expect(document.body.innerHTML).not.toMatch(/Secret/);
  await answer(0, true);
  expect((await screen.findAllByText(/Combatant added/)).length).toBeGreaterThan(0);
});

test("a player's End turn sends nothing while the board is held", async () => {
  await open("player on a phone");
  events({ type: "nextTurn", values: {} }, { type: "nextTurn", values: {} });
  await screen.findByText(turnLabel("Your turn", "Seren"));
  events(add(troll));
  await waiting();
  const end = button(/^End .*turn$/i);
  expect(end).toBeDisabled();
  fireEvent.click(end);
  expect(requests()).toHaveLength(0);
});

test.each(seats)("two creatures added in a row land together, and the state between them is never shown (%s)", async seat => {
  const { field, send, user } = await typing(seat);
  events(add(troll));
  arrived(troll);
  await waiting();
  events(add(wisp));
  arrived(wisp, TROLL + 1);
  await waiting(2);
  await answer(0, true);
  expect(document.body.innerHTML).not.toMatch(/Secret/);
  await user.keyboard("2");
  expect(field).toHaveFocus();
  await answer(1, true);
  await waitFor(() => expect(shows("Secret Wisp")).toBe(true));
  expect(shows("Secret Troll")).toBe(true);
  await send();
});

const settleReads = async (done: () => void) => waitFor(async () => {
  await act(async () => reads.forEach(read => read.resolve(true)));
  done();
});
const reconnect = () => act(() => { socket().serverDisconnect(); socket().serverConnect(); });

test("the GM's typed final amount survives a rejoin during the read and is sent on the joined board", async () => {
  const { user, send } = await typing("GM");
  events(add(troll));
  arrived(troll);
  await waiting();
  await user.keyboard("2");
  // Without a connection the form is put away, and it opens again with its draft.
  reconnect();
  expect(shows("Secret Troll")).toBe(false);
  await settleReads(() => expect(shows("Secret Troll")).toBe(true));
  await send();
});

test("a player whose connection drops during the read keeps the board, and loses the draft to the connection as always", async () => {
  await typing("player on a phone");
  events(add(troll));
  arrived(troll);
  await waiting();
  reconnect();
  expect(shows("Goblin")).toBe(true);
  expect(shows("Secret Troll")).toBe(false);
  await settleReads(() => expect(shows("Secret Troll")).toBe(true));
  expect(document.body).toHaveTextContent("Connection lost. Your unsent action was canceled.");
  expect(requests()).toHaveLength(0);
});

test.each(["slow", "failed"])("losing access to the campaign during a %s read takes the held board away", async read => {
  await open("player on a phone");
  events(add(troll));
  await waiting();
  if (read === "failed") {
    await answer(0, false);
    await screen.findByText("The board could not be updated.");
  }
  expect(shows("Goblin")).toBe(true);
  socket().autoAck("encounter:join", () => ({ success: false, error: "Encounter not found" }));
  reconnect();
  await waitFor(() => expect(shows("Goblin")).toBe(false));
  await act(async () => reads.forEach(entry => entry.resolve(true)));
  expect(document.body).not.toHaveTextContent(/Goblin|Seren|Ogre|Secret/);
});

/** What each newer state takes away, and what must be gone from a player's page at once. */
const taken: Record<string, { event: () => void; gone: RegExp; after: () => void }> = {
  "a member is hidden": {
    event: () => events(add(troll), { type: "setHidden", values: { targetId: GOBLIN, hidden: true } }),
    gone: /Goblin/, after: () => expect(shows("Goblin")).toBe(false),
  },
  "a member is disguised": {
    event: () => events(add(troll), { type: "rosterChange", values: { type: "identity", instanceId: GOBLIN,
      displayName: "Pilgrim", displayNameSource: "explicit", publicIdentity: { disguised: true, icon: null } } }),
    gone: /Goblin/, after: () => { expect(shows("Goblin")).toBe(false); expect(shows("Pilgrim")).toBe(true); },
  },
  "the fight ends": {
    event: () => events(add(troll), { type: "endCombat", values: {} }),
    gone: /Goblin|End turn/, after: () => expect(screen.queryByText(turnLabel(/turn$/))).toBeNull(),
  },
};
test.each(Object.keys(taken).flatMap(change => ["slow", "failed"].flatMap(read =>
  (["player on a phone", "player on a desktop"] as const).map(seat => [change, read, seat] as const))))(
  "when %s, the old board leaves at once on a %s read (%s)", async (change, read, seat) => {
    const { user } = await open(seat);
    const { event, gone, after } = taken[change];
    event();
    expect(document.body).not.toHaveTextContent(gone);
    expect(document.body.innerHTML).not.toMatch(/Goblin|Secret/);
    expect(screen.getByText(/^Connecting to encounter/)).toBeVisible();
    await waiting();
    if (read === "failed") {
      await answer(0, false);
      await screen.findByText(/Failed to load encounter data\./);
    }
    expect(document.body.innerHTML).not.toMatch(/Goblin|Secret/);
    if (read === "failed") {
      await user.click(button("Retry"));
      await waiting(2);
    }
    await answer(reads.length - 1, true);
    await waitFor(() => expect(shows("Secret Troll")).toBe(true));
    after();
  });

test.each(["slow", "failed"])("a member hidden while the board is already held on a %s read takes it away then", async read => {
  await open("player on a phone");
  events(add(troll));
  await waiting();
  expect(shows("Goblin")).toBe(true);
  if (read === "failed") {
    await answer(0, false);
    await screen.findByText("The board could not be updated.");
  }
  events({ type: "setHidden", values: { targetId: GOBLIN, hidden: true } });
  expect(document.body.innerHTML).not.toMatch(/Goblin/);
  // Shown again before the details arrive: the old board does not come back.
  events({ type: "setHidden", values: { targetId: GOBLIN, hidden: false } });
  expect(document.body.innerHTML).not.toMatch(/Goblin/);
});

test.each(["slow", "failed"])("losing control of the player's character during a %s read takes the board and its draft away", async read => {
  const { form } = await typing("player on a desktop");
  events(add(troll));
  arrived(troll);
  await waiting();
  if (read === "failed") {
    await answer(0, false);
    await screen.findByText("The board could not be updated.");
  }
  templates = templates.map(template => ({ ...template, controllerUserIds: [], controllerRevision: 1 }));
  act(() => socket().serverEmit("encounter:templateUpdated", { templateId: seren.templateId }));
  await waitFor(() => expect(form).not.toBeInTheDocument());
  expect(shows("Goblin")).toBe(false);
  await settleReads(() => expect(screen.getByText("Watching")).toBeVisible());
  expect(screen.queryByRole("form", { name: "Damage" })).toBeNull();
  expect(requests()).toHaveLength(0);
});

test.each(["player on a phone", "player on a desktop"] as const)("a newcomer added under a disguise is never shown by its real name, not for one frame (%s)", async seat => {
  await open(seat);
  const seen: string[] = [];
  const observer = new MutationObserver(() => seen.push(document.body.innerHTML));
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  events(add(troll), { type: "rosterChange", values: { type: "identity", instanceId: TROLL,
    displayName: "Pilgrim", displayNameSource: "explicit", publicIdentity: { disguised: true, icon: null } } });
  await waiting();
  await answer(0, true);
  await waitFor(() => expect(shows("Pilgrim")).toBe(true));
  observer.disconnect();
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.filter(html => /Secret|Troll/.test(html))).toEqual([]);
});

test("a turn that begins while the board is held is announced once, when the board shows it", async () => {
  const vibrate = vi.fn();
  vi.stubGlobal("navigator", { ...navigator, vibrate });
  server.use(http.get("/api/users/me/preferences", () => json({ preferences: { feedback: { vibration: true } } })));
  const { user } = await open("player on a phone");
  await user.click(button("Alerts"));
  await waitFor(() => expect(screen.getByRole("switch", { name: /^Vibration/ })).toBeChecked());
  await user.keyboard("{Escape}");
  const cues = () => vibrate.mock.calls.filter(([ms]) => ms > 0).length;
  events(add(troll));
  await waiting();
  // Ogre, then the newcomer, then Seren.
  for (let turn = 0; turn < 3; turn++) events({ type: "nextTurn", values: {} });
  expect(screen.queryByText(turnLabel("Your turn", "Seren"))).toBeNull();
  expect(cues()).toBe(0);
  await answer(0, true);
  await screen.findByText(turnLabel("Your turn", "Seren"));
  await waitFor(() => expect(cues()).toBe(1));
  events({ type: "damage", values: { targetId: OGRE, amount: 1, source: { kind: "unknown" } } });
  expect(cues()).toBe(1);
});

test.each(["before", "after"] as const)("a turn that begins %s the read of a held board fails is not announced when a retry shows it", async when => {
  const vibrate = vi.fn();
  vi.stubGlobal("navigator", { ...navigator, vibrate });
  server.use(http.get("/api/users/me/preferences", () => json({ preferences: { feedback: { vibration: true } } })));
  const { user } = await open("player on a phone");
  await user.click(button("Alerts"));
  await waitFor(() => expect(screen.getByRole("switch", { name: /^Vibration/ })).toBeChecked());
  await user.keyboard("{Escape}");
  // Ogre, then the newcomer, then Seren.
  const toSeren = () => { for (let turn = 0; turn < 3; turn++) events({ type: "nextTurn", values: {} }); };
  events(add(troll));
  await waiting();
  if (when === "before") toSeren();
  await answer(0, false);
  await screen.findAllByText("The board could not be updated.");
  if (when === "after") toSeren();
  await user.click(await screen.findByRole("button", { name: "Retry" }));
  await waiting(2);
  await answer(1, true);
  await screen.findByText(turnLabel("Your turn", "Seren"));
  events({ type: "damage", values: { targetId: OGRE, amount: 1, source: { kind: "unknown" } } });
  expect(vibrate.mock.calls.filter(([ms]) => ms > 0)).toEqual([]);
});

const players = ["player on a phone", "player on a desktop"] as const;
const paths = players.flatMap(seat => (["slow", "failed"] as const).map(read => [seat, read] as const));
const hideGoblin = { type: "setHidden", values: { targetId: GOBLIN, hidden: true } };
/** A new kind arrives, someone is hidden before its details are in, and the board comes back afterwards. */
async function awayAndBack(user: ReturnType<typeof userEvent.setup>, read: "slow" | "failed") {
  events(add(troll));
  arrived(troll);
  await waiting();
  if (read === "failed") {
    await answer(0, false);
    await screen.findAllByText("The board could not be updated.");
  }
  events(hideGoblin);
  expect(screen.queryByRole("form")).toBeNull();
  if (read === "failed") {
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    await waiting(2);
  }
  await answer(reads.length - 1, true);
  await screen.findByRole("form");
}

test.each(paths)("a hit being adjusted comes back in Adjust after the board was taken away, and sends 16 with 12 (%s, %s read)", async (seat, read) => {
  const { user, send } = await typing(seat);
  await awayAndBack(user, read);
  // The next digit of the final amount must not reach the roll.
  await user.keyboard("2");
  expect(screen.queryByRole("textbox", { name: "Amount" })).toBeNull();
  const field = await screen.findByLabelText("Final damage for Seren");
  expect(field).toHaveValue("1");
  act(() => field.focus());
  await user.keyboard("2");
  await send();
});

test.each(players)("a hit whose adjustment was finished keeps its roll from a stray digit after the board was taken away (%s)", async seat => {
  const { user, send } = await typing(seat);
  await user.keyboard("2");
  await user.click(button("Done"));
  await awayAndBack(user, "slow");
  await user.keyboard("2");
  expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue("16");
  await user.click(await screen.findByRole("button", { name: /Adjust damage/ }));
  await send();
});

test.each(paths)("5 temporary HP come back as temporary HP after the board was taken away, never as healing (%s, %s read)", async (seat, read) => {
  const { user } = await open(seat);
  await startAction(user, "Seren", "Heal");
  await user.click(await screen.findByRole("button", { name: "Temporary HP instead" }));
  await user.keyboard("5");
  await awayAndBack(user, read);
  expect(screen.getByRole("form", { name: "Temporary HP" })).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Temporary HP" })).toHaveValue("5");
  // Something in play changed since it was opened, so the first Apply asks for a look.
  await user.click(button(/^Apply/));
  await user.click(await screen.findByRole("button", { name: "Use current board" }));
  await user.click(button(/^Apply/));
  expect(requests()).toMatchObject([[{ requestedEvents: [{ type: "setTempHp", values: { targetId: SEREN, tempHp: 5 } }] }]]);
});

test.each([true, false])("an amount agreed at the table never comes back as a roll once the defenses are known (still a table prompt: %s)", async prompted => {
  concealed = [OGRE];
  const { user } = await open("player on a desktop");
  await startAction(user, "Ogre", "Damage");
  const field = await screen.findByRole("textbox", { name: "Amount agreed at the table" });
  act(() => field.focus());
  await user.keyboard("5");
  await waitFor(() => expect(button(/^Apply/)).toBeEnabled());
  if (!prompted) concealed = [];
  await awayAndBack(user, "slow");
  const amount = await screen.findByRole("textbox", { name: prompted ? "Amount agreed at the table" : "Amount" });
  await waitFor(() => expect(amount).toHaveValue(prompted ? "5" : ""));
  await waitFor(() => expect(button(/^Apply/).hasAttribute("disabled")).toBe(!prompted));
});

test.each(seats)("a hit ready to send is not sent while the board is held (%s)", async seat => {
  const { user, form, submit, send } = await typing(seat);
  await user.keyboard("2");
  await user.click(button("Done"));
  await waitFor(() => expect(submit()).toBeEnabled());
  events(add(troll));
  arrived(troll);
  await waiting();
  expect(submit()).toBeDisabled();
  await act(async () => { fireEvent.submit(form); });
  expect(requests()).toHaveLength(0);
  await answer(0, true);
  await waitFor(() => expect(submit()).toBeEnabled());
  await user.click(button(/Adjust damage/));
  await send();
});

test("the old board leaves when the activity shows that another run is on", async () => {
  snapshot = { ...snapshot, currentTurn: 0 };
  await open("player on a phone");
  // Another run than the first one read. The turn can be ended once that is known.
  await waitFor(() => expect(button(/^End .*turn$/i)).toBeEnabled(), { timeout: 4000 });
  runId = "00000000-0000-4000-8000-000000000002";
  events(add(troll));
  await waiting();
  await waitFor(() => expect(shows("Goblin")).toBe(false));
  expect(screen.getByText(/^Connecting to encounter/)).toBeVisible();
});

/** A hit on Seren with 6 typed is set aside, and Seren and the Ogre are chosen on the board. */
async function setAside(seat: (typeof players)[number]) {
  const session = await open(seat);
  const { user } = session;
  await startAction(user, "Seren", "Damage");
  await user.keyboard("6");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
  await user.click(screen.getByRole("checkbox", { name: "Select Seren" }));
  await user.click(screen.getByRole("checkbox", { name: "Select Ogre" }));
  await user.click(button("Edit selection, 2 selected"));
  return session;
}

test.each(paths)("selecting and an action set aside wait out the read, and neither sends before the board moves on (%s, %s read)", async (seat, read) => {
  const { user } = await setAside(seat);
  const kept = () => {
    expect(screen.getByRole("group", { name: "Board selection" })).toHaveTextContent("2 selected");
    expect(screen.getByRole("checkbox", { name: "Select Ogre" })).toBeChecked();
    expect(button("Done selecting, 2 selected")).toBeVisible();
  };
  events(add(troll));
  arrived(troll);
  await waiting();
  if (read === "failed") {
    await answer(0, false);
    await screen.findAllByText("The board could not be updated.");
  }
  kept();
  await user.click(button(/^Resume/));
  expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue("6");
  expect(button(/^Apply/)).toBeDisabled();
  await act(async () => { fireEvent.submit(screen.getByRole("form", { name: "Damage" })); });
  expect(requests()).toHaveLength(0);
  if (read === "failed") {
    await user.click(screen.getAllByRole("button", { name: "Retry" })[0]);
    await waiting(2);
  }
  await answer(reads.length - 1, true);
  await waitFor(() => expect(button(/^Apply/)).toBeEnabled());
  await user.click(button(/^Apply/));
  expect(requests()).toMatchObject([[{ requestedEvents: [{ type: "reviewDamage", values: { expression: "6", recipients: [{ recipient: { instanceId: SEREN } }] } }] }]]);
});

test.each(paths)("a target hidden during the read leaves the selection and the page at once, and the action set aside stays (%s, %s read)", async (seat, read) => {
  const { user } = await setAside(seat);
  events(add(troll));
  arrived(troll);
  await waiting();
  if (read === "failed") {
    await answer(0, false);
    await screen.findAllByText("The board could not be updated.");
  }
  events({ type: "setHidden", values: { targetId: OGRE, hidden: true } });
  expect(document.body.innerHTML).not.toMatch(/Ogre|Secret/);
  if (read === "failed") {
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    await waiting(2);
  }
  await answer(reads.length - 1, true);
  await screen.findByRole("button", { name: /^Resume/ });
  expect(document.body.innerHTML).not.toMatch(/Ogre/);
  expect(screen.getByRole("group", { name: "Board selection" })).toHaveTextContent("1 selected");
  await user.click(button(/^Resume/));
  expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue("6");
  expect(requests()).toHaveLength(0);
});
