import { act, screen, waitFor, within } from "@testing-library/react";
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
function deliver(version: number, event: DnD5eEncounterEvent) {
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: 7, operationId: `op-${version}`, version, createdAt: encounter.createdAt, appliedEvents: [event],
  }));
}
afterEach(() => resetFakeSockets());

async function board(snapshot = fight()) {
  installLayoutApis();
  installMatchMedia(1440);
  server.use(
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [scout, seren] })),
    http.get("/api/dnd5e/encounters/7/history", () => json({
      encounterId: 7, version: snapshot.version, phase: "running", runId: "fight", entries: [], nextCursor: null,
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

const button = (name: string) => screen.getByRole("button", { name });
const amount = () => screen.getByLabelText("Target amount");
const requests = () => socket().emitsOf("encounter:request");

test("cancel and apply restore the original three picks and focus, guarding only automatic self-damage", async () => {
  const snapshot = fight();
  snapshot.currentTurn = 0;
  const user = await board(snapshot);
  await user.click(button("Select group Scouts"));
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
  expect(request()).toMatchObject({ requestedEvents: [
    { type: "damage", values: { targetId: 4, amount: 3, source } },
    { type: "damage", values: { targetId: 7, amount: 3, source } },
    { type: "damage", values: { targetId: 0, amount: 3, source: { kind: "unknown" } } },
  ] });
  expect(open).toHaveFocus();
  expect(button("Select group Scouts")).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("checkbox", { name: "Select Seren" })).toHaveAttribute("aria-checked", "false");
  await user.click(open);
  expect(amount()).toHaveValue("");
  expect(screen.getByRole("checkbox", { name: "Target tile Lookout 8" })).toHaveAttribute("aria-checked", "true");
  await user.click(button("Cancel"));
  await user.keyboard("{Escape}");
  expect(screen.queryByLabelText("Board selection")).toBeNull();
});

test("an outside row starts alone, and selecting recipients never changes the pin or acting member", async () => {
  const user = await board();
  await user.keyboard("p");
  await user.click(acting());
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Lookout 8" }));
  await user.click(screen.getByRole("checkbox", { name: "Select Seren" }));
  await user.click(screen.getByRole("button", { name: /^Lookout 7 ·/ }));
  button("Heal Lookout 7").focus();
  await user.keyboard("{Enter}");
  expect(screen.queryByLabelText("Remove Seren from targets")).toBeNull();
  await user.click(screen.getByRole("button", { name: /^Lookout 8 ·/ }));
  expect(inspector().getByText("Lookout 4")).toBeVisible();
  await user.click(button("Apply"));
  const source = { kind: "combatant", instanceId: 8 };
  expect(request()).toMatchObject({ requestedEvents: [7, 8].map(targetId =>
    ({ type: "heal", values: { targetId, amount: 5, source } })) });
  expect(button("Heal Lookout 7")).toHaveFocus();
});

test.each(["park", "remove"])("a live %s of the last recipient blocks the whole gesture", async change => {
  const user = await board();
  await user.click(button("Individuals"));
  await user.click(screen.getByRole("checkbox", { name: "Select Lookout 4" }));
  await user.keyboard("{Shift>}");
  await user.click(screen.getByRole("heading", { name: "Lookout 8" }));
  await user.keyboard("{/Shift}");
  await user.click(button("Deal damage to Lookout 7"));
  expect(screen.getByText(/3 targets/)).toBeVisible();
  deliver(1, change === "park" ? { type: "rosterChange", values: { type: "park", memberIds: [8] } }
    : { type: "removeEntity", values: { instanceId: 8 } });
  await screen.findByText(/No longer eligible/);
  expect(button("Apply")).toBeDisabled();
  await user.click(button("Apply"));
  expect(requests()).toHaveLength(0);
  await user.click(button("Remove unavailable"));
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ requestedEvents: [4, 7].map(targetId =>
    ({ type: "damage", values: { targetId, source: { kind: "unknown" } } })) });
});

test("a zero temp edit requires review after a live change and preserves the amount on rejection", async () => {
  const user = await board();
  await user.click(screen.getByRole("checkbox", { name: "Select Seren" }));
  await user.click(button("Temp HP"));
  await user.keyboard("0");
  deliver(1, { type: "setTempHp", values: { targetId: 0, tempHp: 8 } });
  await screen.findByText(/Board changed/);
  expect(button("Apply")).toBeDisabled();
  expect(requests()).toHaveLength(0);
  socket().autoAck("encounter:request", () => ({ success: false, error: "Refused" }));
  await user.click(button("Use current board"));
  await user.click(button("Apply"));
  await screen.findByText(/Review before retrying/);
  expect(amount()).toHaveValue("0");
  expect(request()).toMatchObject({ baseVersion: 1, requestedEvents: [
    { type: "setTempHp", values: { targetId: 0, tempHp: 0, source: { kind: "unknown" } } },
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
  await user.click(button("Summary"));
  expect(screen.queryByLabelText("Heal Lookout 4")).toBeNull();
  await user.click(button("Select group Scouts"));
  await user.keyboard("{Control>}");
  await user.click(screen.getByRole("heading", { name: "Seren" }));
  await user.keyboard("{/Control}");
  await user.selectOptions(screen.getByLabelText("Member actions"), "Hide");
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ requestedEvents: [4, 7, 8, 0].map(instanceId =>
    ({ type: "roster", values: { expectedVersion: 0, command: { type: "edit", hidden: true, instanceId } } })) });
  await user.selectOptions(screen.getByLabelText("Member actions"), "Create group");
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
  await user.keyboard("{Enter>3/}");
  expect(requests()).toHaveLength(1);
  expect(request()).toMatchObject({ requestedEvents: [4, 7, 8].map(targetId =>
    ({ type: "damage", values: { targetId, amount: 5 } })) });
  expect(launch).toHaveFocus();
  const field = within(screen.getByRole("group", { name: "Quick HP actions for Lookout 4" })).getByLabelText("HP amount");
  expect(field).toHaveValue("");
  field.focus();
  await user.keyboard("3");
  await user.keyboard("{Enter>2/}");
  expect(amount()).toHaveFocus();
  expect(amount()).toHaveValue("3");
  expect(requests()).toHaveLength(1);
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
  expect(button("Temporary HP: 9")).toBeVisible();
  expect(screen.queryByLabelText("Target amount")).toBeNull();
});

test("a GM editing temp HP after combat keeps the opening version through blur and review", async () => {
  const user = await board();
  deliver(1, { type: "endCombat", values: {} });
  await screen.findByText(/Combat has ended/);
  await user.click(screen.getAllByRole("button", { name: "Temporary HP: 0" })[0]);
  await user.keyboard("0");
  deliver(2, { type: "setTempHp", values: { targetId: 0, tempHp: 9 } });
  await user.tab();
  expect(requests()).toHaveLength(0);
  await screen.findByText(/Board changed/);
  expect(amount()).toHaveValue("0");
  await user.click(button("Use current board"));
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ baseVersion: 2, requestedEvents: [
    { type: "setTempHp", values: { targetId: 0, tempHp: 0 } },
  ] });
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
  expect(screen.getByRole("button", { name: "Apply" })).toHaveProperty("disabled", targeted);
  if (targeted) {
    await user.click(button("Remove unavailable"));
  }
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ requestedEvents: [4, 7, 8].map(targetId =>
    ({ type: "damage", values: { targetId, amount: 3 } })) });
  expect(button("Select group Scouts")).toHaveAttribute("aria-pressed", "true");
});

test.each([
  { label: "Environment / Hazard", change: "none", source: { kind: "environment" } },
  { label: "Unattributed", change: "none", source: { kind: "unknown" } },
  { label: "Environment / Hazard", change: "turn", source: { kind: "combatant", instanceId: 0 } },
  { label: "Unattributed", change: "manual", source: { kind: "combatant", instanceId: 7 } },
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
    await user.click(acting());
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Lookout 7" }));
  }
  socket().autoAck("encounter:request", () => ({ success: true }));
  await user.click(button("Use current board"));
  await user.click(button("Apply"));
  expect(requests()).toHaveLength(2);
  expect(request()).toMatchObject({ requestedEvents: [4, 7, 8].map(targetId =>
    ({ type: "damage", values: { targetId, amount: 3, source } })) });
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

test("typing over the first five sends three once, then a refused heal retains the expression", async () => {
  const user = await board();
  const field = screen.getAllByLabelText("HP amount")[0];
  field.focus();
  await user.keyboard("3");
  expect(field).toHaveValue("3");
  expect(screen.getByText("= 3")).toBeVisible();
  await user.keyboard("{Enter>3/}");
  expect(requests()).toHaveLength(1);
  expect(request()).toMatchObject({ requestedEvents: [{ type: "damage", values: { amount: 3 } }] });
  expect(field).toHaveValue("");
  await user.click(button("Select group Scouts"));
  await user.click(button("Clear"));
  expect(field).toBeInTheDocument();
  expect(field).toHaveValue("");
  field.focus();
  await user.keyboard("1/2{Shift>}{Enter}{/Shift}");
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(requests()).toHaveLength(1);
  await user.clear(field);
  socket().autoAck("encounter:request", () => ({ success: false, error: "Refused" }));
  await user.keyboard("8/2{Shift>}{Enter}{/Shift}");
  expect(request()).toMatchObject({ requestedEvents: [{ type: "heal", values: { amount: 4 } }] });
  expect(field).toHaveValue("8/2");
});

test("a row expression reaches two targets once and invalid edits cannot send", async () => {
  const user = await board();
  await user.click(button("Select group Scouts"));
  const field = within(screen.getByRole("group", { name: "Quick HP actions for Lookout 4" })).getByLabelText("HP amount");
  field.focus();
  await user.keyboard("(14+9)/2{Enter}");
  expect(amount()).toHaveValue("(14+9)/2");
  await user.click(button("Remove Lookout 8 from targets"));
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
  expect(request()).toMatchObject({ requestedEvents: [4, 7].map(targetId =>
    ({ type: "damage", values: { targetId, amount: 11 } })) });
  expect(field).toHaveValue("");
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

test("ending combat closes Add Entity and disarms its shortcut until reset", async () => {
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({ templates: [scout, seren] })));
  const user = await board();
  const picker = () => screen.queryByRole("dialog", { name: "Add Entity to Encounter" });
  await user.keyboard("a");
  expect(picker()).toBeVisible();
  deliver(1, { type: "endCombat", values: {} });
  await screen.findByText(/Combat has ended/);
  expect(picker()).toBeNull();
  await user.keyboard("a");
  expect(picker()).toBeNull();
  deliver(2, { type: "resetEncounter", values: {} });
  await screen.findByRole("button", { name: /Start Combat/i });
  expect(picker()).toBeNull();
  await user.keyboard("a");
  expect(picker()).toBeVisible();
});

async function stageScout() {
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({ templates: [scout, seren] })));
  const snapshot = fight();
  const user = await board(snapshot);
  await user.keyboard("a");
  const picker = screen.getByRole("dialog", { name: "Add Entity to Encounter" });
  await user.click(await within(picker).findByRole("button", { name: /Scout/ }));
  return { user, picker, snapshot };
}

test("a running reconnect keeps the staged copy ready for editing", async () => {
  const { picker } = await stageScout();
  const quantity = within(picker).getByLabelText("Quantity");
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
  await screen.findByRole("button", { name: /Start Combat/i });
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.keyboard("a");
  expect(screen.getByRole("dialog", { name: "Add Entity to Encounter" })).toBeVisible();
  expect(screen.queryByLabelText("Quantity")).toBeNull();
  expect(requests()).toHaveLength(0);
});

test.each(["timeout", "disconnect", "refusal"])("a hit that ends in a %s keeps its draft for review and says what is known", async kind => {
  const user = await board();
  await user.click(screen.getByRole("checkbox", { name: "Select Seren" }));
  await user.click(button("Damage"));
  let answer!: (error: Error | null, response?: unknown) => void;
  vi.spyOn(socket(), "timeout").mockReturnValueOnce({
    emit: (event, ...args) => {
      answer = args.pop() as typeof answer;
      return socket().emit(event, ...args);
    },
  });
  await user.keyboard("5{Enter}");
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
  await user.click(button("Use current board"));
  expect(amount()).toHaveValue("5");
  expect(button("Apply")).toBeEnabled();
  await user.click(button("Apply"));
  expect(requests()).toHaveLength(2);
  expect(screen.queryByLabelText("Target amount")).toBeNull();
});
