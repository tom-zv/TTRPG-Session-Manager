import { fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { expect, test, vi } from "vitest";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { PrepWorkspace } from "./PrepWorkspace.js";
import { usePartyAdditions } from "./usePartyAdditions.js";

type Row = { templateId: number; name: string; role: "pc" | "creature"; affiliation: string; hidden?: boolean; reserve?: boolean; copy?: number; score?: number };

const details = { controllerUserIds: [], controllerRevision: 1, createdAt: "", source: "homebrew", imported: false, locallyEdited: false,
  ac: 15, hp: 10, speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } } as const;

function board(rows: Row[], overrides: Partial<DnD5eEncounter> = {}): DnD5eEncounter {
  const base = state(rows.length);
  return {
    ...base, phase: "setup", campaignId: 1, id: 9, name: "Ford", description: "", status: "planned", location: "",
    difficulty: "medium", createdAt: "", initiativeOrder: rows.map((_, i) => i),
    entities: rows.map((row, instanceId) => ({
      ...entity({ instanceId, templateId: row.templateId, hidden: row.hidden ?? false, inReserve: row.reserve ?? false,
        initiative: row.score ?? 0, initiativeEntered: row.score !== undefined }),
      ...details, name: row.name, role: row.role, affiliation: row.affiliation as never, copyNumber: row.copy ?? 1,
    })),
    ...overrides,
  } as DnD5eEncounter;
}

const actions = () => ({
  roster: { apply: vi.fn(async () => true) }, prep: { rollMissing: vi.fn(async () => true), reroll: vi.fn(async () => true) },
  global: { removeEntity: vi.fn(), start: vi.fn(async () => true), startWithOpeningHp: vi.fn(async () => true) },
  hp: { setHp: vi.fn(), setCurrentHp: vi.fn() },
}) as unknown as DnD5eEncounterActions & { global: { removeEntity: ReturnType<typeof vi.fn> } };

const noAdditions: Parameters<typeof PrepWorkspace>[0]["additions"] = { attribution: undefined, review: [] };

function render(encounter: DnD5eEncounter, extra: Partial<Parameters<typeof PrepWorkspace>[0]> = {}) {
  return renderWithProviders(<PrepWorkspace encounter={encounter} name="Ford" actions={actions()} userId={1} campaignId={1}
    editable addingParty={false} additions={noAdditions} playersSee={null} changeSchedule={async () => "accepted"} unanswered={() => false}
    addCombatants={() => undefined} {...extra} />, { user: testUser({ id: 1, isGm: true }) });
}

const templates = (rows: object[]) => server.use(
  http.get("/api/dnd5e/encounters/prep", () => json({ campaignId: 1, templates: rows })),
  http.get("/api/dnd5e/encounters/library/notes/:id", () => json({ revision: 1, text: "Ambush from the east wall. ".repeat(10) })),
);

test("opening combatants group by side with the party first, reserves stay out, and setup shows no combat controls or pins", async () => {
  templates([{ templateId: 1, role: "pc", pcLevel: 4 }, { templateId: 2, role: "creature", cr: "1/4" }]);
  render(board([
    { templateId: 2, name: "Scout", role: "creature", affiliation: "enemy", hidden: true, copy: 2 },
    { templateId: 2, name: "Scout", role: "creature", affiliation: "enemy", copy: 1 },
    { templateId: 3, name: "Gate guard", role: "creature", affiliation: "neutral" },
    { templateId: 1, name: "Mira", role: "pc", affiliation: "party" },
    { templateId: 4, name: "Hound", role: "creature", affiliation: "enemy", reserve: true },
  ]));
  const sides = screen.getAllByRole("region").filter(region => ["Party", "Enemies", "Neutral"].includes(region.getAttribute("aria-label") ?? ""));
  expect(sides.map(side => side.getAttribute("aria-label"))).toEqual(["Party", "Enemies", "Neutral"]);
  expect(within(sides[1]).getAllByText("Scout")).toHaveLength(2);
  expect(within(sides[1]).getByText("Copy 2")).toBeInTheDocument();
  expect(within(sides[1]).getByText("Hidden")).toBeInTheDocument();
  expect(await screen.findByText("Level 4")).toBeInTheDocument();
  expect(within(screen.getByRole("region", { name: "Opening roster" })).queryByText("Hound")).toBeNull();
  expect(screen.getByRole("button", { name: "Reserves 1" })).toBeInTheDocument();
  for (const control of [/pin/i, /damage/i, /heal/i, /next turn/i, /Initiative · \d+ missing/]) {
    expect(screen.queryByRole("button", { name: control })).toBeNull();
  }
  expect(screen.queryByRole("textbox", { name: /Initiative for/ })).toBeNull();
});

test("a right click on a roster row opens that combatant's actions, and none while the roster is locked", async () => {
  installLayoutApis();
  templates([]);
  const rows: Row[] = [
    { templateId: 1, name: "Mira", role: "pc", affiliation: "party" },
    { templateId: 2, name: "Hound", role: "creature", affiliation: "enemy" },
  ];
  const { unmount } = render(board(rows));
  fireEvent.contextMenu(screen.getByRole("button", { name: "Hound" }), { button: 2, clientX: 5, clientY: 5 });
  expect(screen.getByRole("button", { name: "More actions for Hound" })).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("button", { name: "More actions for Mira" })).toHaveAttribute("aria-expanded", "false");
  unmount();

  render(board(rows), { editable: false });
  fireEvent.contextMenu(screen.getByRole("button", { name: "Hound" }), { button: 2, clientX: 5, clientY: 5 });
  expect(screen.queryByRole("button", { name: "More actions for Hound", expanded: true })).toBeNull();
});

test("an empty board has one starting point, and Reserves stays reachable at zero", async () => {
  templates([]);
  const addCombatants = vi.fn();
  const user = userEvent.setup();
  render(board([]), { addCombatants });
  expect(screen.getAllByRole("button", { name: "Add combatants" })).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Add combatants" }));
  expect(addCombatants).toHaveBeenCalled();
  expect(screen.queryByText(/Opening estimate/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Reserves 0" }));
  expect(screen.getByText("No reserves waiting.")).toBeInTheDocument();
});

test("the estimate groups unknown XP and missing levels once, counts hidden enemies and drops a subset when Details closes", async () => {
  const user = userEvent.setup();
  templates([
    { templateId: 1, role: "pc", pcLevel: 4 }, { templateId: 5, role: "pc", pcLevel: null },
    { templateId: 2, role: "creature", cr: "1/4" }, { templateId: 6, role: "creature", cr: null },
  ]);
  render(board([
    { templateId: 1, name: "Mira", role: "pc", affiliation: "party" },
    { templateId: 5, name: "Orin", role: "pc", affiliation: "party" },
    { templateId: 2, name: "Scout", role: "creature", affiliation: "enemy", hidden: true },
    ...Array.from({ length: 9 }, (_, i) => ({ templateId: 6, name: `Wraith ${i + 1}`, role: "creature" as const, affiliation: "enemy", copy: i + 1 })),
  ]));
  const estimate = await screen.findByRole("region", { name: "Opening estimate" });
  await waitFor(() => expect(estimate).toHaveTextContent(/Unknown XP: Wraith ×9/));
  expect(estimate).toHaveTextContent(/Missing level: Orin/);
  expect(estimate).toHaveTextContent(/50 XP known · Unrated/);
  expect(estimate.textContent?.match(/Wraith/g)).toHaveLength(1);
  await user.click(within(estimate).getByRole("button", { name: "Details" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Mira" })).toBeInTheDocument();
  const budget = () => within(screen.getByRole("region", { name: "Advisory XP budget" }));
  await user.click(budget().getByLabelText(/Scout/));
  expect(budget().getByRole("group", { name: /^Selected · 9/ })).toHaveTextContent("0 XP knownUnrated");
  await user.keyboard("{Escape}");
  const details = within(screen.getByRole("region", { name: "Opening estimate" })).getByRole("button", { name: "Details" });
  expect(details).toHaveFocus();
  await user.click(details);
  expect(budget().getByLabelText(/Scout/)).toBeChecked();
  await user.click(screen.getByRole("button", { name: "Overview" }));
  expect(screen.queryByRole("region", { name: "Advisory XP budget" })).toBeNull();
});

test("a failed estimate read shows at the estimate with a retry, and the roster stays usable", async () => {
  const user = userEvent.setup();
  server.use(http.get("/api/dnd5e/encounters/prep", () => apiError(500, "Down")),
    http.get("/api/dnd5e/encounters/library/notes/:id", () => json({ revision: 0, text: "" })));
  render(board([{ templateId: 1, name: "Mira", role: "pc", affiliation: "party" }]));
  const estimate = await screen.findByRole("region", { name: "Opening estimate" });
  expect(await within(estimate).findByRole("alert")).toHaveTextContent("Budget unavailable.");
  expect(screen.getByRole("button", { name: "Mira" })).toBeEnabled();
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({ campaignId: 1, templates: [{ templateId: 1, role: "pc", pcLevel: 3 }] })));
  await user.click(within(estimate).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(within(estimate).queryByRole("alert")).toBeNull());
});

test("inspect and return keep the roster and focus, and the notes excerpt opens the one notes editor", async () => {
  const user = userEvent.setup();
  installLayoutApis();
  templates([{ templateId: 1, role: "pc", pcLevel: 4 }]);
  render(board([
    { templateId: 1, name: "Mira", role: "pc", affiliation: "party" },
    { templateId: 2, name: "Scout 1", role: "creature", affiliation: "enemy", copy: 1, hidden: true },
    { templateId: 2, name: "Scout 2", role: "creature", affiliation: "enemy", copy: 2, hidden: true },
    { templateId: 3, name: "Hound", role: "creature", affiliation: "enemy", reserve: true },
  ]));
  expect(await screen.findByText(/Ambush from the east wall\./)).toBeInTheDocument();
  expect(screen.getByText("Hidden at the start").nextSibling).toHaveTextContent("Scout ×2");
  expect(screen.getByText("In reserve").nextSibling).toHaveTextContent("Hound");
  await user.click(screen.getByRole("button", { name: "Mira" }));
  const reader = within(screen.getByRole("region", { name: "Combatant reader" }));
  expect(reader.getByRole("heading", { name: "Mira" })).toBeInTheDocument();
  expect(reader.queryByRole("table", { name: "Abilities and saves" })).toBeNull();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("region", { name: "Combatant reader" })).toBeNull();
  expect(screen.getByRole("button", { name: "Mira" })).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Scout 1" }));
  expect(screen.getByRole("table", { name: "Abilities and saves" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Overview" }));
  expect(screen.getByRole("button", { name: "Scout 1" })).toHaveFocus();
  const openNotes = screen.getByRole("button", { name: "Open notes" });
  await user.click(openNotes);
  const tray = () => within(screen.getByRole("dialog", { name: "GM notes" }));
  expect(screen.getAllByRole("textbox", { name: /notes/i })).toHaveLength(1);
  expect(tray().getByRole("textbox")).toHaveFocus();
  await user.keyboard(" More.");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(openNotes).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Notes •" }));
  expect(screen.getAllByRole("textbox", { name: /notes/i })).toHaveLength(1);
  expect((tray().getByRole("textbox") as HTMLTextAreaElement).value).toContain("More.");
});

test("Remove added PCs without a record leaves every PC to the GM's own choice", async () => {
  const user = userEvent.setup();
  templates([]);
  const spy = actions();
  const encounter = board([
    { templateId: 1, name: "Mira", role: "pc", affiliation: "party" }, { templateId: 2, name: "Orin", role: "pc", affiliation: "party" },
  ]);
  render(encounter, { actions: spy, additions: { attribution: "unknown", review: [
    { instanceId: 0, name: "Mira", edited: [], dependents: [] }, { instanceId: 1, name: "Orin", edited: [], dependents: [] }] } });
  await user.click(screen.getByRole("button", { name: "Remove PCs…" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getAllByRole("checkbox").every(box => !(box as HTMLInputElement).checked)).toBe(true);
  expect(dialog.getByRole("button", { name: /Remove\s+selected/ })).toBeDisabled();
  await user.click(dialog.getByRole("checkbox", { name: /Orin/ }));
  await user.click(dialog.getByRole("button", { name: /Remove 1 selected/ }));
  expect(spy.global.removeEntity).toHaveBeenCalledTimes(1);
  expect(spy.global.removeEntity).toHaveBeenCalledWith(1);
});

test("the review follows the receipt of its own board, and without one every PC is an explicit choice", () => {
  const withPcs = board([{ templateId: 1, name: "Mira", role: "pc", affiliation: "party" }, { templateId: 2, name: "Orin", role: "pc", affiliation: "party" }]);
  const receipt = { encounterId: withPcs.id, ids: [1], added: new Map() };
  const exact = renderHook(() => usePartyAdditions(withPcs, { attribution: "exact", receipt }));
  expect(exact.result.current.attribution).toBe("exact");
  expect(exact.result.current.review.map(pc => pc.name)).toEqual(["Orin"]);
  const unknown = renderHook(() => usePartyAdditions(withPcs, { attribution: "unknown", encounterId: withPcs.id }));
  expect(unknown.result.current.review.map(pc => pc.name)).toEqual(["Mira", "Orin"]);
  // A record from another board is not this board's addition.
  expect(renderHook(() => usePartyAdditions(withPcs, { attribution: "unknown", encounterId: 99 })).result.current.attribution).toBeUndefined();
  expect(renderHook(() => usePartyAdditions(withPcs, undefined)).result.current.review).toEqual([]);
});

test("removing one of two shared additions names the other as a dependency until it leaves too", async () => {
  const user = userEvent.setup();
  templates([]);
  const spy = actions();
  const encounter = board([
    { templateId: 1, name: "Mira", role: "pc", affiliation: "party" }, { templateId: 2, name: "Orin", role: "pc", affiliation: "party" },
  ]);
  render(encounter, { actions: spy, additions: { attribution: "exact", review: [
    { instanceId: 0, name: "Mira", edited: [], dependents: [{ instanceId: 1, name: "Orin" }] },
    { instanceId: 1, name: "Orin", edited: [], dependents: [{ instanceId: 0, name: "Mira" }] }] } });
  await user.click(screen.getByRole("button", { name: "Remove added PCs" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.queryByText(/Shares a turn with/)).toBeNull();
  await user.click(dialog.getByRole("checkbox", { name: /Orin/ }));
  expect(dialog.getByText(/Shares a turn with Orin/)).toBeInTheDocument();
});

test("a shared turn in prep renames its group and picks whose bonus rolls, only while the bonuses differ", async () => {
  templates([{ templateId: 2, role: "creature", cr: "1/4", dexterity: 14 }, { templateId: 3, role: "creature", cr: "1", dexterity: 16 }]);
  const user = userEvent.setup();
  installLayoutApis();
  const sent = actions();
  const roster = { version: 1 as const, nextGroupId: 2, lastCopyNumber: {}, schedule: { actNext: [], remaining: [] },
    groups: [{ id: 1, name: "Pack", memberIds: [0, 1], rollerId: 0, initiative: 0, initiativeEntered: false }] };
  render(board([
    { templateId: 2, name: "Wolf", role: "creature", affiliation: "enemy", copy: 1 },
    { templateId: 3, name: "Worg", role: "creature", affiliation: "enemy", copy: 1 },
  ], { roster }), { actions: sent });
  await screen.findByText("CR 1");
  await user.click(screen.getByRole("button", { name: "Group settings for Pack" }));
  const dialog = screen.getByRole("dialog", { name: "Group settings for Pack" });
  await user.clear(within(dialog).getByLabelText("Name"));
  await user.type(within(dialog).getByLabelText("Name"), "Vanguard");
  await user.selectOptions(within(dialog).getByLabelText("Initiative modifier"), "Worg +3");
  await user.click(within(dialog).getByRole("button", { name: "Save group" }));
  expect(sent.roster.apply).toHaveBeenCalledWith(expect.any(Number), { type: "editGroup", groupId: 1, name: "Vanguard", rollerId: 1 });
});

const CAPTAIN = 20, SCOUT = 21, HOUND = 22, MIRA = 23;
const patrolTemplates = () => {
  installLayoutApis();
  templates([
    { templateId: CAPTAIN, role: "creature", cr: "4", dexterity: 14 }, { templateId: SCOUT, role: "creature", cr: "1/2", dexterity: 16 },
    { templateId: HOUND, role: "creature", cr: "1/4", dexterity: 15 }, { templateId: MIRA, role: "pc", pcLevel: 4, dexterity: 12 },
  ]);
};
const scout = (copy: number, score?: number): Row => ({ templateId: SCOUT, name: "Scout", role: "creature", affiliation: "enemy", copy, score });
const captain = (score?: number): Row => ({ templateId: CAPTAIN, name: "Captain", role: "creature", affiliation: "enemy", score });
const shared = (...groups: { name: string; memberIds: number[]; score?: number; rollerId?: number; credit?: "individual" }[]) => ({ roster: {
  version: 1 as const, nextGroupId: groups.length + 1, lastCopyNumber: {}, schedule: { actNext: [], remaining: [] },
  groups: groups.map(({ score, ...group }, index) => ({ rollerId: group.memberIds[0], ...group, id: index + 1,
    initiative: score ?? 0, initiativeEntered: score !== undefined })),
} });
const memberRow = (id: number) => document.querySelector<HTMLElement>(`[data-roster-member="${id}"] button[aria-pressed]`)!;

test("a captain and three scouts are gathered with Ctrl and Shift and share a turn on the 0 and the bonus the GM picks", async () => {
  patrolTemplates();
  const user = userEvent.setup();
  const sent = actions();
  render(board([captain(0), scout(1, 7), scout(2, 11), scout(3)]), { actions: sent });
  await screen.findByText("CR 4");
  await user.keyboard("{Control>}");
  await user.click(memberRow(0));
  await user.keyboard("{/Control}{Shift>}");
  await user.click(memberRow(3));
  await user.keyboard("{/Shift}");
  expect(screen.getByRole("group", { name: "Selected combatants" })).toHaveTextContent(/4 selected · Captain, Scout #1, #2, #3/);
  await user.click(screen.getByRole("button", { name: "Share a turn" }));
  const review = within(screen.getByRole("dialog", { name: "Share a turn" }));
  const create = review.getByRole("button", { name: "Create group" });
  expect(create).toBeDisabled();
  expect(review.getByLabelText("Captain +2")).toBeChecked();
  await user.click(review.getByLabelText("Scout +3"));
  await user.click(review.getByLabelText("0"));
  expect(sent.roster.apply).not.toHaveBeenCalled();
  await user.click(create);
  expect(sent.roster.apply).toHaveBeenCalledExactlyOnceWith(expect.any(Number),
    { type: "group", memberIds: [0, 1, 2, 3], name: "Group 1", rollerId: 1, initiative: 0 });
  expect(screen.queryByRole("group", { name: "Selected combatants" })).toBeNull();
});

test("the keyboard gathers combatants, Escape drops them and Cancel sends nothing and returns focus", async () => {
  patrolTemplates();
  const user = userEvent.setup();
  const sent = actions();
  const encounter = board([scout(1), scout(2)]);
  Object.assign(encounter.entities[1], { displayName: "Chest", displayNameSource: "explicit" });
  render(encounter, { actions: sent });
  memberRow(0).focus();
  await user.keyboard("{Control>}{Enter}{/Control}");
  memberRow(1).focus();
  await user.keyboard("{Shift>}[Space]{/Shift}");
  expect(screen.getByRole("group", { name: "Selected combatants" })).toHaveTextContent(/2 selected · Scout #1, Chest #2/);
  const share = screen.getByRole("button", { name: "Share a turn" });
  await user.click(share);
  const review = within(screen.getByRole("dialog", { name: "Share a turn" }));
  // One creature has one bonus, so there is nothing to choose.
  expect(review.queryByRole("group", { name: "Initiative modifier" })).toBeNull();
  expect(review.getByLabelText(/^Group name/)).toHaveAttribute("placeholder", "Scout");
  expect(review.getByText("Chest")).toBeInTheDocument();
  await user.click(review.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(share).toHaveFocus());
  memberRow(1).focus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("group", { name: "Selected combatants" })).toBeNull();
  expect(sent.roster.apply).not.toHaveBeenCalled();
});

test("Manage members previews the resulting turns, moves two scouts to a blank turn, and leaves the last one an ordinary row with its score", async () => {
  patrolTemplates();
  const user = userEvent.setup();
  const sent = actions();
  const rows = [scout(1, 14), scout(2, 14), scout(3, 14), scout(4, 7), scout(5, 7)];
  const encounter = board(rows, shared({ name: "Scout", memberIds: [0, 1, 2], score: 14 }, { name: "Scout B", memberIds: [3, 4], score: 7 }));
  encounter.entities[1].privateLabel = "Lookout";
  encounter.entities[2].displayName = "Chest";
  encounter.entities[2].displayNameSource = "explicit";
  const { rerender } = render(encounter, { actions: sent });
  await user.click(screen.getByRole("button", { name: "Group settings for Scout" }));
  await user.click(screen.getByRole("button", { name: "Manage members" }));
  const review = within(screen.getByRole("dialog", { name: "Manage members" }));
  expect(review.getByRole("button", { name: "Move" })).toBeDisabled();
  await user.click(review.getByRole("button", { name: /Scout #2, GM label Lookout/ }));
  await user.keyboard("{Shift>}");
  await user.click(review.getByRole("button", { name: /Scout #3, shown as Chest/ }));
  await user.keyboard("{/Shift}");
  const result = () => within(review.getByRole("table", { name: "Resulting turns" })).getAllByRole("row").slice(1)
    .map(row => within(row).getAllByRole("cell").map(cell => cell.textContent));
  expect(result()).toEqual([["Scout #1", "#1", "14"], ["Scout C", "#2#3", "—"], ["Scout B", "#4#5", "7"]]);
  await user.selectOptions(review.getByLabelText("Move to"), "Scout B · Initiative 7");
  expect(result()).toEqual([["Scout #1", "#1", "14"], ["Scout B", "#2#3#4#5", "7"]]);
  await user.selectOptions(review.getByLabelText("Move to"), "One new group");
  await user.click(review.getByRole("button", { name: "Move 2 members" }));
  expect(sent.roster.apply).toHaveBeenCalledExactlyOnceWith(expect.any(Number),
    { type: "group", memberIds: [1, 2], name: "Scout C", rollerId: 1 });

  const after = board([scout(1, 14), scout(2), scout(3)], shared({ name: "Scout", memberIds: [0], score: 14 }, { name: "Scout C", memberIds: [1, 2] }));
  rerender(<PrepWorkspace encounter={after} name="Ford" actions={sent} userId={1} campaignId={1} editable addingParty={false}
    additions={noAdditions} playersSee={null} changeSchedule={async () => "accepted"} unanswered={() => false} addCombatants={() => undefined} />);
  expect(screen.queryByRole("group", { name: "Shared turn · Scout" })).toBeNull();
  expect(memberRow(0).parentElement).toHaveTextContent(/14.*Scout/);
});

test("merging a blank turn into a scored one shows no notice, because no total is replaced", async () => {
  patrolTemplates();
  const user = userEvent.setup();
  render(board([scout(1), scout(2), scout(3, 7), scout(4, 7)], shared({ name: "Scout C", memberIds: [0, 1] }, { name: "Scout B", memberIds: [2, 3], score: 7 })));
  await user.click(screen.getByRole("button", { name: "Group settings for Scout C" }));
  await user.click(screen.getByRole("button", { name: "Merge group" }));
  const review = within(screen.getByRole("dialog"));
  await user.selectOptions(review.getByLabelText("Share with"), "Scout B ×2 · Initiative 7");
  expect(review.getByRole("button", { name: "Join group" })).toBeEnabled();
  expect(review.queryByRole("status")).toBeNull();
});

test("a companion with 16 joining a blank party PC explains the cleared roll, and the turn sits under Party with no creature roll", async () => {
  patrolTemplates();
  const user = userEvent.setup();
  const sent = actions();
  const mira: Row = { templateId: MIRA, name: "Mira", role: "pc", affiliation: "party" };
  const hound: Row = { templateId: HOUND, name: "Hound", role: "creature", affiliation: "enemy", score: 16 };
  const { rerender } = render(board([mira, hound]), { actions: sent });
  await user.click(screen.getByRole("button", { name: "More actions for Hound" }));
  await user.click(screen.getByRole("button", { name: "Edit combatant" }));
  await user.click(screen.getByRole("button", { name: "Group membership" }));
  await user.click(screen.getByRole("button", { name: "Share a turn" }));
  const review = within(screen.getByRole("dialog", { name: "Share a turn" }));
  await user.selectOptions(review.getByLabelText("Share with"), "Mira · No initiative");
  expect(review.getByRole("status")).toHaveTextContent(/Mira has no initiative yet.*Hound’s 16 is cleared/);
  await user.click(review.getByRole("button", { name: "Create group" }));
  expect(sent.roster.apply).toHaveBeenCalledExactlyOnceWith(expect.any(Number),
    { type: "group", memberIds: [0, 1], name: "Group 1", rollerId: 1 });

  const joined = board([mira, { ...hound, score: undefined }], shared({ name: "Group 1", memberIds: [0, 1], rollerId: 1 }));
  rerender(<PrepWorkspace encounter={joined} name="Ford" actions={sent} userId={1} campaignId={1} editable addingParty={false}
    additions={noAdditions} playersSee={null} changeSchedule={async () => "accepted"} unanswered={() => false} addCombatants={() => undefined} />);
  const party = within(screen.getByRole("region", { name: "Party" }));
  expect(party.getByText("Hound")).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Enemies" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Open initiative" }));
  expect(screen.queryByRole("button", { name: /^(Roll|Reroll) initiative for/ })).toBeNull();
});

const pc = (templateId: number, name: string, score?: number): Row => ({ templateId, name, role: "pc", affiliation: "party", score });

test.each(["Mira joins Escort", "Escort is merged with Mira"])("two players' totals wait for a choice when %s", async direction => {
  patrolTemplates();
  server.use(http.get("/api/users", () => json([])));
  const user = userEvent.setup();
  const sent = actions();
  render(board([pc(MIRA, "Mira", 0), pc(24, "Elara", 12), { ...captain(12), templateId: HOUND, name: "Hound" }],
    shared({ name: "Escort", memberIds: [1, 2], score: 12 })), { actions: sent });
  if (direction.startsWith("Mira")) {
    await user.click(screen.getByRole("button", { name: "More actions for Mira" }));
    await user.click(screen.getByRole("button", { name: "Edit combatant" }));
    await user.click(screen.getByRole("button", { name: "Group membership" }));
    await user.click(screen.getByRole("button", { name: "Share a turn" }));
  } else {
    await user.click(screen.getByRole("button", { name: "Group settings for Escort" }));
    await user.click(screen.getByRole("button", { name: "Merge group" }));
  }
  const review = within(screen.getByRole("dialog"));
  await user.selectOptions(review.getByLabelText("Share with"), direction.startsWith("Mira") ? "Escort ×2 · Initiative 12" : "Mira · Initiative 0");
  expect(review.getByRole("button", { name: "Join group" })).toBeDisabled();
  expect(review.getByLabelText("Leave blank")).toBeInTheDocument();
  await user.click(review.getByLabelText("0"));
  await user.click(review.getByRole("button", { name: "Join group" }));
  expect(sent.roster.apply).toHaveBeenCalledExactlyOnceWith(expect.any(Number), { type: "join", groupId: 1, memberIds: [0], initiative: 0 });
});

/** Captain and two scouts on 14, rolled by the captain, and two scouts on 7. */
const patrols = () => board([captain(14), scout(1, 14), scout(2, 14), scout(3, 7), scout(4, 7), scout(5)],
  shared({ name: "Vanguard", memberIds: [0, 1, 2], score: 14, rollerId: 0 }, { name: "Scout", memberIds: [3, 4], score: 7 }));
const pickRows = async (user: ReturnType<typeof userEvent.setup>, ...ids: number[]) => {
  await user.keyboard("{Control>}");
  for (const id of ids) await user.click(memberRow(id));
  await user.keyboard("{/Control}");
  await user.click(screen.getByRole("button", { name: "Share a turn" }));
  return within(screen.getByRole("dialog"));
};
const outcome = (review: ReturnType<typeof within>) => within(review.getByRole("table", { name: "Resulting turns" })).getAllByRole("row").slice(1)
  .map(row => within(row).getAllByRole("cell").map(cell => cell.textContent));

test("taking one member of a turn along shows what is left of it, with its own score, new bonus and credit", async () => {
  patrolTemplates();
  const user = userEvent.setup();
  render(patrols());
  await screen.findByText("CR 4");
  const joined = await pickRows(user, 0, 3, 4);
  expect(outcome(joined)).toEqual([["Vanguard", "Scout#1#2", "14"], ["Scout", "CaptainScout #3Scout #4", "7"]]);
  const notices = joined.getByRole("status");
  expect(notices).toHaveTextContent(/Captain’s 14 is replaced/);
  expect(notices).not.toHaveTextContent(/Vanguard’s 14/);
  expect(notices).toHaveTextContent(/Future rolls for Vanguard use Scout \+3 instead of Captain \+2/);
  expect(notices).toHaveTextContent(/credit for Vanguard will change from individual to group/);
  expect(notices).toHaveTextContent(/credit for Scout will change from group to individual/);
  await user.click(joined.getByRole("button", { name: "Cancel" }));

  // The same captain into a turn that does not exist yet.
  memberRow(3).focus();
  await user.keyboard("{Escape}");
  const formed = await pickRows(user, 0, 5);
  expect(outcome(formed)).toEqual([["Vanguard", "Scout#1#2", "14"], ["Group 1", "CaptainScout #5", "14"]]);
  expect(formed.getByRole("status")).toHaveTextContent(/credit for Vanguard will change from individual to group/);
});

test("members moved to a new turn are asked whose bonus rolls, first in roster order by default, and shown their credit", async () => {
  patrolTemplates();
  const user = userEvent.setup();
  const sent = actions();
  const encounter = board([captain(9), scout(1, 9), scout(2, 9), scout(3, 9)], shared({ name: "Patrol", memberIds: [0, 1, 2, 3], score: 9, rollerId: 1 }));
  render(encounter, { actions: sent });
  await screen.findByText("CR 4");
  await user.click(screen.getByRole("button", { name: "Group settings for Patrol" }));
  await user.click(screen.getByRole("button", { name: "Manage members" }));
  const review = within(screen.getByRole("dialog", { name: "Manage members" }));
  await user.click(review.getByRole("button", { name: /^Scout #1/ }));
  await user.click(review.getByRole("button", { name: /^Scout #2/ }));
  expect(review.queryByRole("group", { name: "Initiative modifier" })).toBeNull();
  expect(review.getByText(/^Group credit/)).toBeInTheDocument();
  await user.click(review.getByRole("button", { name: /^Scout #2/ }));
  await user.click(review.getByRole("button", { name: /^Captain,/ }));
  expect(review.getByText(/^Individual credit/)).toBeInTheDocument();
  expect(review.getByLabelText("Captain +2")).toBeChecked();
  await user.click(review.getByLabelText("Scout +3"));
  await user.click(review.getByRole("button", { name: "Move 2 members" }));
  expect(sent.roster.apply).toHaveBeenCalledExactlyOnceWith(expect.any(Number), { type: "group", memberIds: [0, 1], name: "Group 1", rollerId: 1 });
});

const manage = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(screen.getByRole("button", { name: `Group settings for ${name}` }));
  await user.click(screen.getByRole("button", { name: "Manage members" }));
  return within(screen.getByRole("dialog", { name: "Manage members" }));
};

test.each([[undefined, true], ["individual", false]] as const)("a turn left with one member says how its rolls and credit change, with credit %s", async (credit, pools) => {
  patrolTemplates();
  const user = userEvent.setup();
  render(board([captain(14), scout(1, 14), scout(2, 7), scout(3, 7)],
    shared({ name: "Vanguard", memberIds: [0, 1], score: 14, credit }, { name: "Rear", memberIds: [2, 3], score: 7 })));
  await screen.findByText("CR 4");
  const check = (review: ReturnType<typeof within>) => {
    const notices = review.getByRole("status");
    expect(notices).toHaveTextContent(/Future rolls for Scout #1, the last in Vanguard, use Scout \+3 instead of Captain \+2/);
    expect(notices.textContent?.includes("credit for Scout #1, the last in Vanguard, will change from individual to group")).toBe(pools);
  };
  const joined = await pickRows(user, 0, 2, 3);
  check(joined);
  expect(joined.getByRole("status")).toHaveTextContent(/credit for Rear will change from group to individual/);
  await user.click(joined.getByRole("button", { name: "Cancel" }));
  const moved = await manage(user, "Vanguard");
  await user.click(moved.getByRole("button", { name: /^Captain,/ }));
  check(moved);
});

test("members who join a turn of one are told how its credit changes", async () => {
  patrolTemplates();
  const user = userEvent.setup();
  render(board([scout(1, 14), captain(7), scout(2, 7), scout(3, 7)],
    shared({ name: "Vanguard", memberIds: [0], score: 14 }, { name: "Patrol", memberIds: [1, 2, 3], score: 7, rollerId: 2 })));
  await screen.findByText("CR 4");
  const review = await manage(user, "Patrol");
  await user.click(review.getByRole("button", { name: /^Captain,/ }));
  await user.selectOptions(review.getByLabelText("Move to"), "Vanguard · Scout · Initiative 14");
  expect(review.getByRole("status")).toHaveTextContent(/credit for Vanguard will change from group to individual/);
  expect(review.getByRole("status")).toHaveTextContent(/credit for Patrol will change from individual to group/);
});

test("a member who arrived during the review is named too when a later refresh finds them gone", async () => {
  patrolTemplates();
  const user = userEvent.setup();
  const sent = actions();
  sent.roster.apply = vi.fn(async () => false);
  const at = (version: number, copies: number) => ({ ...board([1, 2, 3, 4].slice(0, copies).map(copy => scout(copy, 9)),
    shared({ name: "Patrol", memberIds: [0, 1, 2, 3].slice(0, copies), score: 9 })), version });
  const host = (encounter: DnD5eEncounter) => <PrepWorkspace encounter={encounter} name="Ford" actions={sent} userId={1} campaignId={1} editable
    addingParty={false} additions={noAdditions} playersSee={null} changeSchedule={async () => "accepted"} unanswered={() => false} addCombatants={() => undefined} />;
  const { rerender } = render(at(1, 3), { actions: sent });
  const review = await manage(user, "Patrol");
  await user.click(review.getByRole("button", { name: /^Scout #1/ }));
  rerender(host(at(2, 4)));
  await user.click(review.getByRole("button", { name: "Move 1 member" }));
  await user.click(await review.findByRole("button", { name: "Use the latest board" }));
  await user.click(review.getByRole("button", { name: /^Scout #4/ }));
  rerender(host(at(3, 3)));
  await user.click(review.getByRole("button", { name: "Move 2 members" }));
  await user.click(await review.findByRole("button", { name: "Use the latest board" }));
  expect(review.getByText("Scout #4 was removed.")).toBeInTheDocument();
  expect(review.getByRole("button", { name: "Move 1 member" })).toBeEnabled();
});

test("a reserve who joins the review later is reported by the placement they joined from", async () => {
  patrolTemplates();
  const user = userEvent.setup();
  const sent = actions();
  sent.roster.apply = vi.fn(async () => false);
  const at = (version: number, joined: boolean) => ({ ...board([scout(1, 9), scout(2, 9), { ...scout(3, 9), reserve: !joined }],
    shared({ name: "Watch", memberIds: joined ? [0, 1, 2] : [0, 1], score: 9 })), version });
  const host = (encounter: DnD5eEncounter) => <PrepWorkspace encounter={encounter} name="Ford" actions={sent} userId={1} campaignId={1} editable
    addingParty={false} additions={noAdditions} playersSee={null} changeSchedule={async () => "accepted"} unanswered={() => false} addCombatants={() => undefined} />;
  const { rerender } = render(at(1, false), { actions: sent });
  await screen.findAllByText("CR 1/2");
  const review = await manage(user, "Watch");
  const outcomeNames = () => within(review.getByRole("table", { name: "Resulting turns" })).getAllByRole("row")[1];
  await user.click(review.getByRole("button", { name: /^Scout #1/ }));
  // The group's name says nothing about the creature, so the creature is named before the numbers.
  expect(outcomeNames()).toHaveTextContent(/Scout/);
  rerender(host(at(2, true)));
  await user.click(review.getByRole("button", { name: "Move 1 member" }));
  await user.click(await review.findByRole("button", { name: "Use the latest board" }));
  rerender(host(at(3, false)));
  await user.click(review.getByRole("button", { name: /^Scout #2/ }));
  await user.click(review.getByRole("button", { name: /^Move \d members?$/ }));
  await user.click(await review.findByRole("button", { name: "Use the latest board" }));
  expect(review.getByText("Scout #3 is in reserve now.")).toBeInTheDocument();
});

test("a review outlives an emptied roster with its text and version, and names who left once the board is refreshed", async () => {
  patrolTemplates();
  const user = userEvent.setup();
  const sent = actions();
  const apply = vi.fn(async () => false);
  sent.roster.apply = apply;
  const encounter = board([scout(1), scout(2)]);
  const host = (at: DnD5eEncounter) => <PrepWorkspace encounter={at} name="Ford" actions={sent} userId={1} campaignId={1} editable
    addingParty={false} additions={noAdditions} playersSee={null} changeSchedule={async () => "accepted"} unanswered={() => false} addCombatants={() => undefined} />;
  const { rerender } = render(encounter, { actions: sent });
  const review = await pickRows(user, 0, 1);
  await user.type(review.getByLabelText(/^Group name/), "Night watch");
  const { version } = encounter;
  rerender(host({ ...encounter, version: version + 1, entities: [] }));
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  // One of the two comes back to the opening board, the other stays in reserve.
  const later = { ...encounter, version: version + 2, entities: [encounter.entities[0], { ...encounter.entities[1], inReserve: true }] };
  rerender(host(later));
  expect(review.getByLabelText(/^Group name/)).toHaveValue("Night watch");
  await user.click(review.getByRole("button", { name: "Create group" }));
  expect(apply).toHaveBeenCalledExactlyOnceWith(version, expect.objectContaining({ name: "Night watch" }));
  await user.click(await review.findByRole("button", { name: "Use the latest board" }));
  expect(review.getByText(/Scout #2 is in reserve now/)).toBeInTheDocument();
  expect(review.getByLabelText(/^Group name/)).toHaveValue("Night watch");
  expect(review.getByRole("button", { name: "Create group" })).toBeDisabled();
});

test("a review opened on an older board is refused with its entries kept, and goes on from the latest board only when asked", async () => {
  patrolTemplates();
  const user = userEvent.setup();
  const sent = actions();
  const apply = vi.fn(async () => false);
  sent.roster.apply = apply;
  const encounter = board([scout(1), scout(2)]);
  const host = (at: DnD5eEncounter) => <PrepWorkspace encounter={at} name="Ford" actions={sent} userId={1} campaignId={1} editable
    addingParty={false} additions={noAdditions} playersSee={null} changeSchedule={async () => "accepted"} unanswered={() => false} addCombatants={() => undefined} />;
  const { rerender } = render(encounter, { actions: sent });
  for (const id of [0, 1]) {
    memberRow(id).focus();
    await user.keyboard("{Control>}{Enter}{/Control}");
  }
  await user.click(screen.getByRole("button", { name: "Share a turn" }));
  const review = within(screen.getByRole("dialog", { name: "Share a turn" }));
  await user.type(review.getByLabelText(/^Group name/), "Night watch");
  rerender(host({ ...encounter, version: encounter.version + 1 }));
  await user.click(review.getByRole("button", { name: "Create group" }));
  expect(await review.findByRole("alert")).toHaveTextContent(/nothing was saved/);
  await user.click(review.getByRole("button", { name: "Use the latest board" }));
  expect(review.getByLabelText(/^Group name/)).toHaveValue("Night watch");
  await user.click(review.getByRole("button", { name: "Create group" }));
  expect(apply.mock.calls.map(([version]: unknown[]) => version)).toEqual([encounter.version, encounter.version + 1]);
});

test("Remove sits in the row's menu, is confirmed by name and works from the keyboard", async () => {
  const user = userEvent.setup();
  templates([]);
  const spy = actions();
  render(board([{ templateId: 1, name: "Mira", role: "pc", affiliation: "party" }]), { actions: spy });
  expect(screen.queryByRole("button", { name: /Remove Mira/ })).toBeNull();
  screen.getByRole("button", { name: "More actions for Mira" }).focus();
  await user.keyboard("{Enter}");
  const menu = within(await screen.findByRole("dialog", { name: "Actions for Mira" }));
  menu.getByRole("button", { name: "Remove Mira from encounter" }).focus();
  await user.keyboard("{Enter}");
  // Focus starts on Cancel, so a repeated Enter removes nothing.
  expect(menu.getByRole("button", { name: "Cancel remove Mira" })).toHaveFocus();
  await user.click(menu.getByRole("button", { name: "Confirm remove Mira" }));
  expect(spy.global.removeEntity).toHaveBeenCalledWith(0);
});

test("HP opens one editor beside the roster for current, maximum and temporary HP, and Escape returns to the overview", async () => {
  const user = userEvent.setup();
  templates([]);
  const spy = actions();
  render(board([
    { templateId: 1, name: "Mira", role: "pc", affiliation: "party" }, { templateId: 2, name: "Scout", role: "creature", affiliation: "enemy" },
  ]), { actions: spy });
  const hp = () => screen.getByRole("button", { name: "Scout · Edit starting HP · 10 of 10" });
  await user.click(hp());
  const panel = within(screen.getByRole("complementary", { name: "Overview and inspector" }));
  expect(panel.getByRole("button", { name: "Temporary HP: 0" })).toBeInTheDocument();
  await user.dblClick(panel.getByRole("button", { name: "Current HP: 10" }));
  await user.keyboard("{Control>}a{/Control}4{Enter}");
  expect(spy.hp.setCurrentHp).toHaveBeenCalledWith(1, 4);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("button", { name: /Current HP/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: /^Mira · Edit starting HP/ }));
  expect(panel.getByRole("button", { name: "Maximum HP: 10" })).toBeInTheDocument();
  expect(panel.queryByRole("button", { name: /Temporary HP/ })).toBeNull();
});

test("a shared turn shows AC and level only when every member agrees, and says how many are hidden", async () => {
  templates([{ templateId: 2, role: "creature", cr: "1/4" }, { templateId: 3, role: "creature", cr: "1/4" }]);
  const encounter = board([
    { templateId: 2, name: "Scout", role: "creature", affiliation: "enemy", hidden: true },
    { templateId: 3, name: "Hound", role: "creature", affiliation: "enemy" },
  ], shared({ name: "Pack", memberIds: [0, 1] }));
  encounter.entities[1] = { ...encounter.entities[1], ac: 12 };
  render(encounter);
  const header = within(screen.getByRole("group", { name: "Shared turn · Pack" })).getByRole("button", { expanded: true, name: /Pack/ }).parentElement!;
  await waitFor(() => expect(header).toHaveTextContent("CR 1/4"));
  expect(header).toHaveTextContent("1 hidden");
  expect(header).toHaveTextContent("20 / 20");
  expect(within(header).queryByText("15")).toBeNull();
});

test("without roster edit rights the roster reads as usual and offers no change", async () => {
  templates([]);
  render(board([{ templateId: 2, name: "Scout", role: "creature", affiliation: "enemy" }]), { editable: false, canAdd: false });
  expect(screen.getByRole("button", { name: "Add combatants" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Scout · Edit starting HP · 10 of 10" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Scout" })).toBeEnabled();
});
