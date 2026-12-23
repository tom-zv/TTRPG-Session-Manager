import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { PrepPick } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { PREP_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/prepApi.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { Builder } from "./Builder.js";

const board: DnD5eEncounter = {
  ...state(0), phase: "setup", campaignId: 1, name: "Test", description: "", status: "planned",
  location: "", difficulty: "medium", createdAt: "", entities: [],
};
const template = (templateId: number, name: string, more: Partial<EncounterPrepTemplate> = {}): EncounterPrepTemplate => ({
  templateId, name, source: "MM", imported: true, locallyEdited: false, role: "creature", hp: 8, hpFormula: "2d6", dexterity: 12,
  cr: "1/2", pcLevel: null, partyMember: false, size: "medium", creatureType: "humanoid", featuredNpc: false, ...more,
});
const pc = (templateId: number, name: string) => template(templateId, name, { role: "pc", source: "homebrew", imported: false, partyMember: true, cr: null, pcLevel: 4, hpFormula: null, creatureType: null });
const captain = template(1, "Captain", { cr: "4", hp: 50, dexterity: 14 });
const scout = template(2, "Scout");
const goblin = template(3, "Goblin", { cr: "1/4" });
const mira = pc(4, "Mira");

/** What the picker asks the server for besides its list. */
const details: number[] = [];
let offered: EncounterPrepTemplate[] | undefined;
beforeEach(() => {
  localStorage.clear();
  details.length = 0;
  offered = [captain, scout, goblin, mira];
  server.use(
    http.get("/api/dnd5e/encounters/prep", () => offered ? json({ campaignId: 1, templates: offered }) : apiError(500, "Prep down")),
    http.post("/api/dnd5e/entities/batch", async ({ request }) => {
      const { entityIds: ids } = await request.json() as { entityIds: number[] };
      details.push(...ids);
      return json({ entities: ids.flatMap(id => offered?.find(item => item.templateId === id) ?? []).map(item => ({ ...item, ac: 13, speeds: { walk: 30 },
        alignment: "neutral", abilityScores: { str: 10, dex: 12, con: 10, int: 10, wis: 10, cha: 10 } })) });
    }),
  );
});

type Added = (version: number, picks: PrepPick[]) => Promise<boolean>;
async function open(encounter = board, add = vi.fn<Added>(async () => true)) {
  const close = vi.fn(), park = vi.fn(), locate = vi.fn();
  const view = (shown: DnD5eEncounter, more: { settlingParty?: boolean; disabled?: boolean } = {}) =>
    <Builder campaignId={1} userId={1} disabled={false} encounter={shown} add={add} close={close} park={park} locate={locate} {...more} />;
  const { rerender, queryClient } = renderWithProviders(view(encounter), { user: testUser() });
  const user = userEvent.setup();
  await waitFor(() => expect(search()).toHaveFocus());
  return { user, add, close, park, locate, queryClient, show: (...args: Parameters<typeof view>) => rerender(view(...args)) };
}
const search = () => screen.getByRole("searchbox", { name: "Search by name" });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const rows = () => within(screen.getByRole("region", { name: "Search results" })).queryAllByRole("listitem")
  .map(row => within(row).getAllByRole("button")[0].querySelector("strong")!.textContent);
const current = () => within(screen.getByRole("region", { name: "Search results" })).getByRole("button", { pressed: true });
const loaded = () => screen.findByRole("button", { name: /^Pick one Scout/ });
const entry = (name: RegExp) => within(screen.getByRole("region", { name }));
const options = (user: ReturnType<typeof userEvent.setup>) => user.click(button(/^Picks & options/));

test("captain and eight shared scouts are nine members with two turns in one addition", async () => {
  const { user, add, close } = await open();
  await user.click(await screen.findByRole("button", { name: /^Pick one Captain/ }));
  await user.click(await loaded());
  const count = screen.getByRole("textbox", { name: /^Quantity for Scout/ });
  await user.clear(count);
  await user.type(count, "8");
  await options(user);
  await user.selectOptions(screen.getByLabelText("Turns"), "One shared turn");
  expect(screen.getByRole("heading", { name: "9 picked" }).parentElement).toHaveTextContent("2 turns");
  expect(add).not.toHaveBeenCalled();
  await user.click(button("Add 9 to roster"));
  expect(add).toHaveBeenCalledOnce();
  const [version, picks] = add.mock.calls[0];
  expect(version).toBe(board.version);
  expect(picks.map(pick => pick.templateId)).toEqual([1, ...Array.from({ length: 8 }, () => 2)]);
  expect(picks.map(pick => pick.group?.kind)).toEqual([undefined, "new", ...Array.from({ length: 7 }, () => "same")]);
  // Nobody has a score unless the GM asks for one.
  expect(picks.every(pick => pick.initiative === undefined && pick.hp === "average")).toBe(true);
  expect(close).toHaveBeenCalledOnce();
});

test("a split keeps the first group’s zero, moves the last copies with their labels and starts the new group blank", async () => {
  const { user, add } = await open();
  await user.click(await loaded());
  const count = screen.getByRole("textbox", { name: /^Quantity for Scout/ });
  await user.clear(count);
  await user.type(count, "8");
  await options(user);
  await user.selectOptions(screen.getByLabelText("Turns"), "One shared turn");
  await user.selectOptions(screen.getByLabelText("Initiative"), "Enter");
  await user.type(screen.getByLabelText("Initiative total"), "0");
  await user.click(button("Names & labels"));
  await user.type(screen.getAllByLabelText("GM-only label")[6], "East lookout");
  await user.click(button("Split off…"));
  const moving = screen.getByLabelText("Copies to split off");
  await user.clear(moving);
  await user.type(moving, "8");
  expect(button("Split off")).toBeDisabled();
  await user.clear(moving);
  await user.type(moving, "2");
  await user.click(button("Split off"));
  const reserve = entry(/^Scout · Reserves/);
  expect(reserve.getByLabelText("Initiative")).toHaveDisplayValue("Blank");
  await user.selectOptions(reserve.getByLabelText("Initiative"), "Enter");
  expect(button("Add 8 combatants")).toBeDisabled();
  await user.type(reserve.getByLabelText("Initiative total"), "12");
  await user.click(button("Add 8 combatants"));
  const picks = add.mock.calls[0][1];
  expect(picks.map(pick => pick.inReserve)).toEqual([...Array(6).fill(false), true, true]);
  expect(picks.map(pick => pick.initiative)).toEqual([0, ...Array(5).fill(undefined), 12, undefined]);
  expect(picks.map(pick => pick.privateLabel)).toEqual([...Array(6).fill(undefined), "East lookout", undefined]);
  expect(picks[7].group).toEqual({ kind: "same", pickIndex: 6 });
});

test("Enter in the search picks a sole result or the row the GM went to, never one of several", async () => {
  const { user, add } = await open();
  await loaded();
  await user.type(search(), "{Enter}");
  expect(button("Add to roster")).toBeDisabled();
  await user.type(search(), "sco{Enter}");
  expect(button("Add 1 to roster")).toBeEnabled();
  await user.clear(search());
  await user.keyboard("{Enter}");
  expect(button("Add 1 to roster")).toBeEnabled();
  await user.keyboard("{ArrowDown}{Enter}");
  expect(current()).toHaveTextContent("Goblin");
  expect(button("Add 2 to roster")).toBeEnabled();
  expect(search()).toHaveFocus();
  expect(add).not.toHaveBeenCalled();
});

test("filters show while folded, narrow by either role and clear without the text or the picks", async () => {
  offered = [template(1, "Mimic", { tacticalRoles: ["Ambusher", "Controller"] }), template(2, "Wolf"),
    template(3, "Medusa", { tacticalRoles: ["Controller"], cr: "6" }), mira];
  const { user } = await open();
  await user.click(await screen.findByRole("button", { name: /^Pick one Wolf/ }));
  await user.type(search(), "m");
  await user.click(button(/^Filters/));
  await user.selectOptions(screen.getByLabelText(/^Tactical role/), "Controller");
  expect(rows()).toEqual(["Medusa", "Mimic"]);
  await user.selectOptions(screen.getByLabelText("Minimum CR"), "6");
  expect(rows()).toEqual(["Medusa"]);
  await user.click(button(/^Filters/));
  expect(screen.queryByLabelText("Minimum CR")).not.toBeVisible();
  expect(screen.getByText("Controller · CR ≥ 6")).toBeVisible();
  await user.click(button("Clear filters"));
  expect(rows()).toEqual(["Medusa", "Mimic", "Mira"]);
  expect(search()).toHaveValue("m");
  expect(button("Add 1 to roster")).toBeEnabled();
});

test("only an accepted addition is remembered, and the next opening leads with it on an empty search", async () => {
  const first = await open(board, vi.fn<Added>(async () => false));
  await first.user.click(await loaded());
  await first.user.click(button("Add 1 to roster"));
  expect(await screen.findByText(/Nothing was added/)).toBeVisible();
  expect(localStorage.getItem("encounter.recent.1.1")).toBeNull();
  first.add.mockResolvedValue(true);
  await first.user.click(button("Add 1 to roster"));
  await waitFor(() => expect(first.close).toHaveBeenCalled());
  expect(JSON.parse(localStorage.getItem("encounter.recent.1.1")!)).toEqual([2]);
});

test("recent additions that are no longer offered are left out", async () => {
  localStorage.setItem("encounter.recent.1.1", "[99,3]");
  await open();
  await loaded();
  expect(screen.getByRole("heading", { name: "Recently added" })).toBeVisible();
  expect(rows()).toEqual(["Goblin", "Captain", "Mira", "Scout"]);
});

test("a character shows its summary without its sheet being read, and one already here is found instead of picked", async () => {
  const member = { ...entity({ instanceId: 0, templateId: 4, inReserve: true }), name: "Mira", role: "pc", source: "homebrew", abilityScores: { dex: 12 } };
  const here = { ...board, nextInstanceId: 1, entities: [member] as unknown as DnD5eEncounter["entities"] };
  const { user, locate, park, close, show } = await open();
  await loaded();
  // A creature's stat block is read for the row in focus.
  await waitFor(() => expect(details).toContain(1));
  await user.type(search(), "mira");
  expect(await screen.findByText("Private sheet details stay closed in the picker.")).toBeVisible();
  await new Promise(resolve => setTimeout(resolve, 150));
  expect(details).not.toContain(4);
  await user.keyboard("{Enter}");
  expect(button("Add 1 to roster")).toBeEnabled();
  // The party arrives with the same character.
  show({ ...here, version: 1 });
  expect(button("Review roster change")).toBeVisible();
  await user.click(button("Review roster change"));
  await user.click(button("Keep picks with updated roster"));
  expect(button("Add 1 to roster")).toBeDisabled();
  await user.click(button("Find in Reserves"));
  expect(locate).toHaveBeenCalledWith(0);
  expect(park).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
});

test("a preparation roster that changed while it could not be edited is reviewed as an ordinary change", async () => {
  const blank = { ...pair, roster: scored(pair, null) };
  const { user, show } = await open(blank);
  await joinScouts(user, "Captain");
  await user.click(button("Preview"));
  show(blank, { disabled: true });
  show(blank);
  expect(button("Add 1 to roster")).toBeEnabled();
  show({ ...pair, version: 4 }, { disabled: true });
  show({ ...pair, version: 4 });
  await user.click(button("Review roster change"));
  await user.click(button("Keep picks with updated roster"));
  expect(button("Add 1 to roster")).toBeEnabled();
});

test("picks made while the party arrives are bound to the roster it leaves", async () => {
  const { user, add, show } = await open();
  await user.click(await loaded());
  show(board, { settlingParty: true });
  expect(button("Add 1 to roster")).toBeDisabled();
  await user.type(search(), "gob{Enter}");
  const arrived = { ...board, version: 4, nextInstanceId: 1, entities: [{ ...entity({ instanceId: 0, templateId: 9 }), name: "Aria", role: "pc", abilityScores: { dex: 10 } }] as unknown as DnD5eEncounter["entities"] };
  show(arrived, { settlingParty: true });
  show(arrived);
  await user.click(button("Add 2 to roster"));
  expect(add.mock.calls[0][0]).toBe(4);
  expect(search()).toHaveValue("gob");
});

test("a refreshed list updates the entry and keeps what was typed, through a failure and a retry", async () => {
  const { user, queryClient } = await open();
  await user.click(await loaded());
  await options(user);
  const count = entry(/^Scout/).getByLabelText(/^Quantity/);
  await user.clear(count);
  await user.type(count, "12");
  expect(screen.getByRole("option", { name: "Average · 8" })).toBeInTheDocument();
  offered = undefined;
  await act(async () => { await queryClient.invalidateQueries({ queryKey: PREP_KEYS.all }); });
  expect(await screen.findByRole("alert")).toHaveTextContent(/Prep down/);
  // P26-R10: what the list says may no longer be true, so nothing is added from it. Editing goes on.
  await user.type(count, "{Enter}");
  expect(button("Add 12 to roster")).toBeDisabled();
  expect(screen.getByText("The combatants could not be read again. Retry before adding.", { selector: "[role=status]" })).toBeInTheDocument();
  offered = [captain, { ...scout, hp: 12 }];
  await user.click(button("Retry"));
  expect(await screen.findByRole("option", { name: "Average · 12" })).toBeInTheDocument();
  await user.click(button("Use updated details"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(count).toHaveValue("12");
  // The campaign lost it altogether.
  offered = [captain];
  await act(async () => { await queryClient.invalidateQueries({ queryKey: PREP_KEYS.all }); });
  expect((await screen.findAllByText(/no longer offers this entry/))[0]).toBeVisible();
  await user.click(button("Use updated details"));
  expect(button("Add 12 to roster")).toBeDisabled();
  // P26-R12: the review names the problem that is gone, not only that details changed.
  offered = [captain, { ...scout, hp: 12 }];
  await act(async () => { await queryClient.invalidateQueries({ queryKey: PREP_KEYS.all }); });
  expect(await screen.findByRole("alert")).toHaveTextContent(/Scout: .*Can be added again/);
  await user.click(button("Use updated details"));
  const footer = (text: RegExp) => screen.queryByText(text, { selector: "[role=status]" });
  expect(footer(/Add when ready/)).toBeInTheDocument();
  // P26-C11-3: a later read that fails wins over the earlier "Add when ready".
  offered = undefined;
  await act(async () => { await queryClient.invalidateQueries({ queryKey: PREP_KEYS.all }); });
  await waitFor(() => expect(footer(/could not be read again/)).toBeInTheDocument());
  expect(footer(/Add when ready/)).not.toBeInTheDocument();
});

test("an initial failure shows only the error and a way to try again", async () => {
  offered = undefined;
  const { user } = await open();
  expect(await screen.findByRole("alert")).toHaveTextContent(/Prep down/);
  offered = [scout];
  await user.click(button("Retry"));
  expect(await loaded()).toBeVisible();
});

test("hit points that lost their dice block Add until another way is chosen, and fixed ones have to be positive", async () => {
  const { user, add, queryClient } = await open();
  await user.click(await loaded());
  await options(user);
  await user.selectOptions(screen.getByLabelText("HP"), "roll");
  expect(button("Add 1 to roster")).toBeEnabled();
  offered = [{ ...scout, hpFormula: null }];
  await act(async () => { await queryClient.invalidateQueries({ queryKey: PREP_KEYS.all }); });
  await user.click(await screen.findByRole("button", { name: "Use updated details" }));
  expect(button("Add 1 to roster")).toBeDisabled();
  await user.selectOptions(screen.getByLabelText("HP"), "fixed");
  const fixed = screen.getByLabelText("Fixed HP for Scout");
  await user.clear(fixed);
  await user.type(fixed, "0");
  expect(button("Add 1 to roster")).toBeDisabled();
  await user.clear(fixed);
  await user.type(fixed, "21");
  await user.click(button("Add 1 to roster"));
  expect(add.mock.calls[0][1]).toEqual([expect.objectContaining({ hp: 21 })]);
});

test("a disguised copy carries its own public name and icon", async () => {
  const { user, add } = await open();
  await user.click(await loaded());
  await options(user);
  await user.click(button("Names & labels"));
  await user.type(screen.getByLabelText("Public name"), "Old chest");
  await user.click(button(/^Player icon/));
  await user.click(button("Chest"));
  await user.click(button("Add 1 to roster"));
  expect(add.mock.calls[0][1]).toEqual([expect.objectContaining({ displayName: "Old chest", icon: "GiChest" })]);
});

test("a hundred copies are the most, and leaving with picks asks first", async () => {
  const { user, close } = await open();
  await user.click(await loaded());
  const count = screen.getByRole("textbox", { name: /^Quantity for Scout/ });
  await user.clear(count);
  await user.type(count, "100");
  expect(button(/^Pick one Goblin/)).toBeDisabled();
  await user.type(count, "1");
  expect(count).toHaveAttribute("aria-invalid", "true");
  await user.tab();
  expect(count).toHaveValue("100");
  await user.keyboard("{Escape}");
  const question = within(screen.getByRole("alertdialog", { name: "Discard 100 picked?" }));
  expect(question.getByRole("button", { name: "Keep editing" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("heading", { name: "100 picked" })).toBeVisible();
  expect(close).not.toHaveBeenCalled();
  await user.click(button("Close picker"));
  await user.click(button("Discard picks"));
  expect(close).toHaveBeenCalledOnce();
});

/** Two scouts sharing a turn on 16. */
const pair: DnD5eEncounter = {
  ...board, version: 3, nextInstanceId: 2,
  entities: [0, 1].map(instanceId => ({ ...entity({ instanceId, templateId: 2, initiative: 16, initiativeEntered: true, copyNumber: instanceId + 1 }),
    name: "Scout", role: "creature", source: "MM", abilityScores: { dex: 12 } })) as unknown as DnD5eEncounter["entities"],
  roster: { version: 1, nextGroupId: 2, lastCopyNumber: { 2: 2 }, schedule: { actNext: [], remaining: [] },
    groups: [{ id: 1, name: "Scouts", memberIds: [0, 1], rollerId: 0, initiative: 16, initiativeEntered: true }] },
};

test("joining a scored turn in preparation says what a blank player clears and how credit changes", async () => {
  const { user, add } = await open(pair);
  await user.click(await screen.findByRole("button", { name: /^Pick one Mira/ }));
  await options(user);
  await user.selectOptions(screen.getByLabelText("Turns"), "Join Scouts");
  expect(screen.getByText(/Mira has no initiative yet.*Scouts’ 16 is cleared/)).toBeVisible();
  await user.click(button("Unpick"));
  await user.click(button(/^Pick one Captain/));
  await options(user);
  await user.selectOptions(screen.getByLabelText("Turns"), "Join Scouts");
  expect(screen.getByText(/credit for Scouts will change from group to individual/)).toBeVisible();
  await user.click(button("Add 1 to roster"));
  expect(add.mock.calls[0][1]).toEqual([expect.objectContaining({ templateId: 1, group: { kind: "existing", groupId: 1 } })]);
});

test("joining a turn left with one member says how its credit changes", async () => {
  const one = { ...pair, entities: pair.entities.slice(0, 1), roster: { ...pair.roster!, groups: [{ ...pair.roster!.groups[0], memberIds: [0] }] } };
  const { user } = await open(one);
  await user.click(await screen.findByRole("button", { name: /^Pick one Captain/ }));
  await options(user);
  await user.selectOptions(screen.getByLabelText("Turns"), "Join Scouts");
  expect(screen.getByText(/credit for Scouts will change from group to individual/)).toBeVisible();
});

const scored = (encounter: DnD5eEncounter, initiative: number | null): DnD5eEncounter["roster"] =>
  ({ ...encounter.roster!, groups: [{ ...encounter.roster!.groups[0], initiative: initiative ?? 0, initiativeEntered: initiative !== null }] });
const joinScouts = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(await screen.findByRole("button", { name: new RegExp(`^Pick one ${name}`) }));
  await options(user);
  await user.selectOptions(screen.getByLabelText("Turns"), "Join Scouts");
};

test("P26-R1: a total another GM enters for the joined turn is shown as cleared before Add can clear it", async () => {
  const { user, add, show } = await open({ ...pair, roster: scored(pair, null) });
  await joinScouts(user, "Mira");
  await user.click(button("Preview"));
  show({ ...pair, version: 4 });
  expect(screen.queryByRole("button", { name: "Add 1 to roster" })).toBeNull();
  await user.click(button("Review roster change"));
  expect(screen.getByRole("alert")).toHaveTextContent(/Scouts’ 16 is cleared/);
  await user.click(button("Keep picks with updated roster"));
  await user.click(button("Add 1 to roster"));
  expect(add.mock.calls.map(([version]) => version)).toEqual([4]);
});

test("P26-R1: every pick into one turn says what all of them do to it", async () => {
  const { user } = await open(pair);
  await joinScouts(user, "Mira");
  await joinScouts(user, "Captain");
  expect(entry(/^Captain/).getByText(/Mira has no initiative yet.*Scouts’ 16 is cleared/)).toBeVisible();
  expect(screen.queryByText(/Everyone in Scouts has Initiative 16/)).toBeNull();
});

test("P26-R11: a review names who left or joined the turn and who rolls for it now", async () => {
  const { user, add, show } = await open(pair);
  await joinScouts(user, "Mira");
  const members = (memberIds: number[], rollerId: number) => ({ ...pair.roster!, groups: [{ ...pair.roster!.groups[0], memberIds, rollerId }] });
  const [first, second] = pair.entities;
  show({ ...pair, version: 4, roster: members([first.instanceId], first.instanceId) });
  expect(screen.getByRole("alert")).toHaveTextContent(/Scout #2 left Scouts\./);
  expect(screen.getByRole("alert")).not.toHaveTextContent(/joined Scouts|rolls for Scouts/);
  await user.click(button("Keep picks with updated roster"));
  show({ ...pair, version: 5, roster: members([second.instanceId], second.instanceId) });
  expect(screen.getByRole("alert")).toHaveTextContent(/Scout #1 left Scouts\..*Scout #2 joined Scouts\..*Scout #2 rolls for Scouts now\./);
  // Somebody deleted from the board is still named, and the same members in another order say nothing.
  await user.click(button("Keep picks with updated roster"));
  show({ ...pair, version: 6, roster: members([second.instanceId, first.instanceId], second.instanceId) });
  await user.click(button("Keep picks with updated roster"));
  show({ ...pair, version: 7, roster: members([first.instanceId, second.instanceId], second.instanceId) });
  expect(button("Add 1 to roster")).toBeEnabled();
  show({ ...pair, version: 8, entities: [second], roster: members([second.instanceId], second.instanceId) });
  expect(screen.getByRole("alert")).toHaveTextContent(/Scout( #1)? left Scouts\./);
  expect(add).not.toHaveBeenCalled();
});

test("P26-R3: a held key or a double click reviews a changed roster without adding", async () => {
  const { user, add, show } = await open({ ...pair, roster: scored(pair, null) });
  await joinScouts(user, "Captain");
  show({ ...pair, version: 4 });
  await user.dblClick(button("Keep picks with updated roster"));
  expect(button("Add 1 to roster")).toBeEnabled();
  expect(add).not.toHaveBeenCalled();
  show({ ...pair, version: 5, roster: scored(pair, 12) });
  await user.click(button("Preview"));
  act(() => button("Review roster change").focus());
  await user.keyboard("{Enter>5/}");
  expect(button("Keep picks with updated roster")).toHaveFocus();
  await user.keyboard("[Space>5/]");
  expect(button("Add 1 to roster")).toHaveFocus();
  expect(add).not.toHaveBeenCalled();
});

test("P26-R5: Add waits while the list is read again, and a changed creature is looked at first", async () => {
  const { user, add, queryClient } = await open();
  await user.click(await loaded());
  await options(user);
  let answer = () => {};
  server.use(http.get("/api/dnd5e/encounters/prep", async () => {
    await new Promise<void>(resolve => { answer = resolve; });
    return json({ campaignId: 1, templates: [captain, { ...scout, hp: 22, dexterity: 18 }] });
  }));
  act(() => { void queryClient.invalidateQueries({ queryKey: PREP_KEYS.all }); });
  await waitFor(() => expect(button("Add 1 to roster")).toBeDisabled());
  await user.click(button("Add one Scout · MM · Opening roster"));
  expect(button("Add 2 to roster")).toBeDisabled();
  await act(async () => answer());
  expect(await screen.findByRole("alert")).toHaveTextContent(/Scout.*22 HP/);
  await user.click(button("Use updated details"));
  await user.click(button("Add 2 to roster"));
  expect(add).toHaveBeenCalledOnce();
});

test("P26-R5: a row the GM went to that is withdrawn leaves nothing for Enter to pick", async () => {
  offered = [template(1, "Scout", { source: "MM" }), template(2, "Scout", { source: "XGE" }), template(3, "Scout", { source: "ZZZ" })];
  const { user, queryClient } = await open();
  await screen.findAllByRole("button", { name: /^Pick one Scout/ });
  await user.type(search(), "sco{ArrowDown}");
  expect(current()).toHaveTextContent("XGE");
  offered = [offered[0], offered[2]];
  await act(async () => { await queryClient.invalidateQueries({ queryKey: PREP_KEYS.all }); });
  await waitFor(() => expect(rows()).toHaveLength(2));
  await user.keyboard("{Enter}");
  expect(button("Add to roster")).toBeDisabled();
});

test("P26-R8: hidden and reserved arrivals are counted beside Add in preparation, with a hint as well", async () => {
  const { user } = await open();
  await user.click(await loaded());
  await options(user);
  await user.click(screen.getByLabelText("Hide from players"));
  await user.click(button(/^Pick one Goblin/));
  await user.selectOptions(entry(/^Goblin/).getByLabelText("Placement"), "Reserves");
  const counts = "1 opening, 1 hidden · 1 in reserve";
  expect(screen.getByText(counts)).toBeVisible();
  // Several match, so Enter asks to go to one.
  await user.type(search(), "{Enter}");
  expect(screen.getAllByText(/Several match/)[0]).toBeInTheDocument();
  expect(screen.getByText(counts)).toBeVisible();
});

test("P26-R9: rows passed over with a held arrow are not read", async () => {
  await open();
  await loaded();
  await waitFor(() => expect(details).toEqual([1]));
  const user = userEvent.setup({ delay: 25 });
  await user.type(search(), "{ArrowDown}{ArrowDown}{ArrowDown}");
  expect(current()).toHaveTextContent("Scout");
  await waitFor(() => expect(details).toContain(2));
  expect(details).toEqual([1, 2]);
});
