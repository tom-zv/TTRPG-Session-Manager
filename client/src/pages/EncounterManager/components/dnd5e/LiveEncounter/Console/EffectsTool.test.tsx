import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { projectBoard } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import type { LegacyCondition } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import { LiveEncounter } from "../LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
afterEach(() => resetFakeSockets());

const encounter = { id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01" } as const;
const NAMES = ["Captain", "Seren", "Rook", "Vey", "Moss"];
const socket = () => fakeSocket("/encounter");
const requests = () => socket().emitsOf("encounter:request");
const tool = () => within(screen.getByRole("region", { name: "Effects" }));
const row = (text: string | RegExp) => tool().getByText(text).closest<HTMLElement>("[data-row]")!;
const press = (user: ReturnType<typeof userEvent.setup>, name: string | RegExp) => user.click(screen.getByRole("button", { name }));
const openTool = (user: ReturnType<typeof userEvent.setup>) => press(user, /^Effects overview/);

const wis = { ability: "wis", dc: { kind: "fixed", value: 15 }, anchor: "target", boundary: "end", onSuccess: "endRecipient", onFailure: "continue" } as const;
const frightened = { conditions: [{ name: "frightened" }] } as Partial<EffectPreset>;
type Apply = { source: number | "manual"; targets: number[]; preset: Partial<EffectPreset> & { name: string } };
const gaze: Apply = { source: 1, targets: [0, 3], preset: { name: "Dread gaze", ...frightened, concentration: true, saves: [wis],
  duration: { kind: "rounds", count: 8, anchor: "source", boundary: "end" } } };
const cry: Apply = { source: 3, targets: [0], preset: { name: "War cry", ...frightened, duration: { kind: "rounds", count: 1, anchor: "source", boundary: "end" } } };

/** Captain acts first, then Seren, Rook, Vey and Moss. */
function fight(applies: Apply[] = [gaze, cry], names = NAMES) {
  const board = normalizeDnD5eEncounterState(state(5, { id: 7, version: 3 }));
  board.entityStates.forEach((member, index) => Object.assign(member, { displayName: names[index], initiative: [22, 17, 12, 8, 6][index], initiativeEntered: true }));
  const live = rosterState(board);
  live.currentTurn = 0;
  live.roster.schedule = { ...live.roster.schedule, occurrence: { id: 1, position: "actor:0", reached: 22 }, remaining: ["actor:1", "actor:2", "actor:3", "actor:4"] };
  live.turnGeneration = 1;
  for (const { source, targets, preset } of applies) {
    projectBoard(live, changeEffects(live.effects!, live, { type: "apply", source, targets: targets.map(instanceId => ({ instanceId })), preset })!);
  }
  return live as DnD5eEncounterState;
}

/** The checks of the turn that ends were put off, as an advance leaves them. */
function deferred(board: DnD5eEncounterState) {
  const next = structuredClone(board);
  next.effects!.pending = pendingForTurn(rosterState(board)).map(prompt => ({ ...prompt, status: "deferred" as const }));
  next.effects!.nextId += 10;
  // Put off a round ago.
  next.currentRound++;
  return next;
}

async function open(board: DnD5eEncounterState) {
  installLayoutApis();
  installMatchMedia(1440);
  let shown = board;
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: board.entityStates.map(({ templateId, instanceId }) => ({
      templateId, name: NAMES[instanceId], role: "creature", controllerUserIds: [], controllerRevision: 3, createdAt: "2026-01-01",
      source: "MM", hp: 10, ac: 15, speeds: { walk: 30 }, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } })) })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
    http.get("/api/dnd5e/encounters/7/history", () =>
      json({ encounterId: 7, version: shown.version, phase: "running", runId: "fight", entries: [], nextCursor: null })),
    http.get("/api/dnd5e/encounters/library/notes/:id", () => json({ revision: 1, text: "" })),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(shown) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  const { queryClient } = renderWithProviders(<KeyboardShortcutsProvider><LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm /></KeyboardShortcutsProvider>,
    { route: "/encounter-manager/1/7", campaigns: [testCampaign({ id: 1 })], user: testUser({ id: 1, isGm: true }) });
  await waitFor(() => expect(screen.getByRole("button", { name: /Next Turn/ })).toBeEnabled(), { timeout: 4000 });
  return {
    user: userEvent.setup(),
    show: async (next: DnD5eEncounterState) => {
      shown = next;
      await act(async () => {
        queryClient.setQueryData(ENCOUNTER_KEYS.state(7), { encounterState: structuredClone(next) });
        await new Promise(resolve => setTimeout(resolve, 20));
      });
    },
  };
}
const inspected = () => [...document.querySelectorAll("[data-entity-instance-id]")].map(one => [one.getAttribute("aria-selected"), one.getAttribute("aria-current"), one.className].join());

test("the effects are listed by target in initiative order, and a link shows one under its source and back without selecting anybody", async () => {
  const { user } = await open(fight());
  const before = inspected();
  await openTool(user);
  expect(tool().getAllByRole("region").map(group => group.getAttribute("aria-label"))).toEqual(["Captain", "Vey"]);
  const captain = within(tool().getByRole("region", { name: "Captain" }));
  expect(captain.getByRole("img", { name: "2 independent causes" })).toHaveTextContent("2");
  expect(captain.getByText("8 rounds left")).toBeVisible();
  expect(captain.getByRole("img", { name: "Last round" })).toBeVisible();

  await user.click(captain.getByRole("button", { name: "Show Dread gaze under Seren, concentrating" }));
  expect(tool().getByRole("button", { name: "Source" })).toHaveAttribute("aria-pressed", "true");
  expect(row("Dread gaze")).toHaveFocus();
  expect(row("Dread gaze")).toHaveTextContent(/Frightened.*Concentration.*Captain.*Vey.*8 rounds left/);

  await user.click(within(row("Dread gaze")).getByRole("button", { name: "Show Dread gaze on Vey" }));
  expect(tool().getByRole("button", { name: "Target" })).toHaveAttribute("aria-pressed", "true");
  expect(within(tool().getByRole("region", { name: "Vey" })).getByText("Dread gaze").closest("[data-row]")).toHaveFocus();
  expect(inspected()).toEqual(before);
  expect(requests()).toHaveLength(0);

  // Another opening starts over at Target.
  await user.click(tool().getByRole("button", { name: "Source" }));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("region", { name: "Effects" })).toBeNull();
  await openTool(user);
  expect(tool().getByRole("button", { name: "Target" })).toHaveAttribute("aria-pressed", "true");
});

test("a source in the Grave keeps its effects and says where it is, and clocks that differ are not told as one", async () => {
  const board = fight();
  board.entityStates[3].inGrave = true;
  board.effects!.applications[0].recipients[1].clock = { ...board.effects!.applications[0].clock!, remaining: 3 };
  const { user } = await open(board);
  await openTool(user);
  await user.click(tool().getByRole("button", { name: "Show War cry under Vey, in Grave" }));
  const vey = tool().getByRole("region", { name: "Vey" });
  expect(vey).toHaveTextContent(/^VeyIn Grave/);
  expect(within(vey).getByText("War cry").closest("[data-row]")).toHaveFocus();
  expect(within(tool().getByRole("region", { name: "Seren" })).getByText("Varies by target")).toBeVisible();
});

test("a save of the turn that ends opens its review at that target, and Back returns to the same place with the answer kept", async () => {
  const { user } = await open(fight());
  await openTool(user);
  await user.click(tool().getByRole("button", { name: "Source" }));
  const rows = tool().getByText("Dread gaze").closest<HTMLElement>("[data-row]")!.parentElement!.parentElement!;
  rows.scrollTop = 40;
  await user.dblClick(within(row("Dread gaze")).getByRole("button", { name: "Review turn end save for Dread gaze from Seren" }));
  const review = within(await screen.findByRole("region", { name: "Before advancing" }));
  const save = review.getByRole("group", { name: /^Captain · End of turn · Round 1 · Dread gaze save/ });
  await waitFor(() => expect(save).toHaveFocus());
  expect(review.queryByRole("button", { pressed: true })).toBeNull();
  await user.click(within(save).getByRole("button", { name: "Pass" }));
  await user.click(review.getByRole("button", { name: "Back" }));

  expect(tool().getByRole("button", { name: "Source" })).toHaveAttribute("aria-pressed", "true");
  const link = tool().getByRole("button", { name: "Review turn end save for Dread gaze from Seren" });
  expect(link).toHaveFocus();
  expect(tool().getByText("Dread gaze").closest<HTMLElement>("[data-row]")!.parentElement!.parentElement!.scrollTop).toBe(40);
  // The key that went back is still down on the link that has the focus now.
  expect(fireEvent.keyDown(link, { key: "Enter", repeat: true })).toBe(false);

  await user.click(link);
  expect(within(await screen.findByRole("region", { name: "Before advancing" })).getByRole("button", { name: "Pass", pressed: true })).toBeVisible();
  await user.keyboard("{Escape}");
  expect(tool().getByRole("button", { name: /^Review turn end save/ })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("region", { name: "Effects" })).toBeNull();
  expect(requests()).toHaveLength(0);
});

test("a save that was put off opens Pending at that save, also beside one of the same name, and leads back", async () => {
  const twins = [{ ...gaze, preset: { ...gaze.preset, concentration: false } }, { ...gaze, preset: { ...gaze.preset, concentration: false } }];
  const { user } = await open(deferred(fight(twins)));
  await openTool(user);
  const second = tool().getAllByRole("button", { name: "Open pending check for Dread gaze on Captain" })[1];
  expect(second).toHaveTextContent("Deferred");
  await user.click(second);
  const pending = within(screen.getByRole("region", { name: "Pending" }));
  const saves = pending.getAllByRole("group", { name: /^Captain · .*Dread gaze save · WIS \+0 vs DC 15 · from Seren · \d of 2$/ });
  expect(saves).toHaveLength(2);
  expect(saves[1]).toHaveFocus();
  await user.click(pending.getByRole("button", { name: "Back to Effects" }));
  expect(tool().getAllByRole("button", { name: "Open pending check for Dread gaze on Captain" })[1]).toHaveFocus();
  // Opened from the bar, the same list has nowhere to go back to.
  await press(user, "Dismiss encounter tool");
  await press(user, /pending$/);
  expect(screen.getByRole("button", { name: "Close" })).toBeVisible();
});

test("a save for another turn is told without a link", async () => {
  const { user } = await open(fight());
  await openTool(user);
  const vey = within(tool().getByRole("region", { name: "Vey" }));
  expect(vey.getByText("Turn end")).toHaveAttribute("title", "WIS 15 at turn end");
  expect(vey.queryByRole("button", { name: /^Review turn end/ })).toBeNull();
});

test("a cause opens the one cause view at its condition, over a list that stays where it was", async () => {
  const { user, show } = await open(fight());
  await openTool(user);
  await user.click(tool().getByRole("button", { name: "Source" }));
  await user.click(tool().getByRole("button", { name: "Manage War cry from Vey" }));
  const view = within(await screen.findByRole("dialog", { name: "Active effects" }));
  expect(view.getByRole("button", { name: /Frightened ×2/, pressed: true })).toBeVisible();
  // The effect ends while its view is open, and with it the control that opened the view.
  const board = fight();
  const ended = rosterState({ ...board, version: board.version + 1 });
  projectBoard(ended, changeEffects(ended.effects!, ended, { type: "remove", applicationId: board.effects!.applications[1].id, revision: board.effects!.applications[1].revision })!);
  await show(ended as DnD5eEncounterState);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(tool().getByRole("button", { name: "Source" })).toHaveAttribute("aria-pressed", "true");
  expect(tool().queryByText("War cry")).toBeNull();
  await waitFor(() => expect(screen.getByRole("region", { name: "Effects" })).toHaveFocus());
});

test("two combatants of one name and two effects of one name are led to by themselves", async () => {
  const venom = (target: number): Apply => ({ source: "manual", targets: [target], preset: { name: "Venom" } });
  const { user } = await open(fight([venom(3), venom(4)], ["Captain", "Seren", "Rook", "Outrider", "Outrider"]));
  await openTool(user);
  await user.click(tool().getAllByRole("button", { name: "Show Venom under Manual" })[1]);
  const rows = tool().getAllByText(/^Venom · #/).map(one => one.closest<HTMLElement>("[data-row]")!);
  expect(rows).toHaveLength(2);
  expect(rows[1]).toHaveFocus();
  await user.click(within(rows[1]).getByRole("button", { name: /^Show Venom on Outrider/ }));
  expect(tool().getAllByRole("region", { name: /^Outrider/ })[1]).toContainElement(document.activeElement as HTMLElement);
});

test("the list and its place outlast a lost connection, and what has no effect behind it is listed too", async () => {
  const board = fight([]);
  board.effects!.manualConcentration = [2];
  board.effects!.fallenProne = [4];
  board.entityStates[2].isConcentrating = true;
  // A record from before effects had a source.
  board.effects!.legacy = [{ id: 90, instanceId: 0, condition: { name: "Blinded", duration: 2 } as LegacyCondition["condition"], clock: null }];
  const { user } = await open(board);
  await openTool(user);
  await user.click(tool().getByRole("button", { name: "Source" }));
  expect(tool().getByRole("region", { name: "Rook" })).toHaveTextContent("Manual concentration");
  act(() => { socket().serverDisconnect(); });
  expect(tool().getByRole("button", { name: "Source" })).toHaveAttribute("aria-pressed", "true");
  await user.click(tool().getByRole("button", { name: "Show Prone on Moss" }));
  expect(row("Fell prone")).toHaveFocus();
  expect(within(tool().getByRole("region", { name: "Captain" })).getByRole("button", { name: "Manage Blinded on Captain" })).toHaveTextContent("Older entry");
});
