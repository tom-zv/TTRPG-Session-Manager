import { fightId, previewHandler } from "./damagePreviewFixture.js";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { LifecycleReview } from "shared/domain/encounters/dnd5e/lifecycle.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { notesRead } from "src/test/msw/prepReads.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { GmLiveEncounter } from "../LiveEncounter/GmLiveEncounter.js";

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

async function board(snapshot = fight(), details = [scout, seren]) {
  installLayoutApis();
  installMatchMedia(1440);
  liveVersion = snapshot.version;
  server.use(
    previewHandler(() => Math.max(liveVersion, snapshot.version)),
    notesRead,
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: details })),
    http.get("/api/dnd5e/encounters/7/history", () => json({
      encounterId: 7, version: snapshot.version, phase: "running", runId: fightId, entries: [], nextCursor: null,
    })),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  renderWithProviders(
    <KeyboardShortcutsProvider>
      <GmLiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm />
    </KeyboardShortcutsProvider>,
    { route: "/encounter-manager/1/7", campaigns: [campaign],
      user: testUser({ id: 1, isGm: true }) },
  );
  await screen.findByLabelText("Select group Scouts");
  return userEvent.setup();
}

const inspector = () => within(screen.getByRole("complementary", { name: "Stat block" }));
const acting = () => screen.getByRole("button", { name: /Acting as:/ });

const editor = () => within(screen.getByRole("form", { name: "Action targets" }));
const editorButton = (name: string | RegExp) => editor().getByRole("button", { name });

/** "Apply" is whatever the open editor's own submit button says: it names the change it makes. */
const button = (name: string | RegExp) => {
  if (name !== "Apply") return screen.getByRole("button", { name });
  const submit = editor().getAllByRole("button")
    .filter(element => element.getAttribute("type") === "submit");
  expect(submit).toHaveLength(1);
  return submit[0];
};
const share = (name: string, value: string) => within(screen.getByRole("group", { name: `Share for ${name}` })).getByRole("button", { name: value });
const amount = () => screen.getByLabelText("Target amount");
const requests = () => socket().emitsOf("encounter:request");

const pool = { kind: "group", groupId: 1 };
const reviewed = (ids: number[], expression: string, actionSource = pool as object) => ({
  requestedEvents: [{ type: "reviewDamage", values: {
    expression, actionSource, recipients: ids.map(instanceId => ({ recipient: { instanceId } })),
  } }],
});
async function ready() {
  return waitFor(() => {
    const submit = button("Apply");
    expect(submit).toBeEnabled();
    return submit;
  });
}

test("the hit preview promises no concentration check for a mark that damage cannot end, but still its end at 0 HP", async () => {
  const snapshot = fight();
  Object.assign(snapshot.entityStates[0], { currentHp: 5, tempHp: 0, isConcentrating: true });
  const user = await board(snapshot);
  server.use(http.get("/api/dnd5e/encounters/7/damage-preview", () => json({
    encounterId: 7, version: snapshot.version, runId: fightId, source: null,
    recipients: [{ recipient: { instanceId: 0, templateId: 101 }, facts: { targetId: 0, status: "known", defenses: [] }, keepsConcentration: true }],
  })));
  button("Seren").focus();
  await user.keyboard("d3");
  expect(await screen.findByText(/2 HP/)).toBeVisible();
  expect(screen.queryByText(/concentration/)).toBeNull();
  fireEvent.change(amount(), { target: { value: "9" } });
  expect(await screen.findByText(/0 HP · concentration ends/)).toBeVisible();
});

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
  expect(editorButton("Remove Seren from targets")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(seren).toHaveFocus();
  seren.blur();
  await user.keyboard("d");
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  seren.focus();
  await user.keyboard(" {ArrowDown}");
  expect(button("Lookout 4")).toHaveFocus();
  await user.keyboard("h");
  expect(editorButton("Remove Seren from targets")).toBeInTheDocument();
  await user.keyboard("{Escape}{Escape}");
  await user.click(button("Tiles"));
  const tile = button("Copy 7 · Lookout 7");
  tile.focus();
  await user.keyboard("d");
  expect(editorButton("Remove Lookout 7 from targets")).toBeInTheDocument();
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
  // The letters belong to the amount field, so Escape sets that draft aside instead of opening another.
  await user.click(button(/^Resume Temp HP/));
  await user.click(button("Cancel"));
  await user.click(button("More actions for Seren"));
  await user.keyboard("dhe{Escape}");
  expect(screen.getByText("1 selected")).toBeVisible();
  expect(screen.queryByLabelText("Action targets")).toBeNull();
  expect(screen.queryByLabelText("Effect targets")).toBeNull();
  expect(requests()).toHaveLength(0);
});

test("automatic damage on the acting creature alone starts and stays unattributed", async () => {
  const snapshot = fight();
  snapshot.currentTurn = 0;
  const user = await board(snapshot);
  button("Seren").focus();
  await user.keyboard("d3");
  expect(button("Source · Unattributed")).toBeVisible();
  await user.click(await ready());
  expect(request()).toMatchObject(reviewed([0], "3", { kind: "unknown" }));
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
  await user.click(button("Cancel"));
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
  await user.click(editorButton("Remove unavailable"));
  await user.click(await ready());
  expect(request()).toMatchObject(reviewed([4, 7], "5"));
});

test("a clear typed before a balance grew keeps that balance until it is cleared by choice, and a refusal keeps the amount", async () => {
  const user = await board();
  button("Seren").focus();
  await user.keyboard(" ");
  await user.click(button(/^\d+ selected$/));
  await user.click(screen.getByRole("menuitem", { name: "Temp HP" }));
  await user.keyboard("0");
  deliver(1, { type: "setTempHp", values: { targetId: 0, tempHp: 8 } });
  await screen.findByText("Seren · 10/10 HP → 10/10 HP + 8 temp");
  expect(screen.getByText(/Choose Clear to lower temporary HP/)).toBeVisible();
  expect(button("Apply")).toBeDisabled();
  expect(requests()).toHaveLength(0);
  socket().autoAck("encounter:request", () => ({ success: false, error: "Refused" }));
  await user.click(within(screen.getByRole("group", { name: "Change for Seren" })).getByRole("button", { name: "Clear" }));
  await user.click(await ready());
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

test("a clear started from the row's badge before another temp grant cannot overwrite it", async () => {
  const user = await board();
  await user.click(screen.getAllByRole("button", { name: "Temporary HP: 0" })[0]);
  expect(amount()).toHaveFocus();
  await user.keyboard("1/2");
  deliver(1, { type: "setTempHp", values: { targetId: 0, tempHp: 9 } });
  expect(amount()).toHaveFocus();
  await user.keyboard("{Enter}");
  await screen.findByText(/9 → 9 temp · Changed since, kept/);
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
  await screen.findByText(/Ended · Round/);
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
  // The GM's strip says the End, names the board and says once what stays open.
  const strip = (await screen.findByText(/Ended · Round/)).closest('[role="status"]');
  expect(strip).toHaveTextContent(/^Ended · Round \d+Final boardActivity, GM notes and statistics stay open\.$/);
  expect(screen.queryByText("Read-only")).toBeNull();
  expect(screen.queryByText("Final roster")).toBeNull();
  await user.keyboard("dhea");
  for (const label of [/Temporary HP/, /More actions for/, /Target amount/]) {
    expect(screen.queryAllByLabelText(label)).toHaveLength(0);
  }
  await user.click(screen.getByTitle("Lookout 7"));
  expect(inspector().getByText("Lookout 7")).toBeVisible();
  expect(button("Stats & Log")).toBeEnabled();
  await user.click(button("Encounter"));
  await user.click(screen.getByRole("menuitem", { name: "Reset to setup…" }));
  await screen.findByText(/It disappears from Past fights/);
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
  expect(screen.queryByText(/No longer eligible: Seren\./) !== null).toBe(targeted);
  if (!targeted) await ready();
  expect(button("Apply")).toHaveProperty("disabled", targeted);
  if (targeted) {
    await user.click(editorButton("Remove unavailable"));
  }
  await user.click(await ready());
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
    await user.click(editorButton("Set aside"));
    await user.click(acting());
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Lookout 7" }));
    await user.click(screen.getByRole("button", { name: /^Resume Damage/ }));
  }
  socket().autoAck("encounter:request", () => ({ success: true }));
  await user.click(editorButton("Use current board"));
  await user.click(await ready());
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
  await screen.findByText(/Ended · Round/);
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
  await screen.findByText(/Ended · Round/);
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
  expect(screen.queryByText("= 3")).toBeNull();
  expect(requests()).toHaveLength(0);
  await user.click(await ready());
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
  const input = amount();
  for (const invalid of ["1+", "1-2", "1/0", "1/2", "2147483648", "2147483647+1-1"]) {
    await user.clear(input);
    fireEvent.change(input, { target: { value: invalid } });
    expect(input).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(button("Apply")).toBeDisabled();
    expect(requests()).toHaveLength(0);
  }
  await user.clear(input);
  fireEvent.change(input, { target: { value: "(14+9)/2" } });
  expect(within(screen.getByRole("form", { name: "Action targets" })).getByText("= 11")).toBeVisible();
  await ready();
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
  await screen.findByText(/Ended · Round/);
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

test("the first Apply after a sleeping phone missed its ping keeps the hit without sending it", async () => {
  const user = await board();
  button("Seren").focus();
  await user.keyboard(" ");
  await user.click(button("Damage"));
  await user.keyboard("5");
  await ready();
  Object.assign(socket().io, { engine: { _hasPingExpired: () => true } });
  await user.keyboard("{Enter}");
  expect(requests()).toHaveLength(0);
  expect(screen.getByText("Not sent. The connection was down. Your draft is kept.")).toBeVisible();
  expect(amount()).toHaveValue("5");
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
  await user.click(editorButton("Use current board"));
  expect(document.body).not.toHaveFocus();
  expect(amount()).toHaveValue("5");
  await user.click(await ready());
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

  // Reviewing again is not applying again: Apply stays a separate gesture, and reuses the unanswered ID.
  await user.click(button("Review again"));
  expect(document.body).not.toHaveFocus();
  expect(amount()).toHaveValue("5");
  expect(requests()).toHaveLength(1);
  await user.click(await ready());
  expect(requests()).toHaveLength(2);
  expect(request()).toMatchObject({ requestId: (requests()[0][0] as { requestId: string }).requestId });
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

test.each([false, true])("review of an unanswered area hit after a burial (amount edited: %s)", async edited => {
  const snapshot = fight();
  const user = await board(snapshot);
  await user.click(button("Select group Scouts"));
  await user.click(button("Damage"));
  await user.keyboard("5");
  await ready();
  const lose = lostReply();
  await user.keyboard("{Enter}");
  const original = request() as { requestId: string; requestedEvents: DnD5eEncounterEvent[] };
  expect(original).toMatchObject(reviewed([4, 7, 8], "5"));
  liveVersion = snapshot.version + 1;
  const after = { ...snapshot, version: liveVersion, initiativeOrder: [0, 4, 7], entityStates: snapshot.entityStates.map(member =>
    member.instanceId === 8 ? { ...member, currentHp: 0, inGrave: true } : member) };
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(after) }));
  server.use(http.get("/api/dnd5e/encounters/7/history", () => json({
    encounterId: 7, version: liveVersion, phase: "running", runId: fightId, nextCursor: null, entries: [],
  })));
  await lose();
  await user.click(await screen.findByRole("button", { name: "Review again" }));
  expect(screen.getByText(/2 targets/)).toBeVisible();
  if (edited) fireEvent.change(amount(), { target: { value: "3" } });
  Object.assign(socket().io, { engine: {} });
  await user.click(await ready());
  expect(requests()).toHaveLength(2);
  const retry = request() as typeof original;
  expect(retry.requestId === original.requestId).toBe(!edited);
  expect(retry).toMatchObject({ baseVersion: liveVersion, ...(edited
    ? reviewed([4, 7], "3") : { requestedEvents: original.requestedEvents }) });
});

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
      summary: "5 damage", affected: [{ instanceId: 0, name: "Seren" }], results: [], isEffective: true, reversal: null, correction: null,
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
  expect(button("Remove Lookout 4 from targets")).toBeInTheDocument();
  expect(screen.queryByLabelText("Remove Lookout 7 from targets")).toBeNull();
  await user.click(button("Cancel"));
  await user.click(button("Damage"));
  expect(button("Source · Scouts (group)")).toBeVisible();
  await user.keyboard("12+4{Escape}");
  deliver(1, { type: "nextTurn", values: {} });
  await screen.findByText("Current turn: Seren");
  fireEvent.click(button("Lookout 4"), { altKey: true });
  await user.click(button("Resume Damage · 3 targets"));
  expect(amount()).toHaveValue("12+4");
  expect(screen.getByText(/Keeping Scouts/)).toBeVisible();
  await user.click(await ready());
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
  await screen.findByText("How much is fire?");
  await user.click(button("Part"));
  expect(screen.getByLabelText("Amount of fire")).toHaveFocus();
  await user.keyboard("4");
  expect(screen.getByLabelText("Amount of fire")).toHaveValue("4");
  expect(button("Apply")).toBeDisabled();
  const ruling = () => screen.getByLabelText("fire ruling for Lookout 4, Lookout 7");
  expect(within(ruling()).queryByText("immunity")).toBeNull();
  await user.selectOptions(ruling(), "resistance");
  await user.click(editorButton("Adjust damage by target"));
  await user.click(share("Lookout 8", "Half"));
  await user.click(share("Lookout 7", "Zero"));
  await user.click(editorButton("Done"));
  expect(screen.queryByLabelText(/fire ruling for Lookout 4,/)).toBeNull();
  await user.click(button("Source · Scouts (group)"));
  await user.keyboard("Seren");
  await user.click(within(screen.getByRole("form")).getByRole("button", { name: "Seren" }));
  expect(amount()).toHaveFocus();
  expect(await screen.findByLabelText("fire ruling for Lookout 4")).toHaveValue("");
  expect(button("Apply")).toBeDisabled();
  await user.click(editorButton("Adjust damage by target"));
  await user.click(share("Lookout 7", "Full"));
  await user.click(editorButton("Done"));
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
  await user.click(share("Seren", "Half"));
  await user.click(editorButton("Done"));
  expect(screen.getByLabelText("Table amount for Seren")).toHaveValue("");
  expect(button("Apply")).toBeDisabled();
});

test("a final amount is asked again after two edits while someone unavailable is still in the hit", async () => {
  const user = await board();
  server.use(previewHandler(() => liveVersion, targetId => ({ targetId, status: "known",
    defenses: targetId === 0 ? [{ kind: "resistance", damageType: "fire" }] : [] })));
  await user.click(button("Deal damage to Seren"));
  await user.selectOptions(screen.getByLabelText("Add recipient"), "Lookout 7");
  await user.selectOptions(screen.getByLabelText("Add recipient"), "Lookout 8");
  amount().focus();
  await user.keyboard("16");
  await user.click(await screen.findByRole("button", { name: "None" }));
  await user.click(editorButton("Adjust damage by target"));
  await user.click(screen.getAllByRole("button", { name: "Set final damage" })[0]);
  fireEvent.change(screen.getByLabelText("Final damage for Seren"), { target: { value: "5" } });
  await user.click(editorButton("Done"));
  deliver(1, { type: "removeEntity", values: { instanceId: 7 } });
  await screen.findByRole("button", { name: "Remove unavailable" });
  await user.selectOptions(screen.getByLabelText("Remaining type"), "Unspecified");
  await user.click(button("None"));
  await user.click(editorButton("Remove unavailable"));
  expect(await screen.findByText(/final amount for Seren could not be kept/)).toBeVisible();
  await waitFor(() => expect(screen.queryByText("Checking defenses…")).toBeNull());
  expect(button("Apply")).toBeDisabled();
});

test.each([
  ["another source", async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(button(/^Source · /));
    await user.keyboard("Lookout 4");
    await user.click(within(screen.getByRole("form")).getByRole("button", { name: "Lookout 4" }));
  }],
  ["another roll", async (user: ReturnType<typeof userEvent.setup>) => {
    amount().focus();
    await user.keyboard("1");
  }],
  ["another type", async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(within(screen.getByRole("group", { name: "How much is fire?" })).getByRole("button", { name: "All" }));
  }],
] as const)("a final amount is asked again after %s, and never quietly calculated", async (_, change) => {
  const user = await board();
  server.use(previewHandler(() => 0, targetId => ({ targetId, status: "known",
    defenses: targetId === 8 ? [{ kind: "resistance", damageType: "fire" }] : [] })));
  await user.click(button("Deal damage to Seren"));
  await user.selectOptions(screen.getByLabelText("Add recipient"), "Lookout 8");
  amount().focus();
  await user.keyboard("16");
  await user.click(within(await screen.findByRole("group", { name: "How much is fire?" })).getByRole("button", { name: "None" }));
  const final = async (value: string) => {
    await user.click(editorButton("Adjust damage by target"));
    if (!screen.queryByLabelText("Final damage for Seren")) await user.click(screen.getAllByRole("button", { name: "Set final damage" })[0]);
    fireEvent.change(screen.getByLabelText("Final damage for Seren"), { target: { value } });
    await user.click(editorButton("Done"));
  };
  await final("12");
  expect(button("Apply")).toBeEnabled();
  await change(user);
  expect(await screen.findByText(/final amount for Seren could not be kept/)).toBeVisible();
  await waitFor(() => expect(screen.queryByText("Checking defenses…")).toBeNull());
  expect(button("Apply")).toBeDisabled();
  await final("12");
  expect(screen.queryByText(/could not be kept/)).toBeNull();
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "reviewDamage", values: { recipients: [{ recipient: { instanceId: 0 }, finalAmount: 12 }, { recipient: { instanceId: 8 } }] } }] });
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
  await user.click(button("Set final damage"));
  fireEvent.change(screen.getByLabelText("Final damage for Seren"), { target: { value: "3" } });
  await user.click(editorButton("Done"));
  expect(screen.getByText(/3 absorbed · 10 HP · concentration check/)).toBeVisible();
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "reviewDamage", values: {
    mode: "rolled", recipients: [{ finalAmount: 3 }],
  } }] });
  await user.click(button("Deal damage to Seren"));
  await user.keyboard("9");
  await user.click(editorButton("Damage options"));
  await user.click(button("Use already-resolved damage"));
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
  await user.click(await within(await screen.findByRole("group", { name: "How much is fire?" })).findByRole("button", { name: "All" }));
  await user.selectOptions(screen.getByLabelText("fire ruling for Seren"), "resistance");
  await user.click(editorButton("Set aside"));
  immune = true;
  await user.click(button("Resume Damage · Seren"));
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
    const dialog = within(screen.getByRole("dialog", { name: "End Ford?" }));
    await dialog.findByText(/Players keep this board, read-only/);
    expect(dialog.getByText(/Undo, redo and rewind stop here/)).toBeVisible();
    expect(dialog.getByText("Save final vitals to 1 PC sheet")).toBeVisible();
    expect(dialog.getByText("Mira")).toBeVisible();
    expect(dialog.getByText(/16 \/ 24 HP · 2 temporary HP/)).toBeVisible();
    expect(dialog.getByText(/Sheet now · 7 \/ 24 HP/)).toBeVisible();
  };
  await open();
  await user.keyboard("{Escape}");
  expect(amount()).toHaveValue("4");
  expect(requests()).toHaveLength(0);
  await open();
  hp = 11;
  socket().autoAck("encounter:request", () => ({ success: false, error: "Review changed" }));
  await user.click(button("End combat"));
  expect(await screen.findByText("The details changed during review. Check them before you end Ford.")).toBeVisible();
  expect(button("Cancel")).toHaveFocus();
  expect(screen.getByText(/11 \/ 24 HP/)).toBeVisible();
  expect(requests()).toHaveLength(1);
  expect(request()).toMatchObject({ requestedEvents: [{ type: "endCombat", values: { review: "16" } }] });
  socket().autoAck("encounter:request", () => ({ success: true }));
  await user.click(button("End combat"));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "endCombat", values: { review: "11" } }] });
  deliver(1, { type: "endCombat", values: {} });
  await screen.findByText("Final board");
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
  expect(await screen.findByText("Players stay on Tower.")).toBeVisible();
  expect(screen.getByText("Keep the current roster, settings and GM notes")).toBeVisible();
  // The older fight holds no sheet, so there is none to compare.
  expect(screen.getByText("PC sheets stay unchanged.")).toBeVisible();
  expect(screen.queryByText(/Sheet now|Live now/)).toBeNull();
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
  await screen.findByText(/Players keep this board, read-only/);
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
  await screen.findByText(/Players keep this board, read-only/);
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
  await screen.findByText(/Players keep this board, read-only/);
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
  const dialog = await screen.findByRole("dialog", { name: "End Ford?" });
  await within(dialog).findByText(/Players keep this board, read-only/);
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
  await screen.findByText(/Players keep this board, read-only/);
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
  const dialog = await screen.findByRole("dialog", { name: "End Ford?" });
  await within(dialog).findByText(/No reply/);
  expect(within(dialog).getByText("Checking the current run…")).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "End combat" })).toBeDisabled();
  expect(requests()).toHaveLength(1);
});

type Answer = Partial<LifecycleReview> & Pick<LifecycleReview, "action" | "review">;
/** The review as the server gives it at that moment, and how often it was asked. */
function reviews(answer: () => Answer) {
  const asked = vi.fn();
  server.use(http.get("/api/dnd5e/encounters/7/lifecycle", () => {
    asked();
    return json({ encounterId: 7, campaignId: 1, name: "Ford", phase: "running", runId: fightId,
      selected: { id: 7, name: "Ford" }, sheets: [], ...answer() });
  }));
  return asked;
}
const ask = async (user: Awaited<ReturnType<typeof board>>, item: "End combat…" | "Reset to setup…") => {
  await user.click(button("Encounter"));
  await user.click(screen.getByRole("menuitem", { name: item }));
  return within(await screen.findByRole("dialog"));
};
/** The next request reaches the server, but its reply never comes back. */
const loseReply = () => vi.spyOn(socket(), "timeout").mockReturnValueOnce({
  emit: (event, ...args) => {
    const reply = args.pop() as (error: Error) => void;
    const result = socket().emit(event, ...args);
    reply(new Error("operation has timed out"));
    return result;
  },
});

test("a player's hit, another tab's edit and a turn behind an open End leave the draft alone, and End drops it", async () => {
  let version = 1;
  const asked = reviews(() => ({ action: "endCombat", review: `v${version}` }));
  const user = await board();
  await user.click(button("Select group Scouts"));
  await user.click(button("Damage"));
  await user.keyboard("4");
  const dialog = await ask(user, "End combat…");
  await dialog.findByText(/Players keep this board/);
  expect(dialog.getByText("Round 1 · End combat")).toBeVisible();
  deliver(1, { type: "damage", values: { targetId: 0, amount: 3 } });
  deliver(2, { type: "setTempHp", values: { targetId: 4, tempHp: 5 } });
  deliver(3, { type: "nextTurn", values: {} });
  version = 2;
  // The answer still carries what was read, so the server can refuse it. Nothing newer is taken over unseen.
  expect(asked).toHaveBeenCalledOnce();
  socket().autoAck("encounter:request", () => ({ success: false, error: "Consequences changed. Review them again." }));
  await user.click(button("End combat"));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "endCombat", values: { review: "v1" } }] });
  await dialog.findByText(/details changed during review/);
  await user.click(button("Cancel"));
  expect(amount()).toHaveValue("4");
  expect(requests()).toHaveLength(1);

  socket().autoAck("encounter:request", () => ({ success: true }));
  const again = await ask(user, "End combat…");
  await again.findByText(/Players keep this board/);
  expect(again.queryByRole("alert")).toBeNull();
  await user.click(button("End combat"));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "endCombat", values: { review: "v2" } }] });
  deliver(4, { type: "endCombat", values: {} });
  await screen.findByText("Final board");
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  expect(requests()).toHaveLength(2);
});

test("a Reset that got no reply says so, reads the board and the details again and is not sent twice", async () => {
  const asked = reviews(() => ({ action: "resetEncounter", review: "reset" }));
  const user = await board();
  const dialog = await ask(user, "Reset to setup…");
  await dialog.findByText("Players will wait for the next combat.");
  expect(dialog.getByText(`${campaign.name} · Running`)).toBeVisible();
  loseReply();
  const joins = socket().emitsOf("encounter:join").length;
  await user.click(button("Reset to setup"));
  expect(await dialog.findByText("No reply. Check the latest details before trying again.")).toBeVisible();
  expect(dialog.queryByText(/No changes were applied/)).toBeNull();
  expect(button("Cancel")).toHaveFocus();
  expect(asked).toHaveBeenCalledTimes(2);
  expect(socket().emitsOf("encounter:join")).toHaveLength(joins + 1);
  expect(requests()).toHaveLength(1);
});

test("a refusal with the same details says that nothing was applied, not that something changed", async () => {
  reviews(() => ({ action: "endCombat", review: "same" }));
  const user = await board();
  const dialog = await ask(user, "End combat…");
  await dialog.findByText(/Players keep this board/);
  socket().autoAck("encounter:request", () => ({ success: false, error: "History unavailable" }));
  await user.click(button("End combat"));
  expect(await dialog.findByText("Couldn’t end Ford. Combat is still running. No changes were applied.")).toBeVisible();
  expect(dialog.queryByText(/changed during review/)).toBeNull();
});

test("a slow review cannot be confirmed, and a failed one is read again without sending anything", async () => {
  const slow = Promise.withResolvers<void>();
  let fail = true;
  server.use(http.get("/api/dnd5e/encounters/7/lifecycle", async () => {
    if (fail) {
      await slow.promise;
      return apiError(500, "The review is unavailable.");
    }
    return json({ encounterId: 7, campaignId: 1, name: "Ford", action: "endCombat", phase: "running", runId: fightId,
      selected: { id: 7, name: "Ford" }, sheets: [], review: "end" });
  }));
  const user = await board();
  const dialog = await ask(user, "End combat…");
  expect(dialog.getByRole("heading", { name: "End Ford?" })).toBeVisible();
  expect(dialog.getByRole("status")).toHaveTextContent("Checking consequences…");
  expect(button("End combat")).toBeDisabled();
  slow.resolve();
  expect(await dialog.findByRole("alert")).toHaveTextContent("The review is unavailable.");
  expect(screen.queryByRole("button", { name: "End combat" })).toBeNull();
  fail = false;
  await user.click(button("Check again"));
  expect(button("Cancel")).toHaveFocus();
  await dialog.findByText("Ending this fight won’t change PC sheets.");
  expect(dialog.queryByRole("alert")).toBeNull();
  expect(button("End combat")).toBeEnabled();
  expect(requests()).toHaveLength(0);
});

test("a review of another run cannot be confirmed from the board of the old one", async () => {
  reviews(() => ({ action: "endCombat", review: "end", runId: "another-run" }));
  const user = await board();
  const dialog = await ask(user, "End combat…");
  expect(await dialog.findByText("The board has changed. Reopen it to review this fight.")).toBeVisible();
  expect(button("End combat")).toBeDisabled();
});

/** The fight with other HP for some of its members. */
const wounded = (hp: Record<number, object>) => {
  const snapshot = fight();
  snapshot.entityStates = snapshot.entityStates.map(member => ({ ...member, ...hp[member.instanceId] }));
  return snapshot;
};
const choice = (name: string, value: string) => within(screen.getByRole("group", { name: `Change for ${name}` })).getByRole("button", { name: value });
const temporary = (targetId: number, tempHp: number) => ({ type: "setTempHp", values: { targetId, tempHp } }) as const;
async function openTemp(user: ReturnType<typeof userEvent.setup>, ids: string[]) {
  await user.click(button(`Heal ${ids[0]}`));
  for (const name of ids.slice(1)) await user.selectOptions(screen.getByLabelText("Add recipient"), name);
  await user.click(within(screen.getByRole("group", { name: "Kind of HP" })).getByRole("button", { name: "Temporary HP" }));
}
const sent = () => (request() as { requestedEvents: { type: string; values: Record<string, unknown> }[] }).requestedEvents;

test("1588 · a reviewed hit waits while a target is healed, then lands once on the new HP with its share and credit", async () => {
  const user = await board(wounded({ 0: { currentHp: 32, maxHp: 42 } }));
  await user.click(button("Deal damage to Seren"));
  for (const name of ["Lookout 4", "Lookout 7"]) await user.selectOptions(screen.getByLabelText("Add recipient"), name);
  amount().focus();
  await user.keyboard("16");
  await user.click(await screen.findByRole("button", { name: "Adjust damage by target" }));
  await user.click(share("Seren", "Half"));
  await user.click(editorButton("Done"));
  await user.click(editorButton("Set aside"));
  expect(button("Resume Damage · 3 targets")).toHaveFocus();

  await user.click(button("Heal Seren"));
  await user.keyboard("10");
  expect(screen.getByText("Set aside").parentElement).toHaveTextContent("Damage · 3 targets");
  await user.click(button("Apply"));
  expect(sent()).toMatchObject([{ type: "heal", values: { targetId: 0, amount: 10 } }]);
  deliver(1, { type: "heal", values: { targetId: 0, amount: 10, source: { kind: "unknown" } } });
  expect(requests()).toHaveLength(1);

  await user.click(button("Resume Damage · 3 targets"));
  expect(amount()).toHaveValue("16");
  expect(await screen.findByText("Seren · 32/42 HP → 42/42 HP · After hit 34 HP")).toBeVisible();
  await user.click(await ready());
  expect(requests()).toHaveLength(2);
  expect(request()).toMatchObject({ baseVersion: 1, requestedEvents: [{ type: "reviewDamage", values: { actionSource: pool,
    recipients: [{ recipient: { instanceId: 0 }, share: "half" }, { recipient: { instanceId: 4 }, share: "full" }, { recipient: { instanceId: 7 }, share: "full" }] } }] });
  expect(screen.queryByRole("button", { name: /^Resume/ })).toBeNull();
});

test("1587 · 5 over 6, 4 and 0 raises two and keeps the higher, and a Replace ends when that balance changes", async () => {
  const user = await board(wounded({ 0: { tempHp: 6 }, 4: { tempHp: 4 } }));
  await openTemp(user, ["Seren", "Lookout 4", "Lookout 7"]);
  await user.keyboard("5");
  expect(button("Apply")).toHaveTextContent("Set temp HP · 2 of 3");
  expect(screen.getByText(/6 → 6 temp · Higher amount kept/)).toBeVisible();
  await user.click(choice("Seren", "Replace"));
  await user.click(choice("Lookout 7", "Keep"));
  expect(button("Apply")).toHaveTextContent("Set temp HP · 2 of 3");
  expect(screen.getByText(/6 → 5 temp · Replace higher amount/)).toBeVisible();

  // Seren gains more in play. The choice was about 6, and Lookout 7 was left out of any amount.
  deliver(1, temporary(0, 9));
  expect(await screen.findByText(/Seren · .* \+ 6 temp → .* \+ 9 temp · Your choice was cleared, choose again/)).toBeVisible();
  expect(choice("Seren", "Keep")).toHaveAttribute("aria-pressed", "true");
  expect(choice("Lookout 7", "Keep")).toHaveAttribute("aria-pressed", "true");
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ baseVersion: 1 });
  expect(sent()).toEqual([{ type: "setTempHp", values: { targetId: 4, tempHp: 5, source: pool } }]);
});

test("a grant that would raise nobody cannot be sent, and does not end the draft", async () => {
  const user = await board(wounded({ 0: { tempHp: 6 }, 4: { tempHp: 5 } }));
  await openTemp(user, ["Seren", "Lookout 4"]);
  await user.keyboard("5{Enter}");
  expect(button("Apply")).toBeDisabled();
  expect(screen.getByText("Choose Replace to lower temporary HP.")).toBeVisible();
  expect(screen.queryByText(/Review before retrying/)).toBeNull();
  await user.clear(amount());
  await user.keyboard("7");
  await user.click(button("Apply"));
  expect(sent().map(event => event.values)).toMatchObject([{ targetId: 0, tempHp: 7 }, { targetId: 4, tempHp: 7 }]);
});

test("a temporary HP correction names no source and is marked as one, and going back is a grant with its credit", async () => {
  const user = await board(wounded({ 0: { tempHp: 12 } }));
  await openTemp(user, ["Seren"]);
  await user.keyboard("7");
  expect(button("Apply")).toBeDisabled();
  await user.click(editorButton("Temporary HP options"));
  await user.click(button("Correct temporary HP without credit…"));
  expect(amount()).toHaveValue("7");
  expect(screen.queryByRole("button", { name: /^Source/ })).toBeNull();
  expect(screen.getByText(/No grant is recorded in statistics/)).toBeVisible();
  await user.click(editorButton("Temporary HP options"));
  await user.click(button("Return to temporary HP grant"));
  expect(button("Source · Scouts (group)")).toBeVisible();
  expect(button("Apply")).toBeDisabled();
  await user.click(editorButton("Temporary HP options"));
  await user.click(button("Correct temporary HP without credit…"));
  await user.click(button("Apply"));
  expect(sent()).toEqual([{ type: "setTempHp", values: { targetId: 0, tempHp: 7, correction: true } }]);
});

test("clearing several temporary balances asks once more before it is sent", async () => {
  const user = await board(wounded({ 0: { tempHp: 6 }, 4: { tempHp: 4 } }));
  await openTemp(user, ["Seren", "Lookout 4"]);
  await user.keyboard("0");
  expect(screen.queryByRole("button", { name: /^Source/ })).toBeNull();
  // Zero replaces a higher amount only where it is chosen.
  await user.click(choice("Seren", "Clear"));
  await user.click(choice("Lookout 4", "Clear"));
  expect(button("Apply")).toHaveTextContent("Review change");
  await user.click(button("Apply"));
  expect(button("Apply")).toHaveTextContent("Confirm change");
  expect(requests()).toHaveLength(0);
  await user.click(button("Apply"));
  expect(sent().map(event => event.values)).toMatchObject([{ targetId: 0, tempHp: 0 }, { targetId: 4, tempHp: 0 }]);
});

const exact = {
  "HP correction": async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getAllByRole("button", { name: /^Current HP: / })[0]),
  "temporary HP correction": async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getAllByRole("button", { name: /^Temporary HP: / })[0]);
    await user.click(editorButton("Temporary HP options"));
    await user.click(button("Correct temporary HP without credit…"));
  },
};
test.each(Object.entries(exact))("a hit after an open %s holds it back with its value until the board is looked at again", async (_, open) => {
  const user = await board();
  await open(user);
  expect(amount()).toHaveFocus();
  await user.keyboard("8");
  deliver(1, { type: "damage", values: { targetId: 0, amount: 3, source: { kind: "unknown" } } });
  expect(await screen.findByText(/Board changed. Review targets before applying/)).toBeVisible();
  await user.keyboard("{Enter}");
  expect(requests()).toHaveLength(0);
  expect(amount()).toHaveValue("8");
  editorButton("Use current board").focus();
  await user.keyboard("{Enter}");
  expect(amount()).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(requests()).toHaveLength(1);
  expect(request()).toMatchObject({ baseVersion: 1, requestedEvents: [{ values: { targetId: 0 } }] });
});

test("two drafts trade places with everything in them, and both answer to what changed while they waited", async () => {
  const user = await board(wounded({ 0: { tempHp: 6 } }));
  await openTemp(user, ["Seren", "Lookout 4"]);
  await user.keyboard("5");
  await user.click(choice("Seren", "Replace"));
  await user.click(editorButton("Set aside"));
  await user.click(screen.getAllByRole("button", { name: /^Current HP: / })[0]);
  await user.keyboard("4");
  deliver(1, temporary(0, 9));
  expect(await screen.findByText(/Board changed/)).toBeVisible();

  await user.click(button("Switch drafts"));
  expect(amount()).toHaveFocus();
  expect(amount()).toHaveValue("5");
  expect(screen.getByText(/Your choice was cleared/)).toBeVisible();
  expect(button("Apply")).toHaveTextContent("Set temp HP · 1 of 2");
  expect(screen.getByText("Set aside").parentElement).toHaveTextContent("Correction · Seren");
  await user.click(button("Switch drafts"));
  expect(amount()).toHaveValue("4");
  expect(screen.getByText(/Board changed/)).toBeVisible();
  expect(requests()).toHaveLength(0);

  // Both hold work, so neither Escape nor a press on the panel may drop one for a third.
  await user.keyboard("{Escape}");
  expect(screen.getByText(/Both drafts have changes/)).toBeVisible();
  expect(amount()).toHaveValue("4");
});

test("a recipient who goes to the grave is named in the open and the waiting draft, and only who is left counts", async () => {
  const user = await board();
  await user.click(button("Heal Seren"));
  await user.selectOptions(screen.getByLabelText("Add recipient"), "4");
  await user.selectOptions(screen.getByLabelText("Add recipient"), "8");
  amount().focus();
  await user.keyboard("3");
  await user.click(editorButton("Set aside"));
  await user.click(button("Deal damage to Lookout 4"));
  await user.selectOptions(screen.getByLabelText("Add recipient"), "7");
  amount().focus();
  await user.keyboard("5");
  const waiting = () => screen.getByText("Set aside", { selector: "span" }).parentElement;
  expect(screen.getByRole("heading", { name: "Damage 2 targets" })).toBeVisible();
  expect(waiting()).toHaveTextContent("Heal · 3 targets");

  deliver(1, { type: "damage", values: { targetId: 4, amount: 99, source: { kind: "unknown" } } });
  deliver(2, { type: "moveToGrave", values: { targetId: 4 } });
  expect(await screen.findByText(/No longer eligible: Lookout 4\./)).toBeVisible();
  expect(screen.getByRole("heading", { name: "Damage Lookout 7" })).toBeVisible();
  expect(waiting()).toHaveTextContent("Heal · 2 targets");

  await user.click(button("Switch drafts"));
  expect(screen.getByText(/No longer eligible: Lookout 4\./)).toBeVisible();
  expect(screen.getByRole("heading", { name: "Heal 2 targets" })).toBeVisible();
  expect(waiting()).toHaveTextContent("Damage · Lookout 7");
  expect(button("Apply")).toBeDisabled();
  await user.click(editorButton("Remove unavailable"));
  await user.click(button("Apply"));
  expect(sent().map(event => event.values)).toMatchObject([{ targetId: 0 }, { targetId: 8 }]);
});

/** Two targets hit for 16 on a board whose next defense reads wait for `release`. */
async function slowHit() {
  const user = await board();
  let resistant = false, waiting: Promise<void> | undefined, finish = () => {};
  server.use(previewHandler(() => liveVersion, targetId => ({ targetId, status: "known",
    defenses: resistant && targetId === 0 ? [{ kind: "resistance", damageType: "fire" }] : [] }), () => waiting));
  await user.click(button("Deal damage to Seren"));
  await user.selectOptions(screen.getByLabelText("Add recipient"), "Lookout 4");
  amount().focus();
  await user.keyboard("16");
  await ready();
  return {
    user, resist: () => { resistant = true; },
    hold: () => { waiting = new Promise(resolve => { finish = resolve; }); },
    release: () => act(async () => { waiting = undefined; finish(); }),
  };
}
const bump = (version: number) => deliver(version, { type: "damage", values: { targetId: 8, amount: 1, source: { kind: "unknown" } } });
const openField = {
  "final amount": async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(editorButton("Adjust damage by target"));
    await user.click(screen.getAllByRole("button", { name: "Set final damage" })[0]);
    return screen.getByLabelText("Final damage for Seren");
  },
  "damage portion": async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByText("Split damage"));
    screen.getByLabelText("Portion 1").focus();
    return screen.getByLabelText("Portion 1");
  },
};
type FieldName = keyof typeof openField;
const typed: Record<FieldName, object> = {
  "final amount": { portions: [{ amount: 16 }], recipients: [{ recipient: { instanceId: 0 }, finalAmount: 12 }, { recipient: { instanceId: 4 }, share: "full" }] },
  "damage portion": { portions: [{ amount: 12 }, { amount: 4 }], recipients: [{ recipient: { instanceId: 0 } }, { recipient: { instanceId: 4 } }] },
};
const fields = Object.keys(openField) as FieldName[];

test.each(fields)("a %s keeps the keyboard and what is typed while the defenses are read again, and nothing can be sent until they are", async name => {
  const { user, hold, release } = await slowHit();
  const field = await openField[name](user);
  expect(field).toHaveFocus();
  await user.keyboard("1");
  hold();
  bump(1);
  expect(await screen.findByText("Checking defenses…")).toBeVisible();
  await user.keyboard("2");
  expect(field).toHaveFocus();
  expect(field).toHaveValue("12");
  // While adjusting there is no roll to type into. The way back is open, and Apply waits there for the read.
  expect(!!screen.queryByLabelText("Target amount")).toBe(name !== "final amount");
  if (name === "final amount") await user.click(editorButton("Done"));
  expect(amount()).toHaveValue("16");
  expect(button("Apply")).toBeDisabled();
  await release();
  await user.click(await ready());
  expect(requests()).toHaveLength(1);
  expect(request()).toMatchObject({ requestedEvents: [{ values: { expression: "16", ...typed[name] } }] });
});

test("a share button keeps the keyboard across a read, and a key pressed there never reaches the roll", async () => {
  const { user, hold, release } = await slowHit();
  await user.click(editorButton("Adjust damage by target"));
  const half = share("Seren", "Half");
  half.focus();
  hold();
  bump(1);
  await screen.findByText("Checking defenses…");
  await user.keyboard("2 ");
  expect(half).toHaveFocus();
  expect(half).toHaveAttribute("aria-pressed", "true");
  await release();
  await waitFor(() => expect(screen.queryByText("Checking defenses…")).toBeNull());
  expect(half).toHaveFocus();
  await user.click(editorButton("Done"));
  await user.click(await ready());
  expect(request()).toMatchObject({ requestedEvents: [{ values: { expression: "16", recipients: [{ share: "half" }, { share: "full" }] } }] });
});

test.each(fields)("a target who leaves during the read takes only their own row, and a %s stays under the keyboard", async name => {
  const { user, hold, release } = await slowHit();
  const field = await openField[name](user);
  hold();
  await user.keyboard("1");
  deliver(1, { type: "moveToGrave", values: { targetId: 4 } });
  expect(await screen.findByText(/No longer eligible: Lookout 4/)).toBeVisible();
  await user.keyboard("2");
  expect(field).toHaveFocus();
  expect(field).toHaveValue("12");
  await release();
  await user.click(editorButton("Remove unavailable"));
  if (name === "final amount") await user.click(editorButton("Done"));
  await user.click(await ready());
  const { recipients, ...rest } = typed[name] as { recipients: object[] };
  expect(request()).toMatchObject({ requestedEvents: [{ values: { expression: "16", ...rest, recipients: [recipients[0]] } }] });
});

test.each(fields)("a %s typed on defenses that turn out to have changed is never sent before the GM has seen it", async name => {
  const { user, hold, release, resist } = await slowHit();
  const field = await openField[name](user);
  hold();
  bump(1);
  await screen.findByText("Checking defenses…");
  await user.keyboard("12");
  expect(field).toHaveValue("12");
  resist();
  await release();
  expect(await screen.findByText(/Defenses changed · Seren/)).toBeVisible();
  expect(field).toHaveFocus();
  // An amount that skips defenses was a decision about the old ones. A portion says nothing about them.
  expect(field).toHaveValue(name === "final amount" ? "" : "12");
  if (name === "final amount") await user.click(editorButton("Done"));
  expect(button("Apply")).toBeDisabled();
  await user.keyboard("{Enter}");
  expect(requests()).toHaveLength(0);
});

test("losing access during a read closes the hit with the defenses it was shown on", async () => {
  const { user, hold, release } = await slowHit();
  await openField["final amount"](user);
  hold();
  server.use(http.get("/api/dnd5e/encounters/7/damage-preview", () => apiError(403, "Forbidden")));
  bump(1);
  await waitFor(() => expect(screen.queryByLabelText("Final damage for Seren")).toBeNull());
  expect(screen.queryByRole("form", { name: "Action targets" })).toBeNull();
  await release();
  expect(requests()).toHaveLength(0);
});

test("a skipped target who is left alone can be healed after all, with the same amount", async () => {
  const user = await board(wounded({ 4: { currentHp: 3 }, 7: { currentHp: 3 } }));
  await user.click(button("Heal Lookout 4"));
  await user.selectOptions(screen.getByLabelText("Add recipient"), "Lookout 7");
  amount().focus();
  await user.keyboard("3");
  await user.click(choice("Lookout 4", "Keep"));
  await user.click(editorButton("Remove Lookout 7 from targets"));
  expect(button("Apply")).toBeDisabled();
  await user.click(choice("Lookout 4", "Heal"));
  await user.click(button("Apply"));
  expect(sent()).toMatchObject([{ values: { targetId: 4, amount: 3 } }]);
});

test("a turn that changes within one group is no move, and only a credit from elsewhere is named on the button", async () => {
  const user = await board(wounded({ 0: { currentHp: 3 } }));
  await user.click(button("Heal Seren"));
  await user.keyboard("3");
  deliver(1, { type: "removeEntity", values: { instanceId: 7 } });
  expect(await screen.findByText(/^Turn changed\. Keeping Scouts/)).toBeVisible();
  expect(screen.queryByText(/Turn moved/)).toBeNull();
  expect(button("Apply")).toHaveTextContent(/^Heal$/);
});

test("an untouched draft closes on a switch instead of waiting", async () => {
  const user = await board();
  await user.click(button("Deal damage to Seren"));
  await user.keyboard("5");
  await user.click(editorButton("Set aside"));
  await user.click(button("Heal Lookout 4"));
  await user.click(button("Switch drafts"));
  expect(amount()).toHaveValue("5");
  expect(screen.queryByText("Set aside", { selector: "span" })).toBeNull();
});

test.each([
  ["a grant to two", async (user: ReturnType<typeof userEvent.setup>) => { await openTemp(user, ["Seren", "Lookout 4"]); await user.keyboard("5"); }],
  ["a temporary HP correction", async (user: ReturnType<typeof userEvent.setup>) => { await exact["temporary HP correction"](user); await user.keyboard("5"); }],
  ["an exact HP", async (user: ReturnType<typeof userEvent.setup>) => { await exact["HP correction"](user); await user.keyboard("5"); }],
])("the lost reply of %s is unknown, is read again and never resent, with the other draft still waiting", async (_, open) => {
  const user = await board();
  await user.click(button("Deal damage to Lookout 7"));
  await user.keyboard("16");
  await user.click(editorButton("Set aside"));
  await open(user);
  const lose = lostReply();
  await user.keyboard("{Enter}");
  expect(requests()).toHaveLength(1);
  // Neither draft can be exchanged or set aside while the answer is out.
  expect(button("Switch drafts")).toBeDisabled();
  await lose();
  await screen.findByRole("button", { name: "Review again" });
  expect(screen.getByText(/No answer. It may have applied/)).toBeVisible();
  await user.keyboard("{Enter}");
  await user.click(button("Switch drafts"));
  expect(amount()).toHaveValue("16");
  await user.click(button("Switch drafts"));
  expect(amount()).toHaveValue("5");
  expect(button("Apply")).toBeDisabled();
  expect(requests()).toHaveLength(1);
  await user.click(button("Review again"));
  expect(requests()).toHaveLength(1);
});

test("two targets with one name are chosen, skipped and found missing by who they are", async () => {
  const same = { displayName: "Guard", privateLabel: "Guard", tempHp: 6 };
  const user = await board(wounded({ 4: same, 7: same }));
  await user.click(screen.getAllByRole("button", { name: "Heal Guard" })[0]);
  await user.selectOptions(screen.getByLabelText("Add recipient"), "7");
  await user.click(within(screen.getByRole("group", { name: "Kind of HP" })).getByRole("button", { name: "Temporary HP" }));
  await user.keyboard("5");
  const [first, second] = screen.getAllByRole("group", { name: "Change for Guard" });
  await user.click(within(second).getByRole("button", { name: "Replace" }));
  expect(within(first).getByRole("button", { name: "Keep" })).toHaveAttribute("aria-pressed", "true");
  await user.click(editorButton("Set aside"));
  await user.click(button("Heal Seren"));
  await user.keyboard("1");
  await user.click(button("Switch drafts"));
  deliver(1, { type: "removeEntity", values: { instanceId: 4 } });
  expect(await screen.findByText(/No longer eligible: Guard\./)).toBeVisible();
  await user.click(editorButton("Remove unavailable"));
  await user.click(button("Apply"));
  expect(sent()).toMatchObject([{ values: { targetId: 7, tempHp: 5 } }]);
});

test("a held key or a double-click never confirms, trades back or changes a target", async () => {
  const user = await board();
  const seren = button("Seren");
  seren.focus();
  await user.keyboard("h");
  // The H that opened the editor is still down.
  expect(fireEvent.keyDown(amount(), { key: "h", repeat: true })).toBe(false);
  await user.keyboard("4");
  await user.click(editorButton("Set aside"));
  await exact["HP correction"](user);
  await user.keyboard("0{Enter>4/}");
  expect(button("Apply")).toHaveTextContent("Confirm change");
  expect(requests()).toHaveLength(0);
  await user.clear(amount());
  await user.keyboard("0");
  await user.dblClick(button("Apply"));
  expect(button("Apply")).toHaveTextContent("Confirm change");
  expect(requests()).toHaveLength(0);
  await user.dblClick(button("Switch drafts"));
  expect(amount()).toHaveValue("4");
  // The second press of the double-click that opened an editor lands on the row under it.
  fireEvent.click(document.querySelector('[data-roster-member="0"]')!, { detail: 2 });
  expect(editorButton("Remove Seren from targets")).toBeInTheDocument();
  // What was already reviewed is still reviewed after the exchange, and one press sends it.
  await user.click(button("Switch drafts"));
  expect(button("Apply")).toHaveTextContent("Confirm change");
  await user.keyboard("{Enter}");
  expect(sent()).toEqual([{ type: "setCurrentHp", values: { targetId: 0, hp: 0 } }]);
});

test("more exact HP than the maximum stops at it unless the GM raises the own maximum too", async () => {
  const user = await board();
  await exact["HP correction"](user);
  await user.keyboard("15");
  const question = within(screen.getByRole("group", { name: "Maximum for Seren" }));
  expect(question.getByText("Raise the own maximum to 15 too?")).toBeVisible();
  expect(question.getByRole("button", { name: "No, stop at 10" })).toHaveAttribute("aria-pressed", "true");
  await user.click(question.getByRole("button", { name: "Yes" }));
  await user.click(button("Apply"));
  expect(sent()).toEqual([{ type: "setMaxHp", values: { targetId: 0, hp: 15 } }, { type: "setCurrentHp", values: { targetId: 0, hp: 15 } }]);
});

test("1578 · exact HP leaves the queued source for the next ordinary action and sends no credit", async () => {
  const user = await board();
  fireEvent.click(button("Seren"), { altKey: true });
  await exact["HP correction"](user);
  await user.keyboard("0{Enter}");
  expect(screen.getByText(/Setting HP to zero may cause a down, kill or burial/)).toBeVisible();
  await user.keyboard("{Enter}");
  expect(sent()).toEqual([{ type: "setCurrentHp", values: { targetId: 0, hp: 0 } }]);
  expect(screen.getByText(/Next source · Seren/)).toBeVisible();
  await user.click(button("Heal Lookout 4"));
  expect(button("Source · Seren")).toBeVisible();
  expect(screen.queryByText(/Next source/)).toBeNull();
});

test("1615 · a burial and a return leave the pin and a group's waiting draft, and never choose the member again", async () => {
  const user = await board();
  await user.click(button(/^Copy 4|^Lookout 4/));
  await user.click(button("Pin entity: keep in sidebar across turns"));
  await user.click(button("Select group Scouts"));
  await user.click(button("Heal"));
  await user.keyboard("3");
  await user.click(editorButton("Set aside"));
  deliver(1, { type: "damage", values: { targetId: 4, amount: 99, source: { kind: "unknown" } } });
  deliver(2, { type: "moveToGrave", values: { targetId: 4, burial: { version: 2, round: 1, automatic: true } } });
  expect(button("Resume Heal · 2 targets · Review targets")).toBeVisible();
  expect(button("Unpin entity: return to following active turn")).toBeVisible();
  deliver(3, { type: "restoreFromGrave", values: { targetId: 4, hp: 1 } });
  expect(button("Unpin entity: return to following active turn")).toBeVisible();
  await user.click(button("Resume Heal · 2 targets · Review targets"));
  expect(screen.getByText(/No longer eligible: Lookout 4\./)).toBeVisible();
  expect(button("Apply")).toBeDisabled();
  await user.click(editorButton("Remove unavailable"));
  await user.click(button("Apply"));
  expect((request() as { requestedEvents: { values: unknown }[] }).requestedEvents.map(event => event.values))
    .toMatchObject([{ targetId: 7, amount: 3 }, { targetId: 8, amount: 3 }]);
});

test("healing the last skipped target after all puts the keyboard back on the amount", async () => {
  const user = await board(wounded({ 4: { currentHp: 3 }, 7: { currentHp: 3 } }));
  await user.click(button("Heal Lookout 4"));
  await user.selectOptions(screen.getByLabelText("Add recipient"), "Lookout 7");
  amount().focus();
  await user.keyboard("3");
  await user.click(choice("Lookout 4", "Keep"));
  await user.click(editorButton("Remove Lookout 7 from targets"));
  choice("Lookout 4", "Heal").focus();
  await user.keyboard("{Enter}");
  // The answer took its own buttons along, and the keyboard goes on where the amount is.
  expect(screen.queryByRole("group", { name: "Change for Lookout 4" })).toBeNull();
  expect(amount()).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(sent()).toMatchObject([{ values: { targetId: 4, amount: 3 } }]);
});

test("the open Acting as list takes the keyboard once, and a change on the board leaves it on the option it is on", async () => {
  const user = await board();
  await user.click(acting());
  const options = within(screen.getByRole("group", { name: "Action source" })).getAllByRole("button");
  const current = options.findIndex(option => option.getAttribute("aria-pressed") === "true");
  expect(options[current]).toHaveFocus();
  const other = options[current === 0 ? 1 : 0];
  other.focus();
  deliver(1, { type: "damage", values: { targetId: 8, amount: 1 } });
  expect(other).toBeInTheDocument();
  expect(other).toHaveFocus();
});

test("on the ended board a combatant without an initiative shows a dash, and a rolled 0 stays 0", async () => {
  await board(wounded({ 0: { initiative: 0, initiativeEntered: false }, 8: { initiative: 0, initiativeEntered: true } }));
  deliver(1, { type: "endCombat", values: {} });
  await screen.findByText(/Ended · Round/);
  const score = (id: number) => document.querySelector(`[data-entity-instance-id="${id}"] [class*="initiativeTabValue"]`)?.textContent;
  expect([score(0), score(8)]).toEqual(["—", "0"]);
});

const wyrm: DnD5eEntityDetails = { ...scout, actions: [
  { actionType: "action", name: "Bite", description: "Melee Attack Roll: +9, reach 10 ft. Hit: 16 (2d10 + 5) Piercing damage plus 7 (2d6) Fire damage." },
  { actionType: "action", name: "Ash Breath (Recharge 5-6)", description: "Each creature in a 30-foot cone must make a DC 17 Dexterity saving throw, taking 5 (1d8) fire damage and 9 (2d8) cold damage on a failed save, or half as much damage on a successful one." },
] };

test("a number of a read creature's action opens a hit credited to that creature, and Apply sends what the fields show", async () => {
  // Every die shows the middle face: 6 on a d10, 4 on a d6.
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  const user = await board({ ...fight(), currentTurn: 0 }, [wyrm, seren]);
  await user.keyboard("{Alt>}");
  await user.click(button("Lookout 8"));
  await user.keyboard("{/Alt}");
  await user.click(button("Lookout 4"));
  await user.keyboard("{Control>}");
  await user.click(button("Seren"));
  await user.keyboard("{/Control}");
  const bite = await inspector().findByRole("button", { name: "Roll and open Damage: Bite, 16 (2d10 + 5)" });
  await user.click(bite);
  expect(button("Source · Lookout 4")).toBeVisible();
  expect(screen.getByRole("form", { name: "Action targets" })).toHaveTextContent("Source ·Lookout 4⌄· Bite");
  expect(screen.getByLabelText("piercing damage")).toHaveValue("17");
  expect(screen.getByLabelText("piercing damage")).toHaveFocus();
  expect(screen.getByLabelText("fire damage")).toHaveValue("8");
  await user.keyboard("{Escape}");
  expect(bite).toHaveFocus();
  expect(requests()).toEqual([]);
  await user.click(button(/^Resume Damage/));
  await user.click(editorButton("Critical, double dice"));
  expect(screen.getByLabelText("piercing damage")).toHaveValue("29");
  await user.clear(screen.getByLabelText("piercing damage"));
  // Without a layout every pointer press lands on the panel resize handle, so the focus is left where clear put it.
  await user.keyboard("20");
  await user.click(await ready());
  expect(request()).toMatchObject(reviewed([0], "20+4+4+4+4", { kind: "combatant", instanceId: 4 }));
  expect(request()).toMatchObject({ requestedEvents: [{ values: {
    portions: [{ amount: 20, damageType: "piercing" }, { amount: 16, damageType: "fire" }],
  } }] });
  await waitFor(() => expect(screen.queryByRole("form", { name: "Action targets" })).toBeNull());
  // The nomination was never this hit's source and still waits.
  expect(button("Next source · Lookout 8 ×")).toBeVisible();
});

test("Fungal Body flags the protected recipient while leaving printed and typed damage in the GM's hands", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  const user = await board(fight(), [wyrm, seren]);
  server.use(previewHandler(() => 0, targetId => ({ targetId, status: "known", defenses: [], criticalProtection: "fungalBody" })));
  await user.click(button("Lookout 4"));
  await user.keyboard("{Control>}");
  await user.click(button("Seren"));
  await user.keyboard("{/Control}");
  await user.click(await inspector().findByRole("button", { name: "Roll and open Damage: Bite, 16 (2d10 + 5)" }));
  expect(await screen.findByText(/Fungal Body .*normal hits against Seren/)).toBeVisible();
  await user.click(editorButton("Critical, double dice"));
  expect(screen.getByLabelText("piercing damage")).toHaveValue("29");
  expect(await screen.findByText(/Choose Roll again for normal dice/)).toBeVisible();
  await user.click(button("Roll again"));
  expect(screen.getByLabelText("piercing damage")).toHaveValue("17");
  await user.clear(screen.getByLabelText("piercing damage"));
  await user.keyboard("19");
  await user.click(await ready());
  expect(request()).toMatchObject({ requestedEvents: [{ values: {
    portions: [{ amount: 19, damageType: "piercing" }, { amount: 8, damageType: "fire" }],
    recipients: [{ facts: { criticalProtection: "fungalBody" } }],
  } }] });
});

test("those marked as saved take half of each type, in the same shares Adjust shows", async () => {
  const user = await board(fight(), [wyrm, seren]);
  await user.click(button("Lookout 4"));
  await user.keyboard("{Control>}");
  await user.click(button("Seren"));
  await user.keyboard("{/Control}");
  await user.click(await inspector().findByRole("button", { name: "Open Damage and mark who saved: Ash Breath, DC 17" }));
  expect(screen.getByRole("form", { name: "Action targets" })).toHaveTextContent("Ash Breath · DC 17 DEX");
  expect(screen.queryByRole("button", { name: "Critical, double dice" })).toBeNull();
  await user.click(button("Printed average"));
  const saved = await screen.findByRole("button", { name: "Saved · half · Seren" });
  expect(saved).toHaveAttribute("aria-pressed", "false");
  await user.click(saved);
  expect(screen.getByRole("form", { name: "Action targets" })).toHaveTextContent(/Seren.*6 damage/);
  await user.click(button(/Adjust damage/));
  expect(share("Seren", "Half")).toHaveAttribute("aria-pressed", "true");
  await user.click(share("Seren", "Zero"));
  await user.click(editorButton("Done"));
  expect(editorButton("Saved · half · Seren")).toHaveAttribute("aria-pressed", "false");
  await user.click(editorButton("Saved · half · Seren"));
  await user.click(await ready());
  expect(request()).toMatchObject({ requestedEvents: [{ type: "reviewDamage", values: {
    expression: "5+9", portions: [{ amount: 5, damageType: "fire" }, { amount: 9, damageType: "cold" }],
    actionSource: { kind: "combatant", instanceId: 4 }, recipients: [{ recipient: { instanceId: 0 }, share: "half" }],
  } }] });
});

test("one amount typed in place of a printed hit's fields stays the amount, whatever it reads", async () => {
  const claw = { actionType: "action" as const, name: "Claw", description: "Melee Attack Roll: +5, reach 5 ft. Hit: 7 Fire damage." };
  const user = await board(fight(), [{ ...wyrm, actions: [claw] }, seren]);
  await user.click(button("Lookout 4"));
  await user.keyboard("{Control>}");
  await user.click(button("Seren"));
  await user.keyboard("{/Control}");
  await user.click(await inspector().findByRole("button", { name: "Roll and open Damage: Claw, 7" }));
  const resolve = async (choice: string) => {
    await user.click(editorButton("Damage options"));
    await user.click(button(choice));
  };
  await resolve("Use already-resolved damage");
  await resolve("Use rolled damage");
  expect(screen.getByLabelText("fire damage")).toHaveValue("7");
  await resolve("Use already-resolved damage");
  await user.clear(screen.getByLabelText("Target amount"));
  await user.keyboard("5");
  await resolve("Use rolled damage");
  await user.selectOptions(await screen.findByLabelText("Remaining type"), "slashing");
  await user.clear(screen.getByLabelText("Target amount"));
  await user.keyboard("72");
  expect(screen.queryByLabelText("fire damage")).toBeNull();
  await user.click(await ready());
  expect(request()).toMatchObject({ requestedEvents: [{ values: { portions: [{ amount: 72, damageType: "slashing" }] } }] });
});
