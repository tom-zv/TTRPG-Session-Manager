import { replayRosterChange } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { changeEffects, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { OpeningHpReview } from "shared/domain/encounters/dnd5e/openingHp.js";
import type { CampaignDTO, CampaignPartyMemberDTO } from "shared/DTO/campaigns/types.js";
import type { DnD5eEncounterState, DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { prepReads } from "src/test/msw/prepReads.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import "src/test/preloadPrepSections.js";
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
/** The goblin as the picker lists it. */
const offer = { ...goblin, partyMember: false, dexterity: 10, hpFormula: null, cr: "1/4", pcLevel: null, creatureType: "humanoid", featuredNpc: false };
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
  server.use(...prepReads);
  installLayoutApis();
  localStorage.setItem(`ttrpg.lastCampaign.${gm.id}`, String(ashes.id));
  server.use(
    http.get("/api/campaigns", () => json({ campaigns: [ashes, brine] })),
    // Bram and Aria are Ashes' party; Cora is only in Brine's.
    http.get("/api/campaigns/:id/party", ({ params }) =>
      json({ party: Number(params.id) === ashes.id ? [member(aria), member(bram)] : [member(cora)] })),
    http.get("/api/campaigns/:id/invitations", () => json({ invitations: [] })),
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

test("a rename saved without an answer shows in the title over the name of the rename before it", async () => {
  const user = userEvent.setup();
  let name = ambush.name;
  let sent = 0;
  server.use(
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [{ ...ambush, name }] })),
    http.get("/api/dnd5e/encounters/:id/details", () => json({ encounterDetails: { ...ambush, name } })),
    http.put(`/api/dnd5e/encounters/${ambush.id}`, async ({ request }) => {
      name = ((await request.json()) as { data: { name: string } }).data.name;
      return ++sent === 1 ? json({}) : HttpResponse.error();
    }),
  );
  renderWithProviders(<AppRoutes />, { route: `/encounter-manager/${ashes.id}/${ambush.id}`, user: gm, sessionToken: "gm-token" });
  const title = (text: string) => encounterPage().findByRole("heading", { level: 1, name: text });
  const rename = async (text: string) => {
    await user.click(await encounterPage().findByRole("button", { name: "Rename" }));
    const field = encounterPage().getByRole("textbox", { name: "Encounter name" });
    await user.clear(field);
    await user.type(field, `${text}{Enter}`);
  };
  await waitFor(() => expect(encounterPage().getByRole("button", { name: "Rename" })).toBeEnabled());
  await rename("Ford at dawn");
  expect(await title("Ford at dawn")).toBeInTheDocument();
  await rename("Ford at dusk");
  expect(await encounterPage().findByText(/No answer\. The new name may have been saved/)).toBeInTheDocument();
  expect(await title("Ford at dusk")).toBeInTheDocument();
});

describe("Add party in GM prep", () => {
  test("sends one party request while waiting and applies the returned additions", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, { route: `/encounter-manager/${ashes.id}/${ambush.id}`, user: gm, sessionToken: "gm-token" });
    // The page shell mounts before the details read that admits the board to the encounter.
    await waitFor(() => expect(fakeSocket("/encounter").emitsOf("encounter:join").length).toBeGreaterThan(0));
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
      // A browser drops focus to the page when the pressed button is disabled; jsdom leaves it there.
      act(() => {
        const elsewhere = document.body.appendChild(document.createElement("button"));
        elsewhere.focus();
        elsewhere.remove();
      });
      expect(document.body).toHaveFocus();
      await act(async () => socket.ack("encounter:request", { success: false, error: "Too many requests, slow down" }));
      // 4D-G2: said once, at the roster, and the next try is under the GM's hand.
      expect(await encounterPage().findByText(/Party addition failed: Too many requests, slow down\./)).toBeInTheDocument();
      expect(screen.queryByText(/Action failed/)).toBeNull();
      expect(addPartyButton()).toBeEnabled();
      expect(addPartyButton()).toHaveFocus();
    }
    await user.click(addPartyButton());
    await act(async () => {
      socket.serverEmit("encounter:operation", {
        encounterId: ambush.id, operationId: "op-retry", version: 4, createdAt: "2026-11-29T00:00:00.000Z",
        appliedEvents: [{ type: "addEntity", values: { templateId: aria.templateId, name: "Aria", hp: 40 } }],
      });
      socket.ack("encounter:request", { success: true });
    });
    expect(await encounterPage().findByRole("button", { name: "Aria" })).toBeInTheDocument();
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
    expect(await encounterPage().findByRole("button", { name: "Aria" })).toBeInTheDocument();
    await user.click(encounterPage().getByRole("button", { name: "← Encounters" }));
    await waitFor(() => expect(entityCount()).toBe("3"));

    await user.click(encounterPage().getByRole("button", { name: `Open ${ambush.name}` }));
    expect(await encounterPage().findByRole("heading", { name: "Ambush at the ford" })).toBeInTheDocument();
    expect(await encounterPage().findByRole("button", { name: "Goblin" })).toBeInTheDocument();
    copies = 1;
    await act(async () => {
      fakeSocket("/encounter").serverEmit("encounter:operation", operation(4, [{ type: "removeEntity", values: { instanceId: 1 } }]));
    });
    await waitFor(() => expect(encounterPage().queryByRole("button", { name: "Goblin" })).not.toBeInTheDocument());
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

/** What the server records for one added party member: the copy, then its side. */
const addedAs = (template: DnD5eEntityDetails, instanceId: number): EncounterOperation["appliedEvents"] => [
  { type: "addEntity", values: { templateId: template.templateId, name: template.name, hp: template.hp } },
  { type: "rosterChange", values: { type: "edit", instanceId, affiliation: "party" } },
];

describe("Remove added PCs", () => {
  const socket = () => fakeSocket("/encounter");
  const operation = (version: number, appliedEvents: EncounterOperation["appliedEvents"], causedByRequestId?: string) => act(async () => {
    socket().serverEmit("encounter:operation", { encounterId: ambush.id, operationId: `op-${version}`, version,
      createdAt: "2026-11-29T00:00:00.000Z", appliedEvents, ...(causedByRequestId ? { causedByRequestId } : {}) });
  });
  const open = async () => {
    server.use(http.get("/api/campaigns/:id/party", () => json({ party: [member(bram), member(aria), member(cora)] })));
    renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
    await waitFor(() => expect(addPartyButton()).toBeEnabled());
  };
  const dialogFor = (name: string) => within(screen.getByRole("dialog", { name }));

  test("lists only the latest addition, flags an edited copy and leaves the earlier PC alone", async () => {
    const user = userEvent.setup();
    await open();
    expect(screen.queryByRole("button", { name: "Remove added PCs" })).toBeNull();
    await user.click(addPartyButton());
    await operation(4, [...addedAs(aria, 2), ...addedAs(cora, 3)], requests()[0].requestId);
    await act(async () => socket().ack("encounter:request", { success: true }));
    // An unrelated roster change alone does not make the removal need a review.
    await operation(5, [{ type: "setCurrentHp", values: { targetId: 1, hp: 3 } }]);
    await user.click(await screen.findByRole("button", { name: "Remove added PCs" }));
    let dialog = dialogFor("Remove added PCs");
    expect(dialog.getByRole("checkbox", { name: /Aria/ })).toBeChecked();
    expect(dialog.getByRole("checkbox", { name: /Cora/ })).toBeChecked();
    expect(dialog.queryByRole("checkbox", { name: /Bram/ })).toBeNull();
    expect(dialog.getByText("None of them has been edited.")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    // Editing one copy afterwards names it, and it is no longer chosen for removal.
    await operation(6, [{ type: "setCurrentHp", values: { targetId: 3, hp: 9 } }]);
    await user.click(screen.getByRole("button", { name: "Remove added PCs" }));
    dialog = dialogFor("Remove added PCs");
    expect(dialog.getByRole("checkbox", { name: /Aria/ })).toBeChecked();
    expect(dialog.getByRole("checkbox", { name: /Cora/ })).not.toBeChecked();
    expect(dialog.getByText(/Edited after adding: HP/)).toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: /Remove 1 selected/ }));
    expect(requests().slice(1).flatMap(request => request.requestedEvents)).toEqual([{ type: "removeEntity", values: { instanceId: 2 } }]);
  });

  test("removing the last added copy hands focus to Add party", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(addPartyButton());
    await operation(4, [...addedAs(aria, 2), ...addedAs(cora, 3)], requests()[0].requestId);
    await act(async () => socket().ack("encounter:request", { success: true }));
    await user.click(await screen.findByRole("button", { name: "Remove added PCs" }));
    await user.click(dialogFor("Remove added PCs").getByRole("button", { name: /Remove 2 selected/ }));
    await operation(5, [2, 3].map(instanceId => ({ type: "removeEntity" as const, values: { instanceId } })));
    expect(screen.queryByRole("button", { name: "Remove added PCs" })).toBeNull();
    await waitFor(() => expect(addPartyButton()).toHaveFocus());
  });

  test("another GM's earlier addition of Aria is never credited to this request, which only added Cora", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(addPartyButton());
    // The other GM's operation lands first and is not this request's.
    await operation(4, addedAs(aria, 2), "another-request");
    await operation(5, addedAs(cora, 3), requests()[0].requestId);
    await act(async () => socket().ack("encounter:request", { success: true }));
    await user.click(await screen.findByRole("button", { name: "Remove added PCs" }));
    const dialog = dialogFor("Remove added PCs");
    expect(dialog.getByRole("checkbox", { name: /Cora/ })).toBeChecked();
    expect(dialog.queryByRole("checkbox", { name: /Aria/ })).toBeNull();
    await user.click(dialog.getByRole("button", { name: /Remove 1 selected/ }));
    expect(requests().slice(1).flatMap(request => request.requestedEvents)).toEqual([{ type: "removeEntity", values: { instanceId: 3 } }]);
  });

  test("a refusal already standing when Add party is pressed stays on the page", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(await screen.findByRole("button", { name: "Open initiative" }));
    await user.type(await screen.findByLabelText("Initiative for Goblin"), "12{Enter}");
    await act(async () => socket().ack("encounter:request", { success: false, error: "Initiative is closed" }));
    expect(await screen.findByText("Action failed: Initiative is closed")).toBeInTheDocument();
    await user.click(addPartyButton());
    expect(screen.getByText("Action failed: Initiative is closed")).toBeInTheDocument();
  });

  test("a later refusal is shown beside the failed Add party, which keeps its own reason", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(addPartyButton());
    await act(async () => socket().ack("encounter:request", { success: false, error: "Too many requests" }));
    expect(await encounterPage().findByText(/Party addition failed: Too many requests\./)).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Open initiative" }));
    await user.type(await screen.findByLabelText("Initiative for Goblin"), "12{Enter}");
    await act(async () => socket().ack("encounter:request", { success: false, error: "Initiative is closed" }));
    expect(await screen.findByText("Action failed: Initiative is closed")).toBeInTheDocument();
    expect(encounterPage().getByText(/Party addition failed: Too many requests\./)).toBeInTheDocument();
  });

  test("an Add party without an answer says that the outcome is unknown", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(addPartyButton());
    await act(async () => socket().ack("encounter:request", { success: false, error: "No answer", unconfirmed: true }));
    expect(await encounterPage().findByText(/it is unknown whether the party was added/)).toBeInTheDocument();
    expect(screen.queryByText(/The server did not answer/)).toBeNull();
  });

  test("a refused request takes no credit for what another GM added meanwhile", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(addPartyButton());
    await operation(4, addedAs(aria, 2), "another-request");
    await act(async () => socket().ack("encounter:request", { success: false, error: "Combat state changed" }));
    expect(await encounterPage().findByText(/Party addition failed/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove added PCs" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove PCs…" })).toBeNull();
  });

  test("an accepted request whose operation never arrived leaves every PC to an explicit choice", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(addPartyButton());
    // A snapshot that already holds the addition replaces the operation.
    const holding = prep();
    holding.version = 4;
    holding.entityStates.push(entity({ instanceId: 2, templateId: aria.templateId, affiliation: "party", maxHp: 40, currentHp: 40 }));
    holding.initiativeOrder = [0, 1, 2];
    holding.nextInstanceId = 3;
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: holding }));
    await act(async () => socket().ack("encounter:request", { success: true }));
    await user.click(await screen.findByRole("button", { name: "Remove PCs…" }));
    const dialog = dialogFor("Choose PCs to remove");
    expect(dialog.getAllByRole("checkbox").every(box => !(box as HTMLInputElement).checked)).toBe(true);
    expect(dialog.getByRole("checkbox", { name: /Aria/ })).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: /Remove\s+selected/ })).toBeDisabled();
  });
});

const dexTemplates = (...rows: [number, "pc" | "creature", number | null][]) => rows.map(([templateId, role, dexterity]) => ({
  templateId, name: `T${templateId}`, role, source: "homebrew", hp: 10, partyMember: role === "pc", cr: role === "pc" ? null : "1/4",
  hpFormula: null, dexterity, pcLevel: role === "pc" ? 4 : null,
}));

describe("opening initiative", () => {
  const socket = () => fakeSocket("/encounter");
  /** The server records a score and the place it takes in one operation. */
  const apply = (version: number, ...changes: Record<string, unknown>[]) => act(async () => {
    socket().serverEmit("encounter:operation", { encounterId: ambush.id, operationId: `op-${version}`, version,
      createdAt: "2026-11-29T00:00:00.000Z", appliedEvents: changes.map(values => ({ type: "rosterChange", values })) });
    socket().ack("encounter:request", { success: true });
  });
  const board = () => {
    const state = prep();
    state.entityStates = [
      entity({ instanceId: 0, templateId: goblin.templateId, initiative: 0, initiativeEntered: false, affiliation: "enemy" }),
      entity({ instanceId: 1, templateId: bram.templateId, initiative: 0, initiativeEntered: false, affiliation: "party" }),
      entity({ instanceId: 2, templateId: cora.templateId, initiative: 0, initiativeEntered: false, affiliation: "party" }),
    ];
    state.initiativeOrder = [0, 1, 2];
    state.nextInstanceId = 3;
    return state;
  };
  const order = () => within(screen.getByRole("list", { name: "Round 1 order" })).getAllByRole("listitem")
    .map(item => within(item).getByText(/^[A-Z]/, { ignore: "small, span:has(+ button)" }).firstChild?.textContent);
  const commands = () => requests().flatMap(request => request.requestedEvents.map(event => (event.values as { command?: unknown }).command));

  test("Open initiative puts the keyboard in the first initiative field", async () => {
    const user = userEvent.setup();
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: board() }));
    renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
    await user.click(await screen.findByRole("button", { name: "Open initiative" }));
    await waitFor(() => expect(screen.getAllByLabelText(/^Initiative for /, { selector: "input" })[0]).toHaveFocus());
  });

  test("a tied total takes the place the server gave it, and a deliberate reversal survives later scores and Use DEX resets it", async () => {
    const user = userEvent.setup();
    server.use(http.get("/api/dnd5e/encounters/prep", () => json({ campaignId: ashes.id, templates:
      dexTemplates([103, "creature", 14], [100, "pc", 15], [102, "pc", 10]) })));
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: board() }));
    renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
    await user.click(await screen.findByRole("button", { name: "Open initiative" }));
    await user.type(screen.getByLabelText("Initiative for Goblin"), "12{Enter}");
    await apply(4, { type: "initiative", instanceId: 0, initiative: 12 });
    expect(commands()).toEqual([{ type: "initiative", instanceId: 0, initiative: 12 }]);
    await user.click(screen.getByLabelText("Initiative for Bram"));
    await user.type(screen.getByLabelText("Initiative for Bram"), "12{Enter}");
    await apply(5, { type: "initiative", instanceId: 1, initiative: 12 }, { type: "order", positions: ["actor:1", "actor:0", "actor:2"] });
    // The place came with the score, so nothing follows it from here.
    expect(commands()).toEqual([{ type: "initiative", instanceId: 0, initiative: 12 }, { type: "initiative", instanceId: 1, initiative: 12 }]);
    expect(order()).toEqual(["Bram", "Goblin", "Cora"]);

    // The keyboard moves it from the grip, which keeps focus where the turn lands.
    const grip = () => screen.getByRole("button", { name: "Reorder Bram within initiative 12" });
    grip().focus();
    await user.keyboard("{ArrowDown}");
    expect(commands().at(-1)).toEqual({ type: "order", positions: ["actor:0", "actor:1", "actor:2"] });
    await apply(6, { type: "order", positions: ["actor:0", "actor:1", "actor:2"] });
    expect(order()).toEqual(["Goblin", "Bram", "Cora"]);
    await waitFor(() => expect(grip()).toHaveFocus());

    // Another turn's score changes nothing about the deliberate tie order and sends no order of its own.
    const before = commands().length;
    await user.click(screen.getByLabelText("Initiative for Cora"));
    await user.type(screen.getByLabelText("Initiative for Cora"), "5{Enter}");
    await apply(7, { type: "initiative", instanceId: 2, initiative: 5 });
    expect(commands().slice(before)).toEqual([{ type: "initiative", instanceId: 2, initiative: 5 }]);
    expect(order()).toEqual(["Goblin", "Bram", "Cora"]);

    await user.click(screen.getByRole("button", { name: "Restore Dexterity order at 12" }));
    expect(commands().at(-1)).toEqual({ type: "order", positions: ["actor:1", "actor:0", "actor:2"] });
  });

  test("a blank sorts after every entered score, even below zero and a negative total", async () => {
    const user = userEvent.setup();
    const state = board();
    Object.assign(state.entityStates[1], { initiative: -1, initiativeEntered: true });
    Object.assign(state.entityStates[2], { initiative: 0, initiativeEntered: true });
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: state }));
    renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
    await user.click(await screen.findByRole("button", { name: "Open initiative" }));
    expect(order()).toEqual(["Cora", "Bram", "Goblin"]);
    expect(screen.getByLabelText("Initiative for Cora")).toHaveValue("0");
    expect(screen.getByLabelText("Initiative for Goblin")).toHaveValue("");
  });

  const startButton = () => screen.getByRole("button", { name: "Start round 1" });
  const withScores = (...scores: [number, number | null][]) => {
    const state = board();
    for (const [instanceId, score] of scores) Object.assign(state.entityStates[instanceId], { initiative: score ?? 0, initiativeEntered: score !== null });
    return state;
  };
  const openInitiative = async (state = board()) => {
    const user = userEvent.setup();
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: state }));
    renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
    await user.click(await screen.findByRole("button", { name: "Open initiative" }));
    return user;
  };

  test("a refused score stays typed, is sent again by Enter with the same text and holds Start until the board takes it", async () => {
    const state = withScores([1, 8]);
    const user = await openInitiative(state);
    const bram = screen.getByLabelText("Initiative for Bram");
    await user.clear(bram);
    await user.type(bram, "12{Enter}");
    expect(commands()).toEqual([{ type: "initiative", instanceId: 1, initiative: 12 }]);
    await act(async () => socket().ack("encounter:request", { success: false, error: "Combat state changed" }));
    // The field keeps what was typed, says so and holds Start, which would otherwise use the 8.
    expect(bram).toHaveValue("12");
    expect(bram).toHaveAttribute("aria-invalid", "true");
    expect(startButton()).toBeDisabled();
    expect(screen.getByText(/Initiative for Bram was not taken by the board/)).toBeInTheDocument();
    // Leaving the field again does not send it on its own.
    await user.click(bram);
    await user.tab();
    expect(commands()).toHaveLength(1);
    // Clearing the field and typing the same total sends it, once, even though Enter then blurs the field.
    await user.click(bram);
    await user.clear(bram);
    await user.type(bram, "12{Enter}");
    expect(commands()).toHaveLength(2);
    expect(commands()[1]).toEqual({ type: "initiative", instanceId: 1, initiative: 12 });
    expect(startButton()).toBeDisabled();
    await apply(4, { type: "initiative", instanceId: 1, initiative: 12 });
    await waitFor(() => expect(screen.getByLabelText("Initiative for Bram")).not.toHaveAttribute("aria-invalid"));
    expect(screen.getByLabelText("Initiative for Bram")).toHaveValue("12");
    expect(screen.queryByText(/was not taken by the board/)).toBeNull();
    expect(startButton()).toBeEnabled();
  });

  test("a signed decimal is a total, text that is not a number keeps focus, and nothing starts or rolls on the old score", async () => {
    const user = await openInitiative();
    const goblin = screen.getByLabelText("Initiative for Goblin");
    const bram = screen.getByLabelText("Initiative for Bram");
    await user.type(bram, "-2.5{Enter}");
    expect(commands()).toEqual([{ type: "initiative", instanceId: 1, initiative: -2.5 }]);
    await apply(4, { type: "initiative", instanceId: 1, initiative: -2.5 });
    await user.type(goblin, "51{Enter}");
    expect(commands().at(-1)).toEqual({ type: "initiative", instanceId: 0, initiative: 51 });
    await apply(5, { type: "initiative", instanceId: 0, initiative: 51 });
    const cora = screen.getByLabelText("Initiative for Cora");
    expect(screen.getByRole("button", { name: "Roll missing NPCs" })).toBeDisabled();
    await user.clear(bram);
    await user.type(bram, "7x{Enter}");
    // Not a number: nothing is sent, focus stays, and Start and Roll wait.
    expect(commands()).toHaveLength(2);
    expect(bram).toHaveFocus();
    expect(bram).toHaveAttribute("aria-invalid", "true");
    expect(startButton()).toBeDisabled();
    await user.type(cora, "{Escape}");
    await user.click(bram);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(startButton()).toBeEnabled());
  });

  test("Roll missing NPCs waits for an invalid or unsaved score", async () => {
    const user = await openInitiative();
    expect(screen.getByRole("button", { name: "Roll missing NPCs" })).toBeEnabled();
    await user.type(screen.getByLabelText("Initiative for Bram"), "x");
    expect(screen.getByRole("button", { name: "Roll missing NPCs" })).toBeDisabled();
  });

  test("'a' does not open search over the blank-score confirmation, and does once it is dismissed", async () => {
    const user = await openInitiative();
    const search = () => screen.queryByRole("dialog", { name: "Add combatants" });
    await user.click(startButton());
    const ask = within(await screen.findByRole("alertdialog", { name: "Start with blank scores" }));
    await user.keyboard("a");
    expect(search()).toBeNull();
    await user.click(ask.getByRole("button", { name: "Edit scores" }));
    await user.click(screen.getByRole("heading", { name: "Ambush at the ford" }));
    await user.keyboard("a");
    expect(search()).toBeInTheDocument();
  });

  test("Start with blanks cannot be confirmed while a correction awaits its operation", async () => {
    const user = await openInitiative(withScores([1, 10]));
    await user.click(startButton());
    const ask = within(await screen.findByRole("alertdialog", { name: "Start with blank scores" }));
    expect(ask.getByRole("button", { name: "Start with blanks" })).toBeEnabled();
    await user.type(screen.getByLabelText("Initiative for Cora"), "4{Enter}");
    expect(commands()).toHaveLength(1);
    expect(ask.getByRole("button", { name: "Start with blanks" })).toBeDisabled();
    expect(startButton()).toBeDisabled();
    await apply(4, { type: "initiative", instanceId: 2, initiative: 4 });
    // The scores changed, so the confirmation for the old ones is asked for again.
    await waitFor(() => expect(screen.queryByRole("alertdialog", { name: "Start with blank scores" })).toBeNull());
    expect(startButton()).toBeEnabled();
  });

  test("a tie keeps its stored order for equal Dexterity, and an unknown Dexterity keeps its place between two known ones", async () => {
    server.use(http.get("/api/dnd5e/encounters/prep", () => json({ campaignId: ashes.id, templates:
      dexTemplates([103, "creature", 15], [100, "pc", 15], [102, "pc", 15]) })));
    const user = await openInitiative(withScores([1, 12]));
    // Goblin and Bram both have DEX 15: Goblin, stored first, stays first.
    await user.type(screen.getByLabelText("Initiative for Goblin"), "12{Enter}");
    await apply(4, { type: "initiative", instanceId: 0, initiative: 12 });
    await waitFor(() => expect(screen.getByLabelText("Initiative for Cora")).toBeInTheDocument());
    expect(commands()).toEqual([{ type: "initiative", instanceId: 0, initiative: 12 }]);
    expect(order().slice(0, 2)).toEqual(["Goblin", "Bram"]);
  });

  test("a score that arrives unplaced from another GM is left as the board has it", async () => {
    server.use(http.get("/api/dnd5e/encounters/prep", () => json({ campaignId: ashes.id, templates:
      dexTemplates([103, "creature", 14], [100, "pc", 15], [102, "pc", 10]) })));
    await openInitiative(withScores([0, 12]));
    await act(async () => socket().serverEmit("encounter:operation", { encounterId: ambush.id, operationId: "op-4", version: 4,
      createdAt: "2026-11-29T00:00:00.000Z", appliedEvents: [{ type: "rosterChange", values: { type: "initiative", instanceId: 1, initiative: 12 } }] }));
    await waitFor(() => expect(order().slice(0, 2)).toEqual(["Goblin", "Bram"]));
    expect(commands()).toEqual([]);
  });

  describe("two turns with the same label", () => {
    /** Two groups both named Guard, both scored, and a goblin with no score. */
    const guards = () => {
      const state = board();
      state.entityStates = [0, 1, 2, 3].map(id => entity({ instanceId: id, templateId: goblin.templateId, initiative: 10 - id,
        initiativeEntered: true, affiliation: "enemy" }));
      state.entityStates.push(entity({ instanceId: 4, templateId: goblin.templateId, initiative: 0, initiativeEntered: false, affiliation: "enemy" }));
      state.initiativeOrder = [0, 1, 2, 3, 4];
      state.nextInstanceId = 5;
      state.roster = { version: 1, nextGroupId: 3, lastCopyNumber: {}, schedule: { actNext: [], remaining: [] }, groups: [
        { id: 1, name: "Guard", memberIds: [0, 1], rollerId: 1, initiative: 10, initiativeEntered: true },
        { id: 2, name: "Guard", memberIds: [2, 3], rollerId: 3, initiative: 8, initiativeEntered: true },
      ] };
      return state;
    };

    test("clearing one invalid edit keeps Start and Roll held until the other is resolved", async () => {
      const user = await openInitiative(guards());
      const [first, second] = screen.getAllByLabelText("Initiative for Guard");
      await user.type(first, "x");
      await user.type(second, "y");
      expect(startButton()).toBeDisabled();
      expect(screen.getByRole("button", { name: "Roll missing NPCs" })).toBeDisabled();
      await user.keyboard("{Escape}");
      expect(second).toHaveValue("8");
      expect(first).toHaveAttribute("aria-invalid", "true");
      expect(startButton()).toBeDisabled();
      expect(screen.getByRole("button", { name: "Roll missing NPCs" })).toBeDisabled();
      await user.click(first);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(startButton()).toBeEnabled());
      expect(screen.getByRole("button", { name: "Roll missing NPCs" })).toBeEnabled();
      expect(commands()).toEqual([]);
    });

    test("Start with blanks stays held until the last of them is resolved", async () => {
      const user = await openInitiative(guards());
      await user.click(startButton());
      const ask = within(await screen.findByRole("alertdialog", { name: "Start with blank scores" }));
      const [first, second] = screen.getAllByLabelText("Initiative for Guard");
      await user.type(first, "x");
      await user.type(second, "y");
      expect(ask.getByRole("button", { name: "Start with blanks" })).toBeDisabled();
      await user.keyboard("{Escape}");
      expect(ask.getByRole("button", { name: "Start with blanks" })).toBeDisabled();
      await user.click(first);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(ask.getByRole("button", { name: "Start with blanks" })).toBeEnabled());
    });
  });

  test("the two turns of one combatant tie with a hero in either order, and later scores, a refusal, Start and Use DEX respect it", async () => {
    server.use(http.get("/api/dnd5e/encounters/prep", () => json({ campaignId: ashes.id, templates:
      dexTemplates([103, "creature", 15], [100, "pc", 14], [102, "pc", 10]) })));
    const user = await openInitiative(withScores([0, 12], [1, 12]));
    await user.click(screen.getByLabelText("More actions for Goblin"));
    await user.click(await screen.findByRole("button", { name: "Add second turn" }));
    expect(commands()).toEqual([{ type: "addTurn", instanceId: 0, initiative: null }]);
    await apply(4, { type: "addTurn", instanceId: 0, initiative: null });
    // The new score is blank, last in the order and ready to type.
    const second = screen.getByLabelText("Initiative for Goblin (extra turn)");
    await waitFor(() => expect(second).toHaveFocus());
    await user.type(second, "12{Enter}");
    expect(commands().at(-1)).toEqual({ type: "initiative", instanceId: 0, initiative: 12, extra: true });
    // DEX 15 belongs to both turns of the Goblin, so the second one goes before Bram too.
    await apply(5, { type: "initiative", instanceId: 0, initiative: 12, extra: true }, { type: "order", positions: ["actor:0", "extra:0", "actor:1", "actor:2"] });
    const slots = () => within(screen.getByRole("list", { name: "Round 1 order" })).getAllByRole("listitem").map(item => item.textContent);
    expect(slots()).toEqual(["12GoblinDEX 15", "12GoblinExtra turnDEX 15", "12BramDEX 14", expect.stringContaining("Cora")]);

    // One position of the two passes the other, then Bram, as a whole turn.
    screen.getByRole("button", { name: "Reorder Goblin within initiative 12" }).focus();
    await user.keyboard("{ArrowDown}");
    expect(commands().at(-1)).toEqual({ type: "order", positions: ["extra:0", "actor:0", "actor:1", "actor:2"] });
    await apply(6, { type: "order", positions: ["extra:0", "actor:0", "actor:1", "actor:2"] });
    await user.keyboard("{ArrowDown}");
    expect(commands().at(-1)).toEqual({ type: "order", positions: ["extra:0", "actor:1", "actor:0", "actor:2"] });
    await apply(7, { type: "order", positions: ["extra:0", "actor:1", "actor:0", "actor:2"] });
    const reversed = ["12GoblinExtra turnDEX 15", "12BramDEX 14", "12GoblinDEX 15"];
    expect(slots().slice(0, 3)).toEqual(reversed);

    const before = commands().length;
    await user.type(screen.getByLabelText("Initiative for Cora"), "5{Enter}");
    await apply(8, { type: "initiative", instanceId: 2, initiative: 5 });
    expect(commands().slice(before)).toEqual([{ type: "initiative", instanceId: 2, initiative: 5 }]);
    expect(slots().slice(0, 3)).toEqual(reversed);
    await user.click(screen.getByRole("button", { name: "Restore Dexterity order at 12" }));
    expect(commands().at(-1)).toMatchObject({ type: "order", positions: expect.arrayContaining(["extra:0", "actor:0"]) });
    expect((commands().at(-1) as { positions: string[] }).positions.slice(2)).toEqual(["actor:1", "actor:2"]);
  });

  test("a leftover group of one takes a second turn as it leaves the group, in one request, and the reserve line says what rolls", async () => {
    server.use(http.get("/api/dnd5e/encounters/prep", () => json({ campaignId: ashes.id, templates:
      dexTemplates([103, "creature", 15], [100, "pc", 14], [102, "pc", 10]) })));
    const state = withScores([0, 12]);
    for (const instanceId of [3, 4, 5, 6]) state.entityStates.push(entity({ instanceId, templateId: goblin.templateId, initiative: instanceId === 5 ? 9 : 0,
      initiativeEntered: instanceId === 5, affiliation: "enemy", inReserve: true, displayName: `Hound ${instanceId}` }));
    Object.assign(state.entityStates[2], { inReserve: true });
    state.nextInstanceId = 7;
    state.initiativeOrder = [0, 1];
    state.roster = { version: 1, nextGroupId: 4, lastCopyNumber: {}, schedule: { actNext: [], remaining: [] }, groups: [
      { id: 1, name: "Pack", memberIds: [0], rollerId: 0, initiative: 12, initiativeEntered: true },
      { id: 2, name: "Hounds", memberIds: [3, 4], rollerId: 3, initiative: 0, initiativeEntered: false },
      { id: 3, name: "Escort", memberIds: [2, 6], rollerId: 6, initiative: 0, initiativeEntered: false }] };
    const user = await openInitiative(state);
    const line = (name: string) => screen.getByText(name).closest("p")!.textContent;
    await waitFor(() => expect(line("Reserve · Hounds × 2")).toBe("Reserve · Hounds × 2 · Included in NPC rolls"));
    expect(line("Reserve · Hound 5")).toBe("Reserve · Hound 5 · Turn at 9");
    // Cora is a player's character, so nobody rolls for the turn she shares.
    expect(line("Reserve · Escort × 2")).toBe("Reserve · Escort × 2 · No score yet");
    await user.click(screen.getByLabelText(/^More actions for Goblin/));
    await user.click(await screen.findByRole("button", { name: "Add second turn" }));
    expect(commands()).toEqual([{ type: "split", memberIds: [0] }, { type: "addTurn", instanceId: 0, initiative: null }]);
    expect(requests()).toHaveLength(1);
  });

  test("Round 1 order counts the members of a shared turn and says how many are hidden", async () => {
    const state = withScores([1, 11]);
    for (const instanceId of [3, 4, 5]) state.entityStates.push(entity({ instanceId, templateId: goblin.templateId, initiative: 9, initiativeEntered: true,
      affiliation: "enemy", hidden: true, displayName: `Scout ${instanceId}` }));
    state.nextInstanceId = 6;
    state.initiativeOrder = [1, 3, 4, 5, 0, 2];
    state.roster = { version: 1, nextGroupId: 2, lastCopyNumber: {}, schedule: { actNext: [], remaining: [] },
      groups: [{ id: 1, name: "Scouts", memberIds: [3, 4, 5], rollerId: 3, initiative: 9, initiativeEntered: true }] };
    await openInitiative(state);
    const row = () => within(screen.getByRole("list", { name: "Round 1 order" })).getAllByRole("listitem")[1].textContent;
    expect(row()).toBe("9Scouts × 3Hidden");
    await act(async () => socket().serverEmit("encounter:operation", { encounterId: ambush.id, operationId: "op-4", version: 4,
      createdAt: "2026-11-29T00:00:00.000Z", appliedEvents: [{ type: "setHidden", values: { targetId: 4, hidden: false } }] }));
    expect(row()).toBe("9Scouts × 32 hidden");
  });

  test("Roll missing NPCs is offered for a blank second turn alone, and a member of a shared turn is told to split first", async () => {
    server.use(http.get("/api/dnd5e/encounters/prep", () => json({ campaignId: ashes.id, templates:
      dexTemplates([103, "creature", 15], [100, "pc", 14], [102, "pc", 10]) })));
    const state = withScores([0, 12], [1, 11], [2, 10]);
    state.entityStates.push(entity({ instanceId: 3, templateId: goblin.templateId, initiative: 9, initiativeEntered: true, affiliation: "enemy" }));
    state.entityStates.push(entity({ instanceId: 4, templateId: goblin.templateId, initiative: 9, initiativeEntered: true, affiliation: "enemy" }));
    state.nextInstanceId = 5;
    state.initiativeOrder = [0, 1, 2, 3, 4];
    state.roster = { version: 1, nextGroupId: 2, lastCopyNumber: {}, schedule: { actNext: [], remaining: [] },
      extraTurns: [{ instanceId: 0, initiative: 0, initiativeEntered: false }],
      groups: [{ id: 1, name: "Pack", memberIds: [3, 4], rollerId: 4, initiative: 9, initiativeEntered: true }] };
    const user = await openInitiative(state);
    const roll = screen.getByRole("button", { name: "Roll missing NPCs" });
    await waitFor(() => expect(roll).toBeEnabled());
    await user.click(screen.getAllByLabelText(/^More actions for Goblin/).at(-1)!);
    await user.click(await screen.findByRole("button", { name: "Add second turn" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/shares a turn with Pack\. Split .+ from Pack before adding a second turn\./);
    expect(commands()).toEqual([]);
    await user.keyboard("{Escape}");
    await user.click(roll);
    expect(commands()).toHaveLength(1);
    await apply(4, { type: "initiative", instanceId: 0, initiative: 7, extra: true });
    await waitFor(() => expect(roll).toBeDisabled());
  });

  test("each eligible NPC turn can be rolled again on its own, including a group by its roller, and no turn with a PC can", async () => {
    server.use(http.get("/api/dnd5e/encounters/prep", () => json({ campaignId: ashes.id, templates:
      dexTemplates([103, "creature", 14], [100, "pc", 15], [102, "pc", 10]) })));
    const state = withScores([0, 12]);
    state.entityStates.push(entity({ instanceId: 3, templateId: goblin.templateId, initiative: 9, initiativeEntered: true, affiliation: "enemy" }));
    state.entityStates.push(entity({ instanceId: 4, templateId: goblin.templateId, initiative: 9, initiativeEntered: true, affiliation: "enemy" }));
    state.nextInstanceId = 5;
    state.initiativeOrder = [0, 3, 4, 1, 2];
    state.roster = { version: 1, nextGroupId: 2, lastCopyNumber: {}, schedule: { actNext: [], remaining: [] },
      groups: [{ id: 1, name: "Pack", memberIds: [3, 4], rollerId: 4, initiative: 9, initiativeEntered: true }] };
    const user = await openInitiative(state);
    // PCs have no roll, and the Dexterity table has to be known first.
    await waitFor(() => expect(screen.getByRole("button", { name: "Reroll initiative for Goblin" })).toBeEnabled());
    expect(screen.queryByRole("button", { name: /(Re)?roll initiative for (Bram|Cora)/i })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Reroll initiative for Goblin" }));
    expect(commands()).toEqual([{ type: "initiative", instanceId: 0, initiative: null, roll: "reroll" }]);
    await apply(4, { type: "initiative", instanceId: 0, initiative: 17 });
    await user.click(screen.getByRole("button", { name: "Reroll initiative for Pack" }));
    // The group's roll is the roller's, so the command names that member.
    expect(commands().at(-1)).toEqual({ type: "initiative", instanceId: 4, initiative: null, roll: "reroll" });
    // A blank NPC turn offers a first roll instead.
    await apply(5, { type: "initiative", instanceId: 0, initiative: null });
    expect(await screen.findByRole("button", { name: "Roll initiative for Goblin" })).toBeInTheDocument();
  });
});

describe("Starting HP and Start", () => {
  const socket = () => fakeSocket("/encounter");
  const vitals = (currentHp: number, carryRevision: number, maxHp = 33) => ({ carryRevision, currentHp, maxHp, fullHp: maxHp, tempHp: 0, source: null });
  let review: OpeningHpReview;
  let reads: number;
  const scored = () => {
    const state = prep();
    state.entityStates = [
      entity({ instanceId: 0, templateId: bram.templateId, initiative: 15, initiativeEntered: true, affiliation: "party", maxHp: 33, currentHp: 7 }),
      entity({ instanceId: 1, templateId: cora.templateId, initiative: 12, initiativeEntered: true, affiliation: "party", maxHp: 28, currentHp: 20 }),
      entity({ instanceId: 2, templateId: goblin.templateId, initiative: 9, initiativeEntered: true, affiliation: "enemy" }),
    ];
    state.initiativeOrder = [0, 1, 2];
    state.nextInstanceId = 3;
    return state;
  };
  const startRequests = () => requests().filter(request => request.requestedEvents[0].type === "startCombat");
  beforeEach(() => {
    reads = 0;
    review = { version: 3, unavailable: [], others: [], party: [{ instanceId: 0, reviewed: vitals(7, 4) }, { instanceId: 1, reviewed: vitals(20, 9, 28) }] };
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: scored() }));
    server.use(http.get("/api/dnd5e/encounters/301/opening-hp", () => { reads++; return json(structuredClone(review)); }));
  });
  const open = async () => {
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
    await user.click(await screen.findByRole("button", { name: "Open initiative" }));
    return user;
  };

  test("names both boards, reads the party fresh on each open, and sends nothing until Start", async () => {
    const ford = { ...ambush, id: 222, name: "Blackwater Ford", status: "active", phase: "running" };
    server.use(
      http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [{ ...ambush, phase: "setup" }, ford] })),
      http.get("/api/campaigns/:id/current-encounter", () => json({ encounter: ford })),
    );
    const user = await open();
    expect(await screen.findByText(/Players see Blackwater Ford. Start round 1 switches them to Ambush at the ford/)).toBeInTheDocument();
    // The roster behind it reads once for the HP it shows.
    await waitFor(() => expect(reads).toBe(1));
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    await screen.findByRole("button", { name: "Set all to full HP" });
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    await waitFor(() => expect(reads).toBe(3));
    expect(requests()).toEqual([]);
  });

  test("the roster shows the HP Start would use once a sheet changed, and HP the GM types after that", async () => {
    const state = scored();
    state.entityStates.forEach((member, index) => { if (index < 2) member.pcCarryRevision = [4, 9][index]; });
    // Cora fights on the enemy side, so Starting HP offers her no choice. Start seeds her all the same.
    state.entityStates[1].affiliation = "enemy";
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: state }));
    const cora = { instanceId: 1, reviewed: vitals(20, 9, 28) };
    review = { ...review, party: [review.party[0]], others: [cora] };
    renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
    const hp = (name: string) => screen.findByRole("button", { name: new RegExp(`^${name} · Edit starting HP`) });
    expect(await hp("Bram")).toHaveTextContent("7 / 33");
    await waitFor(() => expect(reads).toBe(1));

    review = { ...review, party: [{ instanceId: 0, reviewed: { ...vitals(41, 4, 41), source: { encounterId: 222, instanceId: 3 } } }], others: [{ ...cora, reviewed: vitals(12, 10, 28) }] };
    act(() => socket().serverEmit("encounter:templateUpdated", { templateId: bram.templateId }));
    await waitFor(async () => expect(await hp("Bram")).toHaveTextContent("41 / 41"));
    expect(await hp("Cora")).toHaveTextContent("12 / 28");

    // The server puts the HP from the fight that holds Bram under what the GM typed. It shows before any read answers.
    const release = hold();
    await act(async () => socket().serverEmit("encounter:operation", { encounterId: ambush.id, operationId: "op-4", version: 4,
      createdAt: "2026-11-29T00:00:00.000Z", appliedEvents: [
        { type: "seedPcVitals", values: { targetId: 0, carryRevision: 4, vitals: { currentHp: 41, maxHp: 41, tempHp: 0, conditions: [] },
          hpTypedOver: { currentHp: 41, maxHp: 41, tempHp: 0 } } },
        { type: "setCurrentHp", values: { targetId: 0, hp: 9 } },
      ] }));
    expect(await hp("Bram")).toHaveTextContent("9 / 41");
    expect(await hp("Cora")).toHaveTextContent("12 / 28");

    // A read that fails leaves the numbers on the board.
    server.use(http.get("/api/dnd5e/encounters/301/opening-hp", () => apiError(500, "Down")));
    release();
    expect(await hp("Bram")).toHaveTextContent("9 / 41");
  });

  test("a refused Start keeps the choices, a changed sheet resets only its PC, and the retry sends the reviewed vitals", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    await user.click(await screen.findByRole("button", { name: "Set all to full HP" }));
    const cora = screen.getByLabelText("Starting HP for Cora");
    await user.clear(cora);
    await user.type(cora, "15");
    await user.tab();
    await user.click(screen.getByRole("button", { name: "Start round 1" }));
    await waitFor(() => expect(startRequests()).toHaveLength(1));
    expect(startRequests()[0].requestedEvents[0].values).toEqual({ openingHp: { expectedVersion: 3, wholeParty: true, choices: [
      { instanceId: 0, hp: "full", reviewed: vitals(7, 4) }, { instanceId: 1, hp: 15, reviewed: vitals(20, 9, 28) },
    ] } });
    // Bram's sheet went 7 to 14 and back to 7: HP alone looks the same, the revision does not.
    review = { ...review, party: [{ instanceId: 0, reviewed: vitals(7, 6) }, review.party[1]] };
    await act(async () => socket().ack("encounter:request", { success: false, error: "Refused" }));
    expect(await screen.findByText(/Start was refused/)).toBeInTheDocument();
    expect(await screen.findByText(/Bram's sheet or fight changed. Choose again./)).toBeInTheDocument();
    expect(screen.getByLabelText("Starting HP for Cora")).toHaveValue("15");
    expect(screen.getByRole("button", { name: "Undo starting HP for Bram" })).toBeDisabled();
    // The player board only changes on success: nothing but the refused Start was ever sent.
    expect(requests().map(request => request.requestedEvents[0].type)).toEqual(["startCombat"]);

    await user.click(screen.getByRole("button", { name: "Full HP for Bram" }));
    await user.click(screen.getByRole("button", { name: "Start round 1" }));
    await waitFor(() => expect(startRequests()).toHaveLength(2));
    expect(startRequests()[1].requestedEvents[0].values).toEqual({ openingHp: { expectedVersion: 3, choices: [
      { instanceId: 1, hp: 15, reviewed: vitals(20, 9, 28) }, { instanceId: 0, hp: "full", reviewed: vitals(7, 6) },
    ] } });
  });

  test("a choice made before a change on the sheet is never sent on the old vitals", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    await user.click(await screen.findByRole("button", { name: "Full HP for Bram" }));
    review = { ...review, party: [{ instanceId: 0, reviewed: vitals(14, 5) }, review.party[1]] };
    await user.click(screen.getByRole("button", { name: "Start round 1" }));
    expect(await screen.findByText(/Bram's sheet or fight changed/)).toBeInTheDocument();
    expect(startRequests()).toHaveLength(0);
  });

  test("a lost reply waits for the board before another Start and a board still in setup allows it", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Start round 1" }));
    await waitFor(() => expect(startRequests()).toHaveLength(1));
    expect(startRequests()[0].requestedEvents[0].values).toEqual({});
    await act(async () => socket().ack("encounter:request", { success: false, unconfirmed: true, error: "No answer" }));
    expect(await screen.findByText(/The board is still in setup, so that Start did not apply/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start round 1" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Start round 1" }));
    await waitFor(() => expect(startRequests()).toHaveLength(2));
  });

  const loseStartAndCheck = async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    await user.click(await screen.findByRole("button", { name: "Set all to full HP" }));
    const start = screen.getByRole("button", { name: "Start round 1" });
    await user.click(start);
    await waitFor(() => expect(startRequests()).toHaveLength(1));
    server.use(http.get("/api/dnd5e/encounters/301/opening-hp", () => apiError(503, "Offline"), { once: true }));
    await act(async () => socket().ack("encounter:request", { success: false, unconfirmed: true, error: "No answer" }));
    await screen.findByText(/Could not read the party/);
    expect(start).toBeDisabled();
    return { user, start, check: screen.getByRole("button", { name: "Check the board" }) };
  };

  test("Check the board drops only the changed PC and an explicit Start sends the new review once", async () => {
    const { user, start, check } = await loseStartAndCheck();
    const bram = { instanceId: 0, reviewed: vitals(14, 5) };
    review = { ...review, party: [bram, review.party[1]] };
    const release = hold();
    await user.click(check);
    await screen.findByText(/Reading the party/);
    expect(start).toBeDisabled();
    release();
    await waitFor(() => expect(start).toBeEnabled());
    expect(screen.getByText(/Bram's sheet or fight changed/)).toBeInTheDocument();
    expect(screen.getByLabelText("Starting HP for Bram")).toHaveValue("14");
    expect(screen.getByLabelText("Starting HP for Cora")).toHaveValue("28");
    expect(requests()).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Full HP for Bram" }));
    await user.click(start);
    await waitFor(() => expect(requests()).toHaveLength(2));
    expect(startRequests()[1].requestedEvents[0].values).toEqual({ openingHp: { expectedVersion: 3, choices: [
      { ...review.party[1], hp: "full" }, { ...bram, hp: "full" },
    ] } });
  });

  test("Check the board retires Set all when a PC leaves and keeps the remaining choice", async () => {
    const { user, start, check } = await loseStartAndCheck();
    review = { ...review, version: 4, party: [review.party[0]] };
    await act(async () => socket().serverEmit("encounter:operation", { encounterId: ambush.id, operationId: "op-4", version: 4,
      createdAt: "2026-11-29T00:00:00.000Z", appliedEvents: [{ type: "rosterChange", values: { type: "edit", instanceId: 1, affiliation: "ally" } }] }));
    await user.click(check);
    await waitFor(() => expect(start).toBeEnabled());
    expect(screen.getByText(/The party changed. Review Set all/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Starting HP for Cora")).toBeNull();
    expect(requests()).toHaveLength(1);
    await user.click(start);
    await waitFor(() => expect(requests()).toHaveLength(2));
    expect(startRequests()[1].requestedEvents[0].values).toEqual({ openingHp: {
      expectedVersion: 4, choices: [{ ...review.party[0], hp: "full" }],
    } });
  });

  test("Check the board keeps an unchanged whole party and waits for another Start", async () => {
    const { user, start, check } = await loseStartAndCheck();
    await user.click(check);
    await screen.findByText(/The board is still in setup/);
    expect(requests()).toHaveLength(1);
    await user.click(start);
    await waitFor(() => expect(requests()).toHaveLength(2));
    expect(startRequests()[1].requestedEvents[0].values).toEqual({ openingHp: {
      expectedVersion: 3, wholeParty: true, choices: review.party.map(pc => ({ ...pc, hp: "full" })),
    } });
  });

  test("Check the board cannot unlock Start on a review older than the one now displayed", async () => {
    const { user, start, check } = await loseStartAndCheck();
    const delayed = Promise.withResolvers<void>();
    server.use(http.get("/api/dnd5e/encounters/301/opening-hp", async () => {
      await delayed.promise;
      return json({ ...review, party: [review.party[0]] });
    }, { once: true }));
    await user.click(check);
    await screen.findByText(/Reading the party/);
    const panel = screen.getByRole("button", { name: "Starting HP" });
    await user.click(panel);
    await user.click(panel);
    await waitFor(() => expect(screen.queryByText(/Reading the party/)).toBeNull());
    await act(async () => delayed.resolve());
    expect(start).toBeDisabled();
    expect(screen.queryByText(/The party changed/)).toBeNull();
    await user.click(check);
    await screen.findByText(/The board is still in setup/);
    expect(screen.getByLabelText("Starting HP for Cora")).toHaveValue("28");
    expect(requests()).toHaveLength(1);
  });

  test.each(["Check the board", "Starting HP"])("a delayed check cannot reopen setup after %s says it ended", async source => {
    const { user, start, check } = await loseStartAndCheck();
    const release = hold();
    await user.click(check);
    await screen.findByText(/Reading the party/);
    server.use(http.get("/api/dnd5e/encounters/301/opening-hp", () => apiError(409, "Setup ended")));
    if (source === "Check the board") await user.click(check);
    else {
      const panel = screen.getByRole("button", { name: "Starting HP" });
      await user.click(panel);
      await user.click(panel);
    }
    await waitFor(() => expect(screen.queryByText(/Reading the party/)).toBeNull());
    await act(async () => release());
    expect(start).toBeDisabled();
    expect(screen.getByText(/Setup has ended on the board/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Check the board" })).toBeNull();
    expect(requests()).toHaveLength(1);
  });

  describe("the keyboard after Start", () => {
    beforeEach(() => server.use(
      http.get("/api/dnd5e/encounters/301/history", () => json({
        encounterId: ambush.id, version: 4, phase: "running", runId: "fight", entries: [], nextCursor: null,
      })),
      // A turn can be passed only once its combatants' controllers are known.
      http.post("/api/dnd5e/entities/batch", () => json({ entities: TEMPLATES.map(row => ({ ...row, controllerRevision: 1 })) })),
    ));
    const started = () => socket().serverEmit("encounter:operation", { encounterId: ambush.id, operationId: "op-start", version: 4,
      createdAt: "2026-11-29T00:00:00.000Z", appliedEvents: [{ type: "startCombat", values: {} }] });

    test("goes to Next Turn", async () => {
      const user = await open();
      await user.click(screen.getByRole("button", { name: "Start round 1" }));
      await waitFor(() => expect(startRequests()).toHaveLength(1));
      await act(async () => {
        started();
        socket().ack("encounter:request", { success: true });
      });
      await waitFor(() => expect(screen.getByRole("button", { name: /Next Turn/ })).toHaveFocus());
    });

    test("stays where it is when another tab started, so no key there passes the first turn", async () => {
      const user = await open();
      await user.click(document.body);
      await act(async () => started());
      await waitFor(() => expect(screen.getByRole("button", { name: /Next Turn/ })).toBeEnabled());
      expect(document.body).toHaveFocus();
    });
  });

  /** Holds the next reads of the opening HP until `release` is called. */
  const hold = () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    server.use(http.get("/api/dnd5e/encounters/301/opening-hp", async () => { reads++; await gate; return json(structuredClone(review)); }));
    return release;
  };

  test("reopening Starting HP while Start is reading the vitals does not strand the Start", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    await user.click(await screen.findByRole("button", { name: "Set all to full HP" }));
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    const release = hold();
    await user.click(screen.getByRole("button", { name: "Start round 1" }));
    // The panel's own read starts while Start's preflight is still outstanding.
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    // The choices stand still while Start decides what to send.
    expect(await screen.findByRole("button", { name: "Full HP for Bram" })).toBeDisabled();
    expect(screen.getByLabelText("Starting HP for Cora")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Set all to full HP" })).toBeDisabled();
    release();
    await waitFor(() => expect(startRequests()).toHaveLength(1));
    expect(startRequests()[0].requestedEvents[0].values).toMatchObject({ openingHp: { wholeParty: true } });
    await act(async () => socket().ack("encounter:request", { success: true }));
    expect(screen.queryByText(/Reading the party/)).toBeNull();
  });

  test("a read that answers after a refused Start leaves the refusal and the next Start available", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    await user.click(await screen.findByRole("button", { name: "Full HP for Bram" }));
    await user.click(screen.getByRole("button", { name: "Start round 1" }));
    await waitFor(() => expect(startRequests()).toHaveLength(1));
    const release = hold();
    await act(async () => socket().ack("encounter:request", { success: false, error: "Refused" }));
    // The panel is read again while the refusal reads the board it was refused on.
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    release();
    expect(await screen.findByText(/Start was refused/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Start round 1" })).toBeEnabled());
    expect(screen.queryByText(/Reading the party/)).toBeNull();
  });

  test("a party that changes under an open review is read again and keeps the choices that still hold", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    await user.click(await screen.findByRole("button", { name: "Set all to full HP" }));
    const before = reads;
    // Cora leaves the party side, so the server's review no longer covers her.
    review = { ...review, party: [review.party[0]] };
    await act(async () => socket().serverEmit("encounter:operation", { encounterId: ambush.id, operationId: "op-4", version: 4,
      createdAt: "2026-11-29T00:00:00.000Z", appliedEvents: [{ type: "rosterChange", values: { type: "edit", instanceId: 1, affiliation: "ally" } }] }));
    await waitFor(() => expect(screen.queryByLabelText("Starting HP for Cora")).toBeNull());
    expect(reads).toBeGreaterThan(before);
    expect(screen.getByText(/The party changed. Review Set all to full HP again./)).toBeInTheDocument();
    // Bram's choice still holds on his unchanged vitals and is now an individual one.
    expect(screen.getByRole("button", { name: "Undo starting HP for Bram" })).toBeEnabled();
  });

  test("an effect on the maximum is on the roster at once and read again under an open review, and so is its end", async () => {
    const user = await open();
    const bramHp = () => screen.getByRole("button", { name: /^Bram · Edit starting HP/ });
    await waitFor(() => expect(reads).toBe(1));
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    await user.click(await screen.findByRole("button", { name: "Set all to full HP" }));
    let board = normalizeDnD5eEncounterState(scored());
    const send = async (version: number, command: EffectChange, fullHp: number) => {
      const next = changeEffects(board.effects!, board, command)!;
      const { nextId, applications, pending, legacy, manualConcentration, fallenProne } = next;
      // The server answers on the new board, and the roster may not wait for it.
      const release = hold(), before = reads;
      review = { ...review, version, party: [{ instanceId: 0, reviewed: { ...vitals(7, 4), fullHp } }, review.party[1]] };
      await act(async () => socket().serverEmit("encounter:operation", { encounterId: ambush.id, operationId: `op-${version}`, version,
        createdAt: "2026-11-29T00:00:00.000Z", appliedEvents: [{ type: "effectChange", values: { kind: "manual", affectedIds: [0], references: [], nextId,
          resolved: { applications, pending, legacy, manualConcentration, fallenProne },
          keys: { applications: [(applications[0] ?? board.effects!.applications[0]).id], legacy: [], pending: [], manualConcentration: [], fallenProne: [] } } }] }));
      board = { ...board, effects: next };
      expect(bramHp()).toHaveTextContent(new RegExp(`7 / ${fullHp}`));
      release();
      await waitFor(() => expect(reads).toBeGreaterThan(before));
      expect(await screen.findByText(/Bram's sheet or fight changed. Choose again./)).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Set all to full HP" }));
    };
    await send(4, { type: "apply", source: "manual", targets: [{ instanceId: 0 }], preset: { name: "Aid", changes: [{ kind: "add", to: "hpMax", amount: 5, current: true }] } }, 38);
    const { id, revision } = board.effects!.applications[0];
    await send(5, { type: "remove", applicationId: id, revision }, 33);
  });

  test("a superseded roster read neither erases a fresh choice nor posts a notice, and Start sends that choice", async () => {
    const aria3 = vitals(30, 2, 40);
    const rows = (...ids: number[]) => [
      { instanceId: 0, reviewed: vitals(7, 4) }, { instanceId: 1, reviewed: vitals(20, 9, 28) }, { instanceId: 3, reviewed: aria3 },
    ].filter(row => ids.includes(row.instanceId));
    const board = scored();
    Object.assign(board.entityStates[1], { affiliation: "ally" });
    board.entityStates.push(entity({ instanceId: 3, templateId: aria.templateId, initiative: 5, initiativeEntered: true,
      affiliation: "ally", maxHp: 40, currentHp: 30 }));
    board.initiativeOrder = [0, 1, 2, 3];
    board.nextInstanceId = 4;
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
    review = { version: 3, unavailable: [], others: [], party: rows(0) };
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    await screen.findByRole("button", { name: "Full HP for Bram" });
    // Each roster read answers for the party it saw when it started, and only when the test lets it.
    const pending: { release: () => void }[] = [];
    server.use(http.get("/api/dnd5e/encounters/301/opening-hp", async () => {
      const answer = structuredClone(review);
      await new Promise<void>(resolve => pending.push({ release: resolve }));
      return json(answer);
    }));
    const join = (version: number, instanceId: number) => act(async () => socket().serverEmit("encounter:operation", {
      encounterId: ambush.id, operationId: `op-${version}`, version, createdAt: "2026-11-29T00:00:00.000Z",
      appliedEvents: [{ type: "rosterChange", values: { type: "edit", instanceId, affiliation: "party" } }] }));
    review = { ...review, party: rows(0, 1) };
    await join(4, 1);
    await waitFor(() => expect(pending).toHaveLength(1));
    review = { ...review, party: rows(0, 1, 3) };
    await join(5, 3);
    await waitFor(() => expect(pending).toHaveLength(2));
    // The three-PC reply comes first and shows Aria. The panel chooses Full for her.
    await act(async () => pending[1].release());
    await user.click(await screen.findByRole("button", { name: "Full HP for Aria" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Undo starting HP for Aria" })).toBeEnabled());
    // The older two-PC reply then arrives. It is out of date, so it changes nothing.
    await act(async () => pending[0].release());
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(screen.getByRole("button", { name: "Undo starting HP for Aria" })).toBeEnabled();
    expect(screen.queryByText(/sheet or fight changed|The party changed/)).toBeNull();
    // Start reads for itself and sends the choice on the vitals that were reviewed.
    server.use(http.get("/api/dnd5e/encounters/301/opening-hp", () => json(structuredClone(review))));
    await user.click(screen.getByRole("button", { name: "Start round 1" }));
    await waitFor(() => expect(startRequests()).toHaveLength(1));
    expect(startRequests()[0].requestedEvents[0].values).toEqual({ openingHp: { expectedVersion: 3, choices: [
      { instanceId: 3, hp: "full", reviewed: aria3 },
    ] } });
  });

  test("Undo changes drops every choice, so Start sends the carried HP", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    await user.click(await screen.findByRole("button", { name: "Set all to full HP" }));
    await user.click(screen.getByRole("button", { name: "Undo changes" }));
    expect(screen.getByLabelText("Starting HP for Bram")).toHaveValue("7");
    expect(screen.getByLabelText("Starting HP for Cora")).toHaveValue("20");
    await user.click(screen.getByRole("button", { name: "Start round 1" }));
    await waitFor(() => expect(startRequests()).toHaveLength(1));
    expect(startRequests()[0].requestedEvents[0].values).toEqual({});
  });

  test("Enter on a typed 0 asks before starting that PC at 0 HP", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    const bram = await screen.findByLabelText("Starting HP for Bram");
    await user.clear(bram);
    await user.type(bram, "0{Enter}");
    await user.click(screen.getByRole("button", { name: "Confirm Bram starts at 0 HP" }));
    expect(screen.getByLabelText("Starting HP for Bram")).toHaveValue("0");
  });

  test("another number typed after a 0 withdraws the question about that 0", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    const bram = await screen.findByLabelText("Starting HP for Bram");
    await user.clear(bram);
    await user.type(bram, "0{Enter}");
    expect(screen.getByRole("button", { name: "Confirm Bram starts at 0 HP" })).toBeInTheDocument();
    await user.clear(bram);
    await user.type(bram, "5");
    expect(screen.queryByRole("button", { name: "Confirm Bram starts at 0 HP" })).toBeNull();
    await user.tab();
    expect(bram).toHaveValue("5");
  });

  test("a lost reply on a board that has left setup is never sent again", async () => {
    server.use(http.get("/api/dnd5e/encounters/301/opening-hp", () => apiError(409, "The board has left setup")));
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Start round 1" }));
    await waitFor(() => expect(startRequests()).toHaveLength(1));
    await act(async () => socket().ack("encounter:request", { success: false, unconfirmed: true, error: "No answer" }));
    expect(await screen.findByText(/Setup has ended on the board/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start round 1" })).toBeDisabled();
    expect(startRequests()).toHaveLength(1);
  });

  test("starting at 0 HP asks first and an exact total above the maximum is refused", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Starting HP" }));
    const bram = await screen.findByLabelText("Starting HP for Bram");
    await user.clear(bram);
    await user.type(bram, "40");
    await user.tab();
    expect(screen.getByRole("button", { name: "Undo starting HP for Bram" })).toBeDisabled();
    await user.clear(bram);
    await user.type(bram, "0");
    await user.tab();
    await user.click(await screen.findByRole("button", { name: "Confirm Bram starts at 0 HP" }));
    expect(screen.getByRole("button", { name: "Undo starting HP for Bram" })).toBeEnabled();
    expect(screen.getByLabelText("Starting HP for Bram")).toHaveValue("0");
  });

  test.each([["Undo starting HP for Bram", "textbox", "Starting HP for Bram"], ["Undo changes", "button", "Set all to full HP"]] as const)(
    "%s withdraws an unanswered question about 0 HP and keeps the keyboard's place", async (undo, role, next) => {
      const user = await open();
      await user.click(screen.getByRole("button", { name: "Starting HP" }));
      await user.click(await screen.findByRole("button", { name: "Set all to full HP" }));
      const bram = screen.getByLabelText("Starting HP for Bram");
      await user.clear(bram);
      await user.type(bram, "0{Enter}");
      expect(screen.getByRole("button", { name: "Confirm Bram starts at 0 HP" })).toBeInTheDocument();
      screen.getByRole("button", { name: undo }).focus();
      await user.keyboard("{Enter}");
      expect(screen.queryByRole("button", { name: "Confirm Bram starts at 0 HP" })).toBeNull();
      expect(screen.getByLabelText("Starting HP for Bram")).toHaveValue("7");
      expect(screen.getByRole(role, { name: next })).toHaveFocus();
    });
});

test("a rejected mixed group in prep leaves both members independent", async () => {
  const user = userEvent.setup();
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
  await user.click(await screen.findByLabelText("More actions for Goblin"));
  await user.click(screen.getByRole("button", { name: "Edit combatant" }));
  await user.click(screen.getByRole("button", { name: "Group membership" }));
  await user.click(screen.getByRole("button", { name: "Share a turn" }));
  const review = within(screen.getByRole("dialog", { name: "Share a turn" }));
  await user.selectOptions(review.getByLabelText("Share with"), review.getByRole("option", { name: /^Bram/ }));
  await user.type(review.getByLabelText(/^Group name/), "Vanguard");
  await user.click(review.getByRole("button", { name: "Create group" }));
  expect(requests().at(-1)?.requestedEvents).toEqual([{ type: "roster", values: {
    expectedVersion: 3, command: { type: "group", name: "Vanguard", memberIds: [0, 1], rollerId: 1 },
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
  expect(await screen.findByRole("heading", { level: 3, name: "Goblin 2" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 3, name: "Goblin 1" })).toBeInTheDocument();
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
  await screen.findAllByRole("heading", { level: 3, name: /^(Scout|Goblin) \d+$/ });
  expect(screen.getAllByRole("heading", { level: 3, name: /^(Scout|Goblin) \d+$/ }).map(h => h.textContent))
    .toEqual(["Goblin 5", "Goblin 2", "Goblin 1"]);
  expect(document.body).not.toHaveTextContent(/Secret scout|Scout [1-5]/);
});

test("Start names missing turns once, and filling NPCs leaves an entered zero alone", async () => {
  const user = userEvent.setup();
  const encounterState = prep();
  Object.assign(encounterState.entityStates[0], { initiative: 0, initiativeEntered: true });
  Object.assign(encounterState.entityStates[1], { initiative: 0, initiativeEntered: false });
  fakeSocket("/encounter").autoAck("encounter:join", () => ({ success: true, encounterState }));
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
  await user.click(await screen.findByRole("button", { name: "Open initiative" }));
  // Opening initiative sends nothing, and an entered zero stays a score while the blank stays blank.
  expect(requests()).toEqual([]);
  expect(screen.getByLabelText("Initiative for Bram")).toHaveValue("0");
  expect(screen.getByLabelText("Initiative for Goblin")).toHaveValue("");
  await user.click(screen.getByRole("button", { name: "Start round 1" }));
  const ask = screen.getByRole("alertdialog", { name: "Start with blank scores" });
  expect(ask).toHaveTextContent(/1 opening turn has no score: Goblin/);
  expect(requests()).toEqual([]);
  await user.click(within(ask).getByRole("button", { name: "Edit scores" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByLabelText("Initiative for Goblin")).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Roll missing NPCs" }));
  expect(requests().map(request => request.requestedEvents)).toEqual([[{ type: "roster", values: {
    expectedVersion: 3, command: { type: "initiative", instanceId: 1, initiative: null, roll: "missing" },
  } }]]);
});

test("a rejected manual zero stays for review and blur does not send it again", async () => {
  const user = userEvent.setup();
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
  await user.click(await screen.findByRole("button", { name: "Open initiative" }));
  const input = screen.getByLabelText("Initiative for Goblin");
  await user.clear(input);
  await user.type(input, "0{Enter}");
  expect(requests()[0].requestedEvents).toEqual([{ type: "roster", values: {
    expectedVersion: 3, command: { type: "initiative", instanceId: 1, initiative: 0 },
  } }]);
  await act(async () => fakeSocket("/encounter").ack("encounter:request", { success: false, error: "Refused" }));
  await user.tab();
  expect(input).toHaveValue("0");
  expect(screen.getAllByRole("alert").map(alert => alert.textContent)).toContain("Change refused. Check the board and enter it again.");
  expect(requests()).toHaveLength(1);
});

test.each(["{Enter}", "{Tab}"])("a changed score for the same turn cancels the draft before %s, and another turn does not", async finish => {
  const user = userEvent.setup();
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
  await user.click(await screen.findByRole("button", { name: "Open initiative" }));
  const input = screen.getByLabelText("Initiative for Goblin");
  await user.clear(input);
  await user.type(input, "17");
  const operation = (version: number, instanceId: number, initiative: number) => act(() => fakeSocket("/encounter").serverEmit("encounter:operation", {
    encounterId: ambush.id, operationId: `other-${version}`, version, createdAt: "2026-11-29T00:00:00.000Z",
    appliedEvents: [{ type: "rosterChange", values: { type: "initiative", instanceId, initiative } }],
  }));
  // Another turn changing leaves the unsent total where it is.
  operation(4, 0, 12);
  await waitFor(() => expect(screen.getByLabelText("Initiative for Bram")).toHaveValue("12"));
  expect(input).toHaveValue("17");
  // The same turn changing under it is a conflict: the draft goes and nothing is sent for it.
  operation(5, 1, 5);
  await waitFor(() => expect(screen.getByLabelText("Initiative for Goblin")).toHaveValue("5"));
  await user.keyboard(finish);
  expect(requests()).toEqual([]);
});

test("a typed total goes out on Enter against the current version and Enter moves on to the next blank turn", async () => {
  const user = userEvent.setup();
  const encounterState = prep();
  encounterState.entityStates.forEach(member => Object.assign(member, { initiative: 0, initiativeEntered: false }));
  fakeSocket("/encounter").autoAck("encounter:join", () => ({ success: true, encounterState }));
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
  await user.click(await screen.findByRole("button", { name: "Open initiative" }));
  const bram = screen.getByLabelText("Initiative for Bram");
  const goblin = screen.getByLabelText("Initiative for Goblin");
  await user.type(bram, "9{Enter}");
  expect(requests()[0].requestedEvents).toEqual([{ type: "roster", values: {
    expectedVersion: 3, command: { type: "initiative", instanceId: 0, initiative: 9 },
  } }]);
  expect(goblin).toHaveFocus();
  // Text that is not a number is never sent.
  await user.type(goblin, "7x{Enter}");
  expect(goblin).toHaveAttribute("aria-invalid", "true");
  expect(goblin).toHaveFocus();
  expect(requests()).toHaveLength(1);
});

test("'a' opens search on the setup board, and not while a bottom popup is open over it", async () => {
  const user = userEvent.setup();
  fakeSocket("/encounter");
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({
    campaignId: ashes.id, templates: [offer],
  })), http.get("/api/dnd5e/encounters/library/notes/:id", () => json({ revision: 0, text: "" })));
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
  await screen.findByRole("button", { name: "Add combatants" });
  const search = () => screen.queryByRole("dialog", { name: "Add combatants" });
  await user.click(screen.getByRole("button", { name: /^Reserves/ }));
  await user.keyboard("a");
  expect(search()).toBeNull();
  await user.keyboard("{Escape}");
  await user.keyboard("a");
  expect(search()).toBeInTheDocument();
});

test("an addition on its way keeps the picker open and read-only, and a refusal keeps the picks for one fresh try", async () => {
  const user = userEvent.setup();
  const socket = fakeSocket("/encounter");
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({ campaignId: ashes.id, templates: [offer] })));
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
  await user.click(await screen.findByRole("button", { name: /Add combatants/ }));
  const picker = within(await screen.findByRole("dialog", { name: "Add combatants" }));
  await user.click(await picker.findByRole("button", { name: /^Pick one Goblin/ }));
  await user.click(picker.getByRole("button", { name: "Add 1 to roster" }));
  expect(requests()[0].requestedEvents[0].values.expectedVersion).toBe(3);
  await user.keyboard("{Escape}");
  const quantity = picker.getByRole("textbox", { name: /^Quantity for Goblin/ });
  expect(quantity).toBeDisabled();
  await act(async () => socket.ack("encounter:request", { success: false, error: "Refused" }));
  expect(await picker.findByText(/Nothing was added/)).toBeVisible();
  // Another GM's goblin arrives. It changes nothing about these picks, which go out against the new roster.
  await act(async () => socket.serverEmit("encounter:operation", {
    encounterId: ambush.id, operationId: "other-add", version: 4, createdAt: "2026-11-29T00:00:00.000Z",
    appliedEvents: [{ type: "addEntity", values: { templateId: goblin.templateId, name: "Goblin", hp: 7 } }],
  }));
  expect(quantity).toHaveValue("1");
  expect(requests()).toHaveLength(1);
  await user.click(picker.getByRole("button", { name: "Add 1 to roster" }));
  expect(requests()[1].requestedEvents[0].values.expectedVersion).toBe(4);
  await act(async () => socket.ack("encounter:request", { success: true }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add combatants" })).toBeNull());
});

test("a reserve-only setup can roll missing NPCs without rolling an entered zero or opening active turns", async () => {
  const user = userEvent.setup();
  const encounterState = { ...prep(), initiativeOrder: [], entityStates: [0, 1].map(instanceId =>
    entity({ instanceId, templateId: goblin.templateId, inReserve: true, initiative: 0, initiativeEntered: instanceId === 1 })) };
  fakeSocket("/encounter").autoAck("encounter:join", () => ({ success: true, encounterState }));
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm, sessionToken: "gm-token" });
  const initiative = await screen.findByRole("button", { name: "Open initiative" });
  expect(initiative).toBeEnabled();
  await user.click(initiative);
  // Nothing opens round 1, but the reserves can still hold scores.
  expect(screen.getByRole("button", { name: "Start round 1" })).toBeDisabled();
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
  await user.click(await screen.findByRole("button", { name: "Open initiative" }));
  await user.click(screen.getByRole("button", { name: /^Reorder Goblin within/ }));
  await user.click(screen.getByRole("button", { name: "Move earlier" }));
  expect(requests()[0].requestedEvents[0].values.command).toEqual({ type: "order", positions: ["actor:1", "actor:0"] });
  await act(async () => socket.ack("encounter:request", { success: true }));
  await user.click(screen.getByRole("button", { name: "Start round 1" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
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
      campaignId: ashes.id, templates: [offer],
    })));
    const { user } = await begin();
    await user.keyboard("{Enter}");
    await screen.findByText("Adding campaign party…");
    await user.click(screen.getByRole("button", { name: "Add combatants" }));
    const search = await screen.findByLabelText("Search by name");
    await user.type(search, "gob");
    await user.click(await screen.findByRole("button", { name: /^Pick one Goblin/ }));
    const submit = screen.getByRole("button", { name: "Add 1 to roster" });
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
  const apply = await screen.findByRole("button", { name: "Add the setup" });
  await waitFor(() => expect(apply).toBeEnabled());
  await user.click(apply);
  expect(requests()).toMatchObject([{ requestedEvents: [{ type: "roster", values: {
    expectedVersion: 0, command: { type: "applyComposition", id: 42, revision: 3 },
  } }] }]);
  await act(async () => socket.ack("encounter:request", { success: true }));
  await user.click(await screen.findByRole("button", { name: "Continue in preparation" }));
  await waitFor(() => expect(addPartyButton()).toBeEnabled());
  expect(requests()).toHaveLength(1);
});

test("a refused starting HP edit says why and leaves the row on the board's number", async () => {
  const user = userEvent.setup();
  renderWithProviders(<AppRoutes />, { route: `/encounter-manager/${ashes.id}/${ambush.id}`, user: gm, sessionToken: "gm-token" });
  await waitFor(() => expect(addPartyButton()).toBeEnabled());
  const socket = fakeSocket("/encounter");
  const row = () => within(encounterPage().getByText("Goblin", { selector: "strong" }).closest<HTMLElement>("[data-roster-member]")!);
  const editor = () => within(screen.getByRole("complementary", { name: "Overview and inspector" }));
  await user.click(row().getByRole("button", { name: /Edit starting HP/ }));
  const before = row().getByRole("button", { name: /Edit starting HP/ }).getAttribute("aria-label");
  await user.dblClick(editor().getByRole("button", { name: /^Current HP:/ }));
  await user.keyboard("{Control>}a{/Control}3{Enter}");
  await act(async () => socket.ack("encounter:request", { success: false, error: "Combat state changed" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Combat state changed");
  expect(row().getByRole("button", { name: /Edit starting HP/ })).toHaveAccessibleName(before!);
});

describe("Opening temporary HP for an NPC", () => {
  test("the GM sets and clears it in prep with no source, and a player character has no field", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, { route: `/encounter-manager/${ashes.id}/${ambush.id}`, user: gm, sessionToken: "gm-token" });
    await waitFor(() => expect(addPartyButton()).toBeEnabled());
    const socket = fakeSocket("/encounter");
    const rowOf = (name: string) => within(encounterPage().getByText(name, { selector: "strong" }).closest<HTMLElement>("[data-roster-member]")!);
    const editor = () => within(screen.getByRole("complementary", { name: "Overview and inspector" }));
    await user.click(rowOf("Bram").getByRole("button", { name: /Edit starting HP/ }));
    expect(editor().queryByRole("button", { name: /Temporary HP/ })).toBeNull();

    await user.click(rowOf("Goblin").getByRole("button", { name: /Edit starting HP/ }));
    await user.click(editor().getByRole("button", { name: "Temporary HP: 0" }));
    await user.keyboard("2{Enter}");
    expect(requests().at(-1)?.requestedEvents).toEqual([{ type: "setTempHp", values: { targetId: 1, tempHp: 2 } }]);
    await act(async () => socket.ack("encounter:request", { success: true }));
    await act(async () => socket.serverEmit("encounter:operation", { encounterId: ambush.id, operationId: "op-temp", version: 4,
      createdAt: "2026-11-29T00:00:00.000Z", appliedEvents: [{ type: "setTempHp", values: { targetId: 1, tempHp: 2 } }] }));

    await user.click(await editor().findByRole("button", { name: "Temporary HP: 2" }));
    await user.keyboard("0{Enter}");
    expect(requests().at(-1)?.requestedEvents).toEqual([{ type: "setTempHp", values: { targetId: 1, tempHp: 0 } }]);
  });
});
