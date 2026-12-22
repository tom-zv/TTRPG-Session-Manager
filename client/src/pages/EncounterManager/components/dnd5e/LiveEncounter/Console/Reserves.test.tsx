import { act, cleanup, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { resolvePlacement } from "shared/domain/encounters/dnd5e/combat/reserves.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { advance, east1, east2, east3, east4, hawk, hound1, hound2, orin, reserveFacts, rook, rider1, rider2, reserveFight, reservePrep, settle } from "shared/domain/encounters/dnd5e/combat/testing/reserveBoard.js";
import { withExtraTurn } from "shared/domain/encounters/dnd5e/testSupport.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { renderWithProviders } from "src/test/render.js";
import { Reserves } from "./Reserves.js";

const encounterOf = (state: RosterState): DnD5eEncounter => ({
  ...state, campaignId: 1, name: "Ford", description: "", status: "active", location: "", difficulty: "medium", createdAt: "",
  entities: state.entityStates.map(row => ({
    ...row, name: reserveFacts.get(row.templateId)!.name, role: reserveFacts.get(row.templateId)!.role, source: "MM",
    controllerUserIds: [], controllerRevision: 1, createdAt: "", imported: false, locallyEdited: false, ac: 15, hp: 10, speeds: { walk: 30 },
    size: "medium", alignment: "neutral", abilityScores: { str: 10, dex: reserveFacts.get(row.templateId)!.dexterity!, con: 10, int: 10, wis: 10, cha: 10 },
  })),
} as DnD5eEncounter);

/** The board behind the tool takes an accepted move as the server does, with 14 on every die. */
function setup(start: RosterState, answer: "accept" | "refuse" | "hold" = "accept") {
  let board = start;
  let show: (next: RosterState) => void = () => undefined;
  let release: (accepted: boolean) => void = () => undefined;
  const apply = vi.fn(async (_version: number, command: RosterRequest) => {
    if (answer === "hold") return new Promise<boolean>(done => { release = done; });
    if (answer === "refuse" || command.type !== "deploy" && command.type !== "park") return false;
    const result = resolvePlacement(board, command, reserveFacts, () => 14);
    if ("refusal" in result) return false;
    show({ ...result.board, version: board.version + 1 });
    return true;
  });
  function Host() {
    const [current, setCurrent] = useState(start);
    show = next => { board = next; setCurrent(next); };
    return <Reserves encounter={encounterOf(current)} apply={apply} />;
  }
  renderWithProviders(<Host />);
  return { user: userEvent.setup(), apply, change: (next: RosterState) => act(() => show({ ...next, version: board.version + 1 })),
    answer: (accepted: boolean) => act(async () => release(accepted)), board: () => board };
}
const entry = (name: string | RegExp) => screen.getByRole("button", { name });
const pick = (name: RegExp) => within(screen.getByRole("group", { name: "Choose which members arrive" })).getByRole("button", { name });
const next = () => screen.getByRole("checkbox", { name: /^Act (next|after)/ });

test("two of four scouts go in behind the riders in one move, one seen and one hidden, and the tool reads the result from the board", async () => {
  const { user, apply } = setup(reserveFight({ riders: true }));
  expect(screen.getByText("8 waiting")).toBeInTheDocument();
  expect(screen.getByText("Elara at 10").parentElement).toHaveTextContent("Round 3 · Elara at 10");
  await user.click(entry(/^East gate scouts/));
  expect(pick(/#1 Lookout/)).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("First turn in round 4")).toBeInTheDocument();
  expect(screen.getByText("3 visible · 1 hidden")).toBeInTheDocument();
  await user.click(pick(/#2/));
  await user.click(pick(/#4/));
  expect(screen.getByText("1 visible · 1 hidden")).toBeInTheDocument();
  expect(screen.getByText("2 stay in reserve · One shared turn, East gate scouts B")).toBeInTheDocument();
  await user.click(screen.getByLabelText("Act after Watch riders"));
  expect(screen.getByText("After Watch riders · Round 3")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Deploy 2" }));
  expect(apply).toHaveBeenCalledExactlyOnceWith(0, { type: "deploy", memberIds: [east1, east3], timing: "actNext", initiative: 18 });
  const done = await screen.findByRole("status");
  expect(done).toHaveTextContent("East gate scouts #1, #3 deployed");
  expect(done).toHaveTextContent("1 visible · 1 hidden · Initiative 18 · Acts after Watch riders · 2 still in reserve");
  expect(done).toHaveFocus();
  expect(entry(/^East gate scouts/)).toHaveTextContent("2 creatures · Shared turn");
});

test("a chosen priority lapses when the turn it follows is over, and nothing is sent before the new timing is reviewed", async () => {
  const { user, apply, change, board } = setup(reserveFight());
  await user.click(entry(/^East gate scouts/));
  await user.click(pick(/#2/));
  await user.click(next());
  expect(screen.getByText("After Elara · Round 3")).toBeInTheDocument();
  change(advance(board()));
  expect(screen.getByRole("alert")).toHaveTextContent("Orin is acting at 6. Check the new timing. Act next was turned off.");
  expect(pick(/#2/)).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByText("First turn in round 4")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Review timing" }));
  expect(apply).not.toHaveBeenCalled();
  expect(next()).not.toBeChecked();
  await user.click(screen.getByRole("button", { name: "Deploy 3" }));
  expect(apply).toHaveBeenCalledExactlyOnceWith(1, { type: "deploy", memberIds: [east1, east3, east4], timing: "normal", initiative: 18 });
});

test("a change that leaves the arrival as shown keeps the draft and its priority", async () => {
  const { user, change, board } = setup(reserveFight());
  await user.click(entry(/^East gate scouts/));
  await user.click(next());
  const hurt = structuredClone(board());
  hurt.entityStates[orin].currentHp = 1;
  change(hurt);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(next()).toBeChecked();
});

test("a chosen member who leaves the reserve ends the draft with the reason", async () => {
  const { user, apply, change, board } = setup(reserveFight());
  await user.click(entry(/^East gate scouts/));
  await user.click(pick(/#2/));
  change(settle(board(), { type: "deploy", memberIds: [east1], timing: "normal" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Someone you chose is no longer here.");
  // Starting over keeps who was chosen and is still there, and chooses nobody else.
  expect(pick(/#2/)).toHaveAttribute("aria-pressed", "false");
  expect(pick(/#3/)).toHaveAttribute("aria-pressed", "true");
  change(settle(board(), { type: "deploy", memberIds: [east2, east3, east4], timing: "normal" }));
  expect(screen.queryByRole("group", { name: "Choose which members arrive" })).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent("East gate scouts: This turn changed on the board. On the board now: 2 in play");
  expect(apply).not.toHaveBeenCalled();
});

test("a blank creature turn is rolled on arrival, and the result is named only once the board has it", async () => {
  const { user, apply } = setup(reserveFight());
  await user.click(entry(/^Bridge hounds/));
  expect(screen.getByLabelText("Initiative")).toHaveValue("roll");
  expect(screen.getByText("First turn depends on the roll")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Roll & deploy 2" }));
  expect(apply).toHaveBeenCalledExactlyOnceWith(0, { type: "deploy", memberIds: [hound1, hound2], timing: "normal", initiative: "roll" });
  expect(await screen.findByRole("status")).toHaveTextContent("Rolled 16 · First turn in round 4");
});

test("zero, a negative total, a blank and a tie are told apart, and an unfinished total cannot be sent", async () => {
  const { user, apply } = setup(reserveFight());
  await user.click(entry(/^Scout/));
  const total = screen.getByLabelText("Initiative total");
  const say = async (text: string) => { await user.clear(total); if (text) await user.type(total, text); };
  await say("0");
  expect(screen.getByText("Initiative 0 is still ahead.")).toBeInTheDocument();
  await say("-2");
  expect(screen.getByText("Initiative −2 is still ahead.")).toBeInTheDocument();
  await say("6");
  expect(screen.getByText(/^Initiative 6 is still ahead\. Tied, before Orin/)).toBeInTheDocument();
  await say("");
  expect(screen.getByText("Enter an initiative total")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Deploy 1" })).toBeDisabled();
  expect(screen.queryByLabelText("Act next")).toBeNull();
  await user.selectOptions(screen.getByLabelText("Initiative"), "Leave blank");
  expect(screen.getByText(/Comes after every score, negative ones too/)).toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText("Player board"), "Hidden");
  await user.click(screen.getByRole("button", { name: "Deploy 1" }));
  expect(apply).toHaveBeenCalledExactlyOnceWith(0, { type: "deploy", memberIds: [hawk], timing: "normal", hidden: true, initiative: null });
});

test("a player character is never offered a roll or a priority, and two turns arrive together without one", async () => {
  const { user, apply } = setup(withExtraTurn(reserveFight(), hawk, -3));
  await user.click(entry(/^Rook/));
  expect(within(screen.getByLabelText("Initiative")).getAllByRole("option").map(option => option.textContent)).toEqual(["Total", "Leave blank"]);
  expect(screen.getByLabelText("Initiative")).toHaveValue("blank");
  await user.selectOptions(screen.getByLabelText("Initiative"), "Total");
  await user.type(screen.getByLabelText("Initiative total"), "12");
  expect(screen.queryByLabelText("Act next")).toBeNull();
  await user.click(entry(/^Scout/));
  expect(screen.getByText("8 and −3")).toBeInTheDocument();
  expect(screen.getByText("First turn at 8 this round")).toBeInTheDocument();
  expect(screen.getByText(/Act next is unavailable for two turns/)).toBeInTheDocument();
  expect(screen.queryByLabelText("Act next")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Deploy 1" }));
  expect(apply).toHaveBeenCalledExactlyOnceWith(0, { type: "deploy", memberIds: [hawk], timing: "normal" });
});

test("a refusal keeps the choices", async () => {
  const { user } = setup(reserveFight(), "refuse");
  await user.click(entry(/^East gate scouts/));
  await user.click(pick(/#2/));
  await user.click(screen.getByRole("button", { name: "Deploy 3" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Nothing was saved.");
  expect(pick(/#2/)).toHaveAttribute("aria-pressed", "false");
});

test("nothing can be sent twice while an answer is out", async () => {
  const { user, apply, answer, change, board } = setup(reserveFight(), "hold");
  await user.click(entry(/^East gate scouts/));
  await user.click(pick(/#2/));
  const send = screen.getByRole("button", { name: "Deploy 3" });
  await user.click(send);
  expect(send).toBeDisabled();
  await user.click(send);
  // Another screen of the GM made the same move. The text stays what was sent until the answer is in.
  change(settle(board(), { type: "deploy", memberIds: [east1, east3, east4], timing: "normal" }));
  expect(screen.getByText("2 visible · 1 hidden")).toBeInTheDocument();
  expect(screen.getByText(/^1 stays in reserve/)).toBeInTheDocument();
  // The one left behind follows on that other screen, and nobody is said to wait any more.
  change(settle(board(), { type: "deploy", memberIds: [east2], timing: "normal" }));
  expect(screen.queryByText(/stays? in reserve/)).toBeNull();
  await answer(false);
  expect(apply).toHaveBeenCalledOnce();
});

test("combat offers no way back into reserve, preparation moves chosen members off the opening roster and in again", async () => {
  const fight = setup(reserveFight());
  expect(screen.queryByRole("button", { name: /reserves…/i })).toBeNull();
  expect(fight.apply).not.toHaveBeenCalled();
  cleanup();

  const { user, apply } = setup(reservePrep());
  await user.click(entry(/^East gate scouts/));
  expect(screen.getByLabelText("Visibility at start")).toHaveValue("keep");
  await user.click(screen.getByRole("button", { name: "Add 4 to opening" }));
  expect(await screen.findByRole("status")).toHaveTextContent("East gate scouts added to opening");
  await user.click(screen.getByRole("button", { name: "Move to reserves…" }));
  await user.click(entry(/^East gate scouts/));
  await user.click(screen.getByRole("button", { name: /^#2/ }));
  await user.click(screen.getByRole("button", { name: /^#4/ }));
  expect(screen.getByText("2 moving · 2 staying")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Move 2 to reserves" }));
  expect(apply).toHaveBeenLastCalledWith(1, { type: "park", memberIds: [east1, east3] });
  expect(await screen.findByRole("status")).toHaveTextContent("East gate scouts #1, #3 moved to reserves");
});

test("two reserves of one name are listed by who waits in them", () => {
  const board = reserveFight();
  for (const group of board.roster.groups) group.name = "Scouts";
  setup(board);
  expect(entry(/^Scouts #1, #2, #3, #4 /)).toBeInTheDocument();
  expect(entry(/^Scouts #1, #2 \(Rider\) /)).toBeInTheDocument();
  expect(entry(/^Scouts #1, #2 \(Hound\) /)).toBeInTheDocument();
});

test("the turn an arrival follows is named as the extra one, and its negative count is not a missing score", async () => {
  const { user } = setup(advance(advance(withExtraTurn(reserveFight(), orin, -1))));
  expect(screen.getByText("Orin (extra turn) at −1")).toBeInTheDocument();
  await user.click(entry(/^Scout/));
  await user.click(next());
  expect(screen.getByText("After Orin (extra turn) · Round 3")).toBeInTheDocument();
  await user.click(next());
  await user.selectOptions(screen.getByLabelText("Initiative"), "Leave blank");
  expect(screen.getByText("First turn this round")).toBeInTheDocument();
  expect(screen.getByText(/Comes after every score, negative ones too/)).toBeInTheDocument();
  expect(screen.queryByLabelText("Act next")).toBeNull();
});

const alert = () => screen.getByRole("alert");

test.each([["preparation", reservePrep], ["a fight", () => reserveFight()]] as const)("in %s a score entered elsewhere starts a blank draft over, so it is never sent back as a blank", async (_, start) => {
  const { user, apply, change, board } = setup(start());
  await user.click(entry(/^Bridge hounds/));
  await user.click(pick(/#2/));
  await user.selectOptions(screen.getByLabelText("Initiative"), "Leave blank");
  change(settle(board(), { type: "initiative", instanceId: hound1, initiative: 12 }));
  expect(alert()).toHaveTextContent("The saved initiative of this turn changed on the board.");
  expect(screen.getByLabelText("Initiative total")).toHaveValue("12");
  expect(pick(/#2/)).toHaveAttribute("aria-pressed", "false");
  await user.click(screen.getByRole("button", { name: /^(Add|Deploy) 1/ }));
  expect(apply).toHaveBeenCalledExactlyOnceWith(1, { type: "deploy", memberIds: [hound1], timing: "normal", initiative: 12 });
});

test("a visibility set elsewhere starts the draft over once, and nothing more is said on the next change", async () => {
  const { user, change, board } = setup(reservePrep());
  await user.click(entry(/^East gate scouts/));
  change(settle(board(), { type: "edit", instanceId: east1, hidden: true }));
  expect(alert()).toHaveTextContent("This turn changed on the board.");
  expect(screen.getByText("2 visible · 2 hidden")).toBeInTheDocument();
  await user.click(pick(/#2/));
  change(board());
  expect(pick(/#2/)).toHaveAttribute("aria-pressed", "false");
});

test("a scout who joins the waiting turn is shown but never chosen", async () => {
  const { user, apply, change, board } = setup(reservePrep());
  await user.click(entry(/^East gate scouts/));
  change(settle(board(), { type: "join", groupId: 1, memberIds: [hawk] }));
  expect(alert()).toHaveTextContent("Someone joined this turn on the board. They are not chosen.");
  expect(pick(/#5/)).toHaveAttribute("aria-pressed", "false");
  await user.click(screen.getByRole("button", { name: "Add 4 to opening" }));
  expect(apply.mock.lastCall?.[1]).toMatchObject({ memberIds: [east1, east2, east3, east4] });
});

test("a priority lapses when another turn of the same name is queued behind the one it followed", async () => {
  const start = reserveFight({ riders: true });
  for (const group of start.roster.groups) if (group.memberIds.includes(hound1)) group.name = "Watch riders";
  const { user, apply, change, board } = setup(settle(start, { type: "initiative", instanceId: hound1, initiative: 3 }));
  await user.click(entry(/^East gate scouts/));
  await user.click(pick(/#2/));
  await user.click(next());
  change(settle(board(), { type: "deploy", memberIds: [hound1, hound2], timing: "actNext" }));
  expect(alert()).toHaveTextContent("Act next was turned off.");
  expect(pick(/#2/)).toHaveAttribute("aria-pressed", "false");
  await user.click(screen.getByRole("button", { name: "Review timing" }));
  expect(apply).not.toHaveBeenCalled();
  expect(next()).not.toBeChecked();
});

test("a priority lapses when the queued turn it followed begins, though the turn to follow is still the same", async () => {
  const { user, change, board } = setup(reserveFight({ riders: true }));
  await user.click(entry(/^East gate scouts/));
  await user.click(next());
  expect(screen.getByText("After Watch riders · Round 3")).toBeInTheDocument();
  change(advance(board()));
  expect(alert()).toHaveTextContent("Watch riders is acting at 15. Check the new timing. Act next was turned off.");
  expect(screen.getByRole("button", { name: "Review timing" })).toBeEnabled();
});

test("who may roll follows the chosen members, and a choice of the GM outlasts them", async () => {
  // Rook shares a blank turn with the hounds.
  const { user, apply } = setup(settle(reserveFight(), { type: "join", groupId: 3, memberIds: [rook] }));
  await user.click(entry(/^Bridge hounds/));
  const methods = () => within(screen.getByLabelText("Initiative")).getAllByRole("option").map(option => option.textContent);
  expect(methods()).toEqual(["Total", "Leave blank"]);
  expect(screen.getByText(/PC · Keeps sheet HP/)).toBeInTheDocument();
  await user.click(pick(/Rook/));
  expect(methods()).toEqual(["Total", "Roll on deploy", "Leave blank"]);
  expect(screen.getByLabelText("Initiative")).toHaveValue("roll");
  expect(screen.queryByText(/PC · Keeps sheet HP/)).toBeNull();
  await user.click(pick(/Rook/));
  expect(screen.getByLabelText("Initiative")).toHaveValue("blank");
  await user.selectOptions(screen.getByLabelText("Initiative"), "Leave blank");
  await user.click(pick(/Rook/));
  expect(screen.getByLabelText("Initiative")).toHaveValue("blank");
  await user.selectOptions(screen.getByLabelText("Initiative"), "Roll on deploy");
  await user.click(pick(/Rook/));
  expect(methods()).not.toContain("Roll on deploy");
  await user.click(pick(/Rook/));
  await user.click(screen.getByRole("button", { name: "Roll & deploy 2" }));
  expect(apply.mock.lastCall?.[1]).toMatchObject({ memberIds: [hound1, hound2], initiative: "roll" });
});

test("a second turn without a score shows beside the entered one, closed and open", async () => {
  const { user } = setup(withExtraTurn(reserveFight(), hawk, null));
  expect(entry(/^Scout/)).toHaveTextContent("Initiative 8 and —");
  await user.click(entry(/^Scout/));
  expect(screen.getByText("8 and —")).toBeInTheDocument();
  expect(screen.getByLabelText("Initiative")).toHaveValue("roll");
});

test("only members chosen on the opening roster move off it, whoever joins their turn meanwhile", async () => {
  const start = settle(settle(reservePrep(), { type: "deploy", memberIds: [rider1, rider2], timing: "normal" }), { type: "deploy", memberIds: [hawk], timing: "normal" });
  const { user, apply, change, board } = setup(start);
  await user.click(screen.getByRole("button", { name: "Move to reserves…" }));
  await user.click(entry(/^Watch riders/));
  change(settle(board(), { type: "join", groupId: 2, memberIds: [hawk] }));
  expect(alert()).toHaveTextContent("Someone joined this turn on the board. They are not chosen.");
  expect(screen.getByRole("button", { name: /^Scout/, pressed: false })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Move 2 to reserves" }));
  expect(apply).toHaveBeenCalledExactlyOnceWith(1, { type: "park", memberIds: [rider1, rider2] });
});
