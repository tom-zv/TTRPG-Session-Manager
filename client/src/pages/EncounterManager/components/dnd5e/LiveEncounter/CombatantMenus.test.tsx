import { fightId, previewHandler } from "../Shared/damagePreviewFixture.js";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import type { ReactNode } from "react";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { GmLiveEncounter } from "./GmLiveEncounter.js";
import { LiveEncounter } from "./LiveEncounterView.js";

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
  instanceId: id, initiativeEntered: true, copyNumber: id, displayName: `Scout ${id}`, displayNameSource: "automatic",
  privateLabel: `Lookout ${id}`, inReserve: id === 5,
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
afterEach(() => resetFakeSockets());

/** The board opens once the user is known, as behind `ProtectedRoute`. Earlier it would join, show the fight and join again. */
const SignedIn = ({ children }: { children: ReactNode }) => useAuth().currentUser ? children : null;

function board(snapshot = fight(), isGm = true, width = 1440, userId = isGm ? 1 : 2) {
  installLayoutApis();
  installMatchMedia(width);
  server.use(
    previewHandler(() => snapshot.version),
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/effects", () => json([])),
    http.get("/api/dnd5e/effects/suggestions/:id", () => json([])),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [{ ...encounter, id: snapshot.id }] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [scout, seren] })),
    http.get(`/api/dnd5e/encounters/${snapshot.id}/history`, () => json({
      encounterId: snapshot.id, version: snapshot.version, phase: "running", runId: fightId, entries: [], nextCursor: null,
    })),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  const Board = isGm ? GmLiveEncounter : LiveEncounter;
  const { queryClient, unmount } = renderWithProviders(
    <SignedIn><KeyboardShortcutsProvider>
      <Board system="dnd5e" campaignId={1} encounterId={snapshot.id} isGm={isGm}
        playerBoard={isGm ? undefined : { details: encounter }} />
    </KeyboardShortcutsProvider></SignedIn>,
    { route: isGm ? `/encounter-manager/1/${snapshot.id}` : "/encounter-manager/1", campaigns: [campaign],
      user: testUser({ id: userId, isGm }) },
  );
  return { user: userEvent.setup(), queryClient, unmount };
}


type Sent = { requestedEvents: { values: { command: unknown } }[] };
const requests = () => socket().emitsOf("encounter:request").map(([call]) => call as Sent);
const commands = () => requests().flatMap(call => call.requestedEvents);
function deliver(version: number, event: DnD5eEncounterEvent) {
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: 7, operationId: `op-${version}`, version, createdAt: encounter.createdAt, appliedEvents: [event],
  }));
}
const sent = () => commands().map(event => event.values.command);
const menu = (name: string | RegExp) => screen.getByRole("dialog", { name });
const tiles = async (user: ReturnType<typeof userEvent.setup>) => {
  await screen.findByText("Next: Seren");
  await user.click(screen.getByRole("button", { name: "Tiles" }));
};
const dressed = (patch: Record<number, object>) => {
  const snapshot = fight();
  snapshot.entityStates = snapshot.entityStates.map(member => ({ ...member, ...patch[member.instanceId] }));
  return snapshot;
};

test("a tile's ⋯ and a right-click open the same short menu about that one copy, whatever is selected", async () => {
  const { user } = board();
  await tiles(user);
  await user.keyboard("{Control>}");
  await user.click(screen.getByRole("button", { name: /^Copy 8 · Lookout 8/ }));
  await user.keyboard("{/Control}");
  const entries = (name: string) => within(menu(name)).getAllByRole("button").map(button => button.textContent);
  await user.click(screen.getByRole("button", { name: "More actions for copy 4 · Lookout 4" }));
  const first = entries("Actions for Lookout 4");
  expect(first.length).toBeLessThanOrEqual(6);
  expect(first).toEqual(expect.arrayContaining([
    expect.stringMatching(/^Add effect/), expect.stringMatching(/^Pin in inspector/), expect.stringMatching(/^Select/),
    expect.stringMatching(/^Hide from players/), expect.stringMatching(/^Edit combatant/), expect.stringMatching(/^Move to Grave/),
  ]));
  expect(within(menu("Actions for Lookout 4")).queryByText(/source/i)).toBeNull();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Actions for Lookout 4" })).toBeNull();
  expect(screen.getByRole("button", { name: "More actions for copy 4 · Lookout 4" })).toHaveFocus();

  fireEvent.contextMenu(document.querySelector('[data-tile="4"]')!);
  expect(entries("Actions for Lookout 4")).toEqual(first);
  await user.click(within(menu("Actions for Lookout 4")).getByRole("button", { name: /^Hide from players/ }));
  expect(commands()).toMatchObject([{ type: "roster", values: { command: { type: "edit", instanceId: 4, hidden: true } } }]);
  expect(commands()).toHaveLength(1);
});

test("Select, Pin and Add effect act on the copy whose menu was opened", async () => {
  const { user } = board();
  await tiles(user);
  await user.click(screen.getByRole("button", { name: "More actions for copy 7 · Lookout 7" }));
  await user.click(within(menu("Actions for Lookout 7")).getByRole("button", { name: /^Add effect/ }));
  expect(within(screen.getByRole("group", { name: "Effect targets" })).getByRole("button", { name: /^Lookout 7/, expanded: false })).toBeVisible();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "More actions for copy 7 · Lookout 7" }));
  await user.click(within(menu("Actions for Lookout 7")).getByRole("button", { name: /^Pin in inspector/ }));
  expect(await screen.findByRole("button", { name: "Pinned · Lookout 7" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "More actions for copy 7 · Lookout 7" }));
  expect(within(menu("Actions for Lookout 7")).getByRole("button", { name: /^Unpin from inspector/ })).toBeVisible();
  await user.click(within(menu("Actions for Lookout 7")).getByRole("button", { name: /^Select/ }));
  expect(screen.getAllByText("1 selected")[0]).toBeVisible();
  await user.click(screen.getByRole("button", { name: "More actions for copy 7 · Lookout 7" }));
  expect(within(menu("Actions for Lookout 7")).getByRole("button", { name: /^Deselect/ })).toBeVisible();
});

test("the group menu opens from a collapsed group and saves its settings", async () => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  await user.click(screen.getByRole("button", { name: /Collapse/ }));
  await user.click(screen.getByRole("button", { name: "Group settings for Scouts" }));
  const dialog = menu("Group settings for Scouts");
  expect(within(dialog).getByText("Manage members")).toBeVisible();
  await user.clear(within(dialog).getByLabelText("Name"));
  await user.type(within(dialog).getByLabelText("Name"), "Watch");
  await user.click(within(dialog).getByRole("button", { name: "Save group" }));
  expect(commands()).toMatchObject([{ type: "roster", values: { command: { type: "editGroup", groupId: 1, name: "Watch" } } }]);
  expect(commands()).toHaveLength(1);
});

test("manage members in play waits for the group's turn to end, asks for another look and sends the reviewed members once", async () => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  await user.click(screen.getByRole("button", { name: "Group settings for Scouts" }));
  await user.click(within(menu("Group settings for Scouts")).getByRole("button", { name: "Manage members" }));
  const review = within(menu("Manage members"));
  await user.click(review.getByRole("button", { name: /^Scout #8/ }));
  expect(review.getByRole("status")).toHaveTextContent("Scouts is acting nowFinish Scouts’ turn before changing who shares it.");
  expect(review.queryByRole("table")).toBeNull();
  expect(review.getByRole("button", { name: "Move 1 member" })).toBeDisabled();

  deliver(1, { type: "nextTurn", values: {} });
  expect(review.getByRole("button", { name: /^Scout #8/ })).toHaveAttribute("aria-pressed", "true");
  expect(review.getByRole("status")).toHaveTextContent("Lookout 8 · Round 2 at initiative 20Scouts is waiting. The new turn keeps 20, right after Scouts.");
  expect(review.getByRole("button", { name: "Move 1 member" })).toBeDisabled();
  await user.click(review.getByRole("button", { name: "Use this timing" }));
  // The same outcome on a newer board needs no second look.
  deliver(2, { type: "setSpend", values: { targetId: 4, kind: "reaction", used: true } });
  await user.click(review.getByRole("button", { name: "Move 1 member" }));
  expect(requests()).toMatchObject([{ baseVersion: 2, requestedEvents: [{ values: { expectedVersion: 2, command: { type: "split", memberIds: [8] } } }] }]);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Manage members" })).toBeNull());
});

test("a review starts over when someone else moved the chosen member, and Escape returns to the group's settings button", async () => {
  const snapshot = fight();
  snapshot.currentTurn = 0;
  snapshot.roster!.schedule.remaining = ["group:1"];
  const { user } = board(snapshot);
  const settings = await screen.findByRole("button", { name: "Group settings for Scouts" });
  await user.click(settings);
  await user.click(within(menu("Group settings for Scouts")).getByRole("button", { name: "Manage members" }));
  const review = within(menu("Manage members"));
  await user.click(review.getByRole("button", { name: /^Scout #8/ }));
  deliver(1, { type: "rosterChange", values: { type: "split", memberIds: [8] } });
  expect(review.getByRole("alert")).toHaveTextContent("These turns changed on the board. Choose the members again.");
  expect(review.getByText("0 selected")).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("button", { name: "Group settings for Scouts" })).toHaveFocus();
  expect(requests()).toHaveLength(0);
});

/** The Scouts with only #4 left alive. The others are dead, or gone for good. */
function lastScout(dead: boolean) {
  const snapshot = fight();
  snapshot.initiativeOrder = [0, 4];
  snapshot.entityStates = snapshot.entityStates.filter(member => dead || member.instanceId < 7)
    .map(member => member.instanceId >= 7 ? { ...member, inGrave: true } : member);
  if (!dead) snapshot.roster!.groups[0].memberIds = [4];
  if (!dead) snapshot.roster!.groups[0].rollerId = 4;
  return snapshot;
}

test("the last member of a shared turn is an ordinary row under its own name, and its score still goes to the stored turn", async () => {
  const { user } = board(lastScout(false));
  expect(await screen.findByText("Current turn: Lookout 4")).toBeVisible();
  expect(screen.getByRole("button", { name: /Acting as:/ })).toHaveTextContent("Lookout 4 (Turn)");
  expect(screen.queryByRole("region", { name: "Scouts" })).toBeNull();
  expect(document.body).not.toHaveTextContent(/Scouts/);
  await user.click(screen.getByRole("button", { name: /^Edit initiative for Lookout 4/ }));
  const popover = screen.getByRole("dialog", { name: /^Initiative for/ });
  expect(popover).toHaveTextContent(/^Lookout 4Initiative/);
  const total = within(popover).getByRole("textbox");
  await user.clear(total);
  await user.type(total, "12{Enter}");
  expect(requests()).toMatchObject([{ requestedEvents: [{ values: { command: { type: "initiative", instanceId: 4, initiative: 12 } } }] }]);
});

test("a shared turn whose other members are in the grave stays a shared turn", async () => {
  board(lastScout(true));
  expect(await screen.findByText("Current turn: Scouts")).toBeVisible();
  expect(screen.getByRole("region", { name: "Scouts" })).toHaveTextContent("Scouts ×1");
});

test("in play a shared turn merges through Manage members alone", async () => {
  const { user } = board();
  await user.click(await screen.findByRole("button", { name: "Group settings for Scouts" }));
  expect(within(menu("Group settings for Scouts")).queryByRole("button", { name: "Merge group" })).toBeNull();
  expect(within(menu("Group settings for Scouts")).getByRole("button", { name: "Manage members" })).toBeVisible();
});

/** The review for moving Lookout 8 out of the scouts, whose turn waits. */
async function moveLookout() {
  const snapshot = fight();
  snapshot.currentTurn = 0;
  snapshot.roster!.schedule.remaining = ["group:1"];
  const { user } = board(snapshot);
  await user.click((await screen.findAllByLabelText(/^More actions for Lookout 8/))[0]);
  await user.click(screen.getByRole("button", { name: "Edit combatant" }));
  await user.click(screen.getByRole("button", { name: "Group membership" }));
  await user.click(screen.getByRole("button", { name: "Move to another turn" }));
  const review = within(menu("Manage members"));
  expect(review.getByText(/^1 selected/)).toBeVisible();
  return { user, review };
}

test("a preview names a shared turn by its group while a dead mate still belongs to it", async () => {
  const { user, review } = await moveLookout();
  deliver(1, grave(4));
  await user.click(review.getByRole("button", { name: "Move 1 member" }));
  expect(sent()).toEqual([{ type: "split", memberIds: [8] }]);
  expect(review.getByRole("status")).toHaveTextContent("Scouts is waiting. The new turn keeps 20, right after Scouts.");
  expect(within(review.getByRole("table")).getAllByRole("row").map(row => row.textContent)).toEqual([
    "Resulting turnsMembersInitiative", "Scouts#720", "Scout #8#820"]);
});

const grave = (targetId: number): DnD5eEncounterEvent => ({ type: "moveToGrave", values: { targetId } });

test.each<[string, DnD5eEncounterEvent]>([
  ["split off", { type: "rosterChange", values: { type: "split", memberIds: [8] } }], ["buried", grave(8)],
])("a review opened from one combatant survives that combatant being %s by someone else", async (_, event) => {
  const { user, review } = await moveLookout();
  deliver(1, event);
  expect(review.getByRole("alert")).toHaveTextContent("These turns changed on the board. Choose the members again.");
  expect(review.getByText("0 selected")).toBeVisible();
  await user.click(review.getByRole("button", { name: /^Scout #7/ }));
  expect(review.getByText(/^1 selected/)).toBeVisible();
});

test("a review says that nobody is left once someone else has buried the whole shared turn", async () => {
  const { user, review } = await moveLookout();
  [4, 7, 8].forEach((instanceId, index) => deliver(index + 1, grave(instanceId)));
  expect(review.getByRole("alert")).toHaveTextContent("This shared turn is no longer on the board.");
  await user.click(review.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog", { name: "Manage members" })).toBeNull();
});

test("a combatant shares another's waiting turn at that turn's place and total", async () => {
  const snapshot = fight();
  snapshot.initiativeOrder = [0, 5, 4, 7, 8];
  snapshot.entityStates = snapshot.entityStates.map(member => ({ ...member, inReserve: false, ...(member.instanceId === 5 && { initiative: 24 }) }));
  snapshot.entityStates[0].initiative = 25;
  snapshot.currentTurn = 0;
  snapshot.roster!.schedule.remaining = ["actor:5", "group:1"];
  const { user } = board(snapshot);
  await user.click(await screen.findByRole("button", { name: "More actions for Lookout 5" }));
  await user.click(within(menu("Actions for Lookout 5")).getByRole("button", { name: "Edit combatant" }));
  await user.click(screen.getByRole("button", { name: "Group membership" }));
  await user.click(screen.getByRole("button", { name: "Share a turn" }));
  const review = within(menu("Share a turn"));
  await user.selectOptions(review.getByLabelText("Share with"), "group:1");
  expect(review.getByText(/^Scouts · Round 1 at initiative 20$/)).toBeVisible();
  expect(review.getByText(/24 is replaced/)).toBeVisible();
  await user.click(review.getByRole("button", { name: "Join group" }));
  expect(sent()).toEqual([{ type: "join", groupId: 1, memberIds: [5] }]);
});

test("a custom public name says it starts the copy disguised and saves it as one identity command", async () => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  await user.click(screen.getByRole("button", { name: "More actions for Lookout 4" }));
  await user.click(within(menu("Actions for Lookout 4")).getByRole("button", { name: "Edit combatant" }));
  const name = screen.getByLabelText("Public name");
  await user.clear(name);
  await user.type(name, "Chest");
  expect(within(menu("Actions for Lookout 4")).getByRole("status")).toHaveTextContent(/starts this copy disguised.*“Chest”/);
  expect(screen.getByRole("checkbox", { name: /Disguise creature/ })).toBeChecked();
  expect(requests()).toHaveLength(0);
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(sent()).toEqual([{ type: "identity", instanceId: 4, name: "Chest" }]);
});

test("the GM label and the automatic name never start a disguise", async () => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  await user.click(screen.getByRole("button", { name: "More actions for Lookout 4" }));
  await user.click(within(menu("Actions for Lookout 4")).getByRole("button", { name: "Edit combatant" }));
  expect(screen.queryByRole("checkbox", { name: /Disguise creature/ })).toBeNull();
  const label = screen.getByLabelText("GM label");
  await user.clear(label);
  await user.type(label, "Tower guard");
  expect(within(menu("Actions for Lookout 4")).queryByRole("status")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(sent()).toEqual([{ type: "edit", instanceId: 4, privateLabel: "Tower guard" }]);
});

test("a name and an affiliation change go in one batch beside each other", async () => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  await user.click(screen.getByRole("button", { name: "More actions for Lookout 4" }));
  await user.click(within(menu("Actions for Lookout 4")).getByRole("button", { name: "Edit combatant" }));
  await user.type(screen.getByLabelText("Public name"), "!");
  await user.selectOptions(screen.getByLabelText("Affiliation"), "ally");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(requests()).toHaveLength(1);
  expect(commands()).toMatchObject([
    { type: "roster", values: { command: { type: "edit", instanceId: 4, affiliation: "ally" } } },
    { type: "roster", values: { command: { type: "identity", instanceId: 4, name: "Scout 4!" } } },
  ]);
});

test("revealing shows what players will see, Cancel sends nothing and Save sends the exact request once", async () => {
  const { user } = board(dressed({ 4: { displayName: "Chest", displayNameSource: "explicit" } }));
  await screen.findByText("Next: Seren");
  const open = async () => {
    await user.click(screen.getByRole("button", { name: "More actions for Lookout 4" }));
    await user.click(within(menu("Actions for Lookout 4")).getByRole("button", { name: "Edit combatant" }));
  };
  await open();
  expect(screen.getByRole("checkbox", { name: /Disguise creature/ })).toBeChecked();
  expect(screen.queryByRole("region", { name: "Player preview" })).toBeNull();
  await user.click(screen.getByRole("checkbox", { name: /Disguise creature/ }));
  const preview = within(screen.getByRole("region", { name: "Player preview" }));
  expect(preview.getByText("Chest")).toBeVisible();
  expect(preview.getByText(/Saving reveals/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(requests()).toHaveLength(0);
  expect(screen.queryByRole("dialog", { name: "Actions for Lookout 4" })).toBeNull();
  await open();
  expect(screen.getByRole("checkbox", { name: /Disguise creature/ })).toBeChecked();
  await user.click(screen.getByRole("checkbox", { name: /Disguise creature/ }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(sent()).toEqual([{ type: "identity", instanceId: 4, disguised: false }]);
});

test("using the creature name reveals it and sends a null name", async () => {
  const { user } = board(dressed({ 4: { displayName: "Chest", displayNameSource: "explicit" } }));
  await screen.findByText("Next: Seren");
  await user.click(screen.getByRole("button", { name: "More actions for Lookout 4" }));
  await user.click(within(menu("Actions for Lookout 4")).getByRole("button", { name: "Edit combatant" }));
  await user.click(screen.getByRole("button", { name: "Use creature name" }));
  // Players see the visible copies of the template numbered together: Scout 4, 7 and 8 read 1, 2 and 3.
  const preview = within(screen.getByRole("region", { name: "Player preview" }));
  expect(preview.getByText("Scout 1")).toBeVisible();
  expect(preview.queryByText("Scout 4")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(sent()).toEqual([{ type: "identity", instanceId: 4, name: null }]);
});

test("keeping a legacy numbered name previews the number players really get", async () => {
  const { user } = board(dressed({ 4: { displayName: "Scout 4", displayNameSource: undefined } }));
  await screen.findByText("Next: Seren");
  await user.click(screen.getByRole("button", { name: "More actions for Lookout 4" }));
  await user.click(within(menu("Actions for Lookout 4")).getByRole("button", { name: "Edit combatant" }));
  await user.click(screen.getByRole("checkbox", { name: /Disguise creature/ }));
  const preview = within(screen.getByRole("region", { name: "Player preview" }));
  expect(preview.getByText("Scout 1")).toBeVisible();
  expect(preview.queryByText("Scout 4")).toBeNull();
});

test("a hidden copy's preview says players still see nothing of it", async () => {
  const { user } = board(dressed({ 4: { displayName: "Chest", displayNameSource: "explicit", hidden: true } }));
  await screen.findByText("Next: Seren");
  await user.click(screen.getByRole("button", { name: "More actions for Lookout 4" }));
  await user.click(within(menu("Actions for Lookout 4")).getByRole("button", { name: "Edit combatant" }));
  await user.click(screen.getByRole("checkbox", { name: /Disguise creature/ }));
  const preview = within(screen.getByRole("region", { name: "Player preview" }));
  expect(preview.getByText(/Players see nothing of this copy while it is hidden/)).toBeVisible();
  expect(preview.queryByText("Name")).toBeNull();
  expect(preview.queryByText(/Saving reveals/)).toBeNull();
});

test("going to Group membership and back keeps what was typed in Edit combatant", async () => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  await user.click(screen.getByRole("button", { name: "More actions for Lookout 4" }));
  await user.click(within(menu("Actions for Lookout 4")).getByRole("button", { name: "Edit combatant" }));
  await user.clear(screen.getByLabelText("Public name"));
  await user.type(screen.getByLabelText("Public name"), "Chest");
  await user.selectOptions(screen.getByLabelText("Affiliation"), "ally");
  await user.click(screen.getByRole("checkbox", { name: /Disguise creature/ }));
  await user.click(screen.getByRole("button", { name: "Group membership" }));
  await user.click(screen.getByRole("button", { name: /Back/ }));
  expect(screen.getByLabelText("Public name")).toHaveValue("Chest");
  expect(screen.getByLabelText("Affiliation")).toHaveValue("ally");
  expect(screen.getByRole("checkbox", { name: /Disguise creature/ })).not.toBeChecked();
});

test("after a refusal, Use the latest board keeps the typed name, shows another session's edit and does not undo it", async () => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  socket().autoAck("encounter:request", () => ({ success: false, error: "The board changed" }));
  await user.click(screen.getByRole("button", { name: "More actions for Lookout 4" }));
  await user.click(within(menu("Actions for Lookout 4")).getByRole("button", { name: "Edit combatant" }));
  await user.clear(screen.getByLabelText("Public name"));
  await user.type(screen.getByLabelText("Public name"), "Chest");
  deliver(1, { type: "rosterChange", values: { type: "edit", instanceId: 4, affiliation: "ally" } });
  await user.click(screen.getByRole("button", { name: "Save" }));
  const dialog = menu("Actions for Lookout 4");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(/board changed/);
  expect(requests()).toHaveLength(1);
  // The refusal is part of the foot that stays in view, with its way out beside Save.
  const foot = within(dialog).getByRole("alert").parentElement!;
  expect(foot).toContainElement(within(dialog).getByRole("button", { name: "Save" }));
  expect(foot.parentElement?.tagName).toBe("FORM");
  socket().autoAck("encounter:request", () => ({ success: true }));
  await user.click(within(dialog).getByRole("button", { name: "Use the latest board" }));
  expect(screen.getByLabelText("Affiliation")).toHaveValue("ally");
  expect(screen.getByLabelText("Public name")).toHaveValue("Chest");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(requests()).toHaveLength(2);
  expect(requests()[1].requestedEvents).toMatchObject([{ values: { expectedVersion: 1, command: { type: "identity", instanceId: 4, name: "Chest" } } }]);
  expect(requests()[1].requestedEvents).toHaveLength(1);
});

test("Group settings keeps the same rule: a refused rename retries alone on the latest board", async () => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  socket().autoAck("encounter:request", () => ({ success: false, error: "The board changed" }));
  await user.click(screen.getByRole("button", { name: "Group settings for Scouts" }));
  const dialog = menu("Group settings for Scouts");
  await user.clear(within(dialog).getByLabelText("Name"));
  await user.type(within(dialog).getByLabelText("Name"), "Watch");
  deliver(1, { type: "rosterChange", values: { type: "editGroup", groupId: 1, rollerId: 4 } });
  await user.click(within(dialog).getByRole("button", { name: "Save group" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(/board changed/);
  socket().autoAck("encounter:request", () => ({ success: true }));
  await user.click(within(dialog).getByRole("button", { name: "Use the latest board" }));
  expect(within(dialog).getByLabelText("Roller")).toHaveValue("4");
  await user.click(within(dialog).getByRole("button", { name: "Save group" }));
  expect(requests()[1].requestedEvents).toMatchObject([{ values: { expectedVersion: 1, command: { type: "editGroup", groupId: 1, name: "Watch" } } }]);
  expect(sent().at(-1)).not.toHaveProperty("rollerId");
});

/** Opens Edit combatant on Lookout 4, publicly "Chest", and has its next save refused. */
async function editChest() {
  const { user } = board(dressed({ 4: { displayName: "Chest", displayNameSource: "explicit" } }));
  await screen.findByText("Next: Seren");
  await user.click(screen.getByRole("button", { name: "More actions for Lookout 4" }));
  await user.click(within(menu("Actions for Lookout 4")).getByRole("button", { name: "Edit combatant" }));
  const rename = async (text: string) => {
    await user.clear(screen.getByLabelText("Public name"));
    await user.type(screen.getByLabelText("Public name"), text);
  };
  const refuseThenUseLatest = async () => {
    socket().autoAck("encounter:request", () => ({ success: false, error: "The board changed" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    socket().autoAck("encounter:request", () => ({ success: true }));
    await user.click(await screen.findByRole("button", { name: "Use the latest board" }));
  };
  return { user, rename, refuseThenUseLatest };
}

test.each(["before", "after"])("a name typed back %s another session's rename leaves that rename alone", async when => {
  const { user, rename, refuseThenUseLatest } = await editChest();
  const others = () => deliver(1, { type: "rosterChange", values: { type: "edit", instanceId: 4, displayName: "Barrel" } });
  await user.selectOptions(screen.getByLabelText("Affiliation"), "ally");
  await rename("Crate");
  if (when === "after") others();
  await rename("Chest");
  if (when === "before") others();
  await refuseThenUseLatest();
  expect(screen.getByLabelText("Public name")).toHaveValue("Barrel");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(requests().at(-1)!.requestedEvents.map(event => event.values.command)).toEqual([{ type: "edit", instanceId: 4, affiliation: "ally" }]);
});

test("Use creature name drops the typed name, also when another session already returned the copy to it", async () => {
  const { user, rename, refuseThenUseLatest } = await editChest();
  await user.selectOptions(screen.getByLabelText("Affiliation"), "ally");
  await rename("Crate");
  await user.click(screen.getByRole("button", { name: "Use creature name" }));
  deliver(1, { type: "rosterChange", values: { type: "identity", instanceId: 4, displayName: "Scout 4", displayNameSource: "automatic", publicIdentity: null } });
  await refuseThenUseLatest();
  expect(screen.getByLabelText("Public name")).toBeEnabled();
  expect(screen.getByLabelText("Public name")).toHaveValue("Scout 4");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(requests().at(-1)!.requestedEvents.map(event => event.values.command)).toEqual([{ type: "edit", instanceId: 4, affiliation: "ally" }]);
});

test("a public name typed after another session restored the creature name survives a further rename", async () => {
  const { user, rename, refuseThenUseLatest } = await editChest();
  await user.click(screen.getByRole("button", { name: "Use creature name" }));
  deliver(1, { type: "rosterChange", values: { type: "identity", instanceId: 4, displayName: "Scout 4", displayNameSource: "automatic", publicIdentity: null } });
  await rename("Crate");
  deliver(2, { type: "rosterChange", values: { type: "edit", instanceId: 4, displayName: "Barrel" } });
  await refuseThenUseLatest();
  expect(screen.getByLabelText("Public name")).toHaveValue("Crate");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(requests().at(-1)!.requestedEvents.map(event => event.values.command)).toEqual([{ type: "identity", instanceId: 4, name: "Crate" }]);
});

test("switching the disguise off does not outlive the name it was for", async () => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  await user.click(screen.getByRole("button", { name: "More actions for Lookout 4" }));
  await user.click(within(menu("Actions for Lookout 4")).getByRole("button", { name: "Edit combatant" }));
  const name = () => screen.getByLabelText<HTMLInputElement>("Public name");
  const before = name().value;
  const rename = async (text: string) => { await user.tripleClick(name()); await user.keyboard(text); };
  await rename("Chest");
  await user.click(screen.getByRole("checkbox", { name: /Disguise creature/ }));
  // Still the same first name being worked on, so the choice stays.
  await rename("Crate");
  expect(screen.getByRole("checkbox", { name: /Disguise creature/ })).not.toBeChecked();
  await rename(before);
  expect(screen.queryByRole("checkbox", { name: /Disguise creature/ })).toBeNull();
  await rename("Barrel");
  expect(screen.getByRole("checkbox", { name: /Disguise creature/ })).toBeChecked();
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(sent()).toEqual([{ type: "identity", instanceId: 4, name: "Barrel" }]);
});

test("switching the disguise off does not act on a name typed after another session restored the creature name", async () => {
  const { user, refuseThenUseLatest } = await editChest();
  await user.click(screen.getByRole("checkbox", { name: /Disguise creature/ }));
  deliver(1, { type: "rosterChange", values: { type: "identity", instanceId: 4, displayName: "Scout 4", displayNameSource: "automatic", publicIdentity: null } });
  await user.tripleClick(screen.getByLabelText("Public name"));
  await user.paste("Barrel");
  expect(screen.getByRole("checkbox", { name: /Disguise creature/ })).toBeChecked();
  await refuseThenUseLatest();
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(requests().at(-1)!.requestedEvents.map(event => event.values.command)).toEqual([{ type: "identity", instanceId: 4, name: "Barrel" }]);
});

test("a disguise put back to what it was leaves another session's disguise alone", async () => {
  const { user } = board(dressed({ 4: { displayName: "Chest", displayNameSource: "explicit", publicIdentity: { disguised: false } } }));
  await screen.findByText("Next: Seren");
  await user.click(screen.getByRole("button", { name: "More actions for Lookout 4" }));
  await user.click(within(menu("Actions for Lookout 4")).getByRole("button", { name: "Edit combatant" }));
  const disguise = () => screen.getByRole("checkbox", { name: /Disguise creature/ });
  await user.selectOptions(screen.getByLabelText("Affiliation"), "ally");
  await user.click(disguise());
  deliver(1, { type: "rosterChange", values: { type: "identity", instanceId: 4, displayName: "Chest", displayNameSource: "explicit", publicIdentity: { disguised: true } } });
  await user.click(disguise());
  socket().autoAck("encounter:request", () => ({ success: false, error: "The board changed" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  await user.click(await screen.findByRole("button", { name: "Use the latest board" }));
  expect(disguise()).toBeChecked();
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(requests().at(-1)!.requestedEvents.map(event => event.values.command)).toEqual([{ type: "edit", instanceId: 4, affiliation: "ally" }]);
});

test("a group setting put back to what it was leaves another session's change alone", async () => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  await user.click(screen.getByRole("button", { name: "Group settings for Scouts" }));
  const dialog = within(menu("Group settings for Scouts"));
  await user.type(dialog.getByLabelText("Name"), "x");
  await user.type(dialog.getByLabelText("Name"), "{Backspace}");
  await user.selectOptions(dialog.getByLabelText("Statistics credit"), "pooled");
  deliver(1, { type: "rosterChange", values: { type: "editGroup", groupId: 1, name: "Watch" } });
  expect(dialog.getByLabelText("Name")).toHaveValue("Watch");
  socket().autoAck("encounter:request", () => ({ success: false, error: "The board changed" }));
  await user.click(dialog.getByRole("button", { name: "Save group" }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  await user.click(await dialog.findByRole("button", { name: "Use the latest board" }));
  await user.click(dialog.getByRole("button", { name: "Save group" }));
  expect(requests().at(-1)!.requestedEvents.map(event => event.values.command)).toEqual([{ type: "editGroup", groupId: 1, credit: "pooled" }]);
});

test("a refused save keeps what was typed and offers the latest board separately", async () => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  socket().autoAck("encounter:request", () => ({ success: false, error: "The board changed" }));
  await user.click(screen.getByRole("button", { name: "More actions for Lookout 4" }));
  await user.click(within(menu("Actions for Lookout 4")).getByRole("button", { name: "Edit combatant" }));
  const name = screen.getByLabelText("Public name");
  await user.clear(name);
  await user.type(name, "Chest");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await within(menu("Actions for Lookout 4")).findByRole("alert")).toHaveTextContent(/Nothing was saved/);
  expect(screen.getByLabelText("Public name")).toHaveValue("Chest");
  expect(screen.getByRole("dialog", { name: "Actions for Lookout 4" })).toBeVisible();
});

test.each(["Edit combatant", "Group settings"])("%s: a save without an answer is not told as refused, and stays to be sent again", async form => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  socket().autoAck("encounter:request", () => ({ success: false, error: "No answer", unconfirmed: true }));
  const group = form === "Group settings", title = group ? "Group settings for Scouts" : "Actions for Lookout 4";
  await user.click(screen.getByRole("button", { name: group ? title : "More actions for Lookout 4" }));
  const dialog = within(menu(title));
  if (!group) await user.click(dialog.getByRole("button", { name: form }));
  const name = () => dialog.getByLabelText(group ? "Name" : "Public name");
  await user.clear(name());
  await user.type(name(), "Chest");
  await user.click(dialog.getByRole("button", { name: group ? "Save group" : "Save" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent("No answer. It may have applied. Check the board before repeating it.");
  expect(dialog.queryByText(/Nothing was saved/)).toBeNull();
  expect(name()).toHaveValue("Chest");
  // A later refusal is told as one.
  socket().autoAck("encounter:request", () => ({ success: false, error: "The board changed" }));
  await user.click(dialog.getByRole("button", { name: group ? "Save group" : "Save" }));
  await waitFor(() => expect(dialog.getByRole("alert")).toHaveTextContent(
    "The board changed since this was opened. Your first Save may have applied. Check the board. Your entries are kept."));
  expect(dialog.queryByText(/Nothing was saved/)).toBeNull();
  expect(name()).toHaveValue("Chest");
});

const preparing = () => {
  server.use(
    http.get("/api/dnd5e/encounters/prep", () => json({ campaignId: 1, templates: [] })),
    http.get("/api/dnd5e/encounters/library/notes/:id", () => json({ revision: 1, text: "" })),
  );
  const snapshot = fight();
  // Seren's entered total ties the Scouts'.
  snapshot.entityStates[0].initiativeEntered = true;
  return board({ ...snapshot, phase: "setup" });
};

test("a move in a tie that got no answer is not told as refused", async () => {
  const { user } = preparing();
  await user.click(await screen.findByRole("button", { name: "More actions for Lookout 4" }));
  socket().autoAck("encounter:request", () => ({ success: false, error: "No answer", unconfirmed: true }));
  const dialog = () => within(menu("Actions for Lookout 4"));
  await user.click(dialog().getByRole("button", { name: "Edit combatant" }));
  await user.click(dialog().getByRole("button", { name: /Group membership/ }));
  await user.click(dialog().getAllByRole("button", { name: /^Move group (earlier|later) in tie$/ })[0]);
  expect(await dialog().findByRole("alert")).toHaveTextContent("No answer. It may have applied. Check the board before repeating it.");
  expect(dialog().queryByText(/Nothing was saved/)).toBeNull();
});

test("a shared turn in preparation that got no answer keeps the review and is not told as refused", async () => {
  const { user } = preparing();
  await user.click(await screen.findByRole("button", { name: "More actions for Lookout 4" }));
  const actions = () => within(menu("Actions for Lookout 4"));
  await user.click(actions().getByRole("button", { name: "Edit combatant" }));
  await user.click(actions().getByRole("button", { name: /Group membership/ }));
  await user.click(actions().getByRole("button", { name: "Move to another turn" }));
  const review = within(await screen.findByRole("dialog", { name: "Manage members" }));
  socket().autoAck("encounter:request", () => ({ success: false, error: "No answer", unconfirmed: true }));
  await user.click(review.getByRole("button", { name: "Move 1 member" }));
  expect(await review.findByRole("alert")).toHaveTextContent("No answer. It may have applied. Check the board before repeating it.");
  expect(review.queryByText(/Nothing was saved/)).toBeNull();
});

test("a score sent without an answer is not told as refused by the board, and Start stays held", async () => {
  const { user } = preparing();
  await user.click(await screen.findByRole("button", { name: /^(Open initiative|Initiative · )/ }));
  const [field] = await screen.findAllByRole("textbox", { name: /^Initiative for/ });
  socket().autoAck("encounter:request", () => ({ success: false, error: "No answer", unconfirmed: true }));
  await user.clear(field);
  await user.type(field, "7{Enter}");
  await waitFor(() => expect(field).toHaveAttribute("title",
    "No answer came. The board may have this score. Press Enter to send it again or Escape to drop it"));
  const start = within(screen.getByRole("region", { name: "Start" }));
  expect(start.getByText(/got no answer/)).toBeVisible();
  expect(start.queryByText(/was not taken/)).toBeNull();
  expect(start.getByRole("button", { name: "Start round 1" })).toBeDisabled();
});

test("Escape closes an open edit and returns focus to the row's ⋯", async () => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  const more = screen.getByRole("button", { name: "More actions for Lookout 4" });
  await user.click(more);
  await user.click(within(menu("Actions for Lookout 4")).getByRole("button", { name: "Edit combatant" }));
  expect(screen.getByLabelText("Public name")).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Actions for Lookout 4" })).toBeNull();
  expect(more).toHaveFocus();
});

test("Encounter holds Settings, End combat and Reset, while Add combatants and Stats stay in the header", async () => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  expect(screen.getByRole("button", { name: /Add combatants/ })).toBeVisible();
  expect(screen.getByRole("button", { name: /Stats/ })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Encounter settings" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Encounter" }));
  expect(within(screen.getByRole("menu")).getAllByRole("menuitem").map(item => item.textContent)).toEqual([
    "Settings…", "End combat…", "Reset to setup…",
  ]);
  await user.click(screen.getByRole("menuitem", { name: "Settings…" }));
  expect(await screen.findByRole("dialog", { name: "Encounter settings" })).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("button", { name: "Encounter" })).toHaveFocus();
});

const attributes = () => [...document.body.querySelectorAll("[title], [aria-label]")]
  .flatMap(element => [element.getAttribute("title"), element.getAttribute("aria-label")]).filter(Boolean).join(" | ");

test.each([
  ["disguised", { disguised: true, art: { kind: "token" } }],
  ["revealed", { disguised: false, art: { kind: "template" } }],
])("a %s copy shows a player its public name in text, titles and accessible names, and nothing of the GM's", async (_state, identity) => {
  const snapshot = dressed({ 4: { displayName: "Chest", displayNameSource: "explicit", privateLabel: "Secret mimic", identity: { name: "Chest", ...identity } } });
  board(snapshot, false);
  await screen.findAllByText("Chest");
  expect(document.body).not.toHaveTextContent(/Secret mimic/);
  expect(attributes()).toContain("Chest");
  expect(attributes()).not.toMatch(/Secret mimic/);
  expect(screen.queryByRole("button", { name: /More actions for/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Encounter" })).toBeNull();
});
