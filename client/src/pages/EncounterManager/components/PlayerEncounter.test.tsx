import { useState } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CampaignDTO, CurrentEncounterDTO, PastEncounterDTO } from "shared/DTO/campaigns/types.js";
import type { CampaignCombatStats, CombatEventRecord, EncounterCombatStats } from "shared/DTO/combatStats.js";
import { aggregateCombatEvents, computeAttributionSummary, sumBySide } from "shared/domain/encounters/dnd5e/combatEvents.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { entity, reactionMark, spentReactions, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { resolveEncounterSettings } from "shared/domain/encounters/dnd5e/settings.js";
import { turnLabel } from "src/test/turnLabel.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { currentUrl, RouterProbe } from "src/test/routerProbe.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { installLayoutApis, installMatchMedia, setViewportWidth } from "src/test/fakes/matchMedia.js";
import { AppRoutes } from "src/app/router.js";
import { formatEndDate } from "./shared/endDate.js";
import { CAMPAIGN_KEYS } from "src/api/query/keys.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

/** Stands in for Compendium browsing state: what was typed must survive a start elsewhere. */
function BrowsingCompendium() {
  const [query, setQuery] = useState("");
  return <label>Search compendium<input value={query} onChange={(event) => setQuery(event.target.value)} /></label>;
}
vi.mock("src/pages/Compendium/components/Compendium.js", () => ({ Compendium: BrowsingCompendium }));

const player = testUser({ id: 2, username: "table-player", isGm: false });
const ashes: CampaignDTO = { id: 11, name: "Ashes", description: "", driveUrl: null, archived: false };
const brine: CampaignDTO = { id: 12, name: "Brine", description: "", driveUrl: null, archived: false };

const details = (id: number, campaignId: number, name: string): CurrentEncounterDTO => ({
  id, system: "dnd5e", campaignId, name, description: "", location: "", difficulty: "", status: "active",
  createdAt: "2026-11-01T00:00:00.000Z",
});
const ambush = details(101, ashes.id, "Ambush at the ford");
const bridge = details(102, ashes.id, "Bridge of bones");
const wreck = details(201, brine.id, "Wreck of the Gull");

const template = (templateId: number, name: string, role: DnD5eEntityDetails["role"], controllerUserIds: number[] = []): DnD5eEntityDetails => ({
  templateId, name, role, controllerUserIds, controllerRevision: 9, createdAt: "2026-01-01T00:00:00.000Z", source: "homebrew", imported: false,
  locallyEdited: false, ac: 15, hp: 40, speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
});
const templates = [
  // The player's own character always shows exact HP.
  template(100, "Bram", "pc", [player.id]),
  // The player runs this NPC, yet the monster HP setting still decides what they see of it.
  template(101, "Captain Vex", "npc", [player.id]),
  template(102, "Lurker", "creature", [player.id]),
];
const toSummary = (item: DnD5eEntityDetails): DnD5eEntitySummary => ({
  templateId: item.templateId, name: item.name, role: item.role, hp: item.hp, size: item.size,
  featuredNpc: false, source: item.source, imported: item.imported, locallyEdited: item.locallyEdited,
});

/** A running fight in which the hidden Lurker holds the turn. */
const fight = (id: number, overrides: Partial<DnD5eEncounterState> = {}): DnD5eEncounterState => state(3, {
  id,
  version: 4,
  currentTurn: 2,
  settings: resolveEncounterSettings({ visibility: { monsterHp: "status" } }),
  entityStates: [
    entity({ instanceId: 0, templateId: 100, maxHp: 40, currentHp: 33 }),
    entity({ instanceId: 1, templateId: 101, maxHp: 40, currentHp: 31 }),
    entity({ instanceId: 2, templateId: 102, maxHp: 40, currentHp: 40, hidden: true }),
  ],
  ...overrides,
});

let current: Record<number, CurrentEncounterDTO | null>;
let history: Record<number, PastEncounterDTO[]>;
let currentRequests: number[];
let states: Record<number, DnD5eEncounterState>;

beforeEach(() => {
  installLayoutApis();
  installMatchMedia();
  localStorage.setItem(`ttrpg.lastCampaign.${player.id}`, String(ashes.id));
  current = { [ashes.id]: null, [brine.id]: null };
  history = { [ashes.id]: [], [brine.id]: [] };
  currentRequests = [];
  states = { [ambush.id]: fight(ambush.id), [bridge.id]: fight(bridge.id), [wreck.id]: fight(wreck.id) };
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/campaigns", () => json({ campaigns: [ashes, brine] })),
    http.get("/api/campaigns/joinable", () => json({ campaigns: [] })),
    http.get("/api/campaigns/:id/current-encounter", ({ params }) => {
      const campaignId = Number(params.id);
      currentRequests.push(campaignId);
      return json({ encounter: current[campaignId] });
    }),
    http.get("/api/campaigns/:id/encounter-history", ({ params }) => json({ encounters: history[Number(params.id)] })),
    http.get("/api/dnd5e/encounters/:id/history", ({ params }) => {
      const { id, version, phase } = states[Number(params.id)];
      return json({ encounterId: id, version, phase, runId: "fight", entries: [], nextCursor: null });
    }),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: templates })),
    http.get("/api/dnd5e/entities/summary", () => json({ entities: [] })),
    http.get("/api/dnd5e/entities/mine", ({ request }) => {
      const campaignId = Number(new URL(request.url).searchParams.get("campaignId"));
      if (campaignId !== ashes.id && campaignId !== brine.id) return apiError(404, "Campaign not found");
      return json({
        entities: templates
          .filter((candidate) => candidate.role === "pc" && candidate.controllerUserIds?.includes(player.id))
          .map(toSummary),
      });
    }),
  );
  const socket = fakeSocket("/encounter");
  socket.autoAck("campaign:watch", () => ({ success: true }));
  socket.autoAck("encounter:leave", () => ({ success: true }));
  socket.autoAck("encounter:join", (payload) => {
    const { encounterId } = payload as { encounterId: number };
    return { success: true, encounterState: structuredClone(states[encounterId]) };
  });
});

afterEach(() => resetFakeSockets());

const renderShell = (route: string) =>
  renderWithProviders(<><AppRoutes /><RouterProbe /></>, { route, user: player, sessionToken: "player-token" });

const encounterPage = () => within(document.getElementById("encounter-manager-page")!);
const signal = (campaignId: number) =>
  act(() => fakeSocket("/encounter").serverEmit("campaign:currentEncounterChanged", { campaignId }));
/** An entity row: the row itself is a pressable button whose name includes the entity's. */
const row = (name: string) => {
  const rows = encounterPage().getAllByRole("button", { name: new RegExp(name) }).filter((element) => element.hasAttribute("aria-pressed") && !/^My sheet/i.test(element.getAttribute("aria-label") ?? ""));
  expect(rows).toHaveLength(1);
  return rows[0];
};
const navBar = () => within(screen.getByRole("navigation", { name: "Main" }));
const damage = (encounterId: number, version: number, targetId: number, amount: number): EncounterOperation => ({
  encounterId, operationId: `op-${encounterId}-${version}`, version, createdAt: "2026-11-26T00:00:00.000Z",
  appliedEvents: [{ type: "damage", values: { targetId, amount } }],
});

const fightRun = "00000000-0000-4000-8000-000000000001";
/** The server's answers for one hit: only the player's own character shows its defenses. */
const previews = (own: number[] = [0]) => [
  http.get("/api/dnd5e/encounters/:id/history", ({ params }) => {
    const { id, version, phase } = states[Number(params.id)];
    return json({ encounterId: id, version, phase, runId: fightRun, entries: [], nextCursor: null });
  }),
  http.get("/api/dnd5e/encounters/:id/damage-preview", ({ params, request }) => {
    const query = new URL(request.url).searchParams;
    const source = query.get("sourceId");
    const member = (instanceId: number) => ({ instanceId, templateId: 100 + instanceId });
    return json({
      encounterId: Number(params.id), version: states[Number(params.id)].version, runId: fightRun,
      source: source === "none" ? null : member(Number(source)),
      recipients: query.get("targetIds")!.split(",").map(Number).map(targetId => ({
        recipient: member(targetId),
        facts: own.includes(targetId) ? { targetId, status: "known", defenses: [] } : { targetId, status: "settled" },
      })),
    });
  }),
];

describe("player board", () => {
  test("campaign statistics stay read-only and refresh while open when the current fight ends or resets", async () => {
    const user = userEvent.setup();
    current[ashes.id] = ambush;
    let timeline: CampaignCombatStats["encounterTimeline"] = [];
    server.use(http.get(`/api/campaigns/${ashes.id}/stats`, ({ request }) => {
      if (new URL(request.url).searchParams.has("includeRunning")) return apiError(403, "Only GMs can include running fights");
      return json({
        campaignId: ashes.id, campaignName: ashes.name, encountersCompleted: timeline.length,
        totalRounds: timeline.length, includesRunning: false, partyStats: [], combatants: [],
        enemySummary: { totalDamageDealt: 0, totalDamageTaken: 5, totalKilled: 0, topThreats: [] },
        encounterTimeline: timeline,
        attribution: { totalDamageEvents: 1, attributedDamageEvents: 1, environmentDamageEvents: 0, unattributedDamageEvents: 0, coveragePercent: 100 },
      } satisfies CampaignCombatStats);
    }));

    renderShell(`/encounter-manager/${ashes.id}`);
    await screen.findByRole("heading", { name: ambush.name });
    await user.click(screen.getByRole("button", { name: "Past fights" }));
    await user.click(screen.getByRole("button", { name: "Campaign Stats" }));
    const stats = within(screen.getByRole("dialog", { name: /Campaign Statistics/ }));
    expect(await stats.findByText("No completed encounters yet")).toBeInTheDocument();
    expect(stats.queryByRole("checkbox")).not.toBeInTheDocument();

    timeline = [{
      encounterId: ambush.id, encounterName: ambush.name, totalRounds: 1,
      runId: null, endedAt, phase: "ended", combatants: [],
      partyDamageDealt: 5, partyDamageTaken: 0, partyDowns: 0, createdAt: ambush.createdAt,
    }];
    const operation = (version: number, type: "endCombat" | "resetEncounter") =>
      act(() => fakeSocket("/encounter").serverEmit("encounter:operation", {
        ...damage(ambush.id, version, 0, 0), appliedEvents: [{ type, values: {} }],
      }));
    operation(5, "endCombat");
    await user.click(await stats.findByRole("button", { name: "Fights" }));
    expect(await stats.findByRole("link", { name: ambush.name })).toHaveAttribute("href", expect.stringContaining("?run="));
    expect(stats.getByText("12 Dec 2026", { exact: false })).toBeVisible();

    timeline = [];
    operation(6, "resetEncounter");
    expect(await stats.findByText("No completed encounters yet")).toBeInTheDocument();
  });

  test("a start switches a player following Encounter from waiting to the board, with player visibility and the table's controls", async () => {
    renderShell(`/encounter-manager/${ashes.id}`);
    await waitFor(() => expect(document.getElementById("encounter-manager-page")).not.toBeNull());
    expect(await encounterPage().findByText("Waiting for the GM to start an encounter.")).toBeInTheDocument();

    current[ashes.id] = ambush;
    await signal(ashes.id);
    expect(await encounterPage().findByRole("heading", { name: "Ambush at the ford" })).toBeInTheDocument();
    expect(await encounterPage().findByText(turnLabel("Current turn", "Hidden combatant"))).toBeInTheDocument();

    // Hidden rows stay off the board; the PC shows exact HP and the controlled NPC follows the setting.
    expect(encounterPage().queryByRole("button", { name: /Lurker/ })).not.toBeInTheDocument();
    expect(encounterPage().queryByText("Lurker")).not.toBeInTheDocument();
    expect(within(row("Bram")).getByText("33")).toBeInTheDocument();
    expect(within(row("Captain Vex")).getByText("Healthy")).toBeInTheDocument();
    expect(within(row("Captain Vex")).queryByText("31")).not.toBeInTheDocument();
    // Nothing to prepare or advance. This player has characters in the fight, so every visible row
    // offers damage and healing.
    for (const name of [/Next Turn/i, /reset/i, /Add Entity/i, /Exit Encounter/i, /Start combat/i, /End combat/i, /More actions/i]) {
      expect(encounterPage().queryByRole("button", { name })).not.toBeInTheDocument();
    }
    // No row repeats an HP control. A chosen combatant's pane offers the actions instead.
    expect(encounterPage().queryByRole("button", { name: /Deal damage|^Heal / })).not.toBeInTheDocument();
    await userEvent.setup().click(row("Captain Vex"));
    const actions = within(await encounterPage().findByRole("group", { name: "Actions for Captain Vex" }));
    for (const name of ["Damage", "Heal", "Effect"]) expect(actions.getByRole("button", { name })).toBeEnabled();

    // An ordinary combat update arrives on the board's stream and navigates nowhere.
    act(() => fakeSocket("/encounter").serverEmit("encounter:operation", damage(ambush.id, 5, 0, 3)));
    expect(await within(row("Bram")).findByText("30")).toBeInTheDocument();
    expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`);

    // B replaces A; a delayed packet of A cannot paint B.
    current[ashes.id] = bridge;
    await signal(ashes.id);
    expect(await encounterPage().findByRole("heading", { name: "Bridge of bones" })).toBeInTheDocument();
    await waitFor(() => expect(within(row("Bram")).getByText("33")).toBeInTheDocument());
    act(() => fakeSocket("/encounter").serverEmit("encounter:operation", damage(ambush.id, 5, 0, 10)));
    act(() => fakeSocket("/encounter").serverEmit("encounter:operation", damage(ambush.id, 6, 0, 10)));
    expect(within(row("Bram")).getByText("33")).toBeInTheDocument();

    // Reset or deletion of the current board returns the player to waiting.
    current[ashes.id] = null;
    await signal(ashes.id);
    expect(await encounterPage().findByText("Waiting for the GM to start an encounter.")).toBeInTheDocument();
  });

  test("the waiting page names a lost connection and follows a start made meanwhile", async () => {
    renderShell(`/encounter-manager/${ashes.id}`);
    await waitFor(() => expect(document.getElementById("encounter-manager-page")).not.toBeNull());
    await encounterPage().findByText("Waiting for the GM to start an encounter.");
    const line = "Reconnecting… A new encounter will appear when the connection is back.";

    act(() => fakeSocket("/encounter").serverDisconnect());
    expect(await encounterPage().findByText(line, {}, { timeout: 2000 })).toBeInTheDocument();

    current[ashes.id] = ambush;
    act(() => fakeSocket("/encounter").serverConnect());
    expect(encounterPage().queryByText(line)).toBeNull();
    expect(await encounterPage().findByRole("heading", { name: ambush.name })).toBeInTheDocument();
  });

  test("a start while browsing Compendium offers Open encounter and leaves the browsing state as it was", async () => {
    const user = userEvent.setup();
    current[ashes.id] = ambush;
    renderShell("/compendium");
    const search = await screen.findByLabelText("Search compendium");
    await user.type(search, "goblin");
    await waitFor(() => expect(currentRequests).toContain(ashes.id));
    expect(screen.queryByRole("button", { name: "Open encounter" })).not.toBeInTheDocument();

    current[ashes.id] = bridge;
    await signal(ashes.id);
    const notice = await screen.findByRole("status", { name: "New encounter" });
    expect(notice).toHaveTextContent("Ashes: the GM started Bridge of bones.");
    await act(async () => {});
    expect(currentUrl()).toBe("/compendium");
    expect(screen.getByLabelText("Search compendium")).toHaveValue("goblin");

    await user.click(within(notice).getByRole("button", { name: "Open encounter" }));
    expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`);
    expect(await encounterPage().findByRole("heading", { name: "Bridge of bones" })).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "New encounter" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Search compendium")).toHaveValue("goblin");
  });

  test("a start is offered over an open dialog, which keeps its text and focus until the encounter is opened", async () => {
    const user = userEvent.setup();
    current[ashes.id] = ambush;
    renderShell("/compendium");
    await waitFor(() => expect(currentRequests).toContain(ashes.id));
    await user.click(screen.getByRole("button", { name: player.username }));
    await user.click(await screen.findByRole("button", { name: "Change password" }));
    const field = await screen.findByLabelText("Current password");
    await user.type(field, "half typed");

    current[ashes.id] = bridge;
    await signal(ashes.id);
    await user.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("status", { name: "New encounter" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Change password" })).toBeInTheDocument();
    expect(field).toHaveValue("half typed");
    expect(field).toHaveFocus();

    current[ashes.id] = ambush;
    await signal(ashes.id);
    await user.click(await screen.findByRole("button", { name: "Open encounter" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(await encounterPage().findByRole("heading", { name: "Ambush at the ford" })).toBeInTheDocument();
  });

  test("dismissing the offer leaves an open menu open, and opening the encounter closes it", async () => {
    const user = userEvent.setup();
    current[ashes.id] = ambush;
    renderShell("/compendium");
    await waitFor(() => expect(currentRequests).toContain(ashes.id));
    await user.click(screen.getByRole("button", { name: player.username }));
    const entry = await screen.findByRole("button", { name: "Change password" });

    current[ashes.id] = bridge;
    await signal(ashes.id);
    await user.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(entry).toBeInTheDocument();

    current[ashes.id] = ambush;
    await signal(ashes.id);
    await user.click(await screen.findByRole("button", { name: "Open encounter" }));
    expect(entry).not.toBeInTheDocument();
  });

  test("a start missed while disconnected is offered after the reconnect and shown on return", async () => {
    current[ashes.id] = ambush;
    renderShell("/compendium");
    await waitFor(() => expect(currentRequests).toContain(ashes.id));
    const socket = fakeSocket("/encounter");
    await waitFor(() => expect(socket.emitsOf("campaign:watch")).toContainEqual([{ campaignId: ashes.id }]));

    act(() => socket.serverDisconnect());
    current[ashes.id] = bridge;
    act(() => socket.serverConnect());

    const notice = await screen.findByRole("status", { name: "New encounter" });
    expect(notice).toHaveTextContent("Bridge of bones");
    await userEvent.setup().click(within(notice).getByRole("button", { name: "Open encounter" }));
    expect(await encounterPage().findByRole("heading", { name: "Bridge of bones" })).toBeInTheDocument();
  });

  describe("a Start missed while the watch got no reply", () => {
    /** The watch the server never answered, and so may never have admitted. */
    const openUnanswered = async (route: string) => {
      const socket = fakeSocket("/encounter");
      socket.holdAcks("campaign:watch");
      renderShell(route);
      await waitFor(() => expect(currentRequests).toContain(ashes.id));
      await waitFor(() => expect(socket.emitsOf("campaign:watch")).toHaveLength(1));
    };
    /** Three Starts: one missed, one before the watch is back, and one signalled on the new watch. */
    const startThrice = async (shows: (name: string) => Promise<unknown>) => {
      const socket = fakeSocket("/encounter");
      current[ashes.id] = ambush;
      act(() => socket.ack("campaign:watch"));
      await shows("Ambush at the ford");
      current[ashes.id] = bridge;
      await waitFor(() => expect(socket.emitsOf("campaign:watch")).toHaveLength(2), { timeout: 4_000 });
      act(() => socket.ack("campaign:watch", { success: true }));
      await shows("Bridge of bones");
      current[ashes.id] = ambush;
      await signal(ashes.id);
      await shows("Ambush at the ford");
    };

    test("replaces the waiting page without a reload, and later ones follow", async () => {
      await openUnanswered(`/encounter-manager/${ashes.id}`);
      expect(await screen.findByText("Waiting for the GM to start an encounter.")).toBeInTheDocument();
      await startThrice((name) => encounterPage().findByRole("heading", { name }));
    });

    test("is offered to a player who browses, and so are later ones", async () => {
      await openUnanswered("/compendium");
      await userEvent.setup().type(await screen.findByLabelText("Search compendium"), "fireball");
      await startThrice((name) => waitFor(() => expect(screen.getByRole("status", { name: "New encounter" })).toHaveTextContent(name)));
      expect(currentUrl()).toBe("/compendium");
      expect(screen.getByLabelText("Search compendium")).toHaveValue("fireball");
    });
  });

  test.each(["a change signal", "a successful watch"])("%s during the first read is followed by a read that starts after it", async (source) => {
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((resolve) => { releaseFirst = resolve; });
    server.use(http.get("/api/campaigns/:id/current-encounter", async ({ params }) => {
      const campaignId = Number(params.id);
      // The answer is fixed when the read starts, as a server that read before the Start would be.
      const encounter = current[campaignId];
      if (currentRequests.push(campaignId) === 1) await firstHeld;
      return json({ encounter });
    }));
    const socket = fakeSocket("/encounter");
    // Without a connection there is no watch until the test connects.
    if (source === "a successful watch") socket.serverDisconnect();
    renderShell(`/encounter-manager/${ashes.id}`);
    await waitFor(() => expect(currentRequests).toHaveLength(1));

    current[ashes.id] = ambush;
    if (source === "a successful watch") act(() => socket.serverConnect());
    else await signal(ashes.id);
    releaseFirst();

    await waitFor(() => expect(document.getElementById("encounter-manager-page")).not.toBeNull());
    expect(await encounterPage().findByRole("heading", { name: "Ambush at the ford" })).toBeInTheDocument();
  });

  test("the same encounter started again after a wait is offered again, and a dismissal lasts while it stays current", async () => {
    const user = userEvent.setup();
    current[ashes.id] = ambush;
    const { queryClient } = renderShell("/compendium");
    const search = await screen.findByLabelText("Search compendium");
    await user.type(search, "goblin");
    /** Change the selection, signal it and wait until the player has the new answer. */
    const select = async (encounter: CurrentEncounterDTO | null) => {
      const reads = currentRequests.length;
      current[ashes.id] = encounter;
      await signal(ashes.id);
      await waitFor(() => expect(currentRequests.length).toBeGreaterThan(reads));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    };
    const notice = () => screen.queryByRole("status", { name: "New encounter" });
    await waitFor(() => expect(currentRequests).toContain(ashes.id));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    // The first answer is not news; the same encounter after a reset is.
    expect(notice()).not.toBeInTheDocument();
    await select(null);
    expect(notice()).not.toBeInTheDocument();
    await select(ambush);
    expect(await screen.findByRole("status", { name: "New encounter" })).toHaveTextContent("Ambush at the ford");

    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    await select(ambush);
    expect(notice()).not.toBeInTheDocument();

    await select(null);
    await select(ambush);
    expect(await screen.findByRole("status", { name: "New encounter" })).toHaveTextContent("Ambush at the ford");
    expect(currentUrl()).toBe("/compendium");
    expect(screen.getByLabelText("Search compendium")).toHaveValue("goblin");
  });

  test("a replaced encounter that becomes current again is offered although the replacement's notice got no action", async () => {
    const user = userEvent.setup();
    current[ashes.id] = ambush;
    const { queryClient } = renderShell("/compendium");
    const search = await screen.findByLabelText("Search compendium");
    await user.type(search, "goblin");
    /** Change the selection, signal it and wait until the player has the new answer. */
    const select = async (encounter: CurrentEncounterDTO) => {
      const reads = currentRequests.length;
      current[ashes.id] = encounter;
      await signal(ashes.id);
      await waitFor(() => expect(currentRequests.length).toBeGreaterThan(reads));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    };
    await waitFor(() => expect(currentRequests).toContain(ashes.id));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByRole("status", { name: "New encounter" })).not.toBeInTheDocument();

    await select(bridge);
    expect(await screen.findByRole("status", { name: "New encounter" })).toHaveTextContent("Bridge of bones");
    await select(ambush);
    expect(await screen.findByRole("status", { name: "New encounter" })).toHaveTextContent("Ambush at the ford");
    expect(currentUrl()).toBe("/compendium");
    expect(screen.getByLabelText("Search compendium")).toHaveValue("goblin");

    await user.click(screen.getByRole("button", { name: "Open encounter" }));
    expect(await encounterPage().findByRole("heading", { name: "Ambush at the ford" })).toBeInTheDocument();
    expect(screen.getByLabelText("Search compendium")).toHaveValue("goblin");

    // A replacement watched on the board is not offered afterwards.
    await select(bridge);
    expect(await encounterPage().findByRole("heading", { name: "Bridge of bones" })).toBeInTheDocument();
    await user.click(navBar().getByRole("link", { name: "Compendium" }));
    expect(currentUrl()).toBe("/compendium");
    expect(screen.queryByRole("status", { name: "New encounter" })).not.toBeInTheDocument();
  });

  test("after switching campaigns, a late answer or signal of the first campaign never replaces the second's board", async () => {
    const user = userEvent.setup();
    let releaseAshes!: () => void;
    const ashesHeld = new Promise<void>((resolve) => { releaseAshes = resolve; });
    current[ashes.id] = ambush;
    current[brine.id] = wreck;
    server.use(http.get("/api/campaigns/:id/current-encounter", async ({ params }) => {
      const campaignId = Number(params.id);
      currentRequests.push(campaignId);
      if (campaignId === ashes.id) await ashesHeld;
      return json({ encounter: current[campaignId] });
    }));
    const { queryClient } = renderShell(`/encounter-manager/${ashes.id}`);
    await waitFor(() => expect(currentRequests).toContain(ashes.id));

    await user.click(navBar().getByRole("button", { name: /^Campaign\b/ }));
    await user.click(screen.getByRole("menuitemradio", { name: new RegExp(`^${brine.name}\\b`) }));
    expect(await encounterPage().findByRole("heading", { name: "Wreck of the Gull" })).toBeInTheDocument();

    releaseAshes();
    current[ashes.id] = bridge;
    await signal(ashes.id);
    await waitFor(() => expect(currentRequests.filter((id) => id === ashes.id).length).toBeGreaterThan(0));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(encounterPage().getByRole("heading", { name: "Wreck of the Gull" })).toBeInTheDocument();
    expect(encounterPage().queryByRole("heading", { name: /Ambush|Bridge/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "New encounter" })).not.toBeInTheDocument();
    expect(fakeSocket("/encounter").emitsOf("campaign:watch").at(-1)).toEqual([{ campaignId: brine.id }]);
  });
});

describe("a board signal while the campaign's selection is being read", () => {
  /** Every reaction and Activity read, refused as the server refuses a player for a fight that is not selected. */
  let reads: string[];
  let held: ((status?: number) => void)[];
  let historyStatus: number | undefined;

  const socket = () => fakeSocket("/encounter");
  /** A round trip: a read sent before it has reached the server when it answers. */
  const roundTrip = () => act(async () => { await fetch("/api/campaigns/joinable"); });
  const read = (kind: string, id: number) => {
    reads.push(`${kind} ${id}`);
    return current[ashes.id]?.id === id || history[ashes.id].some(past => past.id === id) ? undefined : apiError(404, "Encounter not found");
  };
  const readOf = (id: number) => reads.filter(entry => entry.endsWith(` ${id}`)).sort();
  /** A Start as the server tells it: the selection first, then the sheets it wrote, in one task. */
  const start = () => act(() => {
    socket().serverEmit("campaign:currentEncounterChanged", { campaignId: ashes.id });
    socket().serverEmit("encounter:reactionsChanged");
  });
  const reactionsSignal = () => act(() => socket().serverEmit("encounter:reactionsChanged"));

  async function openFight() {
    reads = [];
    held = [];
    historyStatus = undefined;
    current[ashes.id] = ambush;
    server.use(
      http.get("/api/dnd5e/encounters/:id/reactions", ({ params }) => read("reactions", Number(params.id)) ?? json({ characters: [] })),
      http.get("/api/dnd5e/encounters/:id/history", ({ params }) => {
        const id = Number(params.id);
        const refused = read("history", id) ?? (historyStatus ? apiError(historyStatus, "Activity is down") : undefined);
        return refused ?? json({ encounterId: id, version: states[id].version, phase: states[id].phase, runId: fightRun, entries: [], nextCursor: null });
      }),
      // After the handlers above, for its damage preview alone.
      ...previews(),
    );
    const view = renderShell(`/encounter-manager/${ashes.id}`);
    await waitFor(() => expect(readOf(ambush.id)).toEqual(["history 101", "reactions 101"]));
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
    reads = [];
    return { user: userEvent.setup(), ...view };
  }
  const browse = (user: ReturnType<typeof userEvent.setup>) => user.click(navBar().getByRole("link", { name: "Compendium" }));
  /** From now on each read of the selection waits for the test. Its answer is the selection when it was asked. */
  const holdSelection = () => server.use(http.get("/api/campaigns/:id/current-encounter", async () => {
    const encounter = current[ashes.id];
    const status = await new Promise<number | undefined>(resolve => { held.push(resolve); });
    return status ? apiError(status, "Selection is down") : json({ encounter });
  }));
  const asked = (count: number) => waitFor(() => expect(held).toHaveLength(count));

  test("a replaced fight is not read again, and the new board reads its own", async () => {
    const { user } = await openFight();
    await browse(user);
    holdSelection();
    current[ashes.id] = bridge;
    start();
    await asked(1);
    reactionsSignal();
    await roundTrip();
    expect(reads).toEqual([]);

    held[0]();
    await waitFor(() => expect(readOf(bridge.id)).toEqual(["history 102", "reactions 102"]));
    await roundTrip();
    expect(readOf(ambush.id)).toEqual([]);
  });

  test("an unchanged selection refreshes the board once after the latest read, and keeps what was typed", async () => {
    installMatchMedia(1440);
    const { user } = await openFight();
    await user.click(row("Captain Vex"));
    await user.click(await encounterPage().findByRole("button", { name: "Damage" }));
    await encounterPage().findByLabelText("Amount agreed at the table");
    await user.keyboard("12");
    await browse(user);
    reads = [];
    holdSelection();
    start();
    await asked(1);
    start();
    await asked(2);
    // The first answer was superseded by the second Start.
    held[0]();
    await roundTrip();
    expect(reads).toEqual([]);

    held[1]();
    await waitFor(() => expect(readOf(ambush.id)).toEqual(["history 101", "reactions 101"]));
    await roundTrip();
    expect(reads).toHaveLength(2);
    await user.click(navBar().getByRole("link", { name: "Encounter" }));
    expect(encounterPage().getByLabelText("Amount agreed at the table")).toHaveValue("12");
  });

  test.each(["the same", "another"])("a failed read of the selection keeps the refresh until a later one names %s fight", async (which) => {
    const { user, queryClient } = await openFight();
    await browse(user);
    holdSelection();
    start();
    await asked(1);
    held[0](500);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    reactionsSignal();
    await roundTrip();
    expect(reads).toEqual([]);

    current[ashes.id] = which === "the same" ? ambush : bridge;
    await signal(ashes.id);
    await asked(2);
    held[1]();
    const survivor = current[ashes.id]!.id;
    await waitFor(() => expect(readOf(survivor)).toEqual([`history ${survivor}`, `reactions ${survivor}`]));
    await roundTrip();
    expect(readOf(survivor)).toHaveLength(2);
    expect(reads).toHaveLength(2);
  });

  test("a fight replaced while disconnected is not read again before the watch answers", async () => {
    const { user } = await openFight();
    await browse(user);
    socket().autoAck("encounter:join", (payload) => {
      const { encounterId } = payload as { encounterId: number };
      return current[ashes.id]?.id === encounterId
        ? { success: true, encounterState: structuredClone(states[encounterId]) }
        : { success: false, error: "Encounter not found" };
    });
    socket().holdAcks("campaign:watch");
    holdSelection();
    act(() => socket().serverDisconnect());
    current[ashes.id] = bridge;
    act(() => socket().serverConnect());
    reactionsSignal();
    await roundTrip();
    expect(readOf(ambush.id)).toEqual([]);

    server.use(http.get("/api/campaigns/:id/current-encounter", () => json({ encounter: current[ashes.id] })));
    held.forEach(release => release());
    act(() => socket().ack("campaign:watch", { success: true }));
    await waitFor(() => expect(readOf(bridge.id)).toEqual(["history 102", "reactions 102"]));
    expect(readOf(ambush.id)).toEqual([]);
  });

  test.each(["another fight", "no fight"])("a signal between the answer naming %s and its redraw reads nothing of the old one", async (which) => {
    const { user, queryClient } = await openFight();
    await browse(user);
    holdSelection();
    current[ashes.id] = which === "no fight" ? null : bridge;
    start();
    await asked(1);
    const key = JSON.stringify(CAMPAIGN_KEYS.currentEncounter(player.id, ashes.id));
    let signalled = 0;
    // The answer is stored here and React has not drawn it, so the old board still listens.
    const stop = queryClient.getQueryCache().subscribe(event => {
      if (event.type !== "updated" || event.action.type !== "success" || JSON.stringify(event.query.queryKey) !== key) return;
      signalled += 1;
      socket().serverEmit("encounter:reactionsChanged");
    });
    held[0]();
    await waitFor(() => expect(signalled).toBe(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    stop();
    await roundTrip();
    expect(readOf(ambush.id)).toEqual([]);
  });

  test("a refresh that was waiting never reaches a past fight opened meanwhile", async () => {
    const { user, queryClient } = await openFight();
    history[ashes.id] = [{ ...bridge, runId: fightRun, endedAt: null }];
    states[bridge.id].phase = "ended";
    holdSelection();
    start();
    await asked(1);
    await user.click(encounterPage().getByRole("button", { name: "Past fights" }));
    await user.click(await encounterPage().findByRole("link", { name: /Bridge of bones/ }));
    await screen.findByText("Past fight");
    await waitFor(() => expect(reads).toContain("history 102"));
    await roundTrip();
    reads = [];
    held.forEach(release => release());
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await roundTrip();
    expect(reads).toEqual([]);
  });

  test("a waiting refresh outlasts a change to the phone layout", async () => {
    installMatchMedia(1440);
    const { queryClient } = await openFight();
    holdSelection();
    start();
    await asked(1);
    setViewportWidth(390);
    await roundTrip();
    reads = [];
    held[0]();
    await waitFor(() => expect(readOf(ambush.id)).toContain("history 101"));
    await waitFor(() => expect(readOf(ambush.id)).toContain("reactions 101"));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  });

  test("a failed read of the selection warns beside the board, and Try again recovers it with what was typed", async () => {
    installMatchMedia(1440);
    const { user, queryClient } = await openFight();
    await user.click(row("Captain Vex"));
    await user.click(await encounterPage().findByRole("button", { name: "Damage" }));
    await encounterPage().findByLabelText("Amount agreed at the table");
    await user.keyboard("12");
    const amount = () => encounterPage().getByLabelText("Amount agreed at the table");
    reads = [];
    holdSelection();
    start();
    await asked(1);
    held[0](500);
    const warning = () => encounterPage().queryByText(/Could not check Ashes's current encounter: Selection is down/);
    const retry = () => user.click(encounterPage().getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(warning()).toBeVisible());
    expect(amount()).toHaveValue("12");

    await retry();
    await asked(2);
    held[1](500);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(warning()).toBeVisible();
    expect(reads).toEqual([]);

    await retry();
    await asked(3);
    held[2]();
    await waitFor(() => expect(readOf(ambush.id)).toEqual(["history 101", "reactions 101"]));
    await waitFor(() => expect(warning()).not.toBeInTheDocument());
    expect(amount()).toHaveValue("12");
  });

  test("a failed read of the selection while waiting for a fight offers Try again", async () => {
    const user = userEvent.setup();
    renderShell(`/encounter-manager/${ashes.id}`);
    await waitFor(() => expect(document.getElementById("encounter-manager-page")).not.toBeNull());
    await encounterPage().findByText("Waiting for the GM to start an encounter.");
    server.use(http.get("/api/campaigns/:id/current-encounter", () => apiError(500, "Selection is down")));
    await signal(ashes.id);
    const again = await encounterPage().findByRole("button", { name: "Try again" });
    current[ashes.id] = ambush;
    server.use(http.get("/api/campaigns/:id/current-encounter", () => json({ encounter: current[ashes.id] })));
    await user.click(again);
    expect(await encounterPage().findByRole("heading", { name: ambush.name })).toBeInTheDocument();
  });

  test("a failed read of the surviving board still shows in Activity", async () => {
    installMatchMedia(1440);
    const { user } = await openFight();
    await user.click(encounterPage().getByRole("button", { name: "Activity" }));
    await screen.findByText("No activity yet.");
    reads = [];
    historyStatus = 404;
    holdSelection();
    start();
    await asked(1);
    held[0]();
    expect(await screen.findByText(/Activity unavailable|Activity could not be read again/)).toBeVisible();
    expect(readOf(ambush.id)).toContain("history 101");
  });
});

describe("player actions and history", () => {
  type Request = { encounterId: number; requestedEvents: { type: string; values: Record<string, unknown> }[] };
  const requests = () => fakeSocket("/encounter").emitsOf("encounter:request").map(([request]) => request as Request);

  const openBoard = async (encounter = ambush) => {
    current[ashes.id] = encounter;
    renderShell(`/encounter-manager/${ashes.id}`);
    await waitFor(() => expect(document.getElementById("encounter-manager-page")).not.toBeNull());
    expect(await encounterPage().findByRole("heading", { name: encounter.name })).toBeInTheDocument();
    await waitFor(() => expect(within(row("Bram")).getByText("33")).toBeInTheDocument());
  };

  test.each([1440, 390])("End My Turn submits once and rejoins after a competing advance without repeating it at %ipx", async width => {
    installMatchMedia(width);
    const user = userEvent.setup();
    states[ambush.id] = fight(ambush.id, { currentTurn: 0, turnGeneration: 7 });
    await openBoard();
    const end = await screen.findByRole("button", { name: /^End .*turn$/i });
    await waitFor(() => expect(end).toBeEnabled());
    await user.dblClick(end);
    expect(end).toBeDisabled();
    expect(requests()).toMatchObject([{ encounterId: ambush.id, requestedEvents: [{
      type: "advanceTurn", values: {
        token: { runId: "fight", slotId: "actor:0", turnGeneration: 7 },
        controllers: [{ controllerUserIds: [player.id], controllerRevision: 9 }], pendingIds: [], defer: false,
      },
    }] }]);
    states[ambush.id] = fight(ambush.id, { version: 5, turnGeneration: 8 });
    act(() => fakeSocket("/encounter").ack("encounter:request", { success: false, error: "Turn changed" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^End .*turn$/i })).toBeNull());
    expect(screen.getByText(turnLabel("Current turn", "Hidden combatant"))).toBeVisible();
    expect(requests()).toHaveLength(1);
  });

  test("1569 · a held amount survives looking at the picker, but never follows into a recap or another campaign", async () => {
    installMatchMedia(1440);
    const user = userEvent.setup();
    const past = { ...bridge, runId: fightRun, endedAt: null };
    history[ashes.id] = [past];
    states[bridge.id].phase = "ended";
    server.use(...previews());
    await openBoard();
    await user.click(row("Captain Vex"));
    await user.click(await encounterPage().findByRole("button", { name: "Damage" }));
    await user.keyboard("12");
    const toggle = () => user.click(encounterPage().getByRole("button", { name: "Past fights" }));
    await toggle();
    await toggle();
    expect(encounterPage().getByLabelText("Amount agreed at the table")).toHaveValue("12");
    await toggle();
    await user.click(await encounterPage().findByRole("link", { name: /Bridge of bones/ }));
    await screen.findByText("Past fight");
    expect(screen.queryByLabelText("Amount agreed at the table")).toBeNull();
    expect(screen.queryByRole("button", { name: "Alerts" })).toBeNull();
    await user.click(navBar().getByRole("button", { name: /^Campaign\b/ }));
    await user.click(screen.getByRole("menuitemradio", { name: /^Brine/ }));
    await screen.findByText(/Waiting for the GM/);
    expect(screen.queryByText("Past fight")).toBeNull();
    expect(requests()).toEqual([]);
  });

  test("P18-R5 · losing the last controlled combatant retires an unsent draft and the selection, with a note", async () => {
    installMatchMedia(1440);
    const user = userEvent.setup();
    server.use(...previews());
    await openBoard();
    await user.click(row("Captain Vex"));
    await user.click(await encounterPage().findByRole("button", { name: "Damage" }));
    const amount = await encounterPage().findByLabelText("Amount agreed at the table");
    await user.keyboard("12");
    expect(amount).toHaveValue("12");
    const own = templates.map(candidate => candidate.controllerUserIds);
    for (const candidate of templates) candidate.controllerUserIds = [];
    try {
      for (const templateId of [100, 101, 102]) act(() => fakeSocket("/encounter").serverEmit("encounter:templateUpdated", { templateId }));
      expect(await encounterPage().findByText(/Your unsent action was canceled/)).toBeVisible();
      expect(encounterPage().queryByLabelText("Amount agreed at the table")).toBeNull();
      expect(encounterPage().queryByRole("group", { name: "Board selection" })).toBeNull();
      expect(requests()).toEqual([]);
    } finally {
      templates.forEach((candidate, index) => { candidate.controllerUserIds = own[index]; });
    }
  });

  test("1558 · Escape sets a player's hit aside with its source, and Resume brings both back", async () => {
    installMatchMedia(1440);
    const user = userEvent.setup();
    server.use(...previews());
    await openBoard();
    await user.click(row("Captain Vex"));
    await user.click(await encounterPage().findByRole("button", { name: "Damage" }));
    const amount = await encounterPage().findByLabelText("Amount agreed at the table");
    await user.keyboard("12");
    await user.click(encounterPage().getByRole("button", { name: "Add source" }));
    await user.click((await encounterPage().findAllByRole("option", { name: /Bram/ }))[0]);
    await user.click(amount);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(encounterPage().queryByLabelText("Amount agreed at the table")).toBeNull());
    await user.click(encounterPage().getByRole("button", { name: "Resume Damage · Captain Vex" }));
    expect(encounterPage().getByLabelText("Amount agreed at the table")).toHaveValue("12");
    expect(encounterPage().getByRole("button", { name: "From Bram" })).toBeVisible();
    expect(encounterPage().queryByRole("button", { name: /^Resume/ })).toBeNull();
    expect(requests()).toEqual([]);
  });

  test("a player damages a concealed target by the amount agreed at the table, and only that amount is confirmed", async () => {
    installMatchMedia(1440);
    const user = userEvent.setup();
    server.use(...previews());
    fakeSocket("/encounter").autoAck("encounter:request", () => ({ success: true }));
    await openBoard();

    await user.click(row("Captain Vex"));
    await user.click(await encounterPage().findByRole("button", { name: "Damage" }));
    const amount = await encounterPage().findByLabelText("Amount agreed at the table");
    await user.keyboard("12");
    expect(amount).toHaveValue("12");
    // Taking a hit on a character the player runs starts uncredited. The player can leave it so.
    expect(encounterPage().getByRole("button", { name: "Add source" })).toBeVisible();
    await user.click(encounterPage().getByRole("button", { name: "Apply" }));
    expect(requests().at(-1)).toEqual(expect.objectContaining({
      encounterId: ambush.id,
      requestedEvents: [{ type: "reviewDamage", values: {
        encounterId: ambush.id, runId: fightRun, source: null, actionSource: { kind: "unknown" }, mode: "settled",
        recipients: [{ recipient: { instanceId: 1, templateId: 101 }, facts: { targetId: 1, status: "settled" }, share: "full", settledAmount: 12 }],
      } }],
    }));
    expect(await encounterPage().findByText("Sent 12 damage to Captain Vex.")).toBeInTheDocument();

    // The resulting operation changes the status at most; no number of the NPC is drawn.
    act(() => fakeSocket("/encounter").serverEmit("encounter:operation", {
      ...damage(ambush.id, 5, 1, 12), appliedEvents: [{ type: "damage", values: { targetId: 1, source: { kind: "unknown" }, amount: 12 } }],
    }));
    await waitFor(() => expect(within(row("Captain Vex")).getByText("Bloodied")).toBeInTheDocument());
    for (const hidden of ["19", "31", "40"]) expect(within(row("Captain Vex")).queryByText(hidden)).not.toBeInTheDocument();

    // Exact HP shows the new numbers in the row and in a quiet result before and after.
    await user.click(row("Bram"));
    await user.click(await encounterPage().findByRole("button", { name: "Heal" }));
    await user.keyboard("5");
    expect(encounterPage().getByText("Bram · 33 → 38 HP")).toBeVisible();
    await user.click(encounterPage().getByRole("button", { name: "Apply" }));
    expect(requests().at(-1)?.requestedEvents).toEqual([{ type: "heal", values: { targetId: 0, amount: 5, source: { kind: "unknown" } } }]);
  });

  test("a rejected damage is reported, keeps the amount for a deliberate retry and confirms nothing", async () => {
    installMatchMedia(1440);
    const user = userEvent.setup();
    server.use(...previews());
    fakeSocket("/encounter").autoAck("encounter:request", () => ({ success: false, error: "The board changed" }));
    await openBoard();

    await user.click(row("Captain Vex"));
    await user.click(await encounterPage().findByRole("button", { name: "Damage" }));
    await encounterPage().findByLabelText("Amount agreed at the table");
    await user.keyboard("5");
    await user.click(encounterPage().getByRole("button", { name: "Apply" }));
    expect(await encounterPage().findByText(/Action failed: The board changed/)).toBeInTheDocument();
    expect(encounterPage().getByLabelText("Amount agreed at the table")).toHaveValue("5");
    expect(encounterPage().getByRole("button", { name: "Apply" })).toBeDisabled();
    expect(encounterPage().queryByText(/^Sent/)).not.toBeInTheDocument();
    expect(requests()).toHaveLength(1);
  });

  const withTemp = (tempHp: number) => states[ambush.id] = fight(ambush.id, {
    entityStates: fight(ambush.id).entityStates.map(candidate => candidate.instanceId === 0 ? { ...candidate, tempHp } : candidate),
  });
  const applied = (event: { type: string; values: Record<string, unknown> }, version: number) =>
    act(() => fakeSocket("/encounter").serverEmit("encounter:operation", { ...damage(ambush.id, version, 0, 0), appliedEvents: [event] }));

  test("a player corrects their own current HP through a reviewed editor, within the maximum, and a teammate gets none", async () => {
    installMatchMedia(1440);
    const user = userEvent.setup();
    fakeSocket("/encounter").autoAck("encounter:request", () => ({ success: true }));
    templates.push(template(103, "Cora", "pc", [7]));
    try {
      states[ambush.id] = fight(ambush.id, {
        entityStates: [...fight(ambush.id).entityStates, entity({ instanceId: 3, templateId: 103, maxHp: 30, currentHp: 30 })],
        initiativeOrder: [0, 1, 2, 3],
      });
      await openBoard();
      // The row shows the value. Correcting it goes through the editor, never an inline blur.
      expect(within(row("Bram")).queryByRole("button", { name: "Current HP: 33" })).not.toBeInTheDocument();
      await user.click(row("Bram"));
      await user.click(await encounterPage().findByRole("button", { name: "Set HP" }));
      const input = await screen.findByRole("textbox", { name: "Current HP" });
      expect(input).toHaveValue("33");
      const apply = screen.getByRole("button", { name: "Apply" });
      expect(apply).toBeDisabled();
      fireEvent.change(input, { target: { value: "50" } });
      expect(screen.getByRole("alert")).toHaveTextContent("At most 40 HP.");
      expect(apply).toBeDisabled();
      fireEvent.change(input, { target: { value: "20" } });
      await user.click(apply);
      const hpChange = { type: "setCurrentHp", values: { targetId: 0, hp: 20 } } as const;
      expect(requests().map(request => request.requestedEvents)).toEqual([[hpChange]]);
      expect(requests()[0]).toMatchObject({ baseVersion: 4 });
      applied(hpChange, 5);
      await waitFor(() => expect(within(row("Bram")).getAllByText("20")).toHaveLength(2));
      expect(screen.getByText("Bram 33 → 20 HP")).toBeInTheDocument();
      // Initiative still edits in the row.
      fireEvent.keyDown(within(row("Bram")).getByRole("button", { name: "20" }), { key: "Enter" });
      const initiative = await within(within(row("Bram")).getByLabelText("Initiative value")).findByRole("textbox");
      fireEvent.change(initiative, { target: { value: "18" } });
      fireEvent.keyDown(initiative, { key: "Enter" });
      expect(requests().at(-1)?.requestedEvents).toEqual([{ type: "setInitiative", values: { targetId: 0, initiative: 18 } }]);
      // A visible teammate can be damaged or healed. Nothing of theirs can be corrected, marked or edited.
      expect(within(row("Cora")).queryByRole("button", { name: "20" })).not.toBeInTheDocument();
      expect(within(row("Cora")).getByText("20")).toBeInTheDocument();
      await user.click(row("Cora"));
      expect(await encounterPage().findByRole("button", { name: "Damage" })).toBeEnabled();
      expect(encounterPage().queryByRole("button", { name: "Set HP" })).not.toBeInTheDocument();
      expect(within(row("Cora")).queryByRole("button", { name: /^Reaction/ })).not.toBeInTheDocument();
      expect(encounterPage().queryByRole("button", { name: /^Reaction (ready|used) ·/ })).not.toBeInTheDocument();
    } finally {
      templates.pop();
    }
  });

  test("reaching zero asks once, and a changed amount asks again", async () => {
    installMatchMedia(1440);
    const user = userEvent.setup();
    fakeSocket("/encounter").autoAck("encounter:request", () => ({ success: true }));
    await openBoard();
    await user.click(row("Bram"));
    await user.click(await encounterPage().findByRole("button", { name: "Set HP" }));
    const input = await screen.findByRole("textbox", { name: "Current HP" });
    fireEvent.change(input, { target: { value: "0" } });
    await user.click(screen.getByRole("button", { name: "Review" }));
    expect(requests()).toHaveLength(0);
    expect(screen.getByRole("alert")).toHaveTextContent("drops Bram to 0 HP");
    fireEvent.change(input, { target: { value: "1" } });
    fireEvent.change(input, { target: { value: "0" } });
    expect(screen.getByRole("button", { name: "Review" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Review" }));
    await user.click(screen.getByRole("button", { name: "Set to 0 HP" }));
    expect(requests().map(request => request.requestedEvents)).toEqual([[{ type: "setCurrentHp", values: { targetId: 0, hp: 0 } }]]);
  });

  test.each(["Enter", "Tab"])("a refused player temp edit via %s waits for explicit retry", async (key) => {
    installMatchMedia(1440);
    const user = userEvent.setup();
    const socket = fakeSocket("/encounter");
    await openBoard();
    await user.click(row("Bram"));
    await user.click(await encounterPage().findByRole("button", { name: "Heal" }));
    await user.click(await screen.findByRole("button", { name: "Temporary HP instead" }));
    const field = () => screen.getByRole("textbox", { name: "Temporary HP" });
    fireEvent.change(field(), { target: { value: "9/2" } });
    // Tab and blur send nothing. Enter is the same explicit Apply as the button.
    field().focus();
    await user.keyboard(`{${key}}`);
    expect(requests()).toHaveLength(key === "Enter" ? 1 : 0);
    if (key === "Tab") await user.click(screen.getByRole("button", { name: "Apply" }));
    const event = { type: "setTempHp", values: { targetId: 0, tempHp: 4, source: { kind: "unknown" } } } as const;
    expect(requests().map(request => request.requestedEvents)).toEqual([[event]]);
    expect(requests()[0]).toMatchObject({ baseVersion: 4 });
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    await act(async () => socket.ack("encounter:request", { success: false, error: "Refused" }));
    expect(field()).toHaveValue("9/2");
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Use current board" }));
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(requests().map(request => request.requestedEvents)).toEqual([[event], [event]]);
    await act(async () => socket.ack("encounter:request", { success: true }));
    applied(event, 5);
    expect(await within(row("Bram")).findByRole("button", { name: "Temporary HP: 4. Edit" })).toBeVisible();
    expect(screen.getByText("Bram temporary HP 0 → 4")).toBeInTheDocument();
  });

  const entries = {
    row: async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(within(row("Bram")).getByRole("button", { name: "Temporary HP: 8. Edit" }));
    },
    heal: async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(row("Bram"));
      await user.click(await encounterPage().findByRole("button", { name: "Heal" }));
      await user.click(await screen.findByRole("button", { name: "Temporary HP instead" }));
    },
  };
  const setEvent = (tempHp: number) => ({ type: "setTempHp", values: { targetId: 0, tempHp, source: { kind: "unknown" } } }) as const;

  test.each(["row", "heal"] as const)("temporary HP from the %s entry keeps the higher balance, so a lower number needs a deliberate replacement", async (entry) => {
    installMatchMedia(1440);
    const user = userEvent.setup();
    fakeSocket("/encounter").autoAck("encounter:request", () => ({ success: true }));
    withTemp(8);
    await openBoard();
    await entries[entry](user);
    const input = await screen.findByRole("textbox", { name: "Temporary HP" });
    // Opening, and the default mode, send nothing.
    expect(requests()).toHaveLength(0);
    expect(screen.getByRole("radio", { name: "Keep the higher" })).toBeChecked();
    fireEvent.change(input, { target: { value: "4" } });
    expect(screen.getByText(/Keeps 8 temporary HP/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(requests()).toHaveLength(0);
    // Deliberate replacement sends the lower balance, once.
    await user.click(screen.getByRole("radio", { name: "Replace the balance" }));
    expect(screen.getByText(/Temporary HP 8 → 4/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(requests().map(request => request.requestedEvents)).toEqual([[setEvent(4)]]);
  });

  test.each(["row", "heal"] as const)("temporary HP from the %s entry: zero clears without choosing replacement", async (entry) => {
    installMatchMedia(1440);
    const user = userEvent.setup();
    fakeSocket("/encounter").autoAck("encounter:request", () => ({ success: true }));
    withTemp(8);
    await openBoard();
    await entries[entry](user);
    const input = await screen.findByRole("textbox", { name: "Temporary HP" });
    expect(screen.getByRole("radio", { name: "Keep the higher" })).toBeChecked();
    fireEvent.change(input, { target: { value: "0" } });
    expect(screen.getByText(/Temporary HP 8 → cleared/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(requests().map(request => request.requestedEvents)).toEqual([[setEvent(0)]]);
    applied(setEvent(0), 5);
    await waitFor(() => expect(within(row("Bram")).queryByRole("button", { name: /Temporary HP/ })).not.toBeInTheDocument());
  });

  test.each(["row", "heal"] as const)("temporary HP from the %s entry still raises a lower balance with one Apply", async (entry) => {
    installMatchMedia(1440);
    const user = userEvent.setup();
    fakeSocket("/encounter").autoAck("encounter:request", () => ({ success: true }));
    withTemp(8);
    await openBoard();
    await entries[entry](user);
    fireEvent.change(await screen.findByRole("textbox", { name: "Temporary HP" }), { target: { value: "12" } });
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(requests().map(request => request.requestedEvents)).toEqual([[setEvent(12)]]);
  });

  test("temporary HP from Heal keeps a higher balance and an equal gain sends nothing", async () => {
    installMatchMedia(1440);
    const user = userEvent.setup();
    withTemp(8);
    await openBoard();
    await user.click(row("Bram"));
    await user.click(await encounterPage().findByRole("button", { name: "Heal" }));
    await user.click(await screen.findByRole("button", { name: "Temporary HP instead" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Temporary HP" }), { target: { value: "5" } });
    expect(screen.getByText(/Keeps 8 temporary HP/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Temporary HP" }), { target: { value: "12" } });
    expect(screen.getByText(/Temporary HP 8 → 12/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Healing instead" }));
    expect(screen.getByRole("form", { name: "Heal" })).toBeInTheDocument();
    expect(requests()).toHaveLength(0);
  });

  test("a mark on the reaction is one tap, sends only the mark, and a teammate or an observer cannot make one", async () => {
    installMatchMedia(1440);
    const user = userEvent.setup();
    const socket = fakeSocket("/encounter");
    await openBoard();
    const mark = () => within(row("Bram")).getByRole("button", { name: /^Reaction (ready|spent)/ });
    expect(mark()).toHaveAttribute("aria-pressed", "false");
    await user.click(mark());
    const used = reactionMark(fight(ambush.id), 0);
    expect(requests().map(request => request.requestedEvents)).toEqual([[used]]);
    // Held until the server answers, so a second tap cannot send a second mark.
    expect(mark()).toBeDisabled();
    await user.click(mark());
    expect(requests()).toHaveLength(1);
    await act(async () => socket.ack("encounter:request", { success: true }));
    applied(used, 5);
    await waitFor(() => expect(mark()).toHaveAttribute("aria-pressed", "true"));
    expect(mark()).toHaveAccessibleName("Reaction spent. Mark ready");
    // The labeled equivalent in the actions says the same and sets the other state.
    await user.click(row("Bram"));
    await user.click(await encounterPage().findByRole("button", { name: "Reaction used · Mark ready" }));
    expect(requests().at(-1)?.requestedEvents).toEqual([reactionMark(spentReactions(fight(ambush.id), 0), 0, false)]);
    await act(async () => socket.ack("encounter:request", { success: true }));
    // The NPC the player runs also has one. A hidden or teammate row gives no control.
    expect(within(row("Captain Vex")).queryByRole("button", { name: /^Reaction/ })).toBeInTheDocument();
  });

  test.each(["status", "hidden"] as const)("a controlled NPC with %s HP has initiative and amount controls without HP values or death saves", async (monsterHp) => {
    states[ambush.id] = fight(ambush.id, {
      settings: resolveEncounterSettings({ visibility: { monsterHp } }),
      entityStates: fight(ambush.id).entityStates.map((candidate) => candidate.instanceId === 1
        ? { ...candidate, currentHp: 0, deathSaveSuccesses: 1, tempHp: 7 }
        : candidate),
    });
    templates[1].settings = { combat: { deathSaves: true } };
    installMatchMedia(1440);
    try {
      await openBoard();
      const vex = within(row("Captain Vex"));
      expect(vex.getByRole("button", { name: "20" })).toBeEnabled();
      await userEvent.setup().click(row("Captain Vex"));
      expect(await encounterPage().findByRole("button", { name: "Damage" })).toBeEnabled();
      expect(encounterPage().getByRole("button", { name: "Heal" })).toBeEnabled();
      expect(vex.queryByRole("button", { name: /Temporary HP|^0$|Set successes/ })).not.toBeInTheDocument();
      expect(vex.queryByRole("group", { name: /death save/ })).not.toBeInTheDocument();
      expect(vex.queryByText("40")).not.toBeInTheDocument();
      expect(vex.queryAllByText("Down")).toHaveLength(monsterHp === "status" ? 1 : 0);
    } finally {
      delete templates[1].settings;
    }
  });

  test.each(["status", "hidden"] as const)("the grave applies %s NPC HP and exact PC HP on the current and past boards", async (monsterHp) => {
    const user = userEvent.setup();
    const entities = fight(ambush.id).entityStates;
    states[ambush.id] = fight(ambush.id, {
      settings: resolveEncounterSettings({ visibility: { monsterHp } }),
      entityStates: [{ ...entities[0], inGrave: true }, { ...entities[1], inGrave: true, currentHp: 0 }, entities[2]],
      initiativeOrder: [2], currentTurn: 0,
    });
    await openBoard();

    const checkGrave = () => {
      const grave = within(encounterPage().getByRole("region", { name: "Grave" }));
      const npc = within(grave.getByRole("button", { name: "Captain Vex, in the grave" }));
      const pc = within(grave.getByRole("button", { name: "Bram, in the grave" }));
      expect(npc.queryAllByText("Down")).toHaveLength(monsterHp === "status" ? 1 : 0);
      expect(npc.queryAllByText("HP")).toHaveLength(monsterHp === "status" ? 1 : 0);
      for (const concealed of ["0", "40", "AC"]) expect(npc.queryByText(concealed)).not.toBeInTheDocument();
      for (const exact of ["33", "40", "AC"]) expect(pc.getByText(exact)).toBeInTheDocument();
      expect(grave.queryByRole("button", { name: /Heal|Deal damage|Temporary HP|Restore|^33$/ })).not.toBeInTheDocument();
    };
    checkGrave();

    history[ashes.id] = [{ ...ambush, runId: "fight", endedAt: null }];
    states[ambush.id] = { ...states[ambush.id], phase: "ended" };
    await user.click(encounterPage().getByRole("button", { name: "Past fights" }));
    await user.click(await encounterPage().findByRole("link", { name: new RegExp(ambush.name) }));
    expect(await encounterPage().findByText("Past fight")).toBeInTheDocument();
    await waitFor(checkGrave);
  });

  test("a player whose only controlled combatants are buried or hidden watches until a GM restoration", async () => {
    installMatchMedia(1440);
    const entities = fight(ambush.id).entityStates;
    templates.push(template(103, "Cora", "pc", [7]));
    try {
      states[ambush.id] = fight(ambush.id, {
        entityStates: [{ ...entities[0], inGrave: true }, { ...entities[1], inGrave: true }, entities[2],
          entity({ instanceId: 3, templateId: 103, maxHp: 30, currentHp: 30 })],
        initiativeOrder: [2, 3], currentTurn: 1,
      });
      await openBoard();
      await userEvent.setup().click(row("Cora"));
      expect(encounterPage().queryByRole("button", { name: /^(Damage|Heal)$/ })).not.toBeInTheDocument();
      act(() => fakeSocket("/encounter").serverEmit("encounter:operation", {
        ...damage(ambush.id, 5, 0, 0),
        appliedEvents: [{ type: "restoreFromGrave", values: { targetId: 0, hp: 10 } }],
      }));
      await userEvent.setup().click(row("Cora"));
      expect(await encounterPage().findByRole("button", { name: "Damage" })).toBeEnabled();
    } finally {
      templates.pop();
    }
  });

  test("a player with no character in the fight only watches", async () => {
    const own = templates.map((candidate) => candidate.controllerUserIds);
    for (const candidate of templates) candidate.controllerUserIds = [];
    try {
      installMatchMedia(1440);
      await openBoard();
      expect(within(row("Bram")).queryAllByRole("button")).toEqual([]);
      await userEvent.setup().click(row("Bram"));
      expect(encounterPage().queryByRole("button", { name: /^(Damage|Heal|Effect)$/ })).not.toBeInTheDocument();
      expect(encounterPage().getByText("Watching")).toBeVisible();
    } finally {
      templates.forEach((candidate, index) => { candidate.controllerUserIds = own[index]; });
    }
  });

  test("a controlled stable PC can resume saves without a turn reminder to roll", async () => {
    const user = userEvent.setup();
    fakeSocket("/encounter").autoAck("encounter:request", () => ({ success: true }));
    const board = fight(ambush.id, { currentTurn: 0 });
    Object.assign(board.entityStates[0], { currentHp: 0, stable: true });
    states[ambush.id] = board;
    current[ashes.id] = ambush;
    renderShell(`/encounter-manager/${ashes.id}`);
    await waitFor(() => expect(within(row("Bram")).getByText("Stable")).toBeVisible());
    expect(encounterPage().queryByText("Death save")).toBeNull();
    await user.click(within(row("Bram")).getByRole("button", { name: /Resume death saves/ }));
    expect(requests().at(-1)?.requestedEvents).toEqual([{ type: "setDeathSaves", values: { targetId: 0, successes: 0, failures: 0 } }]);
  });

  test("own death saves can be marked while making them", async () => {
    const user = userEvent.setup();
    fakeSocket("/encounter").autoAck("encounter:request", () => ({ success: true }));
    states[ambush.id] = fight(ambush.id, {
      entityStates: fight(ambush.id).entityStates.map((candidate) => candidate.instanceId === 0 ? { ...candidate, currentHp: 0 } : candidate),
    });
    current[ashes.id] = ambush;
    renderShell(`/encounter-manager/${ashes.id}`);
    await waitFor(() => expect(document.getElementById("encounter-manager-page")).not.toBeNull());
    await user.click(await encounterPage().findByRole("button", { name: "Set successes to 1" }));
    expect(requests().at(-1)?.requestedEvents).toEqual([{ type: "setDeathSaves", values: { targetId: 0, successes: 1, failures: 0 } }]);
  });

  test("the ended board and a past fight are read-only; a start while viewing history offers Open encounter; Encounter returns to the board", async () => {
    const user = userEvent.setup();
    states[ambush.id] = fight(ambush.id, { phase: "ended" });
    history[ashes.id] = [{ ...ambush, runId: "fight", endedAt: null }];
    installMatchMedia(1440);
    await openBoard();
    expect(encounterPage().getByText("Final board")).toBeInTheDocument();
    expect(encounterPage().getByText("Read-only")).toBeInTheDocument();
    await user.click(row("Bram"));
    expect(encounterPage().queryByRole("button", { name: /^(Damage|Heal|Effect)$/ })).not.toBeInTheDocument();
    // After End even the player's own values are fixed.
    expect(within(row("Bram")).queryByRole("button", { name: /^33$|^20$|Temporary HP/ })).not.toBeInTheDocument();
    expect(within(row("Bram")).getByText("20")).toBeInTheDocument();

    // History is opened explicitly; a planned encounter is never listed (the server decides).
    await user.click(encounterPage().getByRole("button", { name: "Past fights" }));
    await user.click(await encounterPage().findByRole("link", { name: /Ambush at the ford/ }));
    expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}/${ambush.id}?run=fight`);
    expect(await encounterPage().findByText("Past fight")).toBeInTheDocument();
    // Nothing to change: no actions and no editable values, not even the player's own.
    await user.click(row("Bram"));
    expect(encounterPage().queryByRole("button", { name: /^(Damage|Heal|Effect)$/ })).not.toBeInTheDocument();
    expect(within(row("Bram")).queryByRole("button", { name: /^33$|^20$/ })).not.toBeInTheDocument();

    // The GM starts Bridge: the past fight stays on screen and the start is offered.
    current[ashes.id] = bridge;
    await signal(ashes.id);
    const notice = await screen.findByRole("status", { name: "New encounter" });
    expect(notice).toHaveTextContent("Ashes: the GM started Bridge of bones.");
    expect(encounterPage().getByRole("heading", { name: "Ambush at the ford" })).toBeInTheDocument();
    await user.click(within(notice).getByRole("button", { name: "Open encounter" }));
    expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`);
    expect(await encounterPage().findByRole("heading", { name: "Bridge of bones" })).toBeInTheDocument();

    // Back in history, the Encounter tab leads to the current board.
    await user.click(encounterPage().getByRole("button", { name: "Past fights" }));
    await user.click(await encounterPage().findByRole("link", { name: /Ambush at the ford/ }));
    expect(await encounterPage().findByText("Past fight")).toBeInTheDocument();
    await user.click(navBar().getByRole("link", { name: "Encounter" }));
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`));
    expect(await encounterPage().findByRole("heading", { name: "Bridge of bones" })).toBeInTheDocument();
  });

  test("reopening Past fights after another tab signed in as someone else never shows that account's fights", async () => {
    const user = userEvent.setup();
    const tokens: (string | null)[] = [];
    server.use(http.get("/api/campaigns/:id/encounter-history", ({ request }) => {
      const token = request.headers.get("Authorization");
      tokens.push(token);
      return json({ encounters: [token === "Bearer player-token" ? ambush : bridge] });
    }));
    await openBoard();
    const menu = () => encounterPage().getByRole("button", { name: "Past fights" });
    await user.click(menu());
    expect(await encounterPage().findByRole("link", { name: new RegExp(ambush.name) })).toBeInTheDocument();
    await user.click(menu());

    localStorage.setItem("sessionToken", "other-token");
    await user.click(menu());
    await signal(ashes.id);
    expect(await encounterPage().findByRole("button", { name: "Retry" })).toBeVisible();
    expect(encounterPage().queryByRole("link", { name: bridge.name })).not.toBeInTheDocument();
    expect(new Set(tokens)).toEqual(new Set(["Bearer player-token"]));
  });

  test("a past fight that the GM reopens leaves history; an encounter outside history is refused", async () => {
    states[ambush.id] = fight(ambush.id, { phase: "ended" });
    history[ashes.id] = [{ ...ambush, runId: "fight", endedAt: null }];
    current[ashes.id] = bridge;
    renderShell(`/encounter-manager/${ashes.id}/${ambush.id}?run=fight`);
    await waitFor(() => expect(document.getElementById("encounter-manager-page")).not.toBeNull());
    expect(await encounterPage().findByText("Past fight")).toBeInTheDocument();

    history[ashes.id] = [];
    act(() => fakeSocket("/encounter").serverEmit("encounter:operation", {
      encounterId: ambush.id, operationId: "reset", version: 5, createdAt: "2026-11-26T00:00:00.000Z",
      appliedEvents: [{ type: "resetEncounter", values: {} }],
    }));
    expect(await encounterPage().findByText("That fight is no longer in Past fights.")).toBeInTheDocument();
    expect(encounterPage().queryByRole("button", { name: /Bram/ })).not.toBeInTheDocument();
  });
});

describe("archive and Drive link", () => {
  test.each(["an archive signal", "a denied reconnect watch"])("%s closes the archived board and switches the shell to the other campaign", async (source) => {
    const driveUrl = "https://drive.google.com/drive/folders/1Synthetic";
    server.use(http.get("/api/campaigns", () => json({ campaigns: [{ ...ashes, driveUrl }, brine] })));
    current[ashes.id] = ambush;
    renderShell("/encounter-manager");
    expect(await screen.findByRole("heading", { name: "Ambush at the ford" })).toBeInTheDocument();
    expect(await within(await encounterPage().findByRole("button", { name: /Bram/, pressed: true })).findByText("33")).toBeInTheDocument();
    // The board mounts beside the redirect, so it can show before the address changes.
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`));
    expect(navBar().getByRole("link", { name: /Ashes Drive folder/ })).toHaveAttribute("href", driveUrl);

    const socket = fakeSocket("/encounter");
    if (source === "a denied reconnect watch") act(() => socket.serverDisconnect());

    // The GM archives Ashes: its reads are refused and the player's list no longer has it.
    server.use(
      http.get("/api/campaigns", () => json({ campaigns: [brine] })),
      http.get(`/api/campaigns/${ashes.id}/current-encounter`, () => apiError(404, "Campaign not found")),
    );
    if (source === "a denied reconnect watch") {
      socket.autoAck("campaign:watch", (payload) => (payload as { campaignId: number }).campaignId === ashes.id
        ? { success: false, error: "Campaign not found" }
        : { success: true });
      socket.autoAck("encounter:join", () => ({ success: false, error: "Encounter not found" }));
      act(() => socket.serverConnect());
    } else {
      await signal(ashes.id);
    }

    const openBrine = await encounterPage().findByRole("link", { name: "Open Brine" });
    expect(encounterPage().getByRole("alert")).toHaveTextContent("This campaign is not available to you.");
    expect(screen.queryByRole("heading", { name: "Ambush at the ford" })).not.toBeInTheDocument();
    expect(navBar().getByRole("button", { name: /^Campaign\b/ })).toHaveAccessibleName("Campaign Brine");
    expect(navBar().queryByRole("link", { name: /Drive folder/ })).not.toBeInTheDocument();
    await userEvent.setup().click(openBrine);
    expect(await encounterPage().findByText("Waiting for the GM to start an encounter.")).toBeInTheDocument();
  });

  test("the selected campaign's Drive link opens Drive in a new tab, and a switch shows the other campaign's link or none", async () => {
    const user = userEvent.setup();
    const link = "https://drive.google.com/drive/folders/1Synthetic?usp=sharing";
    server.use(http.get("/api/campaigns", () => json({ campaigns: [{ ...ashes, driveUrl: link }, brine] })));
    renderShell(`/encounter-manager/${ashes.id}`);

    const drive = await screen.findByRole("link", { name: "Ashes Drive folder (opens in a new tab)" });
    expect(drive).toHaveAttribute("href", link);
    expect(drive).toHaveAttribute("target", "_blank");
    expect(drive).toHaveAttribute("rel", "noopener noreferrer");

    await user.click(navBar().getByRole("button", { name: /^Campaign\b/ }));
    await user.click(screen.getByRole("menuitemradio", { name: /^Brine/ }));
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${brine.id}`));
    expect(navBar().queryByRole("link", { name: /Drive folder/ })).not.toBeInTheDocument();
  });
});

test("1569 · waiting, same-name fights, retained search and a Start in the picker", async () => {
  const user = userEvent.setup();
  const older = { ...bridge, name: ambush.name, runId: "older", endedAt: null };
  const recent = { ...ambush, runId: "fight", endedAt: "2026-12-12T12:00:00.000Z" };
  history[ashes.id] = [recent, older];
  states[ambush.id].phase = "ended";
  renderShell(`/encounter-manager/${ashes.id}`);
  expect(await screen.findByRole("link", { name: /Latest/ })).toHaveAttribute("href", expect.stringContaining("?run=fight"));
  const menu = () => screen.getByRole("button", { name: "Past fights" });
  await user.click(menu());
  await user.type(await screen.findByRole("searchbox"), "FORD");
  // The same name with another End reads differently, so neither row needs its number.
  expect(await screen.findByRole("link", { name: /Ambush at the ford.*Ended 12 Dec 2026/ })).toBeVisible();
  expect(screen.getAllByRole("link", { name: /^Ambush at the ford/ }).map(link => link.querySelector("time") !== null)).toEqual([true, false]);
  current[ashes.id] = bridge;
  history[ashes.id] = [recent];
  await signal(ashes.id);
  await user.click(await screen.findByRole("button", { name: "Dismiss" }));
  await user.click(await screen.findByRole("link", { name: /12 Dec 2026/ }));
  await screen.findByText("Past fight");
  await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveFocus());
  await user.click(menu());
  expect(screen.getByRole("searchbox")).toHaveValue("FORD");
  expect(screen.getByRole("link", { name: /12 Dec 2026/ })).toHaveTextContent(/Viewing$/);
  await waitFor(() => expect(screen.getByRole("link", { name: /12 Dec 2026/ })).toHaveFocus());
});

test("05-R3 · Reset during the first history read cannot restore the retired run", async () => {
  const socket = fakeSocket("/encounter");
  socket.serverDisconnect();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let reset = false;
  let started = false;
  server.use(http.get("/api/campaigns/:id/encounter-history", async () => {
    if (reset) return json({ encounters: [] });
    started = true;
    await held;
    return json({ encounters: [{ ...ambush, runId: "old", endedAt: "2026-12-01T00:00:00.000Z" }] });
  }));
  renderShell(`/encounter-manager/${ashes.id}?past=1`);
  await waitFor(() => expect(started).toBe(true));
  reset = true;
  await signal(ashes.id);
  try {
    expect(await screen.findByText(/No fight in Ashes/)).toBeVisible();
  } finally {
    await act(async () => { release(); await held; });
  }
  expect(screen.queryByRole("link", { name: /Ambush/ })).toBeNull();
});

test("1569 · a reused ID retires the open recap without showing the replacement as history", async () => {
  const original = { ...ambush, runId: "fight", endedAt: null };
  history[ashes.id] = [original];
  states[ambush.id].phase = "ended";
  states[ambush.id].entityStates[0].currentHp = 16;
  states[bridge.id].entityStates[0].currentHp = 24;
  current[ashes.id] = bridge;
  installMatchMedia(1440);
  renderShell(`/encounter-manager/${ashes.id}/${ambush.id}?run=fight`);
  await screen.findByText("Past fight");
  expect(within(row("Bram")).getByText("16")).toBeVisible();
  const replacement = { ...original, runId: "new" };
  history[ashes.id] = [replacement];
  await signal(ashes.id);
  await screen.findByText("That fight is no longer in Past fights.");
  expect(screen.queryByText("Past fight")).toBeNull();
  await screen.findByRole("heading", { name: bridge.name });
  await waitFor(() => expect(within(row("Bram")).getByText("24")).toBeVisible());
  expect(screen.getByRole("link", { name: /Ambush/ })).toHaveAttribute("href", expect.stringContaining("run=new"));
});

const strip = () => encounterPage().getByText("Read-only").closest('[role="status"]')!;
const endedAt = "2026-12-12T12:00:00.000Z";

test.each([1440, 360])("at %i px a final board and a past fight are labelled, dated and headed Final roster", async width => {
  installMatchMedia(width);
  const user = userEvent.setup();
  history[ashes.id] = [{ ...ambush, runId: "fight", endedAt }];
  states[ambush.id] = fight(ambush.id, { phase: "ended", currentRound: 5 });
  current[ashes.id] = ambush;
  renderShell(`/encounter-manager/${ashes.id}`);

  expect(await screen.findByText("Final board")).toBeVisible();
  await waitFor(() => expect(strip()).toHaveTextContent(/^Ended 12 Dec 2026 · Round 5Read-only$/));
  expect(strip().querySelector("time")).toHaveAttribute("datetime", endedAt);
  expect(encounterPage().getByText("Final roster")).toBeVisible();
  expect(encounterPage().queryByText("Past fight")).toBeNull();
  // Only the phone's footer carries Stats & Log. The desktop keeps it in the header.
  const footer = within(encounterPage().getByRole("navigation", { name: "Encounter views" }));
  expect(footer.getByRole("button", { name: "Activity" })).toBeVisible();
  expect(footer.queryByRole("button", { name: "Stats & Log" }) !== null).toBe(width === 360);
  expect(encounterPage().getByRole("button", { name: "Stats & Log" })).toBeVisible();

  // The same fight opened on purpose is a past fight.
  await user.click(screen.getByRole("button", { name: "Past fights" }));
  await user.click(await screen.findByRole("link", { name: /Ambush at the ford/ }));
  expect(await screen.findByText("Past fight")).toBeVisible();
  expect(screen.queryByText("Final board")).toBeNull();
  await waitFor(() => expect(strip()).toHaveTextContent(/^Ended 12 Dec 2026 · Round 5Read-only$/));
});

test("a fight without a known End date gives its round only, and still says that it ended", async () => {
  installMatchMedia(1440);
  history[ashes.id] = [{ ...ambush, runId: "fight", endedAt: null }];
  states[ambush.id] = fight(ambush.id, { phase: "ended", currentRound: 5 });
  const { queryClient } = renderShell(`/encounter-manager/${ashes.id}/${ambush.id}?run=fight`);

  await screen.findByText("Past fight");
  // The strip's own read of the history has answered, so a date would be on it by now.
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(strip()).toHaveTextContent(/^Combat has ended\. Round 5Read-only$/);
  expect(screen.getByText("Combat has ended.")).toHaveClass("visually-hidden");
  expect(strip().querySelector("time")).toBeNull();
});

/** Answers the history once, then hands each later read to `next`. */
const laterHistory = (first: PastEncounterDTO, next: () => Response | Promise<Response>) => {
  const reads = { count: 0 };
  server.use(http.get("/api/campaigns/:id/encounter-history", () => ++reads.count === 1 ? json({ encounters: [first] }) : next()));
  return reads;
};

test("an open past fight has its date with it, and no later history read of its own that could close it", async () => {
  installMatchMedia(1440);
  states[ambush.id] = fight(ambush.id, { phase: "ended", currentRound: 5 });
  const reads = laterHistory({ ...ambush, runId: "fight", endedAt }, () => apiError(500, "Down"));
  const { queryClient } = renderShell(`/encounter-manager/${ashes.id}/${ambush.id}?run=fight`);

  await screen.findByText("Past fight");
  expect(strip()).toHaveTextContent(/^Ended 12 Dec 2026 · Round 5Read-only$/);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(reads.count).toBe(1);
  expect(screen.getByText("Past fight")).toBeVisible();
});

test("a final board shows no date from a history read before it, which may be of an earlier run", async () => {
  installMatchMedia(1440);
  states[ambush.id] = fight(ambush.id, { phase: "ended", currentRound: 5 });
  current[ashes.id] = ambush;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const reads = laterHistory({ ...ambush, runId: "older", endedAt: "2026-12-01T12:00:00.000Z" }, async () => {
    await held;
    return json({ encounters: [{ ...ambush, runId: "fight", endedAt }] });
  });
  renderShell(`/encounter-manager/${ashes.id}`);

  await screen.findByText("Final board");
  await waitFor(() => expect(reads.count).toBe(2));
  expect(strip()).toHaveTextContent(/^Combat has ended\. Round 5Read-only$/);
  await act(async () => { release(); await held; });
  await waitFor(() => expect(strip()).toHaveTextContent(/^Ended 12 Dec 2026 · Round 5Read-only$/));
});

test("a final board whose history cannot be read again stays, with its round only", async () => {
  installMatchMedia(1440);
  states[ambush.id] = fight(ambush.id, { phase: "ended", currentRound: 5 });
  current[ashes.id] = ambush;
  const reads = laterHistory({ ...ambush, runId: "older", endedAt: "2026-12-01T12:00:00.000Z" }, () => apiError(500, "Down"));
  const { queryClient } = renderShell(`/encounter-manager/${ashes.id}`);

  await screen.findByText("Final board");
  await waitFor(() => expect(reads.count).toBeGreaterThan(1));
  await waitFor(() => expect(queryClient.isFetching()).toBe(0), { timeout: 4000 });
  expect(strip()).toHaveTextContent(/^Combat has ended\. Round 5Read-only$/);
});

test("a final board gives no date while the history is read again, which may answer for a later run", async () => {
  installMatchMedia(1440);
  states[ambush.id] = fight(ambush.id, { phase: "ended", currentRound: 5 });
  current[ashes.id] = ambush;
  let held = false;
  server.use(http.get("/api/campaigns/:id/encounter-history", () =>
    held ? new Promise<Response>(() => undefined) : json({ encounters: [{ ...ambush, runId: "fight", endedAt }] })));
  const { queryClient } = renderShell(`/encounter-manager/${ashes.id}`);

  await screen.findByText("Final board");
  await waitFor(() => expect(strip()).toHaveTextContent(/^Ended 12 Dec 2026 · Round 5Read-only$/));
  held = true;
  act(() => { void queryClient.invalidateQueries({ queryKey: CAMPAIGN_KEYS.all }); });
  await waitFor(() => expect(strip()).toHaveTextContent(/^Combat has ended\. Round 5Read-only$/));
});

test("a final board seen before a missed Reset, Start and End takes the date of the new run, never the old one beside the new round", async () => {
  installMatchMedia(1440);
  current[ashes.id] = ambush;
  renderShell(`/encounter-manager/${ashes.id}`);
  await screen.findByRole("heading", { name: "Ambush at the ford" });
  const socket = fakeSocket("/encounter");
  const missed = (runId: string, ended: string, version: number, currentRound: number) => {
    act(() => socket.serverDisconnect());
    states[ambush.id] = fight(ambush.id, { phase: "ended", version, currentRound });
    history[ashes.id] = [{ ...ambush, runId, endedAt: ended }];
    act(() => socket.serverConnect());
  };
  missed("fight", endedAt, 5, 5);
  await waitFor(() => expect(strip()).toHaveTextContent(/^Ended 12 Dec 2026 · Round 5Read-only$/));

  const lines: string[] = [];
  const seen = new MutationObserver(() => lines.push(screen.queryByText("Read-only")?.closest('[role="status"]')?.textContent ?? ""));
  seen.observe(document.body, { subtree: true, childList: true, characterData: true });
  missed("second", "2026-12-20T12:00:00.000Z", 9, 2);
  await waitFor(() => expect(strip()).toHaveTextContent(/^Ended 20 Dec 2026 · Round 2Read-only$/));
  seen.disconnect();
  expect(lines.filter(line => /12 Dec.*Round 2/.test(line))).toEqual([]);
});

test("an End date has three letters for its month, September included", () => {
  expect(formatEndDate("2026-09-12T12:00:00.000Z")).toBe("12 Sep 2026");
  expect(formatEndDate("2026-06-05T12:00:00.000Z")).toBe("5 Jun 2026");
});

test("the list dates each fight, numbers only rows that read alike, and closes back onto its launcher", async () => {
  const user = userEvent.setup();
  const named = (id: number, name: string, date: string | null) => ({ ...details(id, ashes.id, name), runId: `run-${id}`, endedAt: date });
  history[ashes.id] = [
    named(101, "Bridge Patrol", endedAt), named(102, "Bridge Patrol", endedAt),
    named(103, "Bridge Patrol", "2026-12-05T12:00:00.000Z"), named(104, "Copper Mine", endedAt),
    named(105, "Old Shrine", null), named(106, "Old Shrine", null),
  ];
  renderShell(`/encounter-manager/${ashes.id}?past=1`);

  const list = within(await screen.findByRole("group", { name: "Past fights" }));
  await list.findByRole("link", { name: /Copper Mine/ });
  expect(list.getAllByRole("link").map(link => link.textContent)).toEqual([
    "Bridge PatrolEnded 12 Dec 2026 · #101", "Bridge PatrolEnded 12 Dec 2026 · #102", "Bridge PatrolEnded 5 Dec 2026",
    "Copper MineEnded 12 Dec 2026", "Old Shrine#105", "Old Shrine#106",
  ]);
  // The numbers stay while the list is searched.
  await user.type(list.getByRole("searchbox"), "shrine");
  expect(list.getAllByRole("link").map(link => link.textContent)).toEqual(["Old Shrine#105", "Old Shrine#106"]);
  expect(list.getByRole("heading", { name: "Past fights" })).toBeVisible();

  await user.click(list.getByRole("button", { name: "Close past fights" }));
  expect(screen.queryByRole("group", { name: "Past fights" })).toBeNull();
  expect(screen.getByRole("button", { name: "Past fights" })).toHaveFocus();
  expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`);
});

async function openPhoneRecap() {
  installMatchMedia(360);
  const user = userEvent.setup();
  history[ashes.id] = [{ ...ambush, runId: "fight", endedAt: null }];
  states[ambush.id].phase = "ended";
  states[ambush.id].entityStates[0].currentHp = 16;
  renderShell(`/encounter-manager/${ashes.id}/${ambush.id}?run=fight`);
  await screen.findByText("Past fight");
  expect(within(row("Bram")).getByText("16")).toBeVisible();

  return user;
}

test.each(["watch", "denied Stats", "denied history", "denied Campaign Stats"])("P10-UI1 · %s retires only the inaccessible recap", async source => {
  const user = await openPhoneRecap();
  if (source === "denied Campaign Stats") {
    await user.click(screen.getByRole("button", { name: "Past fights" }));
    await screen.findByRole("link", { name: /Ambush/ });
  }
  server.use(
    http.get("/api/campaigns", () => json({ campaigns: [brine] })),
    http.get(`/api/campaigns/${ashes.id}/current-encounter`, () => apiError(404, "Campaign not found")),
    http.get(`/api/campaigns/${ashes.id}/encounter-history`, () => apiError(404, "Campaign not found")),
  );
  if (source === "watch") {
    await user.click(screen.getByRole("button", { name: "Activity" }));
    await screen.findByRole("dialog");
    await signal(ashes.id);
  } else if (source === "denied history") {
    await user.click(screen.getByRole("button", { name: "Past fights" }));
  } else if (source === "denied Campaign Stats") {
    server.use(http.get(`/api/campaigns/${ashes.id}/stats`, () => apiError(404, "Campaign not found")));
    await user.click(screen.getByRole("button", { name: "Campaign Stats" }));
  } else {
    server.use(http.get(`/api/dnd5e/encounters/${ambush.id}/stats`, () => apiError(404, "Encounter not found")));
    await user.click(screen.getByRole("button", { name: "Stats & Log" }));
  }

  await screen.findByRole("link", { name: "Open Brine" });
  expect(navBar().getByRole("button", { name: "Campaign Brine" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Past fights" })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("Past fight")).toBeNull();
  expect(screen.queryByText("16")).toBeNull();
});

test("1570 · Stats & Log open on a recap across Reset, Start and End shows nothing of the new run", async () => {
  const user = await openPhoneRecap();
  const stats = (runId: string, name: string) => {
    const hit: CombatEventRecord = {
      id: 1, encounterId: ambush.id, campaignId: ashes.id, operationVersion: 1, roundNum: 1, turnIndex: 0, eventType: "damage",
      targetInstanceId: 1, targetEntityId: 101, targetName: "Vex", targetRole: "npc", targetSide: "enemy", targetGroup: null,
      sourceKind: "combatant", sourceInstanceId: 0, sourceEntityId: 100, sourceName: name, sourceRole: "pc", sourceSide: "party",
      sourceGroup: null, actor: null, correctedFrom: null, recordedByUserId: 1, rawAmount: 7, effectiveAmount: 7, tempHpAbsorbed: 0,
      overkillAmount: 0, causedDown: false, causedKill: false, deathSaveOutcome: null, isVoided: false, createdAt: "2026-12-21T19:00:00Z",
    };
    const combatants = aggregateCombatEvents([hit], "encounter");
    return json({
      runId, encounterId: ambush.id, campaignId: ashes.id, encounterName: ambush.name, phase: "ended", totalRounds: 1,
      combatants, sideTotals: sumBySide(combatants), attribution: computeAttributionSummary([hit]), events: [hit],
    } satisfies EncounterCombatStats);
  };
  let run = "fight";
  server.use(http.get(`/api/dnd5e/encounters/${ambush.id}/stats`, () => stats(run, run === "fight" ? "First Bram" : "Second Bram")));
  await user.click(screen.getByRole("button", { name: "Stats & Log" }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findAllByText(/First Bram/);

  const shown: string[] = [];
  const seen = new MutationObserver(() => { if (/Second Bram/.test(document.body.textContent)) shown.push(document.body.textContent); });
  seen.observe(document.body, { subtree: true, childList: true, characterData: true });
  run = "new";
  history[ashes.id] = [{ ...ambush, runId: "new", endedAt: null }];
  await signal(ashes.id);
  await screen.findByText("That fight is no longer in Past fights.");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText(/First Bram/)).toBeNull();
  seen.disconnect();
  expect(shown).toEqual([]);
});

test("P10-UI1 · denied Stats after deletion returns a member to Past fights and the current board", async () => {
  const user = await openPhoneRecap();
  history[ashes.id] = [];
  current[ashes.id] = bridge;
  server.use(http.get(`/api/dnd5e/encounters/${ambush.id}/stats`, () => apiError(404, "Encounter not found")));
  await user.click(screen.getByRole("button", { name: "Stats & Log" }));
  await screen.findByText("That fight is no longer in Past fights.");
  await screen.findByRole("heading", { name: bridge.name });
  expect(screen.getByRole("searchbox", { name: "Search past fights" })).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("Past fight")).toBeNull();
  expect(screen.queryByText("16")).toBeNull();
});

test("P10-B15 · a stale recap link cannot join the same ID's replacement until explicit return", async () => {
  const user = userEvent.setup();
  installMatchMedia(1440);
  const stale = `/encounter-manager/${ashes.id}/${ambush.id}?run=fight`;
  history[ashes.id] = [{ ...ambush, runId: "fight", endedAt: null }];
  states[ambush.id].phase = "ended";
  states[ambush.id].entityStates[0].currentHp = 16;
  const recap = renderShell(stale);
  await screen.findByText("Past fight");
  expect(within(row("Bram")).getByText("16")).toBeVisible();
  recap.unmount();

  history[ashes.id] = [];
  current[ashes.id] = ambush;
  states[ambush.id] = fight(ambush.id);
  server.use(...previews());
  const joins = () => fakeSocket("/encounter").emitsOf("encounter:join").length;
  const before = joins();
  renderShell(stale);
  await screen.findByText("That fight is no longer in Past fights.");
  await screen.findByText(/No fight in Ashes/);
  expect(await screen.findByRole("link", { name: /Current encounter/ })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Past fights" }));
  expect(joins()).toBe(before);
  expect(screen.queryByRole("heading", { name: ambush.name })).toBeNull();
  await user.click(await screen.findByRole("link", { name: /Current encounter/ }));
  const opened = await screen.findByRole("heading", { name: ambush.name });
  await waitFor(() => expect(opened).toHaveFocus());
  await waitFor(() => expect(within(row("Bram")).getByText("33")).toBeVisible());
  expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`);
});

test.each([["without a run", ""], ["with an empty run", "?run="], ["with the old run", "?run=fight"]])(
  "1570 · a past link %s never opens what replaced the fight after Reset, Start and End", async (_link, search) => {
    installMatchMedia(1440);
    history[ashes.id] = [{ ...ambush, name: "Second try", runId: "new", endedAt: "2026-12-20T12:00:00.000Z" }];
    states[ambush.id] = fight(ambush.id, { phase: "ended" });
    states[ambush.id].entityStates[0].currentHp = 5;
    current[ashes.id] = bridge;
    const titles: string[] = [];
    const seen = new MutationObserver(() => titles.push(...screen.queryAllByRole("heading").map(heading => heading.textContent)));
    seen.observe(document.body, { subtree: true, childList: true, characterData: true });
    renderShell(`/encounter-manager/${ashes.id}/${ambush.id}${search}`);
    expect(await screen.findByText("That fight is no longer in Past fights.")).toBeVisible();
    await screen.findByRole("heading", { name: bridge.name });
    seen.disconnect();
    expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}?past=1&removed=${ambush.id}`);
    expect(titles).not.toContain("Second try");
    expect(screen.queryByText("Past fight")).toBeNull();
    const joined = fakeSocket("/encounter").emitsOf("encounter:join").map(([payload]) => (payload as { encounterId: number }).encounterId);
    expect(new Set(joined)).toEqual(new Set([bridge.id]));
    // The list is the way to it, by its own run.
    expect(await screen.findByRole("link", { name: /Second try/ })).toHaveAttribute("href", expect.stringContaining("?run=new"));
  });

test("a past link with an empty run still opens a fight from before runs were recorded", async () => {
  installMatchMedia(1440);
  history[ashes.id] = [{ ...ambush, runId: null, endedAt: null }];
  states[ambush.id].phase = "ended";
  server.use(http.get("/api/dnd5e/encounters/:id/history", () => json({
    encounterId: ambush.id, version: 4, phase: "ended", runId: null, entries: [], nextCursor: null,
  })));
  renderShell(`/encounter-manager/${ashes.id}/${ambush.id}?run=`);
  expect(await screen.findByText("Past fight")).toBeVisible();
  expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}/${ambush.id}?run=`);
});

test("P10-R3 · Past fights starts in the search with a mouse and on the list with touch, where the keyboard would cover it", async () => {
  const user = userEvent.setup();
  history[ashes.id] = [{ ...ambush, runId: "fight", endedAt: null }];
  const open = async () => {
    await user.click(await screen.findByRole("button", { name: "Past fights" }));
    await screen.findByRole("link", { name: /Ambush/ });
  };
  const desktop = renderShell(`/encounter-manager/${ashes.id}`);
  await open();
  expect(screen.getByRole("searchbox")).toHaveFocus();
  desktop.unmount();

  installMatchMedia(390, { pointer: "coarse" });
  renderShell(`/encounter-manager/${ashes.id}`);
  await open();
  expect(screen.getByRole("group", { name: "Past fights" })).toHaveFocus();
});
