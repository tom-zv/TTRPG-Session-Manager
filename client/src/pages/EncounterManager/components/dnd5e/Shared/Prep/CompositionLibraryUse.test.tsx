import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import type { EncounterComposition } from "shared/DTO/encounterLibrary.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { emptySchedule } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders } from "src/test/render.js";
import { BoardLibrary, type BoardLink } from "./CompositionLibrary.js";

const api = "/api/dnd5e/encounters/library";
type Row = DnD5eEncounter["entities"][number];
const copy = (instanceId: number, templateId: number, name: string, more: Partial<Row> = {}): Row => ({
  ...entity({ instanceId, templateId, initiative: 0, currentHp: 2 }), name, role: "creature", controllerUserIds: [], controllerRevision: 1,
  createdAt: "", source: "homebrew", imported: false, locallyEdited: false, ac: 15, hp: 10, speeds: { walk: 30 }, size: "medium",
  alignment: "neutral", abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, ...more });
const guard = copy(0, 11, "Guard");
const elara = (more: Partial<Row> = {}) => copy(1, 12, "Elara", { role: "pc", ...more });
const plan = { text: "Bring them in?", round: 3, repeat: false, count: null, side: "start" as const };

/** Two scouts and Elara, who rolls for their shared turn, gives one of them an effect and waits for a reminder. */
const escort: EncounterComposition = {
  id: 7, campaignId: 1, name: "Escort", kind: "template", revision: 2, changed: false,
  members: [
    { key: "p", templateId: 12, templateName: "Elara", role: "pc", groupKey: "g" },
    { key: "a", templateId: 10, templateName: "Scout", role: "creature", groupKey: "g" },
    { key: "b", templateId: 10, templateName: "Scout", role: "creature", groupKey: "g" },
  ],
  groups: [{ key: "g", name: "Escort turn", rollerKey: "p" }],
  effects: [{ type: "manual", name: "Bless", source: { key: "p" }, targets: [{ key: "a" }] }],
  reminders: [{ ...plan, link: ["p"] }],
};
const scouts = (id: number, count: number, more: Partial<EncounterComposition> = {}): EncounterComposition => ({
  id, campaignId: 1, name: "Patrol", kind: "squad", revision: 1, changed: false,
  members: Array.from({ length: count }, (_, i) => ({ key: "s" + i, templateId: 10, templateName: "Scout", role: "creature" as const })), ...more });

let rows: EncounterComposition[];
const applyComposition = vi.fn(async (..._args: unknown[]) => true);
const board = (more: Partial<DnD5eEncounter> = {}): DnD5eEncounter => ({
  ...state(1), phase: "setup", version: 7, campaignId: 1, name: "Ford", description: "", status: "planned", location: "", difficulty: "medium",
  createdAt: "", entities: [guard], ...more });
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const locate = vi.fn();
const view = (encounter: DnD5eEncounter, link?: BoardLink) =>
  <BoardLibrary campaignId={1} userId={22} disabled={false} prep={{ applyComposition }} encounter={encounter} link={link} locate={locate} />;

beforeEach(() => {
  sessionStorage.clear();
  applyComposition.mockReset().mockResolvedValue(true);
  locate.mockClear();
  rows = [scouts(3, 2), escort];
  server.use(
    http.get(api, () => json(rows)),
    http.get("/api/dnd5e/encounters/prep", () => json({ templates: [guard, elara(), copy(9, 10, "Scout")] })),
    http.get("/api/dnd5e/effects", () => json([])),
  );
});

async function open(encounter = board(), link?: BoardLink) {
  const user = userEvent.setup();
  const rendered = renderWithProviders(view(encounter, link));
  await user.click(await button("Encounter library"));
  return { user, show: (next: DnD5eEncounter, nextLink = link) => rendered.rerender(view(next, nextLink)) };
}

test("a use preview asks again after a change in play, and a private reminder edit alone discards nothing", async () => {
  const { user, show } = await open();
  const add = await button("Add 2 combatants");
  await waitFor(() => expect(add).toBeEnabled());
  expect(screen.getByText(/Opening roster 1 → 3/)).toBeVisible();
  show(board({ version: 8, schedule: { ...emptySchedule, edits: 1 } }));
  expect(add).toBeEnabled();
  show(board({ version: 9, schedule: { ...emptySchedule, edits: 1 }, entities: [guard, copy(2, 11, "Guard")] }));
  expect(add).toBeDisabled();
  expect(screen.getByText(/Opening roster 2 → 4/)).toBeVisible();
  await user.click(await button(/review current version/));
  expect(add).toHaveFocus();
  await user.click(add);
  // The exact version goes along, so the server refuses anything that came in between.
  await waitFor(() => expect(applyComposition.mock.calls).toEqual([[9, { id: 3, revision: 1 }]]));
  expect(await screen.findByText("Added · the board now has 2 opening")).toBeVisible();
});

test("a save keeps its answers through a private edit and has to be reviewed after a change in play", async () => {
  const posts: { selection: Record<string, unknown> }[] = [];
  server.use(http.post(api, async ({ request }) => { posts.push(await request.json() as never); return json(escort); }));
  const entities = [guard, elara(), copy(2, 10, "Scout"), copy(3, 10, "Scout")];
  const groups = [{ id: 1, name: "Escort turn", rollerId: 1, memberIds: [1, 2, 3], initiative: 0, initiativeEntered: false }];
  const plain = rosterState({ ...board(), entityStates: entities });
  const grouped = (more: Partial<DnD5eEncounter>) => board({ entities, roster: { ...plain.roster, groups }, initiativeOrder: plain.initiativeOrder,
    turnGeneration: plain.turnGeneration, ...more });
  const schedule = { ...emptySchedule, nextId: 2, reminders: [{ ...plan, id: 1, revision: 1, link: { entry: "group:1" as const, name: "Escort", memberIds: [1, 2, 3] } }] };
  const { user, show } = await open(grouped({ schedule }));
  await user.click(await button("Save from roster"));
  const save = await button("Save template");
  // The party stays out, so the shared turn and the reminder that name Elara are asked about.
  const review = within(await screen.findByRole("region", { name: "Who is left out" }));
  expect(save).toBeDisabled();
  await user.selectOptions(review.getByLabelText(/Shared turn/), "Each takes a turn of their own");
  expect(save).toBeDisabled();
  await user.selectOptions(review.getByLabelText(/Reminder/), "Keep it for 3 · Scout, 4 · Scout");
  await waitFor(() => expect(save).toBeEnabled());
  show(grouped({ version: 8, schedule: { ...schedule, edits: 1 } }));
  expect(save).toBeEnabled();
  show(grouped({ version: 9, entities: [...entities, copy(4, 11, "Guard")], schedule: { ...schedule, edits: 1 } }));
  expect(save).toBeDisabled();
  await user.click(await button(/review current version/));
  await user.click(save);
  await screen.findByText(/Saved Escort/);
  expect(posts.map(post => post.selection)).toEqual([{ encounterId: 12, expectedVersion: 9, includeInitiative: false, includeReminders: true,
    members: [0, 2, 3, 4].map(instanceId => ({ instanceId, key: "m" + instanceId })), answers: { "turn:g1": "apart", "reminder:0": "keep" } }]);
  expect(applyComposition).not.toHaveBeenCalled();
});

async function loseSave(written: boolean) {
  const posts: unknown[] = [];
  server.use(http.post(api, async ({ request }) => {
    posts.push(await request.json());
    if (posts.length > 1) return json(scouts(9, 1, { name: "Ford" }));
    if (written) rows = [...rows, scouts(8, 1, { name: "Ford" })];
    return HttpResponse.error();
  }));
  // An older entry of the same name is not mistaken for the lost one.
  rows = [scouts(3, 2, { name: "Ford" })];
  const { user } = await open();
  await user.click(await button("Save from roster"));
  await user.click(await button("Squad"));
  await user.click(screen.getByLabelText(/Guard/));
  await waitFor(() => expect(screen.getByRole("button", { name: "Save squad" })).toBeEnabled());
  await user.click(await button("Save squad"));
  return { user, posts };
}

test("a save whose answer was lost shows the entry it wrote and saves no second one", async () => {
  const { user, posts } = await loseSave(true);
  await screen.findByText(/It was saved after all/);
  expect(await button("Save squad")).toBeDisabled();
  await user.click(await button("Show the saved entry"));
  expect(await button(/^Ford1 opening · #8/)).toHaveAttribute("aria-pressed", "true");
  expect(posts).toHaveLength(1);
});

test("a save that never arrived keeps its draft to send again", async () => {
  const { user, posts } = await loseSave(false);
  await screen.findByText(/no new entry/);
  expect(screen.getByLabelText(/Guard/)).toBeChecked();
  expect(posts).toHaveLength(1);
  await user.click(await button("Save squad"));
  await screen.findByText(/Saved Ford/);
  expect(posts).toHaveLength(2);
});

async function loseEdit(stored: Partial<EncounterComposition>) {
  let puts = 0;
  server.use(http.put(api + "/3", () => {
    puts++;
    rows = [{ ...scouts(3, 2), revision: 2, ...stored }, escort];
    return HttpResponse.error();
  }));
  const { user } = await open();
  await user.click(await button("Edit"));
  const name = await screen.findByLabelText(/^Library name/);
  await user.clear(name);
  await user.type(name, "Night patrol");
  await waitFor(() => expect(screen.getByRole("button", { name: "Save library entry" })).toBeEnabled());
  await user.click(await button("Save library entry"));
  return { user, puts: () => puts };
}

test("an edit whose answer was lost is shown as saved, not as somebody else's change", async () => {
  const { user, puts } = await loseEdit({ name: "Night patrol" });
  await screen.findByText("It was saved after all.");
  expect(screen.queryByText(/This entry changed/)).toBeNull();
  expect(screen.queryByRole("button", { name: /new copy/ })).toBeNull();
  await user.click(await button("Show the saved entry"));
  expect(await button(/^Night patrol/)).toHaveAttribute("aria-pressed", "true");
  expect(await button("Add 2 combatants")).toBeVisible();
  expect(puts()).toBe(1);
});

test.each([
  ["another draft", { name: "Day patrol" }], ["a later revision", { name: "Night patrol", revision: 3 }],
])("%s found after a lost edit stays a change to review, with the draft as a new copy", async (_, stored) => {
  await loseEdit(stored);
  await screen.findByText(/This entry changed. Current revision/);
  expect(await button("Save draft as a new copy")).toBeVisible();
  expect(screen.getByLabelText(/^Library name/)).toHaveValue("Night patrol");
  expect(screen.queryByText("It was saved after all.")).toBeNull();
});

const scout = (instanceId: number) => copy(instanceId, 10, "Scout");
/** Add is pressed and its answer never comes. `read` is what the board holds once it is read again. */
async function loseAdd(from: Partial<DnD5eEncounter> = {}, kind?: string) {
  applyComposition.mockResolvedValue(false);
  const reading = Promise.withResolvers<void>();
  const link: BoardLink = { unconfirmed: () => true, reread: vi.fn(() => reading.promise), readFailed: false, syncs: 3 };
  const { user, show } = await open(board(from), link);
  if (kind) await user.click(await button(kind));
  const add = () => screen.queryByRole("button", { name: /^Add \d/ });
  await waitFor(() => expect(add()).toBeEnabled());
  await user.click(add()!);
  await waitFor(() => expect(link.reread).toHaveBeenCalledTimes(1));
  expect(await screen.findByText(/Reading the board again/)).toBeVisible();
  expect(add()).toBeDisabled();
  return { user, add, link, show, read: (more: Partial<DnD5eEncounter>, now: Partial<BoardLink> = { syncs: 4 }) => act(async () => {
    show(board({ ...from, ...more }), { ...link, ...now });
    reading.resolve();
  }) };
}

test.each([
  ["in preparation", {}, undefined, { entities: [guard, scout(2), scout(3)] }],
  ["in a running fight", { phase: "running" as const }, undefined, { entities: [guard, scout(5), scout(2)] }],
  ["from a template with reminders", {}, "Templates", { entities: [guard, elara({ instanceId: 4 }), scout(2), scout(3)],
    schedule: { ...emptySchedule, nextId: 2, reminders: [{ ...plan, id: 1, revision: 1 }] } }],
])("an addition %s whose answer was lost is found on the board and never offered again", async (_, from, kind, now) => {
  const { add, read } = await loseAdd(from, kind);
  await read({ version: 8, ...now });
  expect(await screen.findByText(/^Added · the board now has/)).toBeVisible();
  expect(add()).toBeNull();
  expect(applyComposition).toHaveBeenCalledTimes(1);
});

test.each([
  ["nothing else happened", {}, 7],
  ["a player changed something else", { version: 8, entities: [{ ...guard, currentHp: 1 }] }, 8],
])("an addition that never arrived is open again on the current version when %s", async (_, now, version) => {
  const { user, add, read } = await loseAdd();
  await read(now);
  const notice = await screen.findByText(/nothing was added. It has 1 combatant in the opening roster/);
  await waitFor(() => expect(notice).toHaveFocus());
  await waitFor(() => expect(add()).toBeEnabled());
  expect(applyComposition).toHaveBeenCalledTimes(1);
  applyComposition.mockResolvedValue(true);
  await user.click(add()!);
  await screen.findByText(/^Added/);
  expect(applyComposition.mock.lastCall).toEqual([version, { id: 3, revision: 1 }]);
});

test("someone else's addition in between leaves it open, and Add then needs a review of this board", async () => {
  const { user, add, read } = await loseAdd();
  await read({ version: 8, entities: [guard, elara({ instanceId: 2 })] });
  const notice = await screen.findByText(/cannot tell whether this entry arrived. 1 combatant is new since then/);
  expect(notice).toHaveTextContent("Ford now has 2 combatants in the opening roster");
  expect(add()).toBeDisabled();
  await user.click(await button(/review current version/));
  expect(add()).toBeEnabled();
  expect(notice).toBeVisible();
  expect(applyComposition).toHaveBeenCalledTimes(1);
});

test("Add stays closed until the board could be read again", async () => {
  const { user, add, show, link, read } = await loseAdd();
  await read({}, { readFailed: true, reread: async () => show(board(), { ...link, syncs: 4 }) });
  await screen.findByText(/could not be read again/);
  expect(add()).toBeDisabled();
  // Another entry waits for the same board, and says so.
  await user.click(await button("Templates"));
  expect(screen.getByText(/could not be read again/)).toBeVisible();
  expect(add()).toBeDisabled();
  await user.click(await button("Squads"));
  await user.click(await button("Read it again"));
  await screen.findByText(/nothing was added/);
  await waitFor(() => expect(add()).toBeEnabled());
  expect(applyComposition).toHaveBeenCalledTimes(1);
});

test("entries of one name are chosen, used and answered by their own ID", async () => {
  rows = [scouts(3, 2), scouts(4, 1), { ...escort, name: "Patrol", kind: "squad", reminders: undefined }];
  const { user } = await open();
  await user.click(await button(/^Patrol1 opening · #4/));
  await waitFor(() => expect(screen.getByRole("button", { name: "Add 1 combatant" })).toBeEnabled());
  await user.click(await button("Add 1 combatant"));
  await waitFor(() => expect(applyComposition.mock.calls).toEqual([[7, { id: 4, revision: 1 }]]));
});

test("a double click or held Enter adds once and never presses what takes the button's place", async () => {
  const answer = Promise.withResolvers<boolean>();
  applyComposition.mockReturnValue(answer.promise);
  const { show } = await open();
  const add = await button("Add 2 combatants");
  await waitFor(() => expect(add).toBeEnabled());
  fireEvent.click(add, { detail: 1 });
  fireEvent.click(add, { detail: 2 });
  await waitFor(() => expect(applyComposition).toHaveBeenCalledTimes(1));
  show(board({ version: 8 }));
  await act(async () => answer.resolve(true));
  const back = await button("Back to library");
  fireEvent.click(back, { detail: 2 });
  expect(fireEvent.keyDown(back, { key: "Enter", repeat: true })).toBe(false);
  expect(await screen.findByText(/^Added/)).toBeVisible();
  expect(applyComposition).toHaveBeenCalledTimes(1);
});

test("a double click or held Enter saves once", async () => {
  let posts = 0;
  const answer = Promise.withResolvers<void>();
  server.use(http.post(api, async () => { posts++; await answer.promise; return json(scouts(9, 1)); }));
  const { user } = await open();
  await user.click(await button("Save from roster"));
  const save = await button("Save template");
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save, { detail: 1 });
  fireEvent.click(save, { detail: 2 });
  expect(fireEvent.keyDown(screen.getByLabelText(/^Library name/), { key: "Enter", repeat: true })).toBe(false);
  await waitFor(() => expect(posts).toBe(1));
  await act(async () => answer.resolve());
  await screen.findByText(/Saved Patrol/);
  expect(posts).toBe(1);
  expect(applyComposition).not.toHaveBeenCalled();
});

test("a chosen entry stays while the library cannot be read, and Add waits for it", async () => {
  rows = [scouts(3, 2), scouts(4, 1, { name: "Watch" })];
  const { user } = await open();
  await user.click(await button(/^Watch/));
  await waitFor(() => expect(screen.getByRole("button", { name: "Add 1 combatant" })).toBeEnabled());
  server.use(http.get(api, () => apiError(500, "Library unavailable")));
  await user.click(await button("Refresh"));
  await screen.findByText(/Library unavailable/);
  expect(await button(/^Watch/)).toHaveAttribute("aria-pressed", "true");
  expect(await button("Add 1 combatant")).toBeDisabled();
  const slow = Promise.withResolvers<void>();
  server.use(http.get(api, async () => { await slow.promise; return json(rows); }));
  await user.click(await button("Retry"));
  expect(await button(/^Watch/)).toHaveAttribute("aria-pressed", "true");
  expect(await button("Add 1 combatant")).toBeDisabled();
  await act(async () => slow.resolve());
  await waitFor(() => expect(screen.getByRole("button", { name: "Add 1 combatant" })).toBeEnabled());
  expect(applyComposition).not.toHaveBeenCalled();
});

test.each([
  ["in the opening roster", {}], ["hidden, in the opening roster", { hidden: true }],
  ["in Reserves", { inReserve: true }], ["in the Grave", { inGrave: true }],
])("a player character who is already %s is named with the way there, and nothing is added", async (where, place) => {
  const { user } = await open(board({ entities: [guard, elara(place)] }));
  await user.click(await button("Templates"));
  await screen.findByText("Already in Ford · Elara");
  expect(screen.getByText(`Elara is ${where}.`)).toBeVisible();
  expect(await button("Add 3 combatants")).toBeDisabled();
  await user.click(await button("Find Elara"));
  expect(locate).toHaveBeenCalledWith(1);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(applyComposition).not.toHaveBeenCalled();
});

test("a player character who arrives after the preview stops the use, until the entry goes without them", async () => {
  const { user, show } = await open();
  await user.click(await button("Templates"));
  const add = await button("Add 3 combatants");
  await waitFor(() => expect(add).toBeEnabled());
  // The refusal of the server comes first, then the operation that brought Elara.
  applyComposition.mockResolvedValueOnce(false);
  show(board(), { unconfirmed: () => false, reread: async () => {}, readFailed: false, syncs: 0, problem: "Elara is already in this encounter." });
  await user.click(add);
  await screen.findByText(/Nothing was added.*Elara is already in this encounter/);
  show(board({ version: 8, entities: [guard, elara()] }));
  await screen.findByText("Already in Ford · Elara");
  await user.click(await button(/review current version/));
  expect(add).toBeDisabled();

  const puts: unknown[] = [];
  const without: EncounterComposition = { ...escort, revision: 3, members: escort.members.slice(1), groups: [{ ...escort.groups![0], rollerKey: "b" }],
    effects: [{ ...escort.effects![0], source: "manual" }], reminders: [plan] };
  server.use(http.put(api + "/7", async ({ request }) => {
    puts.push(await request.json());
    rows = [without];
    return json(without);
  }));
  await user.click(await button("Edit"));
  await user.click(await button("Leave out Elara"));
  const save = await button("Save library entry");
  const review = within(screen.getByRole("region", { name: "Who is left out" }));
  expect(review.getAllByRole("combobox")).toHaveLength(3);
  for (const [question, answer] of [[/Shared turn/, /copy 2 rolls/], [/Bless/, "Keep it without a source"], [/Reminder/, "Keep it without the link"]] as const) {
    expect(save).toBeDisabled();
    await user.selectOptions(review.getByLabelText(question), review.getByRole("option", { name: answer }));
  }
  await waitFor(() => expect(save).toBeEnabled());
  await user.click(save);
  await screen.findByText(/Saved Escort · revision 3/);
  expect(puts).toEqual([{ revision: 2, patch: { members: without.members, groups: without.groups, effects: without.effects, reminders: [plan] } }]);
  await waitFor(() => expect(screen.getByRole("button", { name: "Add 2 combatants" })).toBeEnabled());
  await user.click(await button("Add 2 combatants"));
  await screen.findByText(/^Added/);
  expect(applyComposition.mock.calls).toEqual([[7, { id: 7, revision: 2 }], [8, { id: 7, revision: 3 }]]);
});

test("a running fight says before Add that planned reminders stay out, and a full schedule refuses them", async () => {
  const { user, show } = await open(board({ phase: "running" }));
  await user.click(await button("Templates"));
  expect(await screen.findByText(/1 planned reminder of this template stays out/)).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Add 3 combatants" })).toBeEnabled());
  const reminders = Array.from({ length: 200 }, (_, i) => ({ ...plan, id: i + 1, revision: 1 }));
  show(board({ version: 8, schedule: { ...emptySchedule, reminders, edits: 1 } }));
  expect(await screen.findByText(/holds up to 200 reminders/)).toBeVisible();
  expect(await button("Add 3 combatants")).toBeDisabled();
});
