import { replayRosterChange } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CampaignDTO, CampaignPartyMemberDTO } from "shared/DTO/campaigns/types.js";
import type { DnD5eEncounterState, DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { AppRoutes } from "src/app/router.js";
import { useNavigate } from "react-router-dom";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
vi.mock("src/pages/SoundManager/components/SoundManager.js", () => ({ default: () => null }));
vi.mock("src/pages/Compendium/components/Compendium.js", () => ({ Compendium: () => null }));

const gm = testUser({ id: 1, username: "table-gm", isGm: true });
const ashes: CampaignDTO = { id: 11, name: "Ashes", description: "", driveUrl: null, archived: false };
const brine: CampaignDTO = { id: 12, name: "Brine", description: "", driveUrl: null, archived: false };

const template = (templateId: number, name: string, role: DnD5eEntityDetails["role"], hp: number): DnD5eEntityDetails => ({
  templateId, name, role, controllerUserIds: [], createdAt: "2026-01-01T00:00:00.000Z", source: "homebrew", imported: false,
  locallyEdited: false, ac: 14, hp, speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
});
const bram = template(100, "Bram", "pc", 33);
const aria = template(101, "Aria", "pc", 40);
const cora = template(102, "Cora", "pc", 28);
const goblin = template(103, "Goblin", "creature", 7);
const TEMPLATES = [bram, aria, cora, goblin];
const toSummary = (entity: DnD5eEntityDetails): DnD5eEntitySummary => ({
  templateId: entity.templateId, name: entity.name, role: entity.role, hp: entity.hp, size: entity.size,
  featuredNpc: false, source: entity.source, imported: false, locallyEdited: false,
});
const member = (entity: DnD5eEntityDetails): CampaignPartyMemberDTO => ({ entityId: entity.templateId, name: entity.name, controllers: [] });

const ambush: DnD5eEncounterSummary = {
  id: 301, campaignId: ashes.id, name: "Ambush at the ford", system: "dnd5e", description: "", status: "planned",
  location: "", difficulty: "medium", createdAt: "2026-11-01T00:00:00.000Z", entityCount: 2,
};

/** Prep with a copy of Bram already placed, and a goblin. */
const prep = (): DnD5eEncounterState => state(2, {
  id: ambush.id,
  version: 3,
  phase: "setup",
  entityStates: [
    entity({ instanceId: 0, templateId: bram.templateId, maxHp: 33, currentHp: 21 }),
    entity({ instanceId: 1, templateId: goblin.templateId, maxHp: 7, currentHp: 7 }),
  ],
});

type Request = { encounterId: number; requestId: string; requestedEvents: { type: string; values: Record<string, unknown> }[] };
const requests = () => fakeSocket("/encounter").emitsOf("encounter:request").map(([request]) => request as Request);

beforeEach(() => {
  installLayoutApis();
  localStorage.setItem(`ttrpg.lastCampaign.${gm.id}`, String(ashes.id));
  server.use(
    http.get("/api/campaigns", () => json({ campaigns: [ashes, brine] })),
    // Bram and Aria are Ashes' party; Cora is only in Brine's.
    http.get("/api/campaigns/:id/party", ({ params }) =>
      json({ party: Number(params.id) === ashes.id ? [member(aria), member(bram)] : [member(cora)] })),
    http.get("/api/campaigns/:id/members", ({ params }) => {
      const campaignId = Number(params.id);
      if (campaignId !== ashes.id && campaignId !== brine.id) return apiError(404, "Campaign not found");
      return json({ members: [] });
    }),
    http.get("/api/campaigns/:id/current-encounter", () => json({ encounter: null })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [ambush] })),
    http.get("/api/dnd5e/encounters/:id/details", () => json({ encounterDetails: ambush })),
    http.get("/api/dnd5e/entities/summary", () => json({ entities: TEMPLATES.map(toSummary) })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: TEMPLATES })),
    http.get("/api/users", () => json({ users: [] })),
  );
  const socket = fakeSocket("/encounter");
  socket.autoAck("campaign:watch", () => ({ success: true }));
  socket.autoAck("encounter:leave", () => ({ success: true }));
  socket.autoAck("encounter:join", () => ({ success: true, encounterState: prep() }));
});

afterEach(() => resetFakeSockets());

const encounterPage = () => within(document.getElementById("encounter-manager-page")!);
const addPartyButton = () => encounterPage().getByRole("button", { name: "+ Add party" });

describe("Add party in GM prep", () => {
  test("sends one party request while waiting and applies the returned additions", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, { route: `/encounter-manager/${ashes.id}/${ambush.id}`, user: gm, sessionToken: "gm-token" });
    await waitFor(() => expect(document.getElementById("encounter-manager-page")).not.toBeNull());
    expect(await encounterPage().findByRole("heading", { name: "Ambush at the ford" })).toBeInTheDocument();
    await waitFor(() => expect(addPartyButton()).toBeEnabled());
    expect(addPartyButton()).toHaveAttribute("title", "Add Aria");

    await user.click(addPartyButton());
    // The second click comes before the server's answer: nothing is sent again.
    expect(addPartyButton()).toBeDisabled();
    await user.click(addPartyButton());
    expect(requests()).toEqual([expect.objectContaining({
      encounterId: ambush.id,
      requestedEvents: [{ type: "addParty", values: {} }],
    })]);

    const added: EncounterOperation = {
      encounterId: ambush.id, operationId: "op-add-aria", version: 4, createdAt: "2026-11-29T00:00:00.000Z",
      appliedEvents: [{ type: "addEntity", values: { templateId: aria.templateId, name: "Aria", hp: 40 } }],
    };
    await act(async () => {
      const socket = fakeSocket("/encounter");
      socket.serverEmit("encounter:operation", added);
      socket.ack("encounter:request", { success: true });
    });
    await waitFor(() => expect(addPartyButton()).toHaveAttribute("title", "Every party member is already here."));
    expect(addPartyButton()).toBeDisabled();
    // Bram's existing copy is still the only one, with its HP; Cora (Brine's party) was never offered.
    expect(encounterPage().getAllByRole("button", { name: /Bram/ }).filter(row => row.hasAttribute("aria-pressed"))).toHaveLength(1);
    expect(encounterPage().queryByRole("button", { name: /Cora/ })).not.toBeInTheDocument();
    expect(requests()).toHaveLength(1);
  });

  test("a refused party request can be retried in the same prep, including a repeated refusal", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, { route: `/encounter-manager/${ashes.id}/${ambush.id}`, user: gm, sessionToken: "gm-token" });
    await waitFor(() => expect(addPartyButton()).toBeEnabled());
    const socket = fakeSocket("/encounter");
    for (let attempt = 0; attempt < 2; attempt++) {
      await user.click(addPartyButton());
      expect(addPartyButton()).toBeDisabled();
      await act(async () => socket.ack("encounter:request", { success: false, error: "Too many requests, slow down" }));
      expect(await encounterPage().findByText(/Action failed/)).toBeInTheDocument();
      expect(addPartyButton()).toBeEnabled();
    }
    await user.click(addPartyButton());
    await act(async () => {
      socket.serverEmit("encounter:operation", {
        encounterId: ambush.id, operationId: "op-retry", version: 4, createdAt: "2026-11-29T00:00:00.000Z",
        appliedEvents: [{ type: "addEntity", values: { templateId: aria.templateId, name: "Aria", hp: 40 } }],
      });
      socket.ack("encounter:request", { success: true });
    });
    expect(await encounterPage().findByRole("button", { name: /Initiative value Aria/ })).toBeInTheDocument();
    expect(addPartyButton()).toBeDisabled();
  });

  test("a delayed add response does not restore a removed party member on the Campaigns card or in prep", async () => {
    const user = userEvent.setup();
    let ashesParty = [member(bram), member(cora)];
    let putRead = false;
    let releasePut!: () => void;
    const heldPut = new Promise<void>(resolve => { releasePut = resolve; });
    const url = `/api/campaigns/${ashes.id}/party`;
    server.use(
      http.get(url, () => json({ party: ashesParty })),
      http.get("/api/dnd5e/entities/summary", () =>
        json({ entities: [...TEMPLATES.map(toSummary), { ...toSummary(bram), templateId: 104, name: "Dax" }] })),
      http.put(`${url}/${aria.templateId}`, async () => {
        ashesParty = [...ashesParty, member(aria)];
        const stale = ashesParty;
        putRead = true;
        await heldPut;
        return json({ party: stale });
      }),
      http.delete(`${url}/${cora.templateId}`, () => {
        ashesParty = ashesParty.filter(current => current.entityId !== cora.templateId);
        return new Response(null, { status: 204 });
      }),
    );
    renderWithProviders(<AppRoutes />, { route: "/campaigns", user: gm, sessionToken: "gm-token" });
    const party = within(await screen.findByRole("region", { name: "Ashes party" }));
    const picker = party.getByRole("combobox", { name: /Add character/ });
    const removal = { name: /Remove Cora/ };
    await party.findByRole("button", removal);
    await waitFor(() => expect(picker).toBeEnabled());
    try {
      await user.selectOptions(picker, String(aria.templateId));
      await waitFor(() => expect(putRead).toBe(true));
      await user.click(party.getByRole("button", removal));
      await waitFor(() => expect(party.queryByRole("button", removal)).not.toBeInTheDocument());
    } finally {
      releasePut();
    }
    await waitFor(() => expect(picker).toBeEnabled());
    expect(party.queryByRole("button", removal)).not.toBeInTheDocument();
    expect(party.getByRole("button", { name: /Remove Aria/ })).toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "Encounter Manager" }));
    await user.click(await encounterPage().findByRole("button", { name: `Open ${ambush.name}` }));
    await waitFor(() => expect(addPartyButton()).toHaveAttribute("title", "Add Aria"));
  });

  test("a campaign without a party offers nothing to add and says where to set one up", async () => {
    server.use(http.get("/api/campaigns/:id/party", () => json({ party: [] })));
    renderWithProviders(<AppRoutes />, { route: `/encounter-manager/${ashes.id}/${ambush.id}`, user: gm, sessionToken: "gm-token" });
    await waitFor(() => expect(document.getElementById("encounter-manager-page")).not.toBeNull());
    expect(await encounterPage().findByRole("heading", { name: "Ambush at the ford" })).toBeInTheDocument();

    await waitFor(() => expect(addPartyButton()).toHaveAttribute("title", expect.stringContaining("Campaigns page")));
    expect(addPartyButton()).toBeDisabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("encounter list counts after prep", () => {
  /** The browser's Back button. */
  const HistoryBack = () => {
    const navigate = useNavigate();
    return <button type="button" onClick={() => void navigate(-1)}>History back</button>;
  };
  const entityCount = () => /(\d+) combatant/.exec(
    document.getElementById(encounterPage().getByRole("button", { name: `Open ${ambush.name}` }).getAttribute("aria-describedby")!)!.textContent)?.[1];
  const operation = (version: number, appliedEvents: EncounterOperation["appliedEvents"]): EncounterOperation => ({
    encounterId: ambush.id, operationId: `op-${version}`, version, createdAt: "2026-11-29T00:00:00.000Z", appliedEvents,
  });

  test("copies added and removed without a phase change show in the count after ← Encounters and after Back", async () => {
    const user = userEvent.setup();
    // The server's count of copies on the board.
    let copies = 2;
    server.use(http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [{ ...ambush, entityCount: copies }] })));
    renderWithProviders(<><AppRoutes /><HistoryBack /></>, { route: `/encounter-manager/${ashes.id}`, user: gm, sessionToken: "gm-token" });
    await waitFor(() => expect(document.getElementById("encounter-manager-page")).not.toBeNull());
    await waitFor(() => expect(entityCount()).toBe("2"));

    await user.click(encounterPage().getByRole("button", { name: `Open ${ambush.name}` }));
    await waitFor(() => expect(addPartyButton()).toBeEnabled());
    await user.click(addPartyButton());
    copies = 3;
    await act(async () => {
      const socket = fakeSocket("/encounter");
      socket.serverEmit("encounter:operation", operation(4, [{ type: "addEntity", values: { templateId: aria.templateId, name: "Aria", hp: 40 } }]));
      socket.ack("encounter:request", { success: true });
    });
    expect(await encounterPage().findByRole("button", { name: /Initiative value Aria/ })).toBeInTheDocument();
    await user.click(encounterPage().getByRole("button", { name: "← Encounters" }));
    await waitFor(() => expect(entityCount()).toBe("3"));

    await user.click(encounterPage().getByRole("button", { name: `Open ${ambush.name}` }));
    expect(await encounterPage().findByRole("heading", { name: "Ambush at the ford" })).toBeInTheDocument();
    expect(await encounterPage().findByRole("button", { name: /Initiative value Goblin/ })).toBeInTheDocument();
    copies = 1;
    await act(async () => {
      fakeSocket("/encounter").serverEmit("encounter:operation", operation(4, [{ type: "removeEntity", values: { instanceId: 1 } }]));
    });
    await waitFor(() => expect(encounterPage().queryByRole("button", { name: /Initiative value Goblin/ })).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "History back" }));
    await waitFor(() => expect(entityCount()).toBe("1"));
  });

  test("a party added just before Back shows in the count once the server accepts it", async () => {
    const user = userEvent.setup();
    let copies = 2;
    server.use(http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [{ ...ambush, entityCount: copies }] })));
    renderWithProviders(<><AppRoutes /><HistoryBack /></>, { route: `/encounter-manager/${ashes.id}`, user: gm, sessionToken: "gm-token" });
    await waitFor(() => expect(entityCount()).toBe("2"));
    await user.click(encounterPage().getByRole("button", { name: `Open ${ambush.name}` }));
    await waitFor(() => expect(addPartyButton()).toBeEnabled());

    await user.click(addPartyButton());
    const socket = fakeSocket("/encounter");
    await waitFor(() => expect(requests()).toHaveLength(1));
    // Back while the request waits in the server's queue: the list reads the count before it commits.
    await user.click(screen.getByRole("button", { name: "History back" }));
    await waitFor(() => expect(entityCount()).toBe("2"));
    await waitFor(() => expect(socket.listenerCount("encounter:operation")).toBe(0));

    // The server commits: the operation reaches no listener, then the request is acknowledged.
    copies = 3;
    await act(async () => {
      socket.serverEmit("encounter:operation", {
        ...operation(4, [{ type: "addEntity", values: { templateId: aria.templateId, name: "Aria", hp: 40 } }]),
        causedByRequestId: requests()[0].requestId,
      });
      socket.ack("encounter:request", { success: true });
    });
    await waitFor(() => expect(entityCount()).toBe("3"));
  });
});

test("a rejected mixed group in prep leaves both members independent", async () => {
  const user = userEvent.setup();
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
  await user.click(await screen.findByLabelText("More actions for Goblin"));
  await user.type(screen.getByLabelText("Group name"), "Vanguard");
  await user.selectOptions(screen.getByLabelText("Group with"), "0");
  await user.click(screen.getByRole("button", { name: "Create group" }));
  expect(requests().at(-1)?.requestedEvents).toEqual([{ type: "roster", values: {
    expectedVersion: 3, command: { type: "group", name: "Vanguard", memberIds: [1, 0], rollerId: 1 },
  } }]);
  await act(async () => fakeSocket("/encounter").ack("encounter:request", { success: false, error: "Roster changed" }));
  expect(screen.queryByRole("region", { name: "Vanguard" })).toBeNull();
  expect(screen.getByLabelText("More actions for Bram")).toBeInTheDocument();
  expect(screen.getByLabelText("More actions for Goblin")).toBeInTheDocument();
});

test("the player board numbers visible copies without disclosing hidden or reserved members", async () => {
  const player = testUser({ id: 2, isGm: false });
  server.use(http.get("/api/campaigns/:id/encounter-history", () => json({ encounters: [] })));
  server.use(http.get("/api/campaigns/:id/current-encounter", () => json({ encounter: ambush })));
  const encounterState = state(4, {
    id: ambush.id, initiativeOrder: [3, 1, 0],
    entityStates: [0, 1, 2, 3].map(id => entity({
      instanceId: id, templateId: goblin.templateId, hidden: id === 1, inReserve: id === 2,
      copyNumber: id + 1, displayName: `Goblin ${id + 1}`, privateLabel: "Secret scout",
    })),
  });
  fakeSocket("/encounter").autoAck("encounter:join", () => ({ success: true, encounterState }));
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11", user: player, sessionToken: "player-token" });
  expect(await screen.findByRole("heading", { name: "Goblin 2" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Goblin 1" })).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/Secret scout|Goblin [34]/);
  expect(screen.queryByLabelText(/More actions for/)).toBeNull();
});

test("after a template rename only automatic player names are renumbered on reload", async () => {
  server.use(http.get("/api/campaigns/:id/encounter-history", () => json({ encounters: [] })));
  server.use(http.get("/api/campaigns/:id/current-encounter", () => json({ encounter: ambush })));
  const board = state(0, { id: ambush.id });
  for (let id = 0; id < 5; id++) {
    replayRosterChange(board, { type: "add", name: "Scout", partyMember: false, inReserve: id === 2,
      member: entity({ templateId: goblin.templateId, hidden: id === 1, initiative: id }) });
  }
  replayRosterChange(board, { type: "edit", instanceId: 4, displayName: "Goblin 5" });
  replayRosterChange(board, { type: "edit", instanceId: 3, privateLabel: "Secret scout" });
  expect(board.initiativeOrder).toEqual([4, 3, 1, 0]);
  fakeSocket("/encounter").autoAck("encounter:join", () => ({ success: true, encounterState: JSON.parse(JSON.stringify(board)) }));
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11", user: testUser({ id: 2, isGm: false }), sessionToken: "player-token" });
  await screen.findAllByRole("heading", { name: /^(Scout|Goblin) \d+$/ });
  expect(screen.getAllByRole("heading", { name: /^(Scout|Goblin) \d+$/ }).map(h => h.textContent))
    .toEqual(["Goblin 5", "Goblin 2", "Goblin 1"]);
  expect(document.body).not.toHaveTextContent(/Secret scout|Scout [1-5]/);
});

test("Start warns only for missing turns and filling NPCs leaves an entered zero alone", async () => {
  const user = userEvent.setup();
  const encounterState = prep();
  Object.assign(encounterState.entityStates[0], { initiative: 0, initiativeEntered: true });
  Object.assign(encounterState.entityStates[1], { initiative: 0, initiativeEntered: false });
  fakeSocket("/encounter").autoAck("encounter:join", () => ({ success: true, encounterState }));
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
  await user.click(await screen.findByRole("button", { name: "Start combat" }));
  expect(screen.getByRole("dialog", { name: "Missing initiative" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: /Initiative · 1 missing/ }));
  await user.click(screen.getByRole("button", { name: "Roll missing NPCs" }));
  expect(requests().map(request => request.requestedEvents)).toEqual([[{ type: "roster", values: {
    expectedVersion: 3, command: { type: "initiative", instanceId: 1, initiative: null, roll: "missing" },
  } }]]);
});

test("a rejected manual zero stays for review and blur does not send it again", async () => {
  const user = userEvent.setup();
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
  await user.click(await screen.findByRole("button", { name: "Initiative" }));
  const input = screen.getByLabelText("Initiative for Goblin");
  await user.clear(input);
  await user.type(input, "0{Enter}");
  expect(requests()[0].requestedEvents).toEqual([{ type: "roster", values: {
    expectedVersion: 3, command: { type: "initiative", instanceId: 1, initiative: 0 },
  } }]);
  await act(async () => fakeSocket("/encounter").ack("encounter:request", { success: false, error: "Refused" }));
  await user.tab();
  expect(input).toHaveValue(0);
  expect(requests()).toHaveLength(1);
});

test.each(["{Enter}", "{Tab}"])("a new board version cancels the same initiative field before %s", async finish => {
  const user = userEvent.setup();
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
  await user.click(await screen.findByRole("button", { name: "Initiative" }));
  const input = screen.getByLabelText("Initiative for Goblin");
  await user.clear(input);
  await user.type(input, "17");
  act(() => fakeSocket("/encounter").serverEmit("encounter:operation", {
    encounterId: ambush.id, operationId: "other-turn", version: 4, createdAt: "2026-11-29T00:00:00.000Z",
    appliedEvents: [{ type: "rosterChange", values: { type: "initiative", instanceId: 0, initiative: 20 } }],
  }));
  await waitFor(() => expect(screen.getByLabelText("Initiative for Goblin")).toHaveValue(20));
  await user.keyboard(finish);
  expect(requests()).toEqual([]);
});

test("a late add success leaves a second same-version draft open for review and retry", async () => {
  const user = userEvent.setup();
  const socket = fakeSocket("/encounter");
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({
    campaignId: ashes.id, templates: [{ ...goblin, partyMember: false, dexterity: 10, hpFormula: null }],
  })));
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
  const open = async () => {
    await user.click(await screen.findByRole("button", { name: "+ Add Entity" }));
    const picker = within(await screen.findByRole("dialog", { name: "Add Entity to Encounter" }));
    await user.click(await picker.findByRole("button", { name: /Goblin/ }));
  };
  await open();
  await user.click(screen.getByRole("button", { name: "Add 1 to encounter" }));
  expect(requests()[0].requestedEvents[0].values.expectedVersion).toBe(3);
  await user.keyboard("{Escape}");
  await open();
  await user.type(screen.getByLabelText("Quantity"), "2");
  await act(async () => {
    socket.serverEmit("encounter:operation", {
      encounterId: ambush.id, operationId: "first-add", version: 4, causedByRequestId: requests()[0].requestId,
      createdAt: "2026-11-29T00:00:00.000Z",
      appliedEvents: [{ type: "addEntity", values: { templateId: goblin.templateId, name: "Goblin", hp: 7 } }],
    });
    socket.ack("encounter:request", { success: true });
  });
  expect(screen.getByLabelText("Quantity")).toHaveValue(12);
  const submit = screen.getByRole("button", { name: "Add 12 to encounter" });
  expect(submit).toBeDisabled();
  await user.click(screen.getByRole("button", { name: /review current version/ }));
  await user.click(submit);
  expect(requests()[1].requestedEvents[0].values.expectedVersion).toBe(4);
  await act(async () => socket.ack("encounter:request", { success: false, error: "Refused" }));
  expect(screen.getByLabelText("Quantity")).toHaveValue(12);
  expect(submit).toBeEnabled();
  await user.click(submit);
  expect(requests()[2].requestedEvents).toEqual(requests()[1].requestedEvents);
  await act(async () => socket.ack("encounter:request", { success: true }));
  expect(screen.queryByLabelText("Quantity")).toBeNull();
});

test("a reserve-only setup can roll missing NPCs without rolling an entered zero or opening active turns", async () => {
  const user = userEvent.setup();
  const encounterState = { ...prep(), initiativeOrder: [], entityStates: [0, 1].map(instanceId =>
    entity({ instanceId, templateId: goblin.templateId, inReserve: true, initiative: 0, initiativeEntered: instanceId === 1 })) };
  fakeSocket("/encounter").autoAck("encounter:join", () => ({ success: true, encounterState }));
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
  expect(await screen.findByRole("button", { name: "Start combat" })).toBeDisabled();
  const initiative = screen.getByRole("button", { name: "Initiative" });
  expect(initiative).toBeEnabled();
  await user.click(initiative);
  expect(screen.queryByRole("button", { name: /in tie/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Roll missing NPCs" }));
  expect(requests()[0].requestedEvents).toEqual([{ type: "roster", values: {
    expectedVersion: 3, command: { type: "initiative", instanceId: 0, initiative: null, roll: "missing" },
  } }]);
});

test("unentered reserves do not warn on Start or take part in active tie order", async () => {
  const user = userEvent.setup();
  const encounterState = prep();
  encounterState.entityStates.push(entity({ instanceId: 2, templateId: aria.templateId, inReserve: true, initiativeEntered: false }));
  encounterState.nextInstanceId = 3;
  const socket = fakeSocket("/encounter");
  socket.autoAck("encounter:join", () => ({ success: true, encounterState }));
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
  await user.click(await screen.findByRole("button", { name: "Initiative" }));
  await user.click(screen.getByRole("button", { name: "Move Goblin earlier in tie" }));
  expect(requests()[0].requestedEvents[0].values.command).toEqual({ type: "order", initiativeOrder: [1, 0] });
  await act(async () => socket.ack("encounter:request", { success: true }));
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Start combat" }));
  expect(requests()[1].requestedEvents).toEqual([{ type: "startCombat", values: {} }]);
});

describe("ordinary creation", () => {
  beforeEach(() => sessionStorage.clear());

  async function begin() {
    const user = userEvent.setup();
    const posts: unknown[] = [];
    server.use(http.post("/api/dnd5e/encounters", async ({ request }) => {
      posts.push(await request.json());
      return json({ insertId: ambush.id }, 201);
    }));
    const view = renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11", user: gm });
    await user.click(await screen.findByRole("button", { name: "New Encounter" }));
    const name = screen.getByLabelText("Encounter name");
    await waitFor(() => expect(name).toHaveFocus());
    await user.type(name, ambush.name);
    return { user, posts, view };
  }

  test("failed details and join retry the receipt, then a refusal retries just the missing PC", async () => {
    let reads = 0;
    server.use(http.get("/api/dnd5e/encounters/301/details", () =>
      ++reads === 1 ? apiError(500, "Temporarily unavailable") : json({ encounterDetails: ambush })));
    const socket = fakeSocket("/encounter");
    let joins = 0;
    socket.autoAck("encounter:join", () => ++joins === 1
      ? { success: false, error: "Join failed" } : { success: true, encounterState: prep() });
    const { user, posts } = await begin();
    expect(await screen.findByRole("checkbox", { name: /Include campaign party.*2.*Aria, Bram/ })).toBeChecked();
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    const retry = await screen.findByRole("button", { name: /Retry joining encounter #301/ });
    expect(requests()).toEqual([]);
    await user.click(retry);
    await waitFor(() => expect(requests()).toHaveLength(1));
    expect(requests()[0]).toMatchObject({ encounterId: 301, requestedEvents: [{ type: "addParty" }] });
    expect(addPartyButton()).toBeDisabled();
    await act(async () => socket.ack("encounter:request", { success: false, error: "Refused" }));
    expect(await screen.findByText(/Party addition failed/)).toBeVisible();
    expect(addPartyButton()).toHaveAttribute("title", "Add Aria");
    await user.click(addPartyButton());
    expect(requests()[1].requestedEvents).toEqual([{ type: "addParty", values: {} }]);
    expect(posts).toHaveLength(1);
  });

  test("search and picks survive the party operation and submit against its settled version", async () => {
    server.use(http.get("/api/dnd5e/encounters/prep", () => json({
      campaignId: ashes.id, templates: [{ ...goblin, partyMember: false, dexterity: 10, hpFormula: null }],
    })));
    const { user } = await begin();
    await user.keyboard("{Enter}");
    await screen.findByText("Adding campaign party…");
    await user.click(screen.getByRole("button", { name: "+ Add Entity" }));
    const search = await screen.findByLabelText("Search entities");
    await user.type(search, "gob");
    await user.click(await within(screen.getByRole("dialog")).findByRole("button", { name: /Goblin/ }));
    const submit = screen.getByRole("button", { name: "Add 1 to encounter" });
    expect(submit).toBeDisabled();
    await act(async () => {
      const socket = fakeSocket("/encounter");
      socket.serverEmit("encounter:operation", {
        encounterId: 301, operationId: "party", version: 4, createdAt: "2026-11-29T00:00:00.000Z",
        appliedEvents: [{ type: "addEntity", values: { templateId: aria.templateId, name: "Aria", hp: 40 } }],
      });
      socket.ack("encounter:request", { success: true });
    });
    await waitFor(() => expect(submit).toBeEnabled());
    expect(search).toHaveValue("gob");
    await user.click(submit);
    expect(requests()[1].requestedEvents[0].values.expectedVersion).toBe(4);
  });

  test("an early acknowledgement reconciles reserve and Grave copies before offering another add", async () => {
    const socket = fakeSocket("/encounter");
    const { user } = await begin();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(requests()).toHaveLength(1));
    socket.autoAck("encounter:join", () => ({ success: true, encounterState: state(2, {
      id: ambush.id, version: 4, phase: "setup", initiativeOrder: [],
      entityStates: [
        entity({ instanceId: 0, templateId: bram.templateId, inReserve: true }),
        entity({ instanceId: 1, templateId: aria.templateId, inGrave: true }),
      ],
    }) }));
    await act(async () => socket.ack("encounter:request", { success: true }));
    await waitFor(() => expect(addPartyButton()).toHaveAttribute("title", "Every party member is already here."));
    expect(addPartyButton()).toBeDisabled();
    expect(requests()).toHaveLength(1);
  });

  test.each(["opt out", "reload", "lookup failure"])("%s leaves party addition explicit", async mode => {
    let failed = mode === "lookup failure";
    if (failed) server.use(http.get("/api/campaigns/11/party", () =>
      failed ? apiError(500, "Unavailable") : json({ party: [member(aria)] })));
    if (mode === "reload") server.use(http.get("/api/dnd5e/encounters/301/details",
      () => apiError(500, "Unavailable"), { once: true }));
    const { user, view, posts } = await begin();
    if (mode === "opt out") await user.click(await screen.findByRole("checkbox", { name: /Include campaign party/ }));
    if (failed) await screen.findByRole("button", { name: "Retry party lookup" });
    await user.click(screen.getByRole("button", { name: "Create & prepare" }));
    if (mode === "reload") {
      await screen.findByText("Could not open this encounter.");
      view.unmount();
      renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11", user: gm });
      await user.click(await screen.findByRole("button", { name: "Review new encounter" }));
      await user.click(await screen.findByRole("button", { name: "Open encounter #301" }));
    }
    if (failed) {
      const retry = await screen.findByRole("button", { name: "Retry party lookup" });
      failed = false;
      await user.click(retry);
    }
    await waitFor(() => expect(addPartyButton()).toBeEnabled());
    expect(requests()).toEqual([]);
    expect(posts).toHaveLength(1);
  });
});

test("a reviewed Library receipt keeps the opening board empty for its version-zero composition", async () => {
  sessionStorage.setItem("pendingComposition.1.11", JSON.stringify({ id: 42, revision: 3, encounterId: 301 }));
  const socket = fakeSocket("/encounter");
  socket.autoAck("encounter:join", () => ({
    success: true, encounterState: state(0, { id: 301, phase: "setup", version: 0 }),
  }));
  const user = userEvent.setup();
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm });
  const apply = await screen.findByRole("button", { name: "Apply to empty encounter" });
  await waitFor(() => expect(apply).toBeEnabled());
  await user.click(apply);
  expect(requests()).toMatchObject([{ requestedEvents: [{ type: "roster", values: {
    expectedVersion: 0, command: { type: "applyComposition", id: 42, revision: 3 },
  } }] }]);
  await act(async () => socket.ack("encounter:request", { success: true }));
  await waitFor(() => expect(addPartyButton()).toBeEnabled());
  expect(requests()).toHaveLength(1);
});
