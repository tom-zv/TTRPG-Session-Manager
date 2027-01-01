import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CombatEventRecord, EncounterCombatStats, UpdateCombatEventRequest } from "shared/DTO/combatStats.js";
import { aggregateCombatEvents, computeAttributionSummary } from "shared/domain/encounters/dnd5e/combatEvents.js";
import type { DnD5eEncounterState, DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { state } from "shared/domain/encounters/dnd5e/testSupport.js";
import type { EncounterOperation, EncounterRequest } from "shared/sockets/encounters/types.js";
import { CAMPAIGN_KEYS } from "src/api/query/keys.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { prepReads } from "src/test/msw/prepReads.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { ENCOUNTER_KEYS } from "../../api/dnd5e/encounters/query/keys.js";
import { GmLiveEncounter } from "../dnd5e/LiveEncounter/GmLiveEncounter.js";
import { LiveEncounter } from "../dnd5e/LiveEncounter/LiveEncounterView.js";
import { CampaignStatsView } from "./CampaignStatsView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const gm = testUser();
const player = testUser({ id: 2, isGm: false });
const campaign = testCampaign({ id: 8 });
const encounter: DnD5eEncounterSummary = {
  id: 20, name: "Ford crossing", campaignId: campaign.id, system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01", entityCount: 2,
};
const statsUrl = `/api/dnd5e/encounters/${encounter.id}/stats`;
const aria: DnD5eEntityDetails = {
  templateId: 100, name: "Aria", role: "pc", controllerUserIds: [player.id], createdAt: "2026-01-01",
  source: "homebrew", imported: false, locallyEdited: false, ac: 15, hp: 10, speeds: { walk: 30 },
  size: "medium", alignment: "neutral", abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
};
const goblin: DnD5eEntityDetails = { ...aria, templateId: 101, name: "Goblin", role: "creature", controllerUserIds: [] };
const none = { damageDealt: 0, damageTaken: 0, healingDone: 0, timesDowned: 0, deaths: 0 };
const hit: CombatEventRecord = {
  id: 31, encounterId: encounter.id, campaignId: campaign.id, operationVersion: 1, roundNum: 1, turnIndex: 0,
  eventType: "damage", targetInstanceId: 1, targetEntityId: goblin.templateId, targetName: goblin.name,
  targetRole: "creature", targetSide: "enemy", targetGroup: null, sourceKind: "unknown", sourceInstanceId: null, sourceEntityId: null,
  sourceName: null, sourceRole: null, sourceSide: null, sourceGroup: null, actor: null, correctedFrom: null, recordedByUserId: gm.id, rawAmount: 7, effectiveAmount: 7,
  tempHpAbsorbed: 0, overkillAmount: 0, causedDown: false, causedKill: false, deathSaveOutcome: null,
  isVoided: false, createdAt: "2026-11-01",
};

let liveVersion: number;
let snapshot: DnD5eEncounterState;
let events: CombatEventRecord[];
let patches: UpdateCombatEventRequest[];
const stats = (): EncounterCombatStats => {
  return {
    encounterId: encounter.id, campaignId: campaign.id, encounterName: encounter.name, runId: null, phase: snapshot.phase,
    totalRounds: snapshot.currentRound, sideTotals: { party: none, ally: none, neutral: none, enemy: none, unknown: none }, combatants: aggregateCombatEvents(events, "encounter"),
    attribution: computeAttributionSummary(events),
    events,
  };
};

beforeEach(() => {
  server.use(...prepReads);
  installLayoutApis();
  snapshot = state(2, { id: encounter.id });
  liveVersion = snapshot.version;
  events = [];
  patches = [];
  server.use(
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.get(`/api/campaigns/${campaign.id}/encounter-history`, () => json({ encounters: [] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [aria, goblin] })),
    http.get("/api/dnd5e/encounters/:id/history", () => json({
      encounterId: encounter.id, version: snapshot.version, phase: snapshot.phase, runId: null, entries: [], nextCursor: null,
    })),
    http.get("/api/dnd5e/encounters/20/damage-preview", ({ request }) => {
      const params = new URL(request.url).searchParams;
      const source = params.get("sourceId");
      const member = (instanceId: number) => ({ instanceId, templateId: snapshot.entityStates[instanceId].templateId });
      const targetId = Number(params.get("targetIds"));
      return json({ encounterId: encounter.id, runId: null, version: liveVersion,
        source: source === "none" ? null : member(Number(source)),
        recipients: [{ recipient: member(targetId), facts: { targetId, status: "known", defenses: [] } }],
      });
    }),
    http.get(statsUrl, () => json(stats())),
    http.patch(`/api/dnd5e/encounters/${encounter.id}/combat-events/${hit.id}`, async ({ request }) => {
      const patch = await request.json() as UpdateCombatEventRequest;
      patches.push(patch);
      const updated = {
        ...events[0],
        ...(patch.source && {
          sourceKind: patch.source.kind,
          sourceInstanceId: 0,
          sourceEntityId: aria.templateId,
          sourceName: aria.name,
          sourceRole: aria.role,
        }),
        isVoided: patch.isVoided ?? events[0].isVoided,
      };
      events = [updated];
      return json(updated);
    }),
  );
  const socket = fakeSocket("/encounter");
  socket.autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  socket.autoAck("encounter:leave", () => ({ success: true }));
  socket.autoAck("encounter:request", () => ({ success: true }));
});

afterEach(() => resetFakeSockets());

const entries = () => screen.queryAllByRole("list", { name: /^Combat events/ }).flatMap(list => [...list.querySelectorAll<HTMLElement>(":scope > li")]);
const entry = () => entries()[0]!;

function Board() {
  const { currentUser } = useAuth();
  const Encounter = currentUser?.isGm ? GmLiveEncounter : LiveEncounter;
  return currentUser && (
    <Encounter
      system="dnd5e"
      campaignId={campaign.id}
      encounterId={encounter.id}
      isGm={currentUser.isGm}
      playerBoard={currentUser.isGm ? undefined : { details: encounter }}
    />
  );
}

function renderBoard(user = gm) {
  return renderWithProviders(<Board />, { user, campaigns: [campaign] });
}

function broadcast(version: number, ...appliedEvents: DnD5eEncounterEvent[]) {
  liveVersion = version;
  const operation: EncounterOperation = {
    encounterId: encounter.id, operationId: `v${version}`, version, createdAt: "2026-11-01", appliedEvents,
  };
  act(() => fakeSocket("/encounter").serverEmit("encounter:operation", operation));
}

function lastCommand() {
  const [request] = fakeSocket("/encounter").emitsOf("encounter:request").at(-1) ?? [];
  return (request as EncounterRequest<DnD5eEncounterEvent> | undefined)?.requestedEvents[0];
}

const damage = (name: string) => screen.getByRole("button", { name: `Deal damage to ${name}` });
const actingAs = (name: RegExp) => screen.findByRole("button", { name });

/** The editor's own button names the change it makes. */
const submit = () => within(screen.getByRole("form")).getAllByRole("button")
  .find(button => button.getAttribute("type") === "submit")!;

async function applyAction(user: ReturnType<typeof userEvent.setup>) {
  const apply = submit();
  await waitFor(() => expect(apply).toBeEnabled());
  await user.click(apply);
}

test("GM auto-source follows the turn, leaves automatic self-damage unattributed, and honors an explicit override", async () => {
  const user = userEvent.setup();
  renderBoard();
  await actingAs(/Acting as: Aria \(Turn\)/);

  for (const [instanceId, name] of ["Aria", "Goblin"].entries()) {
    await user.click(damage(name));
    await user.keyboard("5");
    await applyAction(user);
    expect(lastCommand()).toMatchObject({ type: "reviewDamage", values: {
      recipients: [{ recipient: { instanceId } }], expression: "5",
      ...(instanceId === 0 ? { actionSource: { kind: "unknown" } } : { actionSource: { kind: "combatant", instanceId: 0 }, guardedDamageTargetId: 0 }),
    } });
  }
  await user.click(screen.getByRole("button", { name: "Heal Aria" }));
  await user.keyboard("5");
  await applyAction(user);
  expect(lastCommand()).toEqual({ type: "heal", values: { targetId: 0, amount: 5, source: { kind: "combatant", instanceId: 0 } } });

  await user.click(await actingAs(/Acting as: Aria/));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Aria" }));
  await user.click(damage("Aria"));
  await user.keyboard("5");
  await applyAction(user);
  expect(lastCommand()).toMatchObject({ values: { actionSource: { kind: "combatant", instanceId: 0 } } });

  expect(lastCommand()?.values).not.toHaveProperty("guardedDamageTargetId");
  await user.click(await actingAs(/Acting as: Aria/));
  await user.click(screen.getByRole("button", { name: "Environment / Hazard" }));
  await user.click(damage("Aria"));
  await user.keyboard("5");
  await applyAction(user);
  expect(lastCommand()).toMatchObject({ values: { actionSource: { kind: "environment" } } });

  broadcast(1, { type: "nextTurn", values: {} });
  await actingAs(/Acting as: Goblin \(Turn\)/);
  await user.click(damage("Aria"));
  await user.keyboard("5");
  await applyAction(user);
  expect(lastCommand()).toMatchObject({ values: { actionSource: { kind: "combatant", instanceId: 1 } } });

  // The original round/turn coordinates cannot revive the previously selected Environment.
  broadcast(2, { type: "nextTurn", values: {} });
  await actingAs(/Acting as: Aria \(Turn\)/);
});

test("HP controls reject fractions before sending and accept whole damage, healing and direct HP edits", async () => {
  const user = userEvent.setup();
  snapshot = state(2, { id: encounter.id, phase: "setup", currentRound: 0 });
  renderBoard();
  await screen.findByRole("button", { name: "Open initiative" });
  // Setup edits HP from the row's HP button, in the panel beside the roster.
  await user.click(screen.getByRole("button", { name: /^Aria · Edit starting HP/ }));
  const ariaRow = within(screen.getByRole("complementary", { name: "Overview and inspector" }));

  for (const [label, type] of [["Maximum HP", "setHp"], ["Current HP", "setCurrentHp"]] as const) {
    fireEvent.keyDown(ariaRow.getByRole("button", { name: `${label}: 10` }), { key: "Enter" });
    const input = ariaRow.getByRole("textbox", { name: label });
    const previous = lastCommand();
    fireEvent.change(input, { target: { value: "2.5" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toBeInvalid();
    expect(lastCommand()).toEqual(previous);
    fireEvent.change(input, { target: { value: "3" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(lastCommand()).toEqual({ type, values: { targetId: 0, hp: 3 } });
  }

  broadcast(1, { type: "startCombat", values: {} });
  await actingAs(/Acting as: Aria/);
  // The row has no amount field: − and + open the reviewed editor, which refuses a fraction and takes a whole amount.
  await user.click(damage("Goblin"));
  await user.keyboard("2.5");
  expect(submit()).toBeDisabled();
  await user.clear(screen.getByLabelText("Target amount"));
  await user.keyboard("3");
  await applyAction(user);
  expect(lastCommand()).toMatchObject({ type: "reviewDamage", values: { portions: [{ amount: 3 }] } });
  await user.click(screen.getByRole("button", { name: "Heal Goblin" }));
  await user.keyboard("2.5");
  expect(submit()).toBeDisabled();
  await user.clear(screen.getByLabelText("Target amount"));
  await user.keyboard("3");
  await applyAction(user);
  expect(lastCommand()).toMatchObject({ type: "heal", values: { amount: 3 } });

  await user.click(screen.getAllByRole("button", { name: "Temporary HP: 0" })[0]);
  await user.keyboard("2.5{Enter}");
  expect(submit()).toBeDisabled();
  expect(lastCommand()).toMatchObject({ type: "heal" });
  await user.clear(screen.getByLabelText("Target amount"));
  await user.keyboard("3");
  await applyAction(user);
  expect(lastCommand()).toEqual({ type: "setTempHp", values: { targetId: 0, tempHp: 3, source: { kind: "combatant", instanceId: 0 } } });
});

test("an open GM drawer updates after a committed hit and corrections refresh encounter and campaign statistics", async () => {
  const user = userEvent.setup();
  const { queryClient } = renderBoard();
  const statsButton = await screen.findByRole("button", { name: "Stats & Log" });
  const campaignKeys = [CAMPAIGN_KEYS.stats(gm.id, campaign.id), CAMPAIGN_KEYS.stats(gm.id, campaign.id, true),
    CAMPAIGN_KEYS.stats(player.id, campaign.id)];
  const unrelated = CAMPAIGN_KEYS.stats(gm.id, campaign.id + 1);
  queryClient.setQueryData(unrelated, "unrelated");

  await user.click(statsButton);
  const dialog = within(screen.getByRole("dialog", { name: "Encounter Statistics" }));
  expect(await dialog.findByRole("heading", { name: "No statistics recorded" })).toBeInTheDocument();
  expect(queryClient.getQueryData(ENCOUNTER_KEYS.statsForUser(encounter.id, player.id))).toBeUndefined();

  events = [hit];
  broadcast(1, { type: "damage", values: { targetId: 1, amount: 7, source: { kind: "unknown" } } });
  await user.click(await dialog.findByRole("button", { name: "1 unattributed hit" }));
  expect(dialog.getByRole("tab", { name: "Combat Log" })).toHaveFocus();
  expect(dialog.getByText("Unattributed damage")).toBeInTheDocument();
  await user.click(entry().querySelector("summary")!);
  expect(entry()).toHaveTextContent("UnattributedGoblin−7 HP");
  expect(within(entry()).getByText("7 damage applied to Goblin")).toBeInTheDocument();

  snapshot.phase = "ended";
  broadcast(2, { type: "endCombat", values: {} });
  await screen.findByText(/Ended · Round/);
  expect(screen.queryByRole("button", { name: /Add Entity|End combat|Next Turn/, hidden: true })).toBeNull();
  expect(screen.getByRole("button", { name: "Encounter", hidden: true })).toBeEnabled();

  for (const key of campaignKeys) queryClient.setQueryData(key, "cached");
  await user.selectOptions(dialog.getByRole("combobox", { name: /Source for damage to Goblin/ }), "0");
  await waitFor(() => expect(dialog.getByText("No unattributed damage.")).toBeInTheDocument());
  expect(patches).toEqual([{ source: { kind: "combatant", instanceId: 0 } }]);
  expect(campaignKeys.map((key) => queryClient.getQueryState(key)?.isInvalidated)).toEqual([true, true, true]);
  expect(queryClient.getQueryState(unrelated)?.isInvalidated).toBe(false);

  await user.click(dialog.getByRole("button", { name: "Show all" }));
  await user.click(entry().querySelector("summary")!);
  expect(entry()).toHaveTextContent("AriaGoblin−7 HP");
  expect(dialog.getByRole("combobox", { name: /Source for damage to Goblin/ })).toHaveDisplayValue("Aria");
  await user.click(dialog.getByRole("button", { name: "Void event 31" }));
  expect(await dialog.findByText("Voided")).toBeInTheDocument();
  expect(patches.at(-1)).toEqual({ isVoided: true });
  await user.click(dialog.getByRole("tab", { name: "Summary" }));
  expect(await dialog.findByRole("heading", { name: "No statistics recorded" })).toBeInTheDocument();
  await user.click(dialog.getByRole("tab", { name: "Combat Log" }));
  await user.click(entry().querySelector("summary")!);
  await user.click(await dialog.findByRole("button", { name: "Restore event 31" }));
  expect(await dialog.findByRole("button", { name: "Void event 31" })).toBeInTheDocument();
  expect(patches.at(-1)).toEqual({ isVoided: false });
  await user.click(dialog.getByRole("tab", { name: "Summary" }));
  expect(within(dialog.getByRole("row", { name: /^Aria PC/ })).getAllByRole("cell")[0]).toHaveTextContent("7");
});

test("a single-PC player attributes their self-damage even on another turn and gets a read-only summary after the fight", async () => {
  const user = userEvent.setup();
  snapshot = state(2, { id: encounter.id, currentTurn: 1 });
  let statsReads = 0;
  server.use(
    http.get(statsUrl, () => {
      statsReads += 1;
      return json(stats());
    }),
    http.get("/api/dnd5e/entities/mine", ({ request }) => {
      const campaignId = Number(new URL(request.url).searchParams.get("campaignId"));
      if (campaignId !== campaign.id) return apiError(404, "Campaign not found");
      return json({
        entities: [{
          templateId: aria.templateId, name: aria.name, role: aria.role, hp: aria.hp, size: aria.size,
          featuredNpc: false, source: aria.source, imported: aria.imported, locallyEdited: aria.locallyEdited,
        }],
      });
    }),
  );
  const { queryClient } = renderBoard(player);
  const notesReads: string[] = [];
  server.use(http.get("/api/dnd5e/encounters/library/notes/:id", ({ request }) => {
    notesReads.push(request.url);
    return json({ revision: 1, text: "private" });
  }));
  await user.click(await screen.findByRole("button", { name: /Aria/, pressed: true }));
  expect(screen.queryByRole("button", { name: /Acting as:|Stats & Log/ })).not.toBeInTheDocument();
  // A hit the player receives starts uncredited. Naming themselves is their deliberate choice.
  await user.click(screen.getByRole("button", { name: "Damage" }));
  await user.keyboard("5");
  expect(screen.getByRole("button", { name: "Add source" })).toBeVisible();
  await applyAction(user);
  expect(lastCommand()).toMatchObject({ type: "reviewDamage", values: { actionSource: { kind: "unknown" }, expression: "5" } });
  await user.click(screen.getByRole("button", { name: "Damage" }));
  await user.keyboard("5");
  await user.click(screen.getByRole("button", { name: "Add source" }));
  await user.click(screen.getByRole("option", { name: "Aria Self-inflicted" }));
  expect(screen.getByRole("button", { name: "Self-inflicted" })).toBeVisible();
  await applyAction(user);
  expect(lastCommand()).toMatchObject({ type: "reviewDamage", values: { actionSource: { kind: "combatant", instanceId: 0 }, source: { instanceId: 0 } } });
  expect(statsReads).toBe(0);
  await user.click(screen.getByRole("button", { name: "Activity" }));
  expect(screen.queryByRole("button", { name: "Notes" })).toBeNull();

  snapshot = { ...snapshot, phase: "ended" };
  events = [hit, { ...hit, id: 32, isVoided: true }];
  broadcast(1, { type: "endCombat", values: {} });
  await user.click(await screen.findByRole("button", { name: "Stats & Log" }));
  const dialog = within(screen.getByRole("dialog", { name: "Encounter Statistics" }));
  expect(await dialog.findByRole("table", { name: "Combatant statistics" })).toBeInTheDocument();
  await user.click(dialog.getByRole("tab", { name: "Combat Log" }));
  expect(entries()).toHaveLength(1);
  expect(dialog.queryByRole("combobox", { name: /Source for/ })).not.toBeInTheDocument();
  expect(dialog.queryByRole("button", { name: /Void|Restore/ })).not.toBeInTheDocument();

  broadcast(2, { type: "resetEncounter", values: {} });
  expect(screen.queryByRole("dialog", { name: "Encounter Statistics" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Stats & Log" })).not.toBeInTheDocument();
  expect(queryClient.getQueryData(ENCOUNTER_KEYS.statsForUser(encounter.id, player.id))).toBeUndefined();
  expect(statsReads).toBe(1);
  expect(notesReads).toEqual([]);
});

test("comparison sorts inside recorded sides and keeps zero-damage support, unknown roles and pool members", async () => {
  const user = userEvent.setup();
  const group = { id: 8, name: "Pack", publicName: null, templateId: null, memberIds: [2], pooled: true };
  events = [
    { ...hit, sourceName: "Pack", sourceKind: "group", sourceInstanceId: 2, sourceGroup: group, sourceSide: "ally" },
    { ...hit, id: 32, sourceName: "Medic", sourceKind: "combatant", sourceInstanceId: 0, sourceRole: "pc", eventType: "heal" },
    { ...hit, id: 33, targetSide: null, targetName: "Legacy", targetInstanceId: 4 },
    { ...hit, id: 34, targetSide: "neutral", targetName: "Courier", targetInstanceId: 5 },
  ];
  renderBoard();
  await user.click(await screen.findByRole("button", { name: "Stats & Log" }));
  const dialog = within(screen.getByRole("dialog"));
  await dialog.findByRole("table");
  for (const side of [/^Allies/, /^Neutral/, /^Enemies/, /^Side unknown/]) {
    const band = dialog.queryByRole("button", { name: side });
    if (band) await user.click(band);
  }
  await user.click(dialog.getByRole("button", { name: /Pack/ }));
  await user.selectOptions(dialog.getByLabelText("Compare"), "damageTaken");
  await user.click(dialog.getByRole("button", { name: "Combatant" }));
  expect(dialog.getAllByRole("rowheader").filter(cell => cell.getAttribute("scope") === "row").map(cell => cell.textContent)).toEqual([
    "Medic PC", "Pack Group", "Pack", "Courier Creature", "Goblin Creature", "Legacy Creature",
  ]);
  expect(dialog.getByRole("button", { name: /Pack Group/ })).toHaveAttribute("aria-expanded", "true");
  expect(dialog.getByRole("row", { name: /^Medic PC/ })).toHaveTextContent("007");
});

function patrol() {
  server.use(http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })));
  snapshot.phase = "ended";
  const first: CombatEventRecord = {
    ...hit, sourceKind: "combatant", sourceRole: "pc", sourceInstanceId: 0, sourceEntityId: 100,
    sourceName: "Mira", effectiveAmount: 14, rawAmount: 16, tempHpAbsorbed: 2,
  };
  events = [
    first,
    { ...hit, id: 32, targetName: "Mira", targetRole: "pc", targetSide: null, targetInstanceId: 0,
      targetEntityId: 100, effectiveAmount: 8, rawAmount: 8 },
    { ...first, id: 33, isVoided: true },
    { ...first, id: 34, roundNum: 2, rawAmount: 5, effectiveAmount: 3 },
    { ...first, id: 35, roundNum: 2, effectiveAmount: 0, rawAmount: 2 },
  ];
}

test.each([gm, player])("Mira’s log follows effective HP loss, then Show all and Back restore the comparison for $username", async viewer => {
  patrol();
  const user = userEvent.setup();
  renderBoard(viewer);
  await user.click(await screen.findByRole("button", { name: "Stats & Log" }));
  const dialog = within(screen.getByRole("dialog"));
  await user.click(await dialog.findByRole("button", { name: /Mira PC/ }));
  expect(dialog.getByRole("row", { name: /^Mira PC/ })).toHaveTextContent("1780");
  const trace = dialog.getByRole("button", { name: /View Mira · Damage dealt in log/ });
  await user.click(trace);
  expect(entries().map(item => item.querySelector("summary")?.textContent))
    .toEqual([`${viewer.isGm ? "Turn 1" : ""}MiraGoblin−14 HP`, `${viewer.isGm ? "Turn 1" : ""}MiraGoblin−3 HP`]);
  await user.click(dialog.getByRole("button", { name: "Show all" }));
  expect(entries()).toHaveLength(viewer.isGm ? 5 : 4);
  await user.click(dialog.getByRole("button", { name: "Summary" }));
  expect(trace).toHaveFocus();
  await user.selectOptions(dialog.getByLabelText("Compare"), "damageTaken");
  await user.click(dialog.getByRole("button", { name: "View all Mira · Damage taken in log" }));
  expect(entries().map(item => item.querySelector("summary")?.textContent)).toEqual([`${viewer.isGm ? "Turn 1" : ""}UnattributedMira−8 HP`]);
  await user.click(dialog.getByRole("tab", { name: "Summary" }));
  await user.selectOptions(dialog.getByLabelText("Compare"), "healingDone");
  expect(dialog.queryByRole("button", { name: /View (all )?Mira · Healing done/ })).toBeNull();
});

test("completed campaign totals drill into the same run, restore the row, and refuse a replacement log", async () => {
  patrol();
  const user = userEvent.setup();
  const combatants = aggregateCombatEvents(events, "campaign");
  let runId = "fight";
  server.use(
    http.get(statsUrl, () => json({ ...stats(), runId })),
    http.get(`/api/campaigns/${campaign.id}/stats`, ({ request }) => {
      if (new URL(request.url).searchParams.has("includeRunning")) return apiError(403, "GM only");
      return json({
        campaignId: campaign.id, encountersCompleted: 1, totalRounds: 2, includesRunning: false,
        combatants, attribution: computeAttributionSummary(events),
        encounterTimeline: [{ encounterId: encounter.id, encounterName: "Bridge Patrol", phase: "ended", runId: "fight",
          endedAt: null, totalRounds: 2, combatants }],
      });
    }),
  );
  renderWithProviders(<CampaignStatsView campaignId={campaign.id} isGm={false} />, { user: player, campaigns: [campaign] });
  await user.click(await screen.findByRole("button", { name: /Mira PC/ }));
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /^View .* in log$/ })).toBeNull();
  const trace = screen.getByRole("button", { name: /Bridge Patrol.*17.*View in log/ });
  await user.click(trace);
  await screen.findAllByRole("list", { name: /^Combat events/ });
  expect(entries()).toHaveLength(2);
  expect(within(screen.getByRole("dialog")).getByText("Mira · Damage dealt · 17", { ignore: "[hidden] *" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Back to totals" }));
  await waitFor(() => expect(trace).toHaveFocus());
  runId = "next";
  await user.click(trace);
  expect(await screen.findByRole("alert")).toHaveTextContent(/no longer available/);
  expect(entries()).toHaveLength(0);
});

test.each([gm, player])("campaign totals tell $username who is a PC, and only the GM who is a creature or an NPC", async viewer => {
  patrol();
  events.push({ ...hit, id: 36, targetInstanceId: 2, targetEntityId: 102, targetName: "Hale", targetRole: "npc", targetSide: "enemy" });
  const combatants = aggregateCombatEvents(events, "campaign");
  server.use(http.get(`/api/campaigns/${campaign.id}/stats`, () => json({
    campaignId: campaign.id, encountersCompleted: 1, totalRounds: 2, includesRunning: false,
    combatants, attribution: computeAttributionSummary(events),
    encounterTimeline: [{ encounterId: encounter.id, encounterName: "Bridge Patrol", phase: "ended", runId: "fight",
      endedAt: null, totalRounds: 2, combatants }],
  })));
  const user = userEvent.setup();
  renderWithProviders(<CampaignStatsView campaignId={campaign.id} isGm={viewer.isGm} />, { user: viewer, campaigns: [campaign] });
  expect(await screen.findByRole("button", { name: "Mira PC · 1 fight" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: /^Enemies/ }));
  for (const [name, kind] of [["Goblin", "Creature"], ["Hale", "NPC"]]) {
    await user.click(screen.getByRole("button", { name: `${name} ${viewer.isGm ? `${kind} · ` : ""}1 fight` }));
  }
  expect([/creature/i, /npc/i].map(kind => kind.test(document.body.innerHTML))).toEqual([viewer.isGm, viewer.isGm]);
});

test("the GM's board refuses statistics of another run than the one it is showing", async () => {
  server.use(http.get("/api/dnd5e/encounters/:id/history", () => json({
    encounterId: encounter.id, version: snapshot.version, phase: snapshot.phase, runId: "replacement", entries: [], nextCursor: null,
  })));
  events = [hit];
  const user = userEvent.setup();
  renderBoard();
  await user.click(await screen.findByRole("button", { name: "Stats & Log" }));
  const dialog = within(screen.getByRole("dialog", { name: "Encounter Statistics" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent("This fight is no longer available.");
  expect(dialog.queryByRole("table")).toBeNull();
});
