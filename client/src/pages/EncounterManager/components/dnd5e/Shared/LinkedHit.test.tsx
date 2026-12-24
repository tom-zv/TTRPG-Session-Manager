import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { projectBoard } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { changeEffects, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { linkedDamage, settleDamage, type DamageOutcome } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { replayTurn } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { finishBoundary, triggerBoundary } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { notesRead } from "src/test/msw/prepReads.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { ENCOUNTER_KEYS } from "../../../api/dnd5e/encounters/query/keys.js";
import { LiveEncounter } from "../LiveEncounter/LiveEncounterView.js";
import { fightId, previewHandler } from "./damagePreviewFixture.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
afterEach(() => resetFakeSockets());

const encounter = { id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01" } as const;
const NAMES = ["Vex", "Seren", "Orin", "Guard 4", "Guard 5"];
const VEX = 0, ORIN = 2, GUARD = 3;
const socket = () => fakeSocket("/encounter");
type Request = { baseVersion: number; requestedEvents: { type: string; values: Record<string, unknown> }[] };
const requests = () => socket().emitsOf("encounter:request").map(args => args[0] as Request);
const sent = () => requests().map(({ requestedEvents: [{ values }] }) => values);

type Apply = { source: number | "manual" | "environment"; targets: number[]; preset: Partial<EffectPreset> & { name: string } };
const burn: Apply = { source: VEX, targets: [ORIN, GUARD], preset: { name: "Burn", damageTiming: { anchor: "source", boundary: "end" } } };
const venom: Apply = { source: VEX, targets: [ORIN, GUARD], preset: { name: "Venom" } };

/** Vex acts first, then Seren, Orin and the two guards. */
function fight(...applies: Apply[]) {
  const board = normalizeDnD5eEncounterState(state(5, { id: 7, version: 3 }));
  board.entityStates.forEach((member, index) => Object.assign(member, { templateId: index ? 100 : 101, displayName: NAMES[index], maxHp: 30, currentHp: 30,
    initiative: [22, 17, 12, 8, 6][index], initiativeEntered: true }));
  const live = rosterState(board);
  live.currentTurn = 0;
  live.roster.schedule = { ...live.roster.schedule, occurrence: { id: 1, position: "actor:0", reached: 22 }, remaining: ["actor:1", "actor:2", "actor:3", "actor:4"] };
  live.turnGeneration = 1;
  for (const { source, targets, preset } of applies) {
    projectBoard(live, changeEffects(live.effects!, live, { type: "apply", source, targets: targets.map(instanceId => ({ instanceId })), preset })!);
  }
  return live as DnD5eEncounterState;
}
/** The next version of a board. */
const then = (board: DnD5eEncounterState, change: (effects: EffectsState, next: DnD5eEncounterState) => EffectsState) => {
  const next = structuredClone(board);
  next.version++;
  projectBoard(next, change(next.effects!, next));
  return next;
};
const edit = (board: DnD5eEncounterState, command: EffectChange) => then(board, (effects, next) => changeEffects(effects, rosterState(next), command)!);
const ended = (board: DnD5eEncounterState, id = appOf(board).id) => edit(board, { type: "remove", applicationId: id, revision: appOf(board, id).revision });
const advanced = (board: DnD5eEncounterState) => {
  const live = rosterState(board), [end, start] = scheduledBoundaries(live, { type: "advance" });
  const finished = finishBoundary(live.effects!, end, [], [], false)!;
  const next = { ...replayTurn(live)!.state, version: board.version + 1 } as DnD5eEncounterState;
  projectBoard(next, triggerBoundary(finished.state, start, start.board));
  return next;
};
const appOf = ({ effects }: DnD5eEncounterState, id = effects!.applications[0].id) => effects!.applications.find(app => app.id === id)!;
const dueOf = ({ effects }: DnD5eEncounterState) => effects!.dueDamage!.at(-1)!;
const hitFor = (amount: number, source: number | null = VEX): DamageOutcome =>
  ({ kind: "hit", amount, source: source === null ? { kind: "unknown" } : { kind: "combatant", instanceId: source } });
/** What another tab of the same GM, or a request whose reply was lost, recorded for the last due turn. */
const answered = (board: DnD5eEncounterState, results: Record<number, DamageOutcome>, dueId: number | null = dueOf(board).id) => then(board, (effects, next) => {
  const link = { applicationId: dueId === null ? appOf(board).id : dueOf(board).applicationId, dueId };
  for (const member of next.entityStates) {
    const outcome = results[member.instanceId];
    if (outcome?.kind === "hit") member.currentHp -= outcome.amount;
  }
  const { app } = linkedDamage(effects, next, link)!;
  return settleDamage(effects, link, 1, Object.entries(results).map(([id, outcome]) =>
    ({ recipient: app.recipients.find(row => row.instanceId === Number(id))!, outcome })));
});
/** Burn, with its first hit due on Orin and Guard 4. */
const due = () => advanced(fight(burn));

const NEWCOMER = 900;
async function open(board: DnD5eEncounterState, newcomer?: () => Promise<Response | undefined>) {
  installLayoutApis();
  installMatchMedia(1440);
  let shown = board;
  const template = (templateId: number, name: string) => ({ templateId, name, role: "creature", controllerUserIds: [] as number[], controllerRevision: 3,
    createdAt: "2026-01-01", source: "MM", hp: 30, ac: 15, speeds: { walk: 30 }, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 12, cha: 10 } });
  server.use(
    previewHandler(() => shown.version),
    notesRead,
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/effects", () => json([])),
    http.get("/api/dnd5e/effects/suggestions/:id", () => json([])),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.post("/api/dnd5e/entities/batch", async ({ request }) => {
      const { entityIds } = await request.json() as { entityIds: number[] };
      if (entityIds.includes(NEWCOMER)) return await newcomer?.() ?? json({ entities: [template(NEWCOMER, "Troll")] });
      return json({ entities: [template(100, "Guard"), template(101, "Vex")] });
    }),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
    http.get("/api/dnd5e/encounters/7/history", () =>
      json({ encounterId: 7, version: shown.version, phase: "running", runId: fightId, entries: [], nextCursor: null })),
  );
  const rejoins = () => socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(shown) }));
  rejoins();
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  const { queryClient } = renderWithProviders(<KeyboardShortcutsProvider><LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm /></KeyboardShortcutsProvider>,
    { route: "/encounter-manager/1/7", campaigns: [testCampaign({ id: 1 })], user: testUser({ id: 1, isGm: true }) });
  await waitFor(() => expect(button(/Next Turn/)).toBeEnabled(), { timeout: 4000 });
  return {
    user: userEvent.setup(),
    /** Joins are answered, with what the server holds. */
    rejoins,
    /** What the server holds from now on, read by a rejoin. */
    holds: (next: DnD5eEncounterState) => { shown = next; },
    show: async (next: DnD5eEncounterState) => {
      shown = next;
      await act(async () => {
        queryClient.setQueryData(ENCOUNTER_KEYS.state(7), { encounterState: structuredClone(next) });
        await new Promise(resolve => setTimeout(resolve, 20));
      });
    },
  };
}
type User = ReturnType<typeof userEvent.setup>;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const form = () => screen.getByRole("form", { name: "Action targets" });
const inForm = (name: string | RegExp) => within(form()).getByRole("button", { name });
const amount = () => screen.getByLabelText("Target amount");
const share = (name: string, value: string) => within(screen.getByRole("group", { name: `Share for ${name}` })).getByRole("button", { name: value });
const target = (name: string) => screen.getByRole("checkbox", { name: new RegExp(`${name}$`) });
const menu = (name = "Burn") => within(screen.getByRole("region", { name: `Damage from ${name}` }));

/** The effect's own menu, from the row of a target. */
async function openMenu(user: User, name = "Burn", on = "Orin") {
  await user.click(button(new RegExp(`^Inspect ${on} · .*${name}`)));
  const tab = within(screen.getByRole("dialog")).queryByRole("button", { name: new RegExp(`^${name}(,|$| ·| [0-9])`) });
  if (tab && !screen.queryByRole("button", { name: new RegExp(`^More for ${name}`) })) await user.click(tab);
  await user.click(button(new RegExp(`^More for ${name}`)));
  return menu(name);
}
async function begin(user: User, name = "Burn") {
  await user.click((await openMenu(user, name)).getByRole("button", { name: "Apply damage from this effect…" }));
  await screen.findByLabelText("Target amount");
}
const ready = () => waitFor(() => expect(inForm(/^Apply damage/)).toBeEnabled());

const TURN = "Round 1 · End of Vex’s turn";
const link = (board: DnD5eEncounterState, dueId: number | null = dueOf(board).id) => ({ applicationId: appOf(board).id, dueId });
const recipientsOf = (values: Record<string, unknown>) => (values.recipients as { recipient: { instanceId: number } }[]).map(row => row.recipient.instanceId);
/** The line drops while a request is out. Whether it was saved is known only after the next connection. */
const dropOnRequest = () => socket().autoAck("encounter:request", () => {
  socket().serverDisconnect();
  return { success: false, error: "No answer", unconfirmed: true };
});
const reconnect = () => act(async () => { socket().serverConnect(); await new Promise(resolve => setTimeout(resolve, 20)); });
/** The form is gone while the board is out, and can come back a render after the line does. */
const formBack = () => screen.findByRole("form", { name: "Action targets" });

test("a due turn opens a hit for whom it is owed by, with the caster's credit, and a double-click opens it once", async () => {
  const board = due();
  const { user } = await open(board);
  const burned = await openMenu(user);
  expect(burned.getByText(TURN)).toBeVisible();
  expect(burned.getByText("Damage due")).toBeVisible();
  await user.dblClick(burned.getByRole("button", { name: "Apply damage from this effect…" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(amount()).toHaveFocus());
  expect(form()).toHaveTextContent(`Burn · ${TURN}`);
  // Seren acts now. The hit is still Vex's.
  expect(inForm("Source · Vex")).toBeInTheDocument();
  expect(target("Orin")).toBeChecked();
  expect(target("Guard 4")).toBeChecked();
  expect(target("Seren")).toBeDisabled();
  expect(target("Guard 5")).toBeDisabled();
  await user.keyboard("6");
  await ready();
  await user.click(inForm(/^Apply damage/));
  expect(sent()).toMatchObject([{ expression: "6", actionSource: { kind: "combatant", instanceId: VEX }, link: link(board) }]);
  expect(recipientsOf(sent()[0])).toEqual([ORIN, GUARD]);
  expect(requests()[0].baseVersion).toBe(board.version);
});

test("Enter held through the acknowledgement sends one hit", async () => {
  const { user } = await open(due());
  await begin(user);
  await user.keyboard("6");
  await ready();
  fireEvent.keyDown(amount(), { key: "Enter" });
  fireEvent.submit(form());
  await user.keyboard("{Enter>5/}");
  await waitFor(() => expect(screen.queryByRole("form", { name: "Action targets" })).toBeNull());
  expect(requests()).toHaveLength(1);
});

test("Enter still held when the hit is gone does not press the effect's button, and a new press does", async () => {
  const { user } = await open(due());
  await begin(user);
  await user.keyboard("6");
  await ready();
  fireEvent.submit(form());
  await waitFor(() => expect(screen.queryByRole("form", { name: "Action targets" })).toBeNull());
  const opener = button(/^Inspect Orin/);
  expect(opener).toHaveFocus();
  expect(fireEvent.keyDown(opener, { key: "Enter", repeat: true })).toBe(false);
  expect(fireEvent.keyDown(opener, { key: " ", repeat: true })).toBe(false);
  await user.keyboard("{Enter}");
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(fireEvent.keyDown(document.body, { key: "Enter", repeat: true })).toBe(true);
  expect(requests()).toHaveLength(1);
});

test("the second press of a double-click on empty board keeps the new hit, and another press there closes it", async () => {
  const { user } = await open(due());
  await begin(user);
  const empty = document.querySelector("[data-gm-board]")!;
  fireEvent.click(empty, { detail: 2 });
  expect(amount()).toBeVisible();
  fireEvent.click(empty, { detail: 1 });
  expect(screen.queryByLabelText("Target amount")).toBeNull();
});

test("a turn answered in part offers the rest, and tells what was recorded and to whom it is credited", async () => {
  const board = answered(due(), { [GUARD]: hitFor(4, 1) });
  const { user } = await open(board);
  const burned = await openMenu(user);
  expect(burned.getByText("4 damage").parentElement).toHaveTextContent("Guard 4");
  await user.click(burned.getByRole("button", { name: "View result" }));
  expect(burned.getByText("Guard 4 · Credit · Seren")).toBeVisible();
  await user.click(burned.getByRole("button", { name: "Apply to Orin" }));
  await screen.findByLabelText("Target amount");
  expect(target("Orin")).toBeChecked();
  expect(target("Guard 4")).toBeDisabled();
  expect(form()).toHaveTextContent("Guard 4 · 4 damage already recorded");
  await user.keyboard("6");
  await ready();
  await user.click(inForm(/^Apply damage/));
  expect(recipientsOf(sent()[0])).toEqual([ORIN]);
});

test("missed turns are kept newest first, each with a hit of its own", async () => {
  let board = due();
  const first = dueOf(board).id;
  for (let turn = 0; turn < 5; turn++) board = advanced(board);
  expect(board.effects!.dueDamage).toHaveLength(2);
  const { user } = await open(board);
  const burned = await openMenu(user);
  expect(burned.getByText("2 hits due")).toBeVisible();
  const turns = burned.getByLabelText("Select hit");
  expect(within(turns).getAllByRole("option").map(option => option.textContent)).toEqual(["Round 2 · End of Vex’s turn · Due", `${TURN} · Due`]);
  await user.selectOptions(turns, `${TURN} · Due`);
  await user.click(burned.getByRole("button", { name: "Apply damage from this effect…" }));
  await user.keyboard("3");
  await ready();
  await user.click(inForm(/^Apply damage/));
  expect(sent()[0]).toMatchObject({ link: link(board, first) });
});

test("an answered turn offers no second hit, and a player's ordinary hit by the same caster is still free", async () => {
  const board = answered(due(), { [ORIN]: hitFor(6), [GUARD]: { kind: "none" } });
  const { user } = await open(board);
  const burned = await openMenu(user);
  expect(burned.getByText("Resolved")).toBeVisible();
  expect(burned.getByText("No damage")).toBeVisible();
  expect(burned.queryByRole("button", { name: /Apply|No damage this time/ })).toBeNull();
  await user.keyboard("{Escape}{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(button("Deal damage to Orin"));
  await user.keyboard("5");
  await ready();
  await user.click(inForm(/^Apply damage/));
  expect(sent()[0]).not.toHaveProperty("link");
});

test("without a timing every hit is a new one, beside the last, and a plain condition has none at all", async () => {
  let board = fight(venom, { source: VEX, targets: [ORIN], preset: { name: "Poisoned", conditions: [{ name: "poisoned" }] } });
  board = answered(board, { [ORIN]: hitFor(9) }, null);
  board = answered(board, { [ORIN]: hitFor(6), [GUARD]: hitFor(3) }, null);
  const { user } = await open(board);
  const row = await openMenu(user, "Venom");
  expect(row.getByText("Each new hit is entered separately.")).toBeVisible();
  expect(row.getByText("6 damage")).toBeVisible();
  expect(row.getByText("3 damage")).toBeVisible();
  expect(row.queryByText("9 damage")).toBeNull();
  expect(row.queryByText("Damage due")).toBeNull();
  await user.click(row.getByRole("button", { name: "Apply damage from this effect…" }));
  await user.keyboard("2");
  await ready();
  await user.click(inForm(/^Apply damage/));
  expect(sent()[0]).toMatchObject({ link: link(board, null) });
  await user.click(button(/^Inspect Orin · .*Venom/));
  await user.click(button(/^More for Poisoned/));
  expect(screen.queryByRole("region", { name: /^Damage from/ })).toBeNull();
});

test("No damage this time asks once, sends once, and changes nothing when it is canceled", async () => {
  const board = due();
  const { user } = await open(board);
  await openMenu(user);
  await user.click(button("No damage this time"));
  const dialog = () => within(screen.getByRole("dialog"));
  expect(dialog().getByText("Orin and Guard 4")).toBeVisible();
  await user.click(dialog().getByRole("button", { name: "Cancel" }));
  expect(button("No damage this time")).toHaveFocus();
  expect(requests()).toHaveLength(0);
  await user.click(button("No damage this time"));
  await user.dblClick(button("Record no damage"));
  expect(sent()).toEqual([{ type: "noDamage", dueId: dueOf(board).id, recipientIds: appOf(board).recipients.map(({ id }) => id) }]);
});

test("a turn answered in another tab closes the open question, and the line that dropped does not", async () => {
  const board = due();
  const { user, show } = await open(board);
  await openMenu(user);
  await user.click(button("No damage this time"));
  await act(async () => { socket().serverDisconnect(); });
  expect(button("Record no damage")).toBeDisabled();
  await reconnect();
  await waitFor(() => expect(button("Record no damage")).toBeEnabled());
  expect(screen.queryByText(/no longer due/)).toBeNull();
  await show(answered(board, { [ORIN]: hitFor(6), [GUARD]: hitFor(6) }));
  expect(screen.queryByRole("button", { name: "Record no damage" })).toBeNull();
  expect(screen.getByText(/That hit is no longer due/)).toBeVisible();
  expect(requests()).toHaveLength(0);
});

test("an unanswered No damage is told by the board that was read, never as somebody else's change", async () => {
  const board = due();
  const { user, holds } = await open(board);
  await openMenu(user);
  await user.click(button("No damage this time"));
  dropOnRequest();
  holds(answered(board, { [ORIN]: { kind: "none" }, [GUARD]: { kind: "none" } }));
  await user.click(button("Record no damage"));
  await reconnect();
  expect(screen.queryByText(/no longer due/)).toBeNull();
  expect(await screen.findByText(/It shows what is saved/)).toBeVisible();
  expect(requests()).toHaveLength(1);
});

test("nor while the line holds and only the answer is missing", async () => {
  const board = due();
  const { user, show } = await open(board);
  await openMenu(user);
  await user.click(button("No damage this time"));
  socket().autoAck("encounter:request", () => ({ success: false, error: "No answer", unconfirmed: true }));
  socket().autoAck("encounter:join", () => ({ success: false, error: "Server unavailable" }));
  await user.click(button("Record no damage"));
  await show(answered(board, { [ORIN]: { kind: "none" }, [GUARD]: { kind: "none" } }));
  expect(screen.queryByText(/no longer due/)).toBeNull();
  expect(requests()).toHaveLength(1);
});

test("a hit is set aside and comes back from the same turn with what was entered, open or held", async () => {
  const board = due();
  const { user } = await open(board);
  await begin(user);
  await user.keyboard("6");
  await user.click(screen.getByText("Adjust damage by target"));
  await user.click(share("Orin", "Half"));
  await user.click(button("Done"));
  await user.click(button("Set aside"));
  expect(button(/^Resume Damage · Burn · 2 targets/)).toBeVisible();
  await openMenu(user);
  expect(menu().queryByRole("button", { name: "No damage this time" })).toBeNull();
  await user.click(menu().getByRole("button", { name: "Resume damage" }));
  await waitFor(() => expect(amount()).toHaveFocus());
  expect(amount()).toHaveValue("6");
  await user.click(button(/^Adjust/));
  expect(share("Orin", "Half")).toHaveAttribute("aria-pressed", "true");
  await user.click(button("Done"));
  // Again from the effect while it is open: the same draft, and the keyboard back in it.
  await openMenu(user);
  await user.click(menu().getByRole("button", { name: "Resume damage" }));
  await waitFor(() => expect(amount()).toHaveFocus());
  expect(amount()).toHaveValue("6");
});

test("a third draft with changes is refused, and neither of the two is lost", async () => {
  const board = fight(burn, venom);
  const { user } = await open(advanced(board));
  await user.click(button("Deal damage to Seren"));
  await user.keyboard("2");
  await begin(user);
  await user.keyboard("6");
  await openMenu(user, "Venom");
  expect(menu("Venom").getByRole("button", { name: "Apply damage from this effect…" })).toBeDisabled();
  expect(menu("Venom").getByText(/Two drafts have changes/)).toBeVisible();
  await user.keyboard("{Escape}{Escape}");
  expect(amount()).toHaveValue("6");
  expect(button("Switch drafts").parentElement).toHaveTextContent("Damage · Seren");
});

test.each(["Cancel", "Escape"])("%s on an untouched hit goes back to its effect", async way => {
  const { user } = await open(due());
  await begin(user);
  if (way === "Cancel") await user.click(inForm("Cancel"));
  else await user.keyboard("{Escape}");
  expect(menu().getByText(TURN)).toBeVisible();
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  expect(requests()).toHaveLength(0);
});

test("1583 · what another tab recorded for one target leaves the hit, and the rest keeps its amount and share", async () => {
  const board = due();
  const { user, show } = await open(board);
  await begin(user);
  await user.keyboard("6");
  await user.click(screen.getByText("Adjust damage by target"));
  await user.click(share("Orin", "Half"));
  await user.click(button("Done"));
  await ready();
  await show(answered(board, { [GUARD]: hitFor(4) }));
  expect(form()).toHaveTextContent("Guard 4 · 4 damage already recorded.");
  expect(inForm(/^Apply damage/)).toBeDisabled();
  expect(requests()).toHaveLength(0);
  await user.click(inForm("Review Orin"));
  expect(amount()).toHaveValue("6");
  await user.click(button(/^Adjust/));
  expect(share("Orin", "Half")).toHaveAttribute("aria-pressed", "true");
  await user.click(button("Done"));
  await ready();
  expect(requests()).toHaveLength(0);
  await user.click(inForm(/^Apply damage/));
  expect(sent()).toHaveLength(1);
  expect(sent()[0]).toMatchObject({ expression: "6", link: link(board), recipients: [{ recipient: { instanceId: ORIN }, share: "half" }] });
});

test("the same while the hit is set aside", async () => {
  const board = due();
  const { user, show } = await open(board);
  await begin(user);
  await user.keyboard("6");
  await user.click(button("Set aside"));
  await show(answered(board, { [GUARD]: hitFor(4) }));
  expect(button(/^Resume Damage · Burn · Orin · Review targets/)).toBeVisible();
  await user.click(button(/^Resume Damage/));
  expect(form()).toHaveTextContent("Guard 4 · 4 damage already recorded.");
  await show(advanced(answered(board, { [GUARD]: hitFor(4) })));
  await user.click(inForm("Review Orin"));
  expect(amount()).toHaveValue("6");
  await ready();
});

test("a hit of another tab that ended the effect is told as recorded, with no forecast of this one", async () => {
  const board = due();
  const { user, show } = await open(board);
  await begin(user);
  await user.keyboard("6");
  await ready();
  await show(ended(answered(board, { [GUARD]: hitFor(4) })));
  await waitFor(() => expect(form()).toHaveTextContent("Guard 4 · 30/30 HP → 26/30 HP"));
  expect(form()).toHaveTextContent(/Guard 4 · 4 damage already recorded.*Burn has ended/);
  expect(form()).not.toHaveTextContent(/After hit/);
});

test("an effect that ends retires its hit, and one that comes back takes it up again", async () => {
  const board = due();
  const { user, show } = await open(board);
  await begin(user);
  await user.keyboard("6");
  await ready();
  const next = ended(board);
  await show(next);
  expect(form()).toHaveTextContent("Burn has ended or its turn was taken back, so this hit cannot be applied from it.");
  expect(inForm(/^Apply damage/)).toBeDisabled();
  await show({ ...structuredClone(board), version: next.version + 1 });
  expect(form()).not.toHaveTextContent("cannot be applied");
  expect(amount()).toHaveValue("6");
  await ready();
  expect(requests()).toHaveLength(0);
});

test("the credit follows a new source of the effect, but not over the GM's own choice", async () => {
  const board = due();
  const next = edit(board, { type: "edit", applicationId: appOf(board).id, revision: appOf(board).revision, source: 1 });
  const { user, show } = await open(board);
  await begin(user);
  await user.keyboard("6");
  await show(next);
  expect(form()).toHaveTextContent("Burn comes from somebody else now. Check the source.");
  await user.click(inForm("Source · Seren"));
  await user.click(inForm("Guard 5"));
  await show(edit(next, { type: "edit", applicationId: appOf(next).id, revision: appOf(next).revision, source: ORIN }));
  await ready();
  await user.click(inForm(/^Apply damage/));
  expect(sent()[0]).toMatchObject({ actionSource: { kind: "combatant", instanceId: 4 } });
});

test("a dead caster is still credited, and one in reserve must be replaced", async () => {
  const board = due();
  const dead = structuredClone(board);
  dead.entityStates[VEX].inGrave = true;
  const { user, show } = await open(dead);
  await begin(user);
  expect(form()).toHaveTextContent("Vex is in the Grave. Burn still credits them.");
  await user.keyboard("6");
  await ready();
  const reserve = { ...structuredClone(board), version: board.version + 1 };
  reserve.entityStates[VEX].inReserve = true;
  await show(reserve);
  expect(inForm("Source · Unavailable")).toBeInTheDocument();
  expect(inForm(/^Apply damage/)).toBeDisabled();
});

test("a caster who is a target is hit too, and a nominated next source stays for the next ordinary hit", async () => {
  const { user } = await open(advanced(fight({ ...burn, targets: [VEX, ORIN] })));
  await user.keyboard("{Alt>}");
  await user.click(button("Guard 5"));
  await user.keyboard("{/Alt}");
  await begin(user);
  expect(inForm("Source · Vex")).toBeInTheDocument();
  expect(target("Vex")).toBeChecked();
  await user.keyboard("6");
  await ready();
  await user.click(inForm(/^Apply damage/));
  expect(sent()[0]).toMatchObject({ actionSource: { instanceId: VEX } });
  expect(recipientsOf(sent()[0])).toEqual([VEX, ORIN]);
  await user.click(button("Deal damage to Orin"));
  expect(inForm("Source · Guard 5")).toBeInTheDocument();
});

test.each([["manual", "No source"], ["environment", "Environment"]] as const)(
  "an effect with source %s credits no creature", async (source, label) => {
    const { user } = await open(advanced(fight({ ...venom, source })));
    await begin(user, "Venom");
    expect(inForm(new RegExp(`^Source · (${label}|Unattributed|Unknown)`))).toBeInTheDocument();
    await user.keyboard("2");
    await ready();
    await user.click(inForm(/^Apply damage/));
    expect(sent()[0]).toMatchObject({ actionSource: { kind: source === "manual" ? "unknown" : source } });
  });

test("a hit whose reply was lost shows what the board recorded, and is never offered again", async () => {
  const board = due();
  const { user, holds } = await open(board);
  await begin(user);
  await user.keyboard("6");
  await ready();
  dropOnRequest();
  holds(answered(board, { [ORIN]: hitFor(6), [GUARD]: hitFor(3) }));
  await user.click(inForm(/^Apply damage/));
  expect(document.body).not.toHaveTextContent(/already recorded|not recorded|No longer eligible|not sent|Unsent/i);
  await reconnect();
  const result = await screen.findByRole("region", { name: "Recorded hit" });
  expect(result).toHaveTextContent("Orin · 6 damage · Guard 4 · 3 damage");
  expect(screen.queryByRole("button", { name: /^Review again|^Apply damage/ })).toBeNull();
  await user.click(within(result).getByRole("button", { name: "Close" }));
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  expect(requests()).toHaveLength(1);
});

/** 6 on Guard 4 and Zero on Orin is applied, and its reply is lost. The server holds what `after` makes of it. */
async function loseWithZero(after: (board: DnD5eEncounterState) => DnD5eEncounterState = board => board) {
  const board = due();
  const opened = await open(board);
  const { user, holds } = opened;
  await begin(user);
  await user.keyboard("6");
  await user.click(screen.getByText("Adjust damage by target"));
  await user.click(share("Orin", "Zero"));
  await user.click(button("Done"));
  await ready();
  dropOnRequest();
  holds(after(answered(board, { [GUARD]: hitFor(6) })));
  await user.click(inForm(/^Apply damage/));
  expect(document.body).not.toHaveTextContent(/already recorded|not recorded|still due:|no longer due/i);
  await reconnect();
  await within(await formBack()).findByRole("button", { name: "Review again" });
  return opened;
}

test("a lost hit with one target at Zero names what was recorded and who is still due, and goes on with the rest", async () => {
  const { user } = await loseWithZero();
  expect(form()).toHaveTextContent("Already recorded: Guard 4 · 6 damage. Still due: Orin.");
  expect(form()).not.toHaveTextContent(/not recorded|After hit/);
  await user.click(inForm("Review again"));
  expect(target("Orin")).toBeChecked();
  expect(target("Guard 4")).toBeDisabled();
  expect(form()).toHaveTextContent("Guard 4 · 6 damage already recorded");
  expect(amount()).toHaveValue("6");
  // Orin's Zero is kept, so there is nothing to apply but the answer that he takes none.
  expect(inForm("Record no damage · Orin")).toBeEnabled();
  expect(inForm(/^Apply damage/)).toBeDisabled();
  expect(requests()).toHaveLength(1);
});

test("a lost hit that ended its own effect tells its result before the end, and forecasts nothing for it", async () => {
  const { user } = await loseWithZero(board => ended(board));
  expect(form()).toHaveTextContent("Already recorded: Guard 4 · 6 damage. No longer due: Orin.");
  expect(form()).not.toHaveTextContent(/not recorded|After hit/);
  await user.click(inForm("Review again"));
  expect(form()).toHaveTextContent(/Guard 4 · 6 damage already recorded.*Burn has ended/);
  expect(form()).not.toHaveTextContent(/After hit/);
  expect(form()).toHaveTextContent("Damage Orin");
  await user.click(inForm("Close"));
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  expect(requests()).toHaveLength(1);
});

test("a lost hit is still told as recorded when the one who is due is taken off", async () => {
  const { user } = await loseWithZero();
  await user.click(target("Orin"));
  expect(form()).toHaveTextContent("Already recorded: Guard 4 · 6 damage. Still due: Orin.");
  expect(form()).not.toHaveTextContent(/not recorded/);
  expect(requests()).toHaveLength(1);
});

test("the same when the one who was hit is taken off before the board could be read", async () => {
  const board = due();
  const { user, holds, rejoins } = await open(board);
  await begin(user);
  await user.keyboard("6");
  await user.click(screen.getByText("Adjust damage by target"));
  await user.click(share("Orin", "Zero"));
  await user.click(button("Done"));
  await ready();
  socket().autoAck("encounter:request", () => ({ success: false, error: "No answer", unconfirmed: true }));
  socket().autoAck("encounter:join", () => ({ success: false, error: "Server unavailable" }));
  await user.click(inForm(/^Apply damage/));
  const again = await within(form()).findByRole("button", { name: "Read the board again" });
  await user.click(target("Guard 4"));
  expect(target("Guard 4")).not.toBeChecked();
  holds(answered(board, { [GUARD]: hitFor(6) }));
  rejoins();
  await user.click(again);
  await waitFor(() => expect(form()).toHaveTextContent("Already recorded: Guard 4 · 6 damage. Still due: Orin."));
  expect(form()).not.toHaveTextContent(/not recorded/);
});

test("a lost hit without a turn is never called recorded or not, and keeps everybody for a look at Activity", async () => {
  const board = answered(fight(venom), { [ORIN]: hitFor(9), [GUARD]: hitFor(9) }, null);
  const { user, holds } = await open(board);
  await begin(user, "Venom");
  await user.keyboard("6");
  await ready();
  dropOnRequest();
  holds(structuredClone(board));
  await user.click(inForm(/^Apply damage/));
  await reconnect();
  expect(await within(await formBack()).findByText("Board read again. Check Activity to see whether it applied.")).toBeVisible();
  expect(form()).not.toHaveTextContent(/recorded/i);
  await user.click(inForm("Review again"));
  expect(target("Orin")).toBeChecked();
  expect(target("Guard 4")).toBeChecked();
});

test("a lost hit the board does not show is sent again only by a new Apply", async () => {
  const board = due();
  const { user } = await open(board);
  await begin(user);
  await user.keyboard("6");
  await ready();
  dropOnRequest();
  await user.click(inForm(/^Apply damage/));
  await reconnect();
  expect(await within(await formBack()).findByText("Board read again. This hit is not recorded.")).toBeVisible();
  await user.click(inForm("Review again"));
  socket().autoAck("encounter:request", () => ({ success: true }));
  await ready();
  expect(requests()).toHaveLength(1);
  await user.click(inForm(/^Apply damage/));
  expect(sent()[1]).toMatchObject({ link: link(board), expression: "6" });
});

test("a lost hit that was set aside is in doubt until the board was read, then tells its result", async () => {
  const board = due();
  const { user, holds, rejoins, show } = await open(board);
  await begin(user);
  await user.keyboard("6");
  await ready();
  // The connection holds, but neither the hit nor the read after it is answered.
  socket().autoAck("encounter:request", () => ({ success: false, error: "No answer", unconfirmed: true }));
  holds(answered(board, { [ORIN]: hitFor(6), [GUARD]: hitFor(6) }));
  socket().autoAck("encounter:join", () => ({ success: false, error: "Server unavailable" }));
  await user.click(inForm(/^Apply damage/));
  expect(await within(form()).findByText(/It may have applied/)).toBeVisible();
  // The result can arrive by itself before the board was read. It may be this hit's own.
  await show(answered(board, { [ORIN]: hitFor(6), [GUARD]: hitFor(6) }));
  expect(form()).toHaveTextContent("2 targets");
  expect(form()).not.toHaveTextContent(/already recorded|not recorded|No longer eligible/i);
  await user.click(button("Set aside"));
  expect(button(/^Resume Damage · Burn · 2 targets$/)).toBeVisible();
  rejoins();
  await user.click(button(/^Resume Damage/));
  await user.click(await within(form()).findByRole("button", { name: "Read the board again" }));
  expect(await screen.findByRole("region", { name: "Recorded hit" })).toHaveTextContent("Orin · 6 damage");
  expect(requests()).toHaveLength(1);
});

test("a dropped line keeps the hit and sends nothing until the board is back", async () => {
  const board = due();
  const { user, holds } = await open(board);
  await begin(user);
  await user.keyboard("6");
  await ready();
  holds(advanced(board));
  await act(async () => { socket().serverDisconnect(); });
  expect(screen.queryByRole("button", { name: /^Apply damage/ })).toBeNull();
  await reconnect();
  await waitFor(() => expect(amount()).toHaveValue("6"));
  await ready();
  expect(requests()).toHaveLength(0);
});

test("two effects with one name and one caster are told apart, and each answers its own turn", async () => {
  const board = advanced(fight(burn, burn));
  const [first, second] = board.effects!.applications;
  const { user } = await open(board);
  await user.click(button(/^Inspect Orin · Burn/));
  const more = screen.getAllByRole("button", { name: /^More for Burn/ });
  expect(more).toHaveLength(2);
  await user.click(more[1]);
  await user.click(button("Apply damage from this effect…"));
  await user.keyboard("6");
  await ready();
  await user.click(inForm(/^Apply damage/));
  const { link: named } = sent()[0] as { link: { applicationId: number; dueId: number } };
  const chosen = [first, second].find(app => app.id === named.applicationId)!;
  expect(board.effects!.dueDamage!.find(row => row.id === named.dueId)!.applicationId).toBe(chosen.id);
});

test("whoever takes nothing stays due, and when nobody takes anything the turn is settled without a hit", async () => {
  const board = due();
  const { user } = await open(board);
  await begin(user);
  await user.keyboard("6");
  await user.click(screen.getByText("Adjust damage by target"));
  await user.click(share("Orin", "Zero"));
  await user.click(button("Done"));
  await ready();
  expect(form()).toHaveTextContent("Still due after Apply · Orin");
  await user.click(screen.getByText("Adjust damage by target"));
  await user.click(share("Guard 4", "Zero"));
  await user.click(button("Done"));
  expect(inForm(/^Apply damage/)).toBeDisabled();
  await user.dblClick(inForm(/^Record no damage · Orin, Guard 4/));
  expect(sent()).toEqual([{ type: "noDamage", dueId: dueOf(board).id, recipientIds: appOf(board).recipients.map(({ id }) => id) }]);
});

test("the console and the overview say that damage is due, and lead to the effect", async () => {
  const board = due();
  const { user, show } = await open(board);
  await user.click(button("Effects overview · 1 · Damage due"));
  await user.click(button("Damage due for Burn on Guard 4"));
  expect(menu().getByText(TURN)).toBeVisible();
  await user.keyboard("{Escape}{Escape}");
  await show(answered(board, { [GUARD]: hitFor(4) }));
  expect(screen.queryByRole("button", { name: "Damage due for Burn on Guard 4" })).toBeNull();
  expect(button("Damage due for Burn on Orin")).toBeVisible();
  await show(answered(board, { [GUARD]: hitFor(4), [ORIN]: hitFor(4) }));
  expect(button("Effects overview · 1")).toBeVisible();
});

test.each(["slow", "failed"])("a %s refresh holds the board: nothing chosen is sent, and the hit goes on when it is in", async read => {
  const board = due();
  const details = Promise.withResolvers<undefined>();
  let failing = read === "failed";
  const { user, holds } = await open(board, () => failing ? Promise.resolve(apiError(500, "Unexpected")) : details.promise);
  await begin(user);
  await user.keyboard("6");
  await ready();
  const joined = structuredClone(board);
  joined.version++;
  holds(joined);
  act(() => socket().serverEmit("encounter:operation", { encounterId: 7, operationId: "op", version: joined.version, createdAt: encounter.createdAt,
    appliedEvents: [{ type: "addEntity", values: { templateId: NEWCOMER, name: "Troll", hp: 84 } }] }));
  await waitFor(() => expect(inForm(/^Apply damage/)).toBeDisabled());
  if (read === "failed") await screen.findByText("The board could not be updated.");
  fireEvent.submit(form());
  await openMenu(user);
  expect(menu().getByRole("button", { name: "Resume damage" })).toBeDisabled();
  await user.keyboard("{Escape}{Escape}");
  expect(requests()).toHaveLength(0);
  failing = false;
  if (read === "failed") await user.click(button("Retry"));
  details.resolve(undefined);
  await ready();
  expect(amount()).toHaveValue("6");
  await user.click(inForm(/^Apply damage/));
  expect(sent()).toMatchObject([{ link: link(board), expression: "6" }]);
});

test("a hit another tab answered in full can only be closed", async () => {
  const board = due();
  const { user, show } = await open(board);
  await begin(user);
  await user.keyboard("6");
  await show(answered(board, { [ORIN]: hitFor(6), [GUARD]: hitFor(6) }));
  expect(form()).toHaveTextContent("Orin · 6 damage already recorded. Guard 4 · 6 damage already recorded.");
  expect(inForm(/^Apply damage/)).toBeDisabled();
  await user.click(inForm("Close"));
  expect(screen.queryByLabelText("Target amount")).toBeNull();
  expect(requests()).toHaveLength(0);
});
