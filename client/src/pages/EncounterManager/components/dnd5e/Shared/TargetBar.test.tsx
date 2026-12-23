import { fightId, previewHandler } from "./damagePreviewFixture.js";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { notesRead } from "src/test/msw/prepReads.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { LiveEncounter } from "../LiveEncounter/LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const campaign = testCampaign({ id: 1 });
const encounter = {
  id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01",
} as const;
const scout: DnD5eEntityDetails = {
  templateId: 100, name: "Scout", role: "creature", controllerUserIds: [2], controllerRevision: 3,
  createdAt: "2026-01-01", source: "homebrew", imported: false, locallyEdited: false, ac: 15, hp: 10,
  speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
};
const seren = { ...scout, name: "Seren", templateId: 101, controllerUserIds: [] };
/** A creature as the picker lists it. */
const offer = (row: DnD5eEntityDetails) => ({ ...row, partyMember: false, dexterity: 10, hpFormula: null, cr: "1", pcLevel: null, creatureType: null, featuredNpc: false });
const copy = (id: number) => entity({
  instanceId: id, copyNumber: id, displayName: `Scout ${id}`, displayNameSource: "automatic",
  privateLabel: `Lookout ${id}`, affiliation: "enemy", inReserve: id === 5,
});
const fight = () => state(9, {
  id: 7, currentTurn: 1, turnGeneration: 10, initiativeOrder: [0, 4, 7, 8],
  entityStates: [
    entity({ instanceId: 0, templateId: 101 }), copy(4), copy(5), copy(7), copy(8),
  ],
  roster: {
    version: 1, nextGroupId: 2, lastCopyNumber: { 100: 8, 101: 1 },
    groups: [{ id: 1, memberIds: [4, 7, 8], name: "Scouts", initiative: 20, initiativeEntered: true, rollerId: 7 }],
    schedule: { actNext: [], remaining: [] },
  },
});
const socket = () => fakeSocket("/encounter");
const request = () => socket().emitsOf("encounter:request").at(-1)?.[0];
let liveVersion = 0;
function deliver(version: number, event: DnD5eEncounterEvent) {
  liveVersion = version;
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: 7, operationId: `op-${version}`, version, createdAt: encounter.createdAt, appliedEvents: [event],
  }));
}
afterEach(() => resetFakeSockets());

async function board(snapshot = fight()) {
  installLayoutApis();
  installMatchMedia(1440);
  liveVersion = snapshot.version;
  server.use(
    previewHandler(() => Math.max(liveVersion, snapshot.version)),
    notesRead,
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [scout, seren] })),
    http.get("/api/dnd5e/encounters/7/history", () => json({
      encounterId: 7, version: snapshot.version, phase: "running", runId: fightId, entries: [], nextCursor: null,
    })),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  renderWithProviders(
    <KeyboardShortcutsProvider>
      <LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm />
    </KeyboardShortcutsProvider>,
    { route: "/encounter-manager/1/7", campaigns: [campaign],
      user: testUser({ id: 1, isGm: true }) },
  );
  await screen.findByLabelText("Select group Scouts");
  return userEvent.setup();
}

const inspector = () => within(screen.getByRole("complementary", { name: "Stat block" }));
const acting = () => screen.getByRole("button", { name: /Acting as:/ });

const button = (name: string | RegExp) => screen.getByRole("button", { name: name === "Apply" ? /^Apply( as .*)?$/ : name });
const amount = () => screen.getByLabelText("Target amount");
const requests = () => socket().emitsOf("encounter:request");

const pool = { kind: "group", groupId: 1 };
const reviewed = (ids: number[], expression: string, actionSource = pool as object) => ({
  requestedEvents: [{ type: "reviewDamage", values: {
    expression, actionSource, recipients: ids.map(instanceId => ({ recipient: { instanceId } })),
  } }],
});
async function ready() {
  await waitFor(() => expect(button("Apply")).toBeEnabled());
}

test("only current name or tile number focus supplies a fallback, and an explicit selection wins", async () => {
  const user = await board();
  await user.keyboard("pdhe");
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  expect(screen.queryByLabelText("Effect targets")).toBeNull();
  const seren = button("Seren");
  seren.focus();
  fireEvent.keyDown(seren, { key: "d", repeat: true });
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  await user.keyboard("d");
  expect(button("Remove Seren from targets")).toBeVisible();
  await user.keyboard("{Escape}");
  expect(seren).toHaveFocus();
  seren.blur();
  await user.keyboard("d");
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  seren.focus();
  await user.keyboard(" {ArrowDown}");
  expect(button("Lookout 4")).toHaveFocus();
  await user.keyboard("h");
  expect(button("Remove Seren from targets")).toBeVisible();
  await user.keyboard("{Escape}{Escape}");
  await user.click(button("Tiles"));
  const tile = button("Copy 7 · Lookout 7");
  tile.focus();
  await user.keyboard("d");
  expect(button("Remove Lookout 7 from targets")).toBeVisible();
  await user.keyboard("{Escape}");
  expect(tile).toHaveFocus();
  expect(requests()).toHaveLength(0);
});

test("modified clicks intercept embedded actions, and typing or a tray owns its keys", async () => {
  const user = await board();
  await user.keyboard("{Control>}");
  await user.click(button("Heal Seren"));
  await user.keyboard("{/Control}");
  expect(screen.getByText("1 selected")).toBeVisible();
  await user.click(screen.getAllByRole("button", { name: "Temporary HP: 0" })[0]);
  await user.keyboard("dhe{Escape}");
  await user.click(button("More actions for Seren"));
  await user.keyboard("dhe{Escape}");
  expect(screen.getByText("1 selected")).toBeVisible();
  expect(screen.queryByLabelText("Action targets")).toBeNull();
  expect(screen.queryByLabelText("Effect targets")).toBeNull();
  expect(requests()).toHaveLength(0);
});

test("cancel and apply restore the original three picks and focus, guarding only automatic self-damage", async () => {
  const snapshot = fight();
  snapshot.currentTurn = 0;
  const user = await board(snapshot);
  await user.click(button("Select group Scouts"));
  await user.click(button("Tiles"));
  const open = button("Damage");
  async function swapRecipient() {
    open.focus();
    await user.keyboard("{Enter}");
    expect(amount()).toHaveFocus();
    await user.keyboard("3");
    await user.click(screen.getByRole("checkbox", { name: "Target tile Lookout 8" }));
    await user.selectOptions(screen.getByLabelText("Add recipient"), "Seren");
  }
  await swapRecipient();
  await user.keyboard("{Escape}");
  expect(requests()).toHaveLength(0);
  expect(open).toHaveFocus();
  await swapRecipient();
  await user.click(button("Apply"));
  expect(requests()).toHaveLength(1);
  const source = { kind: "combatant", instanceId: 0 };
  expect(request()).toMatchObject(reviewed([4, 7, 0], "3", source));
  expect(request()).toMatchObject({ requestedEvents: [{ values: { guardedDamageTargetId: 0 } }] });
  expect(open).toHaveFocus();
  expect(button("Select group Scouts")).toHaveAttribute("aria-pressed", "true");
  expect(within(screen.getByRole("group", { name: "Board selection" })).getByText("3 selected")).toBeVisible();
  await user.click(open);
  expect(amount()).toHaveValue("");
  expect(screen.getByRole("checkbox", { name: "Target tile Lookout 8" })).toHaveAttribute("aria-checked", "true");
  await user.click(button("Cancel"));
  await user.keyboard("{Escape}");
  expect(screen.queryByLabelText("Board selection")).toBeNull();
});

test("a tile shows hidden as a mark and keeps current HP first, with max and temporary HP in the name", async () => {
  const snapshot = fight();
  const lookout = snapshot.entityStates.find(m => m.instanceId === 7)!;
  Object.assign(lookout, { hidden: true, currentHp: 18, maxHp: 18, tempHp: 5 });
  await board(snapshot);
  await userEvent.setup().click(button("Tiles"));
  const hp = button(/^Damage copy 7 · Lookout 7/);
  expect(hp).toHaveAccessibleName("Damage copy 7 · Lookout 7 · hidden, 18 of 18 HP, 5 temporary");
  expect(hp).toHaveAttribute("title", expect.stringContaining("hidden, 18 of 18 HP, 5 temporary"));
  expect(hp.textContent).not.toMatch(/Hidden/);
  expect(hp.querySelector("span > b")?.textContent).toBe("18");
});

test("an outside row starts alone, and selecting recipients never changes the pin or acting member", async () => {
  const user = await board();
  await user.keyboard("p");
  await user.click(acting());
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Lookout 8" }));
  await user.click(button("Tiles"));
  await user.click(screen.getByRole("button", { name: /^Copy 7 · Lookout 7/ }));
  button(/^Damage copy 7 · Lookout 7/).focus();
  await user.keyboard("h");
  await user.keyboard("5");
  expect(screen.queryByLabelText("Remove Seren from targets")).toBeNull();
  await user.click(screen.getByRole("button", { name: /^Copy 8 · Lookout 8/ }));
  expect(inspector().getByText("Lookout 7")).toBeVisible();
  expect(button("Pinned · Lookout 4")).toBeVisible();
  await user.click(button("Apply"));
  const source = { kind: "combatant", instanceId: 8 };
  expect(request()).toMatchObject({ requestedEvents: [7, 8].map(targetId =>
    ({ type: "heal", values: { targetId, amount: 5, source } })) });
  expect(button(/^Damage copy 7 · Lookout 7/)).toHaveFocus();
});

test("with rows selected a shortcut on a focused tile's HP acts on the selection, and with none on that copy", async () => {
  const user = await board();
  await user.click(button("Tiles"));
  button(/^Damage copy 7 · Lookout 7/).focus();
  await user.keyboard("h");
  expect(await screen.findByLabelText("Target amount")).toBeInTheDocument();
  expect(screen.getByLabelText("Remove Lookout 7 from targets")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  button("Seren").focus();
  await user.keyboard(" ");
  button(/^Damage copy 8 · Lookout 8/).focus();
  await user.keyboard("d");
  expect(await screen.findByLabelText("Target amount")).toBeInTheDocument();
  expect(screen.getByLabelText("Remove Seren from targets")).toBeInTheDocument();
  expect(screen.queryByLabelText("Remove Lookout 8 from targets")).toBeNull();
});

test.each([
  ["a tile's HP", async (user: ReturnType<typeof userEvent.setup>) => user.click(button(/^Damage copy 7 · Lookout 7/)), "damage"],
  ["a pinned copy's tile Heal", async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: /^Copy 7 · Lookout 7/ }));
    await user.keyboard("p");
    await user.click(screen.getByRole("button", { name: "Heal copy 7 · Lookout 7", hidden: true }));
  }, "heal"],
])("%s opens an editor for that copy alone: a cancelled amount is discarded and the reopened one sends exactly one request", async (_, open, action) => {
  const user = await board();
  await user.click(button("Tiles"));
  await open(user);
  await user.keyboard("9");
  expect(amount()).toHaveValue("9");
  await user.keyboard("{Escape}");
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  expect(requests()).toHaveLength(0);
  await open(user);
  expect(amount()).toHaveValue("");
  await user.keyboard("4");
  await user.click(button("Apply"));
  expect(requests()).toHaveLength(1);
  const sent = (request() as { requestedEvents?: unknown[] } | undefined)?.requestedEvents?.[0];
  expect(sent).toMatchObject(action === "heal" ? { type: "heal", values: { targetId: 7, amount: 4 } } : { type: "reviewDamage" });
  expect(JSON.stringify(sent)).toContain(action === "heal" ? '"targetId":7' : '"instanceId":7');
});

test("D on a tile starts for the selection when there is one, for that copy alone when there is none, and a reaction mark or menu button supplies no copy", async () => {
  const user = await board();
  await user.click(button("Tiles"));
  // Nothing selected: only the focused tile HP (or name or tile number) counts.
  button(/^Damage copy 8 · Lookout 8/).focus();
  await user.keyboard("d");
  expect(screen.getByLabelText("Remove Lookout 8 from targets")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  const mark = screen.getAllByRole("button", { name: /^Reaction/, hidden: true })[0];
  mark.focus();
  await user.keyboard("d");
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  const menu = screen.getAllByRole("button", { name: /^More actions for/, hidden: true })[0];
  menu.focus();
  await user.keyboard("d");
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  // A row's own controls supply no copy either.
  await user.click(button("Rows"));
  const rowMark = screen.getAllByRole("button", { name: /^Reaction/, hidden: true })[0];
  rowMark.focus();
  await user.keyboard("d");
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  // Two combatants selected, a third tile's HP focused: the selection wins.
  button("Seren").focus();
  await user.keyboard(" {ArrowDown} ");
  await user.click(button("Tiles"));
  button(/^Damage copy 8 · Lookout 8/).focus();
  await user.keyboard("d");
  expect(screen.getByLabelText("Remove Seren from targets")).toBeInTheDocument();
  expect(screen.getByLabelText("Remove Lookout 4 from targets")).toBeInTheDocument();
  expect(screen.queryByLabelText("Remove Lookout 8 from targets")).toBeNull();
});

test.each(["park", "remove"])("a live %s of the last recipient blocks the whole gesture", async change => {
  const user = await board();
  await user.click(button("Rows"));
  button("Lookout 4").focus();
  await user.keyboard(" ");
  await user.keyboard("{Shift>}");
  await user.click(screen.getByRole("heading", { name: "Lookout 8" }));
  await user.keyboard("{/Shift}");
  await user.click(button("Damage"));
  await user.keyboard("5");
  expect(screen.getByText(/3 targets/)).toBeVisible();
  deliver(1, change === "park" ? { type: "rosterChange", values: { type: "park", memberIds: [8] } }
    : { type: "removeEntity", values: { instanceId: 8 } });
  await screen.findByText(/No longer eligible/);
  expect(button("Apply")).toBeDisabled();
  await user.click(button("Apply"));
  expect(requests()).toHaveLength(0);
  await user.click(button("Remove unavailable"));
  await ready();
  await user.click(button("Apply"));
  expect(request()).toMatchObject(reviewed([4, 7], "5"));
});

test("a zero temp edit requires review after a live change and preserves the amount on rejection", async () => {
  const user = await board();
  button("Seren").focus();
  await user.keyboard(" ");
  await user.click(button(/^\d+ selected$/));
  await user.click(screen.getByRole("menuitem", { name: "Temp HP" }));
  await user.keyboard("0");
  deliver(1, { type: "setTempHp", values: { targetId: 0, tempHp: 8 } });
  await screen.findByText(/Board changed/);
  expect(button("Apply")).toBeDisabled();
  expect(requests()).toHaveLength(0);
  socket().autoAck("encounter:request", () => ({ success: false, error: "Refused" }));
  await user.click(button("Use current board"));
  await ready();
  await user.click(button("Apply"));
  await screen.findByText(/Review before retrying/);
  expect(amount()).toHaveValue("0");
  expect(request()).toMatchObject({ baseVersion: 1, requestedEvents: [
    { type: "setTempHp", values: { targetId: 0, tempHp: 0, source: pool } },
  ] });
  expect(button("Apply")).toBeDisabled();
  act(() => socket().serverDisconnect());
  act(() => socket().serverConnect());
  expect(await screen.findByLabelText("Target amount")).toHaveValue("0");
  expect(requests()).toHaveLength(1);
});

test("an inline clear started before another temp grant cannot overwrite it", async () => {
  const user = await board();
  await user.click(screen.getAllByRole("button", { name: "Temporary HP: 0" })[0]);
  const input = screen.getByRole("textbox", { name: "Temporary HP" });
  await user.clear(input);
  await user.keyboard("1/2");
  deliver(1, { type: "setTempHp", values: { targetId: 0, tempHp: 9 } });
  expect(input).toHaveFocus();
  await user.keyboard("{Enter}");
  await screen.findByText(/Board changed/);
  expect(amount()).toHaveValue("1/2");
  expect(requests()).toHaveLength(0);
});

test("a summary group shortcut and Ctrl-pick produce one versioned roster gesture", async () => {
  const user = await board();
  await user.click(button("Collapse"));
  expect(screen.queryByLabelText("Heal Lookout 4")).toBeNull();
  await user.click(button("Select group Scouts"));
  await user.keyboard("{Control>}");
  await user.click(screen.getByRole("heading", { name: "Seren" }));
  await user.keyboard("{/Control}");
  const fromCount = async (name: string) => {
    await user.click(screen.getByRole("button", { name: /^\d+ selected$/ }));
    await user.click(screen.getByRole("menuitem", { name }));
  };
  await fromCount("Hide");
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ requestedEvents: [4, 7, 8, 0].map(instanceId =>
    ({ type: "roster", values: { expectedVersion: 0, command: { type: "edit", hidden: true, instanceId } } })) });
  await fromCount("Create group");
  expect(screen.getByLabelText("Group name")).toHaveFocus();
  await user.keyboard("Watch");
  await user.selectOptions(screen.getByLabelText("Initiative roller"), "Seren");
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "roster", values: {
    expectedVersion: 0, command: { type: "group", name: "Watch", memberIds: [4, 7, 8, 0], rollerId: 0 },
  } }] });
});

test("holding Enter through acknowledgement and row focus return sends only one batch", async () => {
  const user = await board();
  await user.click(button("Select group Scouts"));
  const launch = button("Deal damage to Lookout 4");
  launch.focus();
  await user.keyboard("{Enter}");
  expect(amount()).toHaveFocus();
  await user.keyboard("5");
  await ready();
  await user.keyboard("{Enter>3/}");
  expect(requests()).toHaveLength(1);
  expect(request()).toMatchObject(reviewed([4], "5"));
  expect(launch).toHaveFocus();
  // The row has no amount field: a held Enter on the − opens one editor, which takes the amount.
  await user.keyboard("{Enter>2/}");
  expect(amount()).toHaveFocus();
  expect(amount()).toHaveValue("");
  expect(requests()).toHaveLength(1);
  await user.keyboard("3");
  await ready();
  await user.keyboard("{Enter}");
  expect(requests()).toHaveLength(2);
});

test.each(["{Enter}", "{Tab}"])("ending combat cancels a focused temp clear before %s", async key => {
  const user = await board();
  await user.click(screen.getAllByRole("button", { name: "Temporary HP: 0" })[0]);
  await user.keyboard("0");
  deliver(1, { type: "setTempHp", values: { targetId: 0, tempHp: 9 } });
  deliver(2, { type: "endCombat", values: {} });
  await screen.findByText(/Combat has ended/);
  await user.keyboard(key);
  expect(requests()).toHaveLength(0);
  expect(screen.queryByLabelText("Temporary HP: 9")).toBeNull();
  expect(screen.queryByLabelText("Target amount")).toBeNull();
});

test("End closes live actions and keeps inspection, statistics and explicit reset", async () => {
  const user = await board();
  server.use(http.get("/api/dnd5e/encounters/7/lifecycle", () => json({
    encounterId: 7, campaignId: 1, name: "Ford", action: "resetEncounter", phase: "ended", selected: null,
    sheets: [], review: "reset",
  })));
  await user.click(button("Select group Scouts"));
  await user.click(button("Damage"));
  deliver(1, { type: "endCombat", values: {} });
  await screen.findByText(/Combat has ended/);
  await user.keyboard("dhea");
  for (const label of [/Temporary HP/, /HP amount/, /More actions for/, /Target amount/]) {
    expect(screen.queryAllByLabelText(label)).toHaveLength(0);
  }
  await user.click(screen.getByTitle("Lookout 7"));
  expect(inspector().getByText("Lookout 7")).toBeVisible();
  expect(button("Stats & Log")).toBeEnabled();
  await user.click(button("Encounter"));
  await user.click(screen.getByRole("menuitem", { name: "Reset to setup…" }));
  await screen.findByText(/Remove this fight from Past fights/);
  expect(button("Reset to setup")).toBeEnabled();
  expect(requests()).toHaveLength(0);
});

test.each([false, true])("losing a unique template preserves the draft and checks eligibility (targeted: %s)", async targeted => {
  const user = await board();
  await user.click(button("Select group Scouts"));
  await user.click(button("Damage"));
  await user.keyboard("3");
  if (targeted) await user.selectOptions(screen.getByLabelText("Add recipient"), "Seren");
  deliver(1, { type: "removeEntity", values: { instanceId: 0 } });
  await screen.findByLabelText(/group Scouts/);
  expect(amount()).toHaveValue("3");
  expect(button("Target group Scouts")).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByText(/No longer eligible: #0/) !== null).toBe(targeted);
  if (!targeted) await ready();
  expect(button("Apply")).toHaveProperty("disabled", targeted);
  if (targeted) {
    await user.click(button("Remove unavailable"));
  }
  await ready();
  await user.click(button("Apply"));
  expect(request()).toMatchObject(reviewed([4, 7, 8], "3"));
  expect(button("Select group Scouts")).toHaveAttribute("aria-pressed", "true");
});

test.each([
  { label: "Environment / Hazard", change: "none", source: { kind: "environment" } },
  { label: "Unattributed", change: "none", source: { kind: "unknown" } },
  { label: "Environment / Hazard", change: "turn", source: { kind: "environment" } },
  { label: "Unattributed", change: "manual", source: { kind: "unknown" } },
])("a reviewed retry revalidates $label credit on reconnect (change: $change)", async ({ label, change, source }) => {
  const snapshot = fight();
  snapshot.currentTurn = 0;
  const user = await board(snapshot);
  await user.click(acting());
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: label }));
  await user.click(button("Select group Scouts"));
  await user.click(button("Damage"));
  await user.keyboard("7/2");
  socket().autoAck("encounter:request", () => ({ success: false, error: "Refused" }));
  await user.click(button("Apply"));
  await screen.findByText(/Review before retrying/);
  act(() => socket().serverDisconnect());
  if (change === "turn") {
    snapshot.version++;
    snapshot.turnGeneration = 12;
  }
  act(() => socket().serverConnect());
  expect(await screen.findByLabelText("Target amount")).toHaveValue("7/2");
  if (change === "manual") {
    await user.click(button("Set aside"));
    await user.click(acting());
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Lookout 7" }));
    await user.click(screen.getByText(/Resume damage/));
  }
  socket().autoAck("encounter:request", () => ({ success: true }));
  await user.click(button("Use current board"));
  await ready();
  await user.click(button("Apply"));
  expect(requests()).toHaveLength(2);
  expect(request()).toMatchObject(reviewed([4, 7, 8], "7/2", source));
});

test("a late refusal after End cannot reopen a live draft or steal focus", async () => {
  const user = await board();
  button("Seren").focus();
  await user.keyboard("d");
  let answer!: (error: Error | null, response?: unknown) => void;
  vi.spyOn(socket(), "timeout").mockReturnValueOnce({
    emit: (event, ...args) => {
      answer = args.pop() as typeof answer;
      return socket().emit(event, ...args);
    },
  });
  await user.keyboard("4{Enter}");
  expect(button("Apply")).toBeDisabled();
  deliver(1, { type: "endCombat", values: {} });
  await screen.findByText(/Combat has ended/);
  button("Encounter").focus();
  await act(async () => answer(null, { success: false, error: "Combat ended" }));
  expect(button("Encounter")).toHaveFocus();
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  expect(requests()).toHaveLength(1);
});

test("a replacement run cannot revive a hit while its history is loading or after it arrives", async () => {
  const snapshot = fight();
  const user = await board(snapshot);
  await user.click(button("Select group Scouts"));
  await user.click(button("Damage"));
  await user.keyboard("7");
  const held = Promise.withResolvers<void>();
  server.use(http.get("/api/dnd5e/encounters/7/history", async () => {
    await held.promise;
    return json({ encounterId: 7, version: 6, phase: "running", runId: "new", entries: [], nextCursor: null });
  }));
  act(() => socket().serverDisconnect());
  snapshot.version = 6;
  act(() => socket().serverConnect());
  await waitFor(() => expect(screen.queryByText(/Connection lost/)).toBeNull());
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  held.resolve();
  await screen.findByLabelText("Select group Scouts");
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  expect(screen.queryByLabelText("Board selection")).toBeNull();
  expect(requests()).toHaveLength(0);
});

test("a changed phase on rejoin discards the previous selection and damage draft", async () => {
  const snapshot = fight();
  const user = await board(snapshot);
  await user.click(button("Select group Scouts"));
  await user.click(button("Damage"));
  await user.keyboard("3");
  act(() => socket().serverDisconnect());
  snapshot.version++;
  snapshot.phase = "ended";
  act(() => socket().serverConnect());
  await screen.findByText(/Combat has ended/);
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  expect(screen.queryByLabelText("Board selection")).toBeNull();
  expect(screen.queryByLabelText("Select group Scouts")).toBeNull();
  expect(requests()).toHaveLength(0);
});

test("a row's − opens review and sends three once, then a refused heal retains the expression", async () => {
  const user = await board();
  await user.click(button("Deal damage to Seren"));
  expect(amount()).toHaveFocus();
  expect(amount()).toHaveValue("");
  await user.keyboard("3");
  expect(screen.getByText("= 3")).toBeVisible();
  expect(requests()).toHaveLength(0);
  await ready();
  await user.click(button("Apply"));
  expect(request()).toMatchObject(reviewed([0], "3"));
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  socket().autoAck("encounter:request", () => ({ success: false, error: "Refused" }));
  await user.click(button("Heal Seren"));
  await user.keyboard("1/2");
  expect(button("Apply")).toBeDisabled();
  expect(requests()).toHaveLength(1);
  await user.clear(amount());
  await user.keyboard("8/2");
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "heal", values: { amount: 4 } }] });
  expect(amount()).toHaveValue("8/2");
});

test("a row's expression reaches two targets once and invalid edits cannot send", async () => {
  const user = await board();
  await user.click(button("Select group Scouts"));
  await user.click(button("Deal damage to Lookout 4"));
  await user.keyboard("(14+9)/2");
  expect(amount()).toHaveValue("(14+9)/2");
  expect(screen.queryByLabelText("Remove Lookout 8 from targets")).toBeNull();
  await user.selectOptions(screen.getByLabelText("Add recipient"), "Lookout 7");
  for (const invalid of ["1+", "1-2", "1/0", "1/2", "2147483648", "2147483647+1-1"]) {
    await user.clear(amount());
    await user.keyboard(invalid + "{Enter}");
    expect(button("Apply")).toBeDisabled();
    expect(requests()).toHaveLength(0);
  }
  await user.clear(amount());
  await user.keyboard("(14+9)/2");
  expect(within(screen.getByRole("form", { name: "Action targets" })).getByText("= 11")).toBeVisible();
  await user.keyboard("{Enter}");
  expect(requests()).toHaveLength(1);
  expect(request()).toMatchObject(reviewed([4, 7], "(14+9)/2"));
});

test("a refused inline temp expression survives for versioned review", async () => {
  const user = await board();
  socket().autoAck("encounter:request", () => ({ success: false, error: "Refused" }));
  await user.click(screen.getAllByRole("button", { name: "Temporary HP: 0" })[0]);
  await user.keyboard("9/2{Enter}");
  await screen.findByText(/Review before retrying/);
  expect(amount()).toHaveValue("9/2");
  expect(request()).toMatchObject({ baseVersion: 0, requestedEvents: [{ type: "setTempHp", values: { tempHp: 4 } }] });
});

test("ending combat closes the picker and disarms its shortcut until reset", async () => {
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({ templates: [offer(scout), offer(seren)] })));
  const user = await board();
  const picker = () => screen.queryByRole("dialog", { name: "Add combatants" });
  await user.keyboard("a");
  expect(picker()).toBeVisible();
  deliver(1, { type: "endCombat", values: {} });
  await screen.findByText(/Combat has ended/);
  expect(picker()).toBeNull();
  await user.keyboard("a");
  expect(picker()).toBeNull();
  deliver(2, { type: "resetEncounter", values: {} });
  await screen.findByRole("button", { name: /Open initiative/i });
  expect(picker()).toBeNull();
  await user.keyboard("a");
  expect(picker()).toBeVisible();
});

async function stageScout() {
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({ templates: [offer(scout), offer(seren)] })));
  const snapshot = fight();
  const user = await board(snapshot);
  await user.keyboard("a");
  const picker = screen.getByRole("dialog", { name: "Add combatants" });
  await user.click(await within(picker).findByRole("button", { name: /^Pick one Scout/ }));
  return { user, picker, snapshot };
}

test("a running reconnect keeps the staged copy ready for editing", async () => {
  const { picker } = await stageScout();
  const quantity = within(picker).getByRole("textbox", { name: /^Quantity for Scout/ });
  act(() => socket().serverDisconnect());
  await waitFor(() => expect(quantity).toBeDisabled());
  act(() => socket().serverConnect());
  await waitFor(() => expect(quantity).toBeEnabled());
  expect(quantity).toBeVisible();
  expect(requests()).toHaveLength(0);
});

test.each(["direct", "rejoin"])("a %s reset retires staged copies even without observing End", async mode => {
  const { user, picker, snapshot } = await stageScout();
  if (mode === "rejoin") {
    act(() => socket().serverDisconnect());
    snapshot.phase = "setup";
    snapshot.version += 2;
    act(() => socket().serverConnect());
  } else {
    deliver(1, { type: "resetEncounter", values: {} });
  }
  await waitFor(() => expect(picker).not.toBeInTheDocument());
  await screen.findByRole("button", { name: /Open initiative/i });
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.keyboard("a");
  expect(screen.getByRole("dialog", { name: "Add combatants" })).toBeVisible();
  expect(screen.queryByLabelText(/^Quantity for/)).toBeNull();
  expect(requests()).toHaveLength(0);
});

test.each(["timeout", "disconnect", "refusal"])("a hit that ends in a %s keeps its draft for review and says what is known", async kind => {
  const user = await board();
  button("Seren").focus();
  await user.keyboard(" ");
  await user.click(button("Damage"));
  let answer!: (error: Error | null, response?: unknown) => void;
  vi.spyOn(socket(), "timeout").mockReturnValueOnce({
    emit: (event, ...args) => {
      answer = args.pop() as typeof answer;
      return socket().emit(event, ...args);
    },
  });
  await user.keyboard("5");
  await ready();
  await user.keyboard("{Enter}");
  expect(button("Apply")).toBeDisabled();
  await act(async () => {
    if (kind === "disconnect") socket().serverDisconnect();
    if (kind === "refusal") answer(null, { success: false, error: "Target unavailable" });
    else answer(new Error("operation has timed out"));
  });
  if (kind === "disconnect") act(() => socket().serverConnect());

  await waitFor(() => expect(amount()).toHaveValue("5"));
  const refused = kind === "refusal";
  expect(screen.getByText(refused ? "Action failed: Target unavailable"
    : "The server did not answer. The action may have applied. Check the board before repeating it.")).toBeVisible();
  expect(screen.getByText(refused ? "Action failed. Review before retrying."
    : "No answer. It may have applied. Check the board before repeating it.")).toBeVisible();
  expect(document.body).not.toHaveTextContent(refused ? /may have applied/ : /Action failed/);
  expect(requests()).toHaveLength(1);
  expect(!!screen.queryByText("Use current board")).toBe(refused);
  expect(button("Apply")).toBeDisabled();
  if (!refused) return;
  await user.click(button("Use current board"));
  expect(amount()).toHaveValue("5");
  await ready();
  await user.click(button("Apply"));
  expect(requests()).toHaveLength(2);
  expect(screen.queryByLabelText("Target amount")).toBeNull();
});

test("1617 · a hit whose reply was lost reads the board again, shows Activity and resends only after an explicit review and Apply", async () => {
  const user = await board();
  button("Seren").focus();
  await user.keyboard(" ");
  await user.click(button("Damage"));
  let answer!: (error: Error | null, response?: unknown) => void;
  vi.spyOn(socket(), "timeout").mockReturnValueOnce({
    emit: (event, ...args) => {
      answer = args.pop() as typeof answer;
      return socket().emit(event, ...args);
    },
  });
  await user.keyboard("5");
  await ready();
  const joins = socket().emitsOf("encounter:join").length;
  await user.keyboard("{Enter}");
  await act(async () => answer(new Error("operation has timed out")));

  // The board is read again by itself, and the draft, its amount and its target stay.
  await screen.findByRole("button", { name: "Review again" });
  expect(socket().emitsOf("encounter:join")).toHaveLength(joins + 1);
  expect(screen.getByText(/Check Activity to see whether it applied/)).toBeVisible();
  expect(amount()).toHaveValue("5");
  expect(button("Apply")).toBeDisabled();
  expect(requests()).toHaveLength(1);

  // The route to Activity opens the log where the hit would show.
  await user.click(screen.getByRole("button", { name: "Open Activity" }));
  expect(screen.getByRole("region", { name: "Activity" })).toBeVisible();

  // Reviewing again is not applying again: Apply stays a separate gesture, and it sends a new request.
  await user.click(button("Review again"));
  expect(amount()).toHaveValue("5");
  expect(requests()).toHaveLength(1);
  await ready();
  await user.click(button("Apply"));
  expect(requests()).toHaveLength(2);
});

const lostReply = () => {
  let answer!: (error: Error | null, response?: unknown) => void;
  vi.spyOn(socket(), "timeout").mockReturnValueOnce({
    emit: (event, ...args) => {
      answer = args.pop() as typeof answer;
      return socket().emit(event, ...args);
    },
  });
  return () => act(async () => answer(new Error("operation has timed out")));
};

test("P09-R1 · a failed reread keeps the draft, offers a retry that sends nothing, and releases Review again only after a read worked", async () => {
  const user = await board();
  button("Seren").focus();
  await user.keyboard(" ");
  await user.click(button("Damage"));
  const lose = lostReply();
  await user.keyboard("5");
  await ready();
  await user.keyboard("{Enter}");
  // The connection holds, but the recovery join gets no usable answer.
  socket().autoAck("encounter:join", () => ({ success: false, error: "Server unavailable" }));
  await lose();

  const failed = await screen.findByText(/Could not read the board again/);
  expect(failed).toBeVisible();
  expect(screen.queryByRole("button", { name: "Review again" })).toBeNull();
  expect(screen.queryByText(/Check Activity to see whether it applied/)).toBeNull();
  expect(amount()).toHaveValue("5");
  expect(button("Apply")).toBeDisabled();
  const joins = socket().emitsOf("encounter:join").length;

  // Reading again is not sending again.
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(fight()) }));
  await user.click(screen.getByRole("button", { name: "Read the board again" }));
  await screen.findByRole("button", { name: "Review again" });
  expect(socket().emitsOf("encounter:join")).toHaveLength(joins + 1);
  expect(screen.queryByText(/Could not read the board again/)).toBeNull();
  expect(amount()).toHaveValue("5");
  expect(requests()).toHaveLength(1);
});

test("P09-R6 · a committed hit with a lost reply reaches the editor as a changed same-run board and one Activity row, and nothing is sent again", async () => {
  const snapshot = fight();
  const user = await board(snapshot);
  button("Seren").focus();
  await user.keyboard(" ");
  await user.click(button("Damage"));
  const lose = lostReply();
  await user.keyboard("5");
  await ready();
  await user.keyboard("{Enter}");

  // The hit committed on the server: version 10 of the same run, Seren at 5 HP, one recorded hit.
  liveVersion = 10;
  const committed = { ...structuredClone(snapshot), version: 10, entityStates: snapshot.entityStates.map(member =>
    member.instanceId === 0 ? { ...member, currentHp: 5 } : member) };
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(committed) }));
  server.use(http.get("/api/dnd5e/encounters/7/history", () => json({
    encounterId: 7, version: 10, phase: "running", runId: fightId, nextCursor: null, entries: [{
      operationId: "op-10", version: 10, round: 1, createdAt: encounter.createdAt, actorUserId: 1, source: "gm",
      summary: "5 damage", affected: [{ instanceId: 0, name: "Seren" }], isEffective: true, reversal: null, correction: null,
    }],
  })));
  await lose();

  await screen.findByRole("button", { name: "Review again" });
  await user.click(screen.getByRole("button", { name: "Open Activity" }));
  const region = screen.getByRole("region", { name: "Activity" });
  expect(await within(region).findAllByText("5 damage · Seren")).toHaveLength(1);
  expect(within(region).queryByText("No activity yet")).toBeNull();

  // The board shows the committed hit, the draft keeps its amount, and reviewing again resends nothing.
  const seren = () => document.querySelector('[data-entity-instance-id="0"]');
  await waitFor(() => expect(seren()).toHaveTextContent(/HP\s*5\s*\/\s*10/));
  await user.click(button("Review again"));
  expect(amount()).toHaveValue("5");
  expect(requests()).toHaveLength(1);
});

test("1617 · a GM hit open while the connection drops is held, never sent, and returns with its amount after the rejoin", async () => {
  const user = await board();
  button("Seren").focus();
  await user.keyboard(" ");
  await user.click(button("Damage"));
  await user.keyboard("5");
  await ready();
  act(() => socket().serverDisconnect());
  await screen.findByText(/Connection lost/);
  expect(screen.queryByLabelText("Action targets")).toBeNull();
  act(() => socket().serverConnect());
  await waitFor(() => expect(amount()).toHaveValue("5"));
  await ready();
  expect(requests()).toHaveLength(0);
});

test("1578 · nomination belongs to one opening, surviving Resume but not Cancel", async () => {
  const user = await board();
  await user.keyboard("p");
  await user.click(button("Select group Scouts"));
  fireEvent.click(button("Seren"), { altKey: true });
  expect(screen.getByText(/Next source · Seren/)).toBeVisible();
  await user.click(button("Deal damage to Lookout 4"));
  expect(button("Source · Seren")).toBeVisible();
  expect(button("Remove Lookout 4 from targets")).toBeVisible();
  expect(screen.queryByLabelText("Remove Lookout 7 from targets")).toBeNull();
  await user.click(button("Cancel"));
  await user.click(button("Damage"));
  expect(button("Source · Scouts (group)")).toBeVisible();
  await user.keyboard("12+4{Escape}");
  deliver(1, { type: "nextTurn", values: {} });
  await screen.findByText("Current turn: Seren");
  fireEvent.click(button("Lookout 4"), { altKey: true });
  await user.click(button("Resume damage · 3 targets"));
  expect(amount()).toHaveValue("12+4");
  expect(screen.getByText(/Keeping Scouts/)).toBeVisible();
  await ready();
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ baseVersion: 1, ...reviewed([4, 7, 8], "12+4") });
  expect(screen.getByText(/Next source · Lookout 4/)).toBeVisible();
  await user.click(button("Heal Seren"));
  expect(button("Source · Lookout 4")).toBeVisible();
});

test("1580 · a split survives a new source, zero removes a question and identical wording permits exceptions", async () => {
  const user = await board();
  server.use(previewHandler(() => 0, targetId => ({ targetId, status: "known", defenses: targetId === 8 ? [] : [
    { damageType: "fire", kind: "resistance", conditionNote: "While wet" },
  ] })));
  await user.click(button("Select group Scouts"));
  await user.click(button("Damage"));
  await user.keyboard("12 + 4");
  await user.click(await screen.findByText("Split damage"));
  screen.getByLabelText("Portion 1").focus();
  await user.keyboard("4");
  expect(screen.getByLabelText("Portion 1")).toHaveValue("4");
  await user.selectOptions(screen.getByLabelText("Type 1"), "fire");
  expect(button("Apply")).toBeDisabled();
  await user.selectOptions(screen.getByLabelText("Remaining type"), "-");
  const ruling = () => screen.getByLabelText("fire ruling for Lookout 4, Lookout 7");
  expect(within(ruling()).queryByText("immunity")).toBeNull();
  await user.selectOptions(ruling(), "resistance");
  await user.click(button("Adjust damage by target"));
  await user.selectOptions(screen.getByLabelText("Share for Lookout 8"), "half");
  await user.selectOptions(screen.getByLabelText("Share for Lookout 7"), "zero");
  await user.click(button("Done"));
  expect(screen.queryByLabelText(/fire ruling for Lookout 4,/)).toBeNull();
  await user.click(button("Source · Scouts (group)"));
  await user.keyboard("Seren");
  await user.click(within(screen.getByRole("form")).getByRole("button", { name: "Seren" }));
  expect(amount()).toHaveFocus();
  expect(await screen.findByLabelText("fire ruling for Lookout 4")).toHaveValue("");
  expect(button("Apply")).toBeDisabled();
  await user.click(button("Adjust damage by target"));
  await user.selectOptions(screen.getByLabelText("Share for Lookout 7"), "full");
  await user.click(button("Done"));
  await user.selectOptions(ruling(), "resistance");
  await user.click(screen.getByText("Exceptions"));
  await user.selectOptions(screen.getByLabelText("fire ruling for Lookout 7"), "none");
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "reviewDamage", values: {
    expression: "12 + 4", actionSource: { kind: "combatant", instanceId: 0 },
    portions: [{ amount: 4, damageType: "fire" }, { amount: 12, damageType: null }],
    recipients: [{ rulings: [{ outcome: "resistance" }] }, { rulings: [{ outcome: "none" }] }, { share: "half" }],
  } }] });
});

test("table amounts require a new decision after changing the expression or share", async () => {
  const user = await board();
  server.use(previewHandler(() => 0, targetId => ({ targetId, status: "unknown" })));
  await user.click(button("Deal damage to Seren"));
  await user.keyboard("12");
  const table = await screen.findByLabelText("Table amount for Seren");
  fireEvent.change(table, { target: { value: "5" } });
  expect(button("Apply")).toBeEnabled();
  fireEvent.change(amount(), { target: { value: "13" } });
  expect(table).toHaveValue("");
  fireEvent.change(table, { target: { value: "6" } });
  await user.click(button("Adjust damage"));
  await user.selectOptions(screen.getByLabelText("Share for Seren"), "half");
  await user.click(button("Done"));
  expect(screen.getByLabelText("Table amount for Seren")).toHaveValue("");
  expect(button("Apply")).toBeDisabled();
});

test("a final override and an already resolved hit each bypass questions and keep absorption visible", async () => {
  const snapshot = fight();
  snapshot.entityStates[0].tempHp = 6;
  snapshot.entityStates[0].isConcentrating = true;
  const user = await board(snapshot);
  server.use(previewHandler(() => 0, targetId => ({ targetId, status: "known",
    defenses: [{ kind: "immunity", damageType: "cold" }] })));
  await user.click(button("Deal damage to Seren"));
  await user.keyboard("12");
  await user.click(await screen.findByText("Adjust damage"));
  fireEvent.change(screen.getByLabelText("Final override for Seren"), { target: { value: "3" } });
  await user.click(button("Done"));
  expect(screen.getByText(/3 absorbed · 10 HP · concentration check/)).toBeVisible();
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "reviewDamage", values: {
    mode: "rolled", recipients: [{ finalAmount: 3 }],
  } }] });
  await user.click(button("Deal damage to Seren"));
  await user.keyboard("9");
  await user.click(await screen.findByText("Damage options"));
  await user.click(screen.getByLabelText("Already resolved"));
  expect(screen.getByText(/6 absorbed · 7 HP/)).toBeVisible();
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "reviewDamage", values: {
    mode: "resolved", amount: 9, expression: "9",
  } }] });
});

test("resuming with different defenses drops the old ruling and requires review of the new outcome", async () => {
  const user = await board();
  let immune = false;
  server.use(previewHandler(() => 0, targetId => ({ targetId, status: "known", defenses: [
    immune ? { damageType: "fire", kind: "immunity" } : { damageType: "fire", kind: "resistance", conditionNote: "Wet" },
  ] })));
  await user.click(button("Deal damage to Seren"));
  await user.keyboard("8");
  await user.selectOptions(await screen.findByLabelText("Remaining type"), "fire");
  await user.selectOptions(screen.getByLabelText("fire ruling for Seren"), "resistance");
  await user.click(button("Set aside"));
  immune = true;
  await user.click(button("Resume damage · 1 targets"));
  await screen.findByText(/Defenses changed/);
  expect(screen.queryByLabelText("fire ruling for Seren")).toBeNull();
  expect(button("Apply")).toBeDisabled();
  await user.click(button("Use updated defenses"));
  await user.click(button("Apply"));
  expect(request()).toMatchObject(reviewed([0], "8"));
  expect(JSON.stringify(request())).not.toContain("rulings");
});

test("Cancel keeps a damage draft, and a changed End review needs a fresh choice before locking the board", async () => {
  let hp = 16;
  const stored = { currentHp: 7, maxHp: 24, tempHp: 0, conditions: [], exhaustion: 0 };
  server.use(http.get("/api/dnd5e/encounters/7/lifecycle", () => json({
    encounterId: 7, campaignId: 1, name: "Ford", action: "endCombat", phase: "running", runId: fightId,
    selected: { id: 7, name: "Ford" }, review: String(hp),
    sheets: [{ name: "Mira", entityId: 1, instanceId: 0, stored, live: { ...stored, currentHp: hp, tempHp: 2 } }],
  })));
  const user = await board();
  await user.click(button("Select group Scouts"));
  await user.click(button("Damage"));
  await user.keyboard("4");
  const open = async () => {
    await user.click(button("Encounter"));
    await user.click(screen.getByRole("menuitem", { name: "End combat…" }));
    const dialog = within(screen.getByRole("dialog", { name: /End combat · Ford/ }));
    await dialog.findByText(/Players keep this final board/);
    expect(dialog.getByText(/Live Undo/)).toBeVisible();
    await user.click(dialog.getByText(/1 PC sheet/));
    expect(dialog.getByText("Mira")).toBeVisible();
    expect(dialog.getByText(/Save · 16\/24 HP · 2 temp/)).toBeVisible();
  };
  await open();
  await user.keyboard("{Escape}");
  expect(amount()).toHaveValue("4");
  expect(requests()).toHaveLength(0);
  await open();
  hp = 11;
  socket().autoAck("encounter:request", () => ({ success: false, error: "Review changed" }));
  await user.click(button("End combat"));
  expect(await screen.findByText(/Consequences changed/)).toBeVisible();
  await user.click(screen.getByText(/1 PC sheet/));
  expect(screen.getByText(/Save · 11\/24 HP/)).toBeVisible();
  expect(requests()).toHaveLength(1);
  expect(request()).toMatchObject({ requestedEvents: [{ type: "endCombat", values: { review: "16" } }] });
  socket().autoAck("encounter:request", () => ({ success: true }));
  await user.click(button("End combat"));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "endCombat", values: { review: "11" } }] });
  deliver(1, { type: "endCombat", values: {} });
  await screen.findByText(/Final board locked/);
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  expect(screen.getAllByRole("button", { name: /Stats & Log|Combat Summary/ })).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: /^Activity/ }));
  expect(button("Notes")).toBeEnabled();
});

test("a lost Reset reply rejoins without resending the command", async () => {
  const snapshot = fight();
  const user = await board(snapshot);
  server.use(http.get("/api/dnd5e/encounters/7/lifecycle", () => json({
    encounterId: 7, campaignId: 1, name: "Ford", action: "resetEncounter", phase: "running", runId: fightId,
    selected: { id: 8, name: "Tower" }, review: "reset", sheets: [],
  })));
  await user.click(button("Encounter"));
  await user.click(screen.getByRole("menuitem", { name: "Reset to setup…" }));
  expect(await screen.findByText("Tower")).toBeVisible();
  expect(screen.getByText(/saved GM notes/)).toBeVisible();
  vi.spyOn(socket(), "timeout").mockReturnValueOnce({
    emit: (event, ...args) => {
      const reply = args.pop() as (error: Error) => void;
      const result = socket().emit(event, ...args);
      reply(new Error("operation has timed out"));
      return result;
    },
  });
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: { ...snapshot, version: 1, phase: "setup" } }));
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({ templates: [offer(scout), offer(seren)] })));
  await user.click(button("Reset to setup"));
  await screen.findByRole("button", { name: /Open initiative/i });
  expect(requests()).toHaveLength(1);
  expect(request()).toMatchObject({ requestedEvents: [{ type: "resetEncounter", values: { review: "reset" } }] });
});

test("1617 · an End that got no reply keeps a route to Activity after its dialog closes, and resends nothing", async () => {
  const user = await board();
  server.use(http.get("/api/dnd5e/encounters/7/lifecycle", () => json({
    encounterId: 7, campaignId: 1, name: "Ford", action: "endCombat", phase: "running", runId: fightId,
    selected: { id: 7, name: "Ford" }, review: "end", sheets: [],
  })));
  await user.click(button("Encounter"));
  await user.click(screen.getByRole("menuitem", { name: "End combat…" }));
  await screen.findByText(/Players keep this final board/);
  vi.spyOn(socket(), "timeout").mockReturnValueOnce({
    emit: (event, ...args) => {
      const reply = args.pop() as (error: Error) => void;
      const result = socket().emit(event, ...args);
      reply(new Error("operation has timed out"));
      return result;
    },
  });
  const joins = socket().emitsOf("encounter:join").length;
  await user.click(button("End combat"));
  await screen.findByText(/No reply\. Check the latest details/);
  expect(socket().emitsOf("encounter:join")).toHaveLength(joins + 1);
  await user.click(button("Cancel"));

  // The timed line is not the only trace: the board says what is unresolved and where to look.
  const note = await screen.findByText(/End combat got no reply/);
  expect(note).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Open Activity" }));
  expect(screen.getByRole("region", { name: "Activity" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText(/End combat got no reply/)).toBeNull();
  expect(requests()).toHaveLength(1);
});

test("P09-R1 · an End with no reply does not claim the board was read until it was, and a failed read offers a retry that sends nothing", async () => {
  const user = await board();
  server.use(http.get("/api/dnd5e/encounters/7/lifecycle", () => json({
    encounterId: 7, campaignId: 1, name: "Ford", action: "endCombat", phase: "running", runId: fightId,
    selected: { id: 7, name: "Ford" }, review: "end", sheets: [],
  })));
  await user.click(button("Encounter"));
  await user.click(screen.getByRole("menuitem", { name: "End combat…" }));
  await screen.findByText(/Players keep this final board/);
  vi.spyOn(socket(), "timeout").mockReturnValueOnce({
    emit: (event, ...args) => {
      const reply = args.pop() as (error: Error) => void;
      const result = socket().emit(event, ...args);
      reply(new Error("operation has timed out"));
      return result;
    },
  });
  socket().autoAck("encounter:join", () => ({ success: false, error: "Server unavailable" }));
  await user.click(button("End combat"));
  await user.click(await screen.findByRole("button", { name: "Cancel" }));
  const note = await screen.findByText(/End combat got no reply\./);
  expect(note).toHaveTextContent("The board could not be read again.");
  expect(note).not.toHaveTextContent("The board was read again");

  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(fight()) }));
  await user.click(screen.getByRole("button", { name: "Read the board again" }));
  await waitFor(() => expect(screen.getByText(/End combat got no reply\./)).toHaveTextContent("The board was read again."));
  expect(requests()).toHaveLength(1);
});

test("P09-R1 · Dismiss cannot clear an End's reread obligation: it is hidden while the read is pending or failed, the reopened End stays locked with one send, and it appears only after a snapshot committed", async () => {
  const user = await board();
  server.use(http.get("/api/dnd5e/encounters/7/lifecycle", () => json({
    encounterId: 7, campaignId: 1, name: "Ford", action: "endCombat", phase: "running", runId: fightId,
    selected: { id: 7, name: "Ford" }, review: "end", sheets: [],
  })));
  await user.click(button("Encounter"));
  await user.click(screen.getByRole("menuitem", { name: "End combat…" }));
  await screen.findByText(/Players keep this final board/);
  vi.spyOn(socket(), "timeout").mockReturnValueOnce({
    emit: (event, ...args) => {
      const reply = args.pop() as (error: Error) => void;
      const result = socket().emit(event, ...args);
      reply(new Error("operation has timed out"));
      return result;
    },
  });
  socket().autoAck("encounter:join", () => ({ success: false, error: "Server unavailable" }));
  await user.click(button("End combat"));
  await user.click(await screen.findByRole("button", { name: "Cancel" }));
  const note = await screen.findByText(/End combat got no reply\./);
  expect(note).toHaveTextContent("The board could not be read again.");
  expect(screen.getByRole("button", { name: "Read the board again" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();

  // Reopening End after the cancel: the HTTP preview works, yet confirmation stays locked.
  await user.click(button("Encounter"));
  await user.click(screen.getByRole("menuitem", { name: "End combat…" }));
  const dialog = await screen.findByRole("dialog", { name: /End combat/ });
  await within(dialog).findByText(/Players keep this final board/);
  expect(within(dialog).getByRole("button", { name: "End combat" })).toBeDisabled();
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(requests()).toHaveLength(1);

  // The retry is a read only; once a snapshot committed, Dismiss is offered and works.
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(fight()) }));
  await user.click(screen.getByRole("button", { name: "Read the board again" }));
  await user.click(await screen.findByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText(/End combat got no reply\./)).toBeNull();
  expect(requests()).toHaveLength(1);
});

test("1617 · a changed version after an End without a reply keeps its question mounted but unconfirmable while the run is checked", async () => {
  const snapshot = fight();
  const user = await board(snapshot);
  server.use(http.get("/api/dnd5e/encounters/7/lifecycle", () => json({
    encounterId: 7, campaignId: 1, name: "Ford", action: "endCombat", phase: "running", runId: fightId,
    selected: { id: 7, name: "Ford" }, review: "end", sheets: [],
  })));
  await user.click(button("Encounter"));
  await user.click(screen.getByRole("menuitem", { name: "End combat…" }));
  await screen.findByText(/Players keep this final board/);
  vi.spyOn(socket(), "timeout").mockReturnValueOnce({
    emit: (event, ...args) => {
      const reply = args.pop() as (error: Error) => void;
      const result = socket().emit(event, ...args);
      reply(new Error("operation has timed out"));
      return result;
    },
  });
  // Another GM edit landed meanwhile, so the read after the lost reply carries a newer version.
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: { ...structuredClone(snapshot), version: snapshot.version + 1 } }));
  await user.click(button("End combat"));
  const dialog = await screen.findByRole("dialog", { name: /End combat/ });
  await within(dialog).findByText(/No reply/);
  expect(within(dialog).getByText("Checking the current run…")).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "End combat" })).toBeDisabled();
  expect(requests()).toHaveLength(1);
});
