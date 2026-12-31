import { flipSpend, type SpendMark } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { EncounterReactions } from "shared/DTO/pcSheets/reactions.js";
import type { PcSheet, PcSpellId } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { reportSessionRefused } from "src/api/sessionRefused.js";
import { pcCastChoices } from "src/pages/Compendium/components/pcSheet/play/CastPopover.js";
import { getActiveQueryClient } from "src/QueryProvider.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { NERIS_IDS, nerisVoss } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";
import { CreatureReader } from "../../LiveEncounter/CreatureReader/CreatureReader.js";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import { refreshDnD5eEncounterTemplates } from "../../../../services/dnd5e/entityTemplateCache.js";
import { state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { fighter, neris, NERIS, ReactionBoard, reactiveNeris, SPENT, summaryOf } from "./reactionBoard.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const gm = testUser({ id: 1, isGm: true });
const player = testUser({ id: 2, username: "player", isGm: false });
let answer: () => Response | Promise<Response>;
let asked: string[];
let sheet: PcSheet;
let writes: string[];

const socket = () => fakeSocket("/encounter");
const give = (summary: EncounterReactions) => { answer = () => json({ ...summary }); };

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
  asked = [];
  writes = [];
  sheet = reactiveNeris();
  give(summaryOf(sheet));
  server.use(
    http.get("/api/dnd5e/encounters/:id/reactions", ({ request }) => { asked.push(new URL(request.url).search); return answer(); }),
    http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(sheet)),
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.patch("*", ({ request }) => { writes.push(request.url); return json({}); }),
    http.post("/api/dnd5e/entities/:id/pc-sheet/*", ({ request }) => { writes.push(request.url); return json({}); }),
  );
  socket().autoAck("pc-sheet:watch", () => ({ success: true }));
});
afterEach(() => {
  vi.useRealTimers();
  resetFakeSockets();
});

const row = (id: number) => document.querySelector<HTMLElement>(`[data-roster-member="${id}"]`)!;
const mark = (id = 0) => within(row(id)).getByRole("button", { name: /^Reaction (ready|spent)/ });
const isNamed = (id = 0) => mark(id).getAttribute("aria-haspopup") === "dialog";
const preview = () => screen.queryByRole("dialog", { name: /^Reactions of/ });
const marking = () => {
  const sent = vi.fn(async (_mark: SpendMark) => true);
  const targets = { ids: [], allows: () => true, selected: [], members: [], draft: undefined, toggle: vi.fn(), replace: vi.fn(), begin: vi.fn(),
    mark: sent, reread: vi.fn(), seen: { version: 0, play: 0 }, scope: "s" };
  return { sent, targets: targets as unknown as CombatTargets, spies: targets };
};

async function board(entities: DnD5eEntity[] = [neris()], extra: Partial<React.ComponentProps<typeof ReactionBoard>> = {}, user = gm) {
  const view = renderWithProviders(<ReactionBoard entities={entities} {...extra} />, { user });
  await waitFor(() => expect(row(entities[0].instanceId)).not.toBeNull());
  const show = (next: DnD5eEntity[], props = extra) => view.rerender(<ReactionBoard entities={next} {...props} />);
  return { user: userEvent.setup(), show, ...view };
}
/** Holds time after the answer is in, so the delay before a preview is exact. */
function clock() {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  return (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
}

test("the GM sees names of every answered character; nobody else learns that a mark has more behind it", async () => {
  give({ characters: [...summaryOf(sheet).characters, { entityId: 301, reactions: [{ key: "x", name: "Absorb Elements", shown: true, costs: [] }] }] });
  const first = await board([neris(), fighter(1), fighter(2)]);
  await waitFor(() => expect(isNamed()).toBe(true));
  expect(isNamed(1)).toBe(true);
  expect(isNamed(2)).toBe(false);
  first.unmount();

  // A player who may read a companion's sheet still gets the plain mark there: only their own opens.
  await board([neris(), fighter(1), fighter(2)], { controls: [0] }, player);
  await waitFor(() => expect(isNamed()).toBe(true));
  const companion = within(row(1)).getByRole("img", { name: "Reaction ready" });
  const unnamed = within(row(2)).getByRole("img", { name: "Reaction ready" });
  expect(companion.outerHTML).toBe(unnamed.outerHTML);
  expect(document.body.textContent).not.toContain("Absorb Elements");
});

test("a resting pointer previews three names with their costs and the true count, and reading them sends nothing", async () => {
  const { sent, targets, spies } = marking();
  await board([neris()], { list: { targets } });
  await waitFor(() => expect(isNamed()).toBe(true));
  const pass = clock();
  fireEvent.pointerEnter(mark());
  pass(419);
  expect(preview()).toBeNull();
  pass(1);
  const lines = within(preview()!).getAllByRole("listitem").map(item => item.textContent);
  // Riposte is hidden by the player, so it stands last, and still counts.
  expect(lines).toEqual(["ShieldSpell slot", "Intercept", "Ward"]);
  expect(within(preview()!).getByRole("button")).toHaveTextContent("All 5 reactions in Play");
  // Moving into the preview keeps it; leaving both closes it.
  fireEvent.pointerLeave(mark());
  pass(100);
  fireEvent.pointerEnter(preview()!);
  pass(1000);
  expect(preview()).not.toBeNull();
  fireEvent.pointerLeave(preview()!);
  pass(180);
  expect(preview()).toBeNull();
  expect([sent, spies.toggle, spies.replace, spies.begin].map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0]);
  expect(writes).toEqual([]);
});

test("a press before the wait ends marks once and opens nothing; a held key or a second press adds no mark", async () => {
  const { sent, targets } = marking();
  await board([neris()], { list: { targets } });
  await waitFor(() => expect(isNamed()).toBe(true));
  const pass = clock();
  fireEvent.pointerEnter(mark());
  pass(200);
  fireEvent.click(mark(), { detail: 1 });
  await act(async () => { await vi.advanceTimersByTimeAsync(50); });
  fireEvent.click(mark(), { detail: 2 });
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(preview()).toBeNull();
  expect(sent.mock.calls).toEqual([[flipSpend({}, neris(), "reaction")]]);
  mark().focus();
  expect(fireEvent.keyDown(mark(), { key: "Enter", repeat: true })).toBe(false);
  expect(sent).toHaveBeenCalledTimes(1);
});

test("a mark and its undo keep the diamond, crossed only while spent", async () => {
  const { show } = await board();
  await waitFor(() => expect(isNamed()).toBe(true));
  const ready = mark().innerHTML;
  show([neris()], { encounter: SPENT });
  expect(isNamed()).toBe(true);
  expect(mark()).toHaveAccessibleName("Reaction spent. Mark ready");
  expect(mark().innerHTML).not.toBe(ready);
  show([neris()]);
  expect(mark().innerHTML).toBe(ready);
});

test("Arrow Down opens the preview for the keyboard, and Escape gives the mark its focus back", async () => {
  const { user } = await board();
  await waitFor(() => expect(isNamed()).toBe(true));
  mark().focus();
  await user.keyboard("{ArrowDown}");
  expect(within(preview()!).getByRole("button")).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(preview()).toBeNull();
  expect(mark()).toHaveFocus();
  expect(writes).toEqual([]);
});

test("a board or sheet change under an open preview updates it in place and never moves the keyboard", async () => {
  const { user, show } = await board([neris(), fighter(1)]);
  await waitFor(() => expect(isNamed()).toBe(true));
  mark().focus();
  await user.keyboard("{ArrowDown}");
  const button = within(preview()!).getByRole("button");
  show([fighter(1, { currentHp: 3 }), neris({ currentHp: 1 })], { encounter: SPENT });
  expect(button).toHaveFocus();
  expect(preview()).toHaveTextContent("Reaction used");
  give(summaryOf(reactiveNeris({}, { features: [] })));
  act(() => socket().serverEmit("encounter:reactionsChanged"));
  await waitFor(() => expect(button).toHaveTextContent(/^Reactions in Play/));
  expect(button).toHaveFocus();
  // Access that ends takes the names away and hands focus to the plain mark.
  answer = () => HttpResponse.json({ message: "No Ward here" }, { status: 404 });
  act(() => socket().serverEmit("encounter:reactionsChanged"));
  await waitFor(() => expect(preview()).toBeNull());
  expect(isNamed()).toBe(false);
  expect(mark()).toHaveFocus();
  expect(JSON.stringify(getActiveQueryClient().getQueryCache().getAll().map(query => [query.queryKey, query.state.data, query.state.error])
    .filter(([key]) => (key as string[]).includes("reactions")))).not.toMatch(/Ward|Shield/);
});

test("an open target draft closes the preview and offers none", async () => {
  const { targets } = marking();
  const { user, show } = await board([neris()], { list: { targets } });
  await waitFor(() => expect(isNamed()).toBe(true));
  mark().focus();
  await user.keyboard("{ArrowDown}");
  expect(preview()).not.toBeNull();
  show([neris()], { list: { targets: { ...targets, draft: { kind: "damage" } } as unknown as CombatTargets } });
  expect(preview()).toBeNull();
  fireEvent.keyDown(mark(), { key: "ArrowDown" });
  expect(preview()).toBeNull();
});

test("a failed or slow reread keeps the names, and a rejoin or a new controller asks again", async () => {
  await board();
  await waitFor(() => expect(isNamed()).toBe(true));
  answer = () => HttpResponse.json({ message: "down" }, { status: 503 });
  act(() => socket().serverEmit("encounter:reactionsChanged"));
  await waitFor(() => expect(asked).toHaveLength(2));
  expect(isNamed()).toBe(true);
  // A dropped connection asks nothing by itself: the join that follows does.
  act(() => socket().serverDisconnect());
  expect(asked).toHaveLength(2);
  give({ characters: [] });
  await act(() => refreshDnD5eEncounterTemplates(getActiveQueryClient(), state(0)));
  await waitFor(() => expect(isNamed()).toBe(false));
  expect(asked).toEqual(Array(3).fill("?campaignId=11"));
});

test("names read by one sign-in are gone for the next account on the same page", async () => {
  const first = await board();
  await waitFor(() => expect(isNamed()).toBe(true));
  const client = first.queryClient;
  first.unmount();
  await waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ["encounters", "dnd5e", "reactions"] })).toHaveLength(0));
});

test("a session checked again asks again: what one refused read took away returns", async () => {
  await board();
  await waitFor(() => expect(isNamed()).toBe(true));
  answer = () => HttpResponse.json({ message: "Unauthorized" }, { status: 401 });
  act(() => socket().serverEmit("encounter:reactionsChanged"));
  await waitFor(() => expect(isNamed()).toBe(false));
  give(summaryOf(sheet));
  act(() => reportSessionRefused());
  await waitFor(() => expect(isNamed()).toBe(true));
});

test("nothing is asked for or named before the fight runs", async () => {
  await board([neris()], { encounter: { phase: "setup" } });
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 50); }));
  expect(asked).toEqual([]);
  expect(document.querySelector("[aria-haspopup='dialog'][data-reaction]")).toBeNull();
});

test("presses inside the preview reach no row, and leaving it by keyboard closes it", async () => {
  const { sent, targets, spies } = marking();
  const select = vi.fn();
  // The preview is drawn at the end of the page, yet React hands its events to the row and all around it.
  const around = { onClick: vi.fn(), onContextMenu: vi.fn(), onKeyDown: vi.fn() };
  renderWithProviders(<div {...around}><ReactionBoard entities={[neris(), fighter(1)]} list={{ targets, onSelectEntity: select }} /></div>, { user: gm });
  const user = userEvent.setup();
  await waitFor(() => expect(row(0)).not.toBeNull());
  await waitFor(() => expect(isNamed()).toBe(true));
  mark().focus();
  await user.keyboard("{ArrowDown}");
  const line = within(preview()!).getByText("Shield");
  around.onKeyDown.mockClear();
  fireEvent.click(line);
  fireEvent.contextMenu(line);
  fireEvent.keyDown(within(preview()!).getByRole("button"), { key: " " });
  expect([sent, spies.toggle, spies.replace, select, ...Object.values(around)].map(spy => spy.mock.calls.length)).toEqual(Array(7).fill(0));
  expect(preview()).not.toBeNull();
  act(() => mark(1).focus());
  expect(preview()).toBeNull();
  expect(mark(1)).toHaveFocus();
});

test.each([["GM", undefined, gm, true], ["controller", [0, 4], player, false]] as const)(
  "a creature's printed reactions are named to a %s: %s", async (_who, controls, viewer, named) => {
    const captain = fighter(4, { name: "Captain", role: "creature", affiliation: "enemy", actions: [{ name: "Parry", description: "", actionType: "reaction" }] });
    await board([neris(), captain], { controls }, viewer);
    // The answer for their own character is in, so nothing is still on its way.
    await waitFor(() => expect(isNamed()).toBe(true));
    expect(isNamed(4)).toBe(named);
  });

test("a creature's printed reactions open its stat block's reactions for the GM", async () => {
  const captain = fighter(4, { name: "Captain", role: "creature", affiliation: "enemy", actions: [
    { name: "Parry", description: "Adds 2 to AC.", actionType: "reaction" }, { name: "Sword", description: "", actionType: "action" }] });
  const open = vi.fn();
  renderWithProviders(<div {...{ role: "region" }} aria-label="Reader"><CreatureReader entity={captain} /></div>, { user: gm });
  const { user } = await board([captain, fighter(5, { role: "creature", affiliation: "enemy" })], { list: { onOpenReactions: open } });
  expect(isNamed(4)).toBe(true);
  expect(isNamed(5)).toBe(false);
  mark(4).focus();
  await user.keyboard("{ArrowDown}");
  expect(within(preview()!).getAllByRole("listitem").map(item => item.textContent)).toEqual(["Parry"]);
  await user.click(within(preview()!).getByRole("button", { name: /Reactions in the stat block/ }));
  expect(open.mock.calls).toEqual([[4]]);
  expect(document.activeElement).toHaveTextContent(/^Reactions.*Parry/);
});

const group = () => screen.findByRole("group", { name: "Reaction actions" });
const names = async () => within(await group()).queryAllByRole("listitem").filter(item => item.parentElement?.matches("ul")).map(item =>
  within(item).getAllByRole("button")[0].textContent);

test("All reactions in Play opens that reader at the full group for a look, without a write, and the next visit starts folded", async () => {
  const { user } = await board([neris(), fighter(1)]);
  await waitFor(() => expect(isNamed()).toBe(true));
  mark().focus();
  await user.keyboard("{ArrowDown}{Enter}");
  expect(await group()).toHaveFocus();
  expect(await names()).toEqual(["Shield", "Riposte", "Intercept", "Ward", "Ward"]);
  const toggle = within(await group()).getByRole("button", { name: "Show fewer reactions" });
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  await user.click(toggle);
  expect(await names()).toEqual(["Shield", "Intercept", "Ward", "Ward"]);
  expect(within(await group()).getByRole("button", { name: "Show all 5 reactions" })).toBeInTheDocument();
  expect(writes).toEqual([]);
  // From another tab of the same reader it returns to Play.
  await user.click(screen.getByRole("tab", { name: "Gear" }));
  mark().focus();
  await user.keyboard("{ArrowDown}{Enter}");
  expect(await group()).toHaveFocus();
  expect(await names()).toHaveLength(5);
  await user.click(screen.getByRole("tab", { name: "Gear" }));
  await user.click(screen.getByRole("tab", { name: "Play" }));
  expect(await names()).toHaveLength(4);
});

test("with every reaction hidden the group and its count stay, and two shown ones share one counter beside the one under Limited uses", async () => {
  sheet = reactiveNeris({}, { playChoices: { actions: { riposte: false, intercept: false, ward: false, "warding-two": false,
    [`spell:${NERIS_IDS.wizardSource}:${NERIS_IDS.shield}`]: false } } });
  const { user } = await board([neris()], { opened: 0 });
  expect(await names()).toEqual([]);
  await user.click(within(await group()).getByRole("button", { name: "Show all 5 reactions" }));
  expect(await names()).toHaveLength(5);
  expect(within(await group()).getAllByRole("group", { name: /Magical Cunning/ })).toHaveLength(1);
  expect(screen.getAllByRole("group", { name: /Magical Cunning/ })).toHaveLength(2);
});

test("what is left shows only from the open, current sheet and goes at once with the connection", async () => {
  const { user } = await board([neris()], { opened: 0 });
  await group();
  await waitFor(() => expect(isNamed()).toBe(true));
  mark().focus();
  await user.keyboard("{ArrowDown}");
  expect(within(preview()!).getAllByRole("listitem")[0]).toHaveTextContent("ShieldSpell slot");
  // The last slots are spent elsewhere: the reader learns it, and so does the preview.
  sheet = reactiveNeris({ play: { ...sheet.play, spent: { "slot:1": 4, "slot:2": 3, [`pact:${NERIS_IDS.warlock}`]: 2 } } });
  sheet = { ...sheet, revisions: { ...sheet.revisions, play: sheet.revisions.play + 1 } };
  act(() => socket().serverEmit("pc-sheet:changed", { reason: "sheet" }));
  await waitFor(() => expect(within(preview()!).getAllByRole("listitem")[0]).toHaveTextContent("No slots"));
  // While the names themselves cannot be read again, nothing is said about what is left either.
  answer = () => HttpResponse.json({ message: "down" }, { status: 503 });
  act(() => socket().serverEmit("encounter:reactionsChanged"));
  await waitFor(() => expect(asked).toHaveLength(2));
  expect(preview()).not.toHaveTextContent("No slots");
  give(summaryOf(sheet));
  act(() => socket().serverEmit("encounter:reactionsChanged"));
  await waitFor(() => expect(preview()).toHaveTextContent("No slots"));
  act(() => socket().serverDisconnect());
  expect(preview()).not.toHaveTextContent("No slots");
  expect(preview()).toHaveTextContent("Shield");
});

test("a controller's own preview opens their sheet at the reactions", async () => {
  const { user } = await board([neris()], { controls: [0] }, player);
  await waitFor(() => expect(isNamed()).toBe(true));
  mark().focus();
  await user.keyboard("{ArrowDown}{Enter}");
  expect(await group()).toHaveFocus();
  expect(await names()).toHaveLength(5);
  expect(sheet.entity.templateId).toBe(NERIS);
});

test("a reader that React mounts twice still answers the request it was opened for", async () => {
  const user = userEvent.setup();
  renderWithProviders(<StrictMode><ReactionBoard entities={[neris()]} /></StrictMode>, { user: gm });
  await waitFor(() => expect(isNamed()).toBe(true));
  mark().focus();
  await user.keyboard("{ArrowDown}{Enter}");
  await waitFor(async () => expect(await group()).toHaveFocus());
  expect(await names()).toHaveLength(5);
});

test("a spell's cost names the slot that can pay, as Play's cast choice does", () => {
  const warlockSource = nerisVoss.build.spellSources.find(source => source.classId === NERIS_IDS.warlock)!;
  const rebuke = { ...warlockSource.spells[0], id: "rebuke" as PcSpellId, name: "Hellish Rebuke", level: 1, availability: "alwaysPrepared",
    details: { castingTime: "1 reaction", range: "60 ft", components: "V, S", duration: "Instantaneous", concentration: false, paragraphs: [] },
  } as (typeof warlockSource.spells)[number];
  const spellSources = [{ ...warlockSource, spells: [rebuke] }];
  const costs = (character: PcSheet) => summaryOf(character).characters[0].reactions.find(({ name }) => name === "Hellish Rebuke")!.costs;
  const both = reactiveNeris({}, { spellSources });
  expect(costs(both)).toEqual(["Spell slot"]);
  const warlock = reactiveNeris({}, { spellSources, classes: nerisVoss.build.classes.filter(entry => entry.id === NERIS_IDS.warlock) });
  expect(costs(warlock)).toEqual([pcCastChoices(warlock, warlockSource.id, rebuke.id)[0].label]);
  expect(costs(warlock)[0]).toMatch(/^Pact Magic/);
  // A feat's own slot pays for its spell alone, or beside the character's others.
  const withFeat = (character: PcSheet, pools = character.calculated.pools): PcSheet => ({ ...character, calculated: { ...character.calculated,
    pools: [...pools, { ...pools[0], kind: "manual", label: "Ember Gift (level 3)", slotLevel: 3, slotFor: [rebuke.id] }] } });
  expect(costs(withFeat(warlock))).toEqual(["Spell slot"]);
  expect(costs(withFeat(warlock, warlock.calculated.pools.filter(pool => pool.slotLevel === undefined)))).toEqual(["Ember Gift (level 3)"]);
});
