import { screen } from "@testing-library/react";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { resolveEncounterSettings } from "shared/domain/encounters/dnd5e/settings.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { boundNeris } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { RouterProbe } from "src/test/routerProbe.js";
import { PlayerEncounter } from "../../PlayerEncounter.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

// The live board receives the full encounter and draws the player's view from it. What a hidden or
// parked combatant carries (its names, label, condition and HP) must reach nothing on the page.
const player = testUser({ id: 2, isGm: false });
const campaign = testCampaign();
const encounter: CurrentEncounterDTO = {
  id: 7, system: "dnd5e", campaignId: campaign.id, name: "Ford", description: "", location: "",
  difficulty: "", status: "active", createdAt: "2026-11-01T00:00:00.000Z",
};
const pc = { ...boundNeris.entity, controllerRevision: 0, controllerUserIds: [player.id] };
const goblin = { ...pc, templateId: 202, role: "creature", name: "Goblin", controllerUserIds: [] };
const lurker = { ...goblin, templateId: 203, name: "ZZ-template-lurker" };
const MARKERS = ["ZZ-template-lurker", "ZZ-lurker-name", "ZZ-lurker-label", "ZZ-lurker-condition"];
const socket = () => fakeSocket("/encounter");

const lurkerState = (flags: Partial<DnD5eEntityState>) => entity({
  instanceId: 5, templateId: lurker.templateId, displayName: "ZZ-lurker-name", privateLabel: "ZZ-lurker-label",
  maxHp: 8883, currentHp: 8881, tempHp: 8877,
  conditions: [{ name: "ZZ-lurker-condition", startedOnRound: null, duration: null }], ...flags,
});

const scenarios: [string, Partial<DnD5eEntityState>][] = [
  ["hidden and deployed", { hidden: true }],
  ["hidden and in the grave", { hidden: true, inGrave: true }],
  ["parked in reserve", { inReserve: true }],
  ["hidden and parked", { hidden: true, inReserve: true }],
];

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(390, { pointer: "coarse" });
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get(`/api/dnd5e/encounters/${encounter.id}/history`, () => json({
      encounterId: encounter.id, version: 41, phase: "running", runId: null, entries: [], nextCursor: null,
    })),
    http.get("/api/campaigns/1/current-encounter", () => json({ encounter })),
    http.get("/api/campaigns/1/encounter-history", () => json({ encounters: [] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, goblin, lurker] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [pc] })),
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get(`/api/dnd5e/entities/${pc.templateId}/pc-sheet`, () => json(boundNeris)),
    http.all("*", () => apiError(404, "Unexpected request")),
  );
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("pc-sheet:watch", () => ({ success: true }));
});
afterEach(() => resetFakeSockets());

test.each(scenarios)("A player's board never shows a combatant that is %s", async (_label, flags) => {
  const board = state(3, {
    id: encounter.id, version: 41, currentTurn: 0, settings: resolveEncounterSettings({ visibility: { monsterHp: "exact" } }),
    initiativeOrder: flags.inGrave || flags.inReserve ? [3, 4] : [3, 4, 5], nextInstanceId: 6,
    entityStates: [
      entity({ instanceId: 3, templateId: pc.templateId, maxHp: 40, currentHp: 33 }),
      entity({ instanceId: 4, templateId: goblin.templateId, maxHp: 7, currentHp: 6 }),
      lurkerState(flags),
    ],
  });
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
  renderWithProviders(
    <KeyboardShortcutsProvider><PlayerEncounter /><RouterProbe /></KeyboardShortcutsProvider>,
    { user: player, campaigns: [campaign], route: "/encounter-manager/1" },
  );
  await screen.findByRole("button", { name: /^My Sheet/i });
  // The visible goblin proves the board did render its rows.
  expect(screen.getAllByText(/Goblin/).length).toBeGreaterThan(0);
  const text = document.body.textContent ?? "";
  for (const marker of MARKERS) expect(text).not.toContain(marker);
  expect(text).not.toMatch(/8881|8883|8877/);
});
