import { act, screen, waitFor } from "@testing-library/react";
import { http } from "msw";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { useQuery } from "@tanstack/react-query";
import { preferenceSession, preferencesQuery, saveUserPreferences } from "src/api/userPreferencesApi.js";
import { renderWithProviders, renderHookWithProviders, testCampaign, testUser } from "src/test/render.js";
import { CAMPAIGN_KEYS, USER_KEYS } from "src/api/query/keys.js";
import { userEvent } from "@testing-library/user-event";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { effectSlice } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { damage, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { LiveEncounter } from "./LiveEncounterView.js";
import { afterEach, describe, expect, test, vi } from "vitest";
import { resolveEncounterSettings } from "shared/domain/encounters/dnd5e/settings.js";
import type { DnD5eEncounterActions } from "../../../services/dnd5e/DnD5eEncounterActions.js";
import { EncounterSettingsPanel } from "./EncounterSettingsPanel.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
afterEach(() => resetFakeSockets());

function setup() {
  const user = userEvent.setup();
  const { queryClient } = renderWithProviders(
    <>
      <EncounterSettingsPanel
        userId={2} campaignId={3}
        settings={resolveEncounterSettings({ automation: { expiry: false } })}
        actions={{} as DnD5eEncounterActions}
        canMutate
      />
      <button type="button">Elsewhere</button>
    </>, { user: testUser({ id: 2 }) },
  );
  const gear = screen.getByRole("button", { name: "Encounter settings" });
  return { user, gear, queryClient };
}

const panel = () => screen.queryByRole("dialog", { name: "Encounter settings" });

describe("EncounterSettingsPanel", () => {
  test("a press outside the panel closes it", async () => {
    const { user, gear } = setup();
    await user.click(gear);
    expect(panel()).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Elsewhere" }));

    expect(panel()).not.toBeInTheDocument();
  });

  test("a press inside the panel keeps it open", async () => {
    const { user, gear } = setup();
    await user.click(gear);

    await user.click(screen.getByRole("heading", { name: "Encounter settings" }));

    expect(panel()).toBeInTheDocument();
  });

  test("a press on the gear closes the open panel and does not reopen it", async () => {
    const { user, gear } = setup();
    await user.click(gear);

    await user.click(gear);

    expect(panel()).not.toBeInTheDocument();
  });

  test("Escape closes the panel and returns focus to the gear", async () => {
    const { user, gear } = setup();
    await user.click(gear);

    await user.keyboard("{Escape}");

    expect(panel()).not.toBeInTheDocument();
    expect(gear).toHaveFocus();
  });
});

test("a conflicting campaign edit keeps only the changed rule and waits for a fresh revision and explicit retry", async () => {
  const path = "/api/campaigns/3/automation";
  const writes: unknown[] = [];
  const original = { expiry: true, recurringSaves: true, concentrationChecks: true, concentrationLoss: true,
    impliedConditions: true, immunityWarnings: true };
  const latest = { ...original, concentrationLoss: false };
  const result = { campaignId: 3, revision: 6, automation: { ...latest, expiry: false } };
  server.use(
    http.get(path, () => json(writes.length ? { campaignId: 3, revision: 5, automation: latest }
      : { campaignId: 3, revision: 4, automation: original })),
    http.patch(path, async ({ request }) => {
      writes.push(await request.json());
      return writes.length === 1 ? apiError(409, "Stale") : json(result);
    }),
  );
  const { user, gear, queryClient } = setup();
  await user.click(gear);
  const expiry = () => screen.getByRole("switch", { name: /Expiry/ });
  expect(expiry()).not.toBeChecked();
  await user.click(screen.getByRole("button", { name: "Campaign defaults" }));
  await user.click(await screen.findByRole("switch", { name: /Expiry/ }));
  const saves = screen.getByRole("switch", { name: /Recurring saves/ });
  await user.click(saves);
  await user.click(saves);
  const save = screen.getByRole("button", { name: "Save campaign defaults" });
  await user.click(save);
  await screen.findByText(/Review your edits/);
  expect(expiry()).not.toBeChecked();
  expect(screen.getByRole("switch", { name: /Concentration loss/ })).not.toBeChecked();
  const edit = { campaignId: 3, expectedRevision: 4, automation: { expiry: false } };
  expect(writes).toEqual([edit]);
  await user.click(save);
  await screen.findByText(/Saved for new encounters/);
  expect(writes).toEqual([edit, { ...edit, expectedRevision: 5 }]);
  expect(queryClient.getQueryData(CAMPAIGN_KEYS.automation(2, 3))).toEqual(result);
});

test("saving personal defaults excludes live automation and updates only the session's preference cache", async () => {
  const personal = { encounterDefaults: { dnd5e: { automation: { zeroHpTransfer: "manual" }, visibility: { monsterHp: "status" } } } };
  const preferences = { ...personal, feedback: { sound: true } };
  let body: unknown;
  server.use(http.patch("/api/users/me/preferences", async ({ request }) => {
    body = await request.json();
    return json({ preferences });
  }));
  const { user, gear, queryClient } = setup();
  await user.click(gear);
  await user.click(screen.getByRole("button", { name: "Save as my defaults" }));
  await screen.findByText(/Saved for new encounters/);
  expect(body).toEqual(personal);
  expect(queryClient.getQueriesData({ queryKey: USER_KEYS.preferences(2) }).map(([, data]) => data)).toEqual([preferences]);
  expect(queryClient.getQueriesData({ queryKey: USER_KEYS.preferences(3) })).toEqual([]);
});

test("a second tab signing in cannot redirect an open personal defaults save", async () => {
  const tokens: string[] = [];
  server.use(http.patch("/api/users/me/preferences", ({ request }) => {
    tokens.push(request.headers.get("Authorization")!);
    return json({ preferences: { feedback: { sound: true } } });
  }));
  const { user, gear, queryClient } = setup();
  await user.click(gear);
  localStorage.setItem("sessionToken", "second-tab");
  await user.click(screen.getByRole("button", { name: "Save as my defaults" }));
  await screen.findByText(/session changed/i);
  expect(tokens).toEqual([]);
  expect(queryClient.getQueriesData({ queryKey: USER_KEYS.preferences(2) })).toEqual([]);
});

test("a late feedback answer cannot roll back another accepted preference", async () => {
  const path = "/api/users/me/preferences";
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let saved = {};
  server.use(
    http.get(path, () => json({ preferences: { feedback: saved } })),
    http.patch(path, async ({ request }) => {
      const patch = await request.json() as { feedback: { sound?: boolean } };
      saved = { ...saved, ...patch.feedback };
      const answer = { feedback: saved };
      if (patch.feedback.sound) {
        started.resolve();
        await release.promise;
      }
      return json({ preferences: answer });
    }),
  );
  localStorage.setItem("sessionToken", "opening");
  const session = preferenceSession(testUser({ id: 2 }), "opening");
  const { queryClient, result } = renderHookWithProviders(() => useQuery(preferencesQuery(session)));
  await waitFor(() => expect(result.current.data).toEqual({ feedback: {} }));
  const first = saveUserPreferences(queryClient, session, { feedback: { sound: true } });
  await started.promise;
  await saveUserPreferences(queryClient, session, { feedback: { vibration: true } });
  release.resolve();
  await first;
  await waitFor(() => expect(result.current.data).toEqual({ feedback: { sound: true, vibration: true } }));
});

test.each([[true, true, true], [true, false, true], [false, true, true], [true, true, false]])(
  "buffered applications warn only the enabled GM for active implications (GM %s, warnings %s, implied %s)",
  async (gm, enabled, impliedConditions) => {
    installLayoutApis();
    installMatchMedia(1440);
    const details = { id: 12, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
      description: "", location: "", difficulty: "", createdAt: "2026-11-01" } as const;
    const board = normalizeDnD5eEncounterState(state(1, {
      settings: resolveEncounterSettings({ automation: { immunityWarnings: enabled, impliedConditions } }),
    }));
    const scout = { templateId: 100, name: "Scout", role: "creature", controllerUserIds: [2], controllerRevision: 1,
      hp: 10, ac: 15, speeds: { walk: 30 }, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 8, cha: 10 },
      conditionImmunities: [{ conditionName: "incapacitated", conditionNote: "while submerged" }] };
    server.use(
      http.get("/api/users/me/preferences", () => json({ preferences: {} })),
      http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [details] })),
      http.post("/api/dnd5e/entities/batch", () => json({ entities: [scout] })),
      http.get("/api/dnd5e/encounters/12/history", () => json({
        encounterId: 12, version: 0, phase: "running", runId: "fight", entries: [], nextCursor: null,
      })),
    );
    const socket = fakeSocket("/encounter");
    socket.autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(board) }));
    socket.autoAck("encounter:leave", () => ({ success: true }));
    renderWithProviders(<KeyboardShortcutsProvider>
      <LiveEncounter system="dnd5e" campaignId={1} encounterId={12} isGm={gm} playerBoard={gm ? undefined : { details }} />
    </KeyboardShortcutsProvider>, { route: gm ? "/encounter-manager/1/12" : "/encounter-manager/1",
      campaigns: [testCampaign()], user: testUser({ id: gm ? 1 : 2, isGm: gm }) });
    await screen.findByLabelText("Conditions and effects for Scout");
    const applied = changeEffects(board.effects!, board, { type: "apply", source: "manual",
      targets: [{ instanceId: 0 }], preset: { name: "Stunned", conditions: [{ name: "stunned" }] } })!;
    const keys = { applications: [1], pending: [], manualConcentration: [], fallenProne: [], legacy: [] };
    const operation = {
      encounterId: 12, version: 1, operationId: "apply", appliedEvents: [
        { type: "effectChange", values: { kind: "manual", keys, resolved: effectSlice(applied, keys),
          nextId: applied.nextId, affectedIds: [0], references: [] } },
      ],
    };
    const hit = (version: number) => ({ encounterId: 12, version, operationId: "hit-" + version,
      appliedEvents: [damage(0, 1)] });
    act(() => {
      socket.serverEmit("encounter:operation", hit(2));
      socket.serverEmit("encounter:operation", operation);
    });
    await screen.findByLabelText(/Inspect Scout · Stunned/);
    const warning = /Possible immunity · Scout · incapacitated · while submerged/;
    const shouldWarn = gm && enabled && impliedConditions;
    expect(!!screen.queryByText(warning)).toBe(shouldWarn);
    expect(document.body.textContent?.includes("while submerged")).toBe(gm);
    if (!shouldWarn) return;
    const status = screen.getByText(warning);
    act(() => {
      socket.serverEmit("encounter:operation", operation);
      socket.serverEmit("encounter:operation", hit(3));
    });
    await waitFor(() => expect(document.body).toHaveTextContent(/HP8\/\s*10/));
    expect(screen.getByText(warning)).toBe(status);
    const again = changeEffects(applied, board, { type: "apply", source: "manual",
      targets: [{ instanceId: 0 }], preset: { name: "Stunned", conditions: [{ name: "stunned" }] } })!;
    const nextKeys = { ...keys, applications: [applied.nextId] };
    act(() => socket.serverEmit("encounter:operation", {
      encounterId: 12, version: 4, operationId: "another", appliedEvents: [
        { type: "effectChange", values: { kind: "manual", keys: nextKeys, resolved: effectSlice(again, nextKeys),
          nextId: again.nextId, affectedIds: [0], references: [] } },
      ],
    }));
    await waitFor(() => expect(screen.getByText(warning)).not.toBe(status));
    const toggle = (version: number, immunityWarnings: boolean) => socket.serverEmit("encounter:operation", {
      encounterId: 12, version, operationId: "settings-" + version, appliedEvents: [
        { type: "updateEncounterSettings", values: { patch: { automation: { immunityWarnings } } } },
      ],
    });
    act(() => { toggle(5, false); toggle(6, true); });
    await waitFor(() => expect(screen.queryByText(warning)).toBeNull());
    act(() => socket.serverEmit("encounter:operation", operation));
    expect(screen.queryByText(warning)).toBeNull();
  },
);
