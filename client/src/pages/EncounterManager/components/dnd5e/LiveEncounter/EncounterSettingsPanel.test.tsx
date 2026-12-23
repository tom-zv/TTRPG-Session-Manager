import { useAuth } from "src/app/contexts/AuthContext.js";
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
import { afterEach, expect, test, vi } from "vitest";
import { resolveCampaignSettings, resolveEncounterSettings } from "shared/domain/encounters/dnd5e/settings.js";
import { DnD5eGlobalActions } from "../../../services/dnd5e/Actions/GlobalActions.js";
import { EncounterSettingsPanel } from "./EncounterSettingsPanel.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
afterEach(() => resetFakeSockets());

const applied = resolveCampaignSettings({ automation: { expiry: false } });
const opposite = resolveCampaignSettings({ automation: {
  expiry: true, recurringSaves: false, concentrationChecks: false, concentrationLoss: false,
  impliedConditions: false, immunityWarnings: false, zeroHpTransfer: "auto",
}, visibility: { monsterHp: "hidden" } });
const path = "/api/campaigns/3/automation";
const button = (name: string | RegExp) => screen.getByRole("button", { name });

async function setup(send: ConstructorParameters<typeof DnD5eGlobalActions>[0] = async () => false, unknown = false) {
  const user = userEvent.setup();
  const actions = { global: new DnD5eGlobalActions(send) };
  const view = (settings = applied, canMutate = true) => <EncounterSettingsPanel
    userId={2} campaignId={3} settings={settings} actions={actions} canMutate={canMutate} unanswered={() => unknown} />;
  const { queryClient, rerender } = renderWithProviders(view(), { user: testUser({ id: 2 }) });
  return { user, gear: await screen.findByRole("button", { name: "Encounter settings" }), queryClient, board: (settings = applied, writable = true) =>
    rerender(view(settings, writable)) };
}

const panel = () => screen.queryByRole("dialog", { name: "Encounter settings" });

test("Escape and outside press offer to discard drafts and return focus to the gear", async () => {
  const { user, gear } = await setup();
  await user.click(gear);
  await user.click(screen.getByRole("heading", { name: "Encounter settings" }));
  await user.click(button("Exact"));
  await user.keyboard("{Escape}");
  await user.click(button("Keep editing"));
  expect(button("Exact")).toHaveAttribute("aria-pressed", "true");
  await user.click(screen.getByLabelText("Dialog overlay"));
  await user.click(button("Discard changes"));
  await waitFor(() => expect(gear).toHaveFocus());
  await user.click(gear);
  expect(button("Status")).toHaveAttribute("aria-pressed", "true");
  await user.keyboard("{Escape}");
  expect(panel()).toBeNull();
  await waitFor(() => expect(gear).toHaveFocus());
});

test("copy uses all eight applied leaves while a live reveal stays staged until its own Apply", async () => {
  const writes: unknown[] = [];
  const events: unknown[] = [];
  server.use(
    http.get(path, () => json({ campaignId: 3, revision: 1, ...opposite })),
    http.patch(path, async ({ request }) => {
      writes.push(await request.json());
      return json({ campaignId: 3, revision: 2, ...applied });
    }),
  );
  const { user, gear, board, queryClient } = await setup(async event => { events.push(event); return true; });
  await user.click(gear);
  expect(screen.queryByText(/Save as my defaults/)).toBeNull();
  const preview = () => screen.getByRole("group", { name: "Player preview" });
  expect(preview()).toHaveTextContent("Bloodied");
  await user.click(button("Exact"));
  expect(preview()).toHaveTextContent("HP 8/20");
  await user.click(button("Campaign defaults"));
  await screen.findByRole("button", { name: "Hidden" });
  expect(preview().textContent).toBe("Player preview17Scout");
  await user.click(button("Copy from this encounter"));
  expect(button("Status")).toHaveAttribute("aria-pressed", "true");
  await user.click(button("Revert"));
  expect(button("Hidden")).toHaveAttribute("aria-pressed", "true");
  await user.click(button("Copy from this encounter"));
  expect(writes).toEqual([]);
  await user.click(button("Apply campaign defaults"));
  await screen.findByText(/Saved for new encounters/);
  expect(writes).toEqual([{ campaignId: 3, expectedRevision: 1, ...applied }]);
  expect(queryClient.getQueriesData({ queryKey: USER_KEYS.preferences(2) })).toEqual([]);
  await user.click(button(/This encounter/));
  expect(button("Exact")).toHaveAttribute("aria-pressed", "true");
  for (const toggle of screen.getAllByRole("switch")) await user.click(toggle);
  expect(events).toEqual([]);
  await user.click(button(/Apply & reveal/));
  const revealed = { ...opposite, visibility: { monsterHp: "exact" as const } };
  expect(events).toEqual([{ type: "updateEncounterSettings", values: { patch: revealed } }]);
  expect(screen.getByText(/Waiting for the board/)).toBeInTheDocument();
  board(revealed);
  expect(button("Apply to encounter")).toBeDisabled();
  await user.click(button("Campaign defaults"));
  expect(button("Status")).toHaveAttribute("aria-pressed", "true");
});

test.each([false, true])("a failed live save retains edits until confirmed, without retry (unknown %s)", async unknown => {
  const sent: unknown[] = [];
  const { user, gear, board } = await setup(async event => { sent.push(event); return false; }, unknown);
  await user.click(gear);
  await user.click(button("Hidden"));
  await user.click(button("Apply to encounter"));
  await screen.findByText(unknown ? /No reply/ : /refused/);
  board(applied, false);
  expect(button("Apply to encounter")).toBeDisabled();
  board();
  expect(button("Hidden")).toHaveAttribute("aria-pressed", "true");
  board({ ...applied, visibility: { monsterHp: "hidden" } });
  expect(button("Apply to encounter")).toBeDisabled();
  expect(sent).toEqual([{ type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "hidden" } } } }]);
});

test("B06a-R3 · Apply that never left says so, and one that got no answer waits for a fresh read before it can be repeated", async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  const rechecks: number[] = [];
  let unknown = false;
  const actions = { global: new DnD5eGlobalActions(async event => { sent.push(event); return false; }) };
  const view = (syncs: number) => <EncounterSettingsPanel userId={2} campaignId={3} settings={applied} actions={actions}
    canMutate unanswered={() => unknown} unsent={() => !unknown} syncs={syncs} recheck={() => { rechecks.push(syncs); }} />;
  const { rerender } = renderWithProviders(view(1), { user: testUser({ id: 2 }) });
  await user.click(await screen.findByRole("button", { name: "Encounter settings" }));
  await user.click(button("Hidden"));
  await user.click(button("Apply to encounter"));
  // No connection: nothing was sent, it is no refusal and no guess about the board, and Apply is not held back.
  await screen.findByText(/Not sent\. The connection was down\. Your edits are kept\./);
  expect(rechecks).toEqual([]);
  expect(button("Apply to encounter")).toBeEnabled();

  unknown = true;
  await user.click(button("Apply to encounter"));
  await screen.findByText("No reply. Reading the board again…");
  expect(rechecks).toEqual([1]);
  expect(button("Apply to encounter")).toBeDisabled();
  expect(button("Hidden")).toHaveAttribute("aria-pressed", "true");
  rerender(view(2));
  await screen.findByText(/It may have applied\. Check the board before applying again\./);
  expect(button("Apply to encounter")).toBeEnabled();
  expect(sent).toHaveLength(2);
});

test("P09-R1 · a failed read after an Apply with no answer keeps the edits, offers a read that sends nothing, and holds Apply until a read worked", async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  const rechecks: number[] = [];
  const actions = { global: new DnD5eGlobalActions(async event => { sent.push(event); return false; }) };
  const view = (syncs: number, readFailed: boolean) => <EncounterSettingsPanel userId={2} campaignId={3} settings={applied} actions={actions}
    canMutate unanswered={() => true} syncs={syncs} readFailed={readFailed} recheck={() => { rechecks.push(syncs); }} />;
  const { rerender } = renderWithProviders(view(1, false), { user: testUser({ id: 2 }) });
  await user.click(await screen.findByRole("button", { name: "Encounter settings" }));
  await user.click(button("Hidden"));
  await user.click(button("Apply to encounter"));
  await screen.findByText("No reply. Reading the board again…");
  expect(screen.queryByRole("button", { name: "Read the board again" })).toBeNull();

  rerender(view(1, true));
  await screen.findByText("No reply. The board could not be read. Your edits are kept.");
  expect(button("Apply to encounter")).toBeDisabled();
  await user.click(button("Read the board again"));
  expect(rechecks).toEqual([1, 1]);
  expect(sent).toHaveLength(1);

  rerender(view(2, false));
  await screen.findByText(/It may have applied\. Check the board before applying again\./);
  expect(button("Apply to encounter")).toBeEnabled();
  expect(button("Hidden")).toHaveAttribute("aria-pressed", "true");
  expect(sent).toHaveLength(1);
});

test("a conflicting campaign edit keeps only the changed leaves and waits for a fresh revision and explicit retry", async () => {
  const writes: unknown[] = [];
  const original = { ...applied.automation, expiry: true };
  const latest = { ...original, concentrationLoss: false };
  const visibility = { monsterHp: "hidden" };
  const result = { campaignId: 3, revision: 6, automation: { ...latest, expiry: false }, visibility };
  server.use(
    http.get(path, () => json(writes.length ? { ...applied, campaignId: 3, revision: 5, automation: latest }
      : { ...applied, campaignId: 3, revision: 4, automation: original })),
    http.patch(path, async ({ request }) => {
      writes.push(await request.json());
      return writes.length === 1 ? apiError(409, "Stale") : json(result);
    }),
  );
  const { user, gear, queryClient } = await setup();
  await user.click(gear);
  const expiry = () => screen.getByRole("switch", { name: /Expiry/ });
  expect(expiry()).not.toBeChecked();
  await user.click(screen.getByRole("button", { name: "Campaign defaults" }));
  await user.click(await screen.findByRole("switch", { name: /Expiry/ }));
  await user.click(button("Hidden"));
  const saves = screen.getByRole("switch", { name: /Recurring saves/ });
  await user.click(saves);
  await user.click(saves);
  const save = screen.getByRole("button", { name: "Apply campaign defaults" });
  await user.click(save);
  await screen.findByText(/Review your edits/);
  expect(expiry()).not.toBeChecked();
  expect(screen.getByRole("switch", { name: /Concentration loss/ })).not.toBeChecked();
  expect(button("Hidden")).toHaveAttribute("aria-pressed", "true");
  const edit = { campaignId: 3, expectedRevision: 4, automation: { expiry: false }, visibility };
  expect(writes).toEqual([edit]);
  await user.click(save);
  await screen.findByText(/Saved for new encounters/);
  expect(writes).toEqual([edit, { ...edit, expectedRevision: 5 }]);
  expect(queryClient.getQueryData(CAMPAIGN_KEYS.automation(2, 3))).toEqual(result);
});

test("live Apply checks the opening session even before a storage event", async () => {
  const send = vi.fn(async () => true);
  const { user, gear } = await setup(send);
  await user.click(gear);
  await user.click(button("Hidden"));
  localStorage.setItem("sessionToken", "second-tab");
  await user.click(button("Apply to encounter"));
  expect(await screen.findByText(/session changed/i)).toBeVisible();
  expect(send).not.toHaveBeenCalled();
});

test("restoring GM access does not reopen settings", async () => {
  const user = userEvent.setup();
  let refresh!: () => Promise<void>;
  function Visit() {
    const { login } = useAuth();
    refresh = () => login({ username: "table", password: "test" });
    return <EncounterSettingsPanel userId={2} campaignId={3} settings={applied} canMutate
      actions={{ global: new DnD5eGlobalActions(async () => false) }} unanswered={() => false} />;
  }
  renderWithProviders(<Visit />, { user: testUser({ id: 2 }) });
  await user.click(await screen.findByLabelText("Encounter settings"));
  expect(panel()).toBeVisible();
  for (const isGm of [false, true]) {
    server.use(http.post("/api/auth/login", () => json({ user: testUser({ id: 2, isGm }), session: { token: "test-session-token" } })));
    await act(refresh);
    expect(panel()).toBeNull();
  }
  expect(button("Encounter settings")).toBeVisible();
});

test.each(["read", "late read", "write", "late write"] as const)("another tab cannot substitute its session during campaign %s", async phase => {
  const tokens: (string | null)[] = [];
  const swap = () => localStorage.setItem("sessionToken", "second-tab");
  server.use(http.all(path, ({ request }) => {
    tokens.push(request.headers.get("Authorization"));
    if (phase === "late read" || request.method === "PATCH") swap();
    return json({ campaignId: 3, revision: tokens.length, ...applied });
  }));
  const { user, gear, queryClient } = await setup();
  await user.click(gear);
  if (phase === "read") swap();
  await user.click(button("Campaign defaults"));
  if (phase.endsWith("write")) {
    await user.click(await screen.findByRole("button", { name: "Hidden" }));
    if (phase === "write") swap();
    await user.click(button("Apply campaign defaults"));
  }
  await screen.findByText(/session changed/i);
  expect(tokens).toEqual(Array(phase === "read" ? 0 : phase === "late write" ? 2 : 1).fill("Bearer test-session-token"));
  expect(queryClient.getQueryData(CAMPAIGN_KEYS.automation(2, 3))).toEqual(phase.endsWith("read") ? undefined :
    { campaignId: 3, revision: 1, ...applied });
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
