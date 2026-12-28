import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { add, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { prepReads } from "src/test/msw/prepReads.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { GmLiveEncounter } from "./GmLiveEncounter.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const api = "/api/dnd5e/encounters/library";
const scout = { templateId: 100, role: "creature", name: "Scout", hp: 10, ac: 14, controllerUserIds: [],
  speeds: { walk: 30 }, size: "medium", abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } };
const row = { id: 5, revision: 1, name: "Patrol", kind: "squad", campaignId: 1, changed: false,
  members: [{ key: "a", templateId: 100, templateName: "Scout", role: "creature" }] };
const socket = () => fakeSocket("/encounter");
const view = (isGm = true) => <GmLiveEncounter system="dnd5e" campaignId={1} encounterId={12} isGm={isGm} />;
const button = (name: string | RegExp) => screen.findByRole("button", { name });
/** Settings live under the Encounter menu. */
const openSettings = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await button("Encounter"));
  await user.click(await screen.findByRole("menuitem", { name: /^Settings/ }));
};

beforeEach(() => {
  server.use(...prepReads);
  installLayoutApis();
  server.use(
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [{ id: 12, campaignId: 1, name: "Ford", system: "dnd5e" }] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [scout] })),
    http.get("/api/users", () => json({ users: [] })),
    http.get(api, () => json([row])),
    http.get("/api/dnd5e/encounters/prep", () => json({ templates: [scout] })),
    http.get("/api/dnd5e/effects", () => json([])),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: state(1, { phase: "setup", version: 3 }) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
});
afterEach(() => resetFakeSockets());

async function openLibrary() {
  const user = userEvent.setup();
  const { rerender } = renderWithProviders(view(), { user: testUser(), campaigns: [testCampaign()], route: "/encounter-manager/1/12" });
  await user.click(await button("Encounter library"));
  return { user, rerender };
}

test("the header retains squad targets through an uncached addition and requires review of the new board", async () => {
  const { user } = await openLibrary();
  const batch = Promise.withResolvers<void>();
  const writes: unknown[] = [];
  server.use(
    http.post("/api/dnd5e/entities/batch", async () => {
      await batch.promise;
      return json({ entities: [{ ...scout, templateId: 101, name: "Guard" }] });
    }),
    http.post(api, async ({ request }) => { writes.push(await request.json()); return json(row); }),
  );
  await user.click(await button("Save from roster"));
  await user.click(await button("Squad"));
  const dialog = within(screen.getByRole("dialog"));
  await user.click(dialog.getByLabelText(/Scout/));
  await user.click(await button("Add starting effect"));
  await user.type(dialog.getByLabelText("Effect name"), "Fog");
  await user.click(dialog.getAllByLabelText(/Scout/)[1]);
  const save = await button("Save squad");
  await waitFor(() => expect(save).toBeEnabled());
  try {
    act(() => socket().serverEmit("encounter:operation", { encounterId: 12, operationId: "add", version: 4,
      appliedEvents: [add({ templateId: 101, name: "Guard" })] }));
    await waitFor(() => expect(save).toBeDisabled());
    expect(dialog.getByLabelText("Effect name")).toHaveValue("Fog");
  } finally { batch.resolve(); }
  await dialog.findByLabelText(/Guard/);
  expect(save).toBeDisabled();
  await user.click(await button(/review current version/));
  await user.click(save);
  await screen.findByText(/Saved Patrol/);
  expect(writes).toEqual([expect.objectContaining({
    selection: { encounterId: 12, expectedVersion: 4, members: [{ key: "m0", instanceId: 0 }], includeInitiative: false },
    effects: [{ type: "manual", name: "Fog", source: "manual", targets: [{ key: "m0" }] }],
  })]);
});

test("a losing edit survives a disconnect, pauses writes and clears when GM access ends", async () => {
  const { user, rerender } = await openLibrary();
  await user.click(await button("Edit"));
  await user.type(screen.getByLabelText(/^Library name/), " draft");
  server.use(http.put(api + "/5", () => json({ message: "Changed", revision: 2 }, 409)),
    http.get(api, () => json([{ ...row, revision: 2 }])));
  await user.click(await button("Save library entry"));
  const fork = await button("Save draft as a new copy");
  act(() => socket().serverDisconnect());
  await waitFor(() => expect(fork).toBeDisabled());
  expect(screen.getByLabelText(/^Library name/)).toHaveValue("Patrol draft");
  act(() => socket().serverConnect());
  await waitFor(() => expect(fork).toBeEnabled());
  expect(screen.getByLabelText(/^Library name/)).toHaveValue("Patrol draft");
  rerender(view(false));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("one Settings entry follows confirmed settings through setup updates and combat", async () => {
  server.use(http.get("/api/dnd5e/encounters/12/history", () => json({
    encounterId: 12, version: 7, phase: "running", runId: "fight", entries: [], nextCursor: null,
  })));
  const { user, rerender } = await openLibrary();
  const expiry = () => screen.getByRole("switch", { name: /Expiry/ });
  const confirmExpiry = (version: number, enabled: boolean) => {
    act(() => socket().serverEmit("encounter:operation", {
      encounterId: 12, version, operationId: "settings-" + version,
      appliedEvents: [{ type: "updateEncounterSettings", values: { patch: { automation: { expiry: enabled } } } }],
    }));
  };
  await user.click(await button("Edit"));
  await user.type(screen.getByLabelText(/^Library name/), " draft");
  confirmExpiry(4, false);
  expect(screen.getByLabelText(/^Library name/)).toHaveValue("Patrol draft");
  await user.keyboard("{Escape}");
  await user.click(await button("Discard changes"));
  await openSettings(user);
  expect(expiry()).not.toBeChecked();
  confirmExpiry(5, true);
  expect(screen.getByRole("dialog", { name: "Encounter settings" })).toBeVisible();
  expect(expiry()).toBeChecked();
  confirmExpiry(6, false);
  expect(expiry()).not.toBeChecked();
  await user.keyboard("{Escape}");
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: 12, version: 7, operationId: "start", appliedEvents: [{ type: "startCombat", values: {} }],
  }));
  expect(screen.queryByRole("button", { name: "Encounter library" })).toBeNull();
  await openSettings(user);
  expect(expiry()).not.toBeChecked();
  rerender(view(false));
  expect(screen.queryByRole("button", { name: "Encounter" })).toBeNull();
  expect(screen.queryByRole("dialog", { name: "Encounter settings" })).toBeNull();
});

test("Apply sends all eight edits to the open board and a late ack cannot reopen the GM dialog", async () => {
  const user = userEvent.setup();
  const { rerender } = renderWithProviders(view(), {
    user: testUser(), campaigns: [testCampaign()], route: "/encounter-manager/1/12",
  });
  await openSettings(user);
  for (const toggle of screen.getAllByRole("switch")) await user.click(toggle);
  await user.click(await button("Hidden"));
  expect(socket().emitsOf("encounter:request")).toHaveLength(0);
  await user.click(await button("Apply to encounter"));
  expect(socket().emitsOf("encounter:request")).toMatchObject([[{
    encounterId: 12, baseVersion: 3,
    requestedEvents: [{ type: "updateEncounterSettings", values: { patch: {
      automation: { expiry: false, recurringSaves: false, concentrationChecks: false, concentrationLoss: false,
        impliedConditions: false, immunityWarnings: false, zeroHpTransfer: "auto" },
      visibility: { monsterHp: "hidden" },
    } } }],
  }]]);
  rerender(view(false));
  await act(async () => { socket().ack("encounter:request", { success: true }); });
  expect(screen.queryByRole("dialog", { name: "Encounter settings" })).toBeNull();
  rerender(view());
  await openSettings(user);
  expect(await button("Status")).toHaveAttribute("aria-pressed", "true");
  expect(await button("Apply to encounter")).toBeDisabled();
});
