import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ActionProposal, ProposalCommand, ProposalReview } from "shared/DTO/actionProposals.js";
import type { CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { UseDefinitionKey, UseIntent, UseRolls } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterRequest } from "shared/sockets/encounters/types.js";
import { changeEffects, heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { pcSpellMark } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { projectPcSheet } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { spellDefinition } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { spellRecordText, useFingerprint as fingerprintOf } from "shared/domain/encounters/dnd5e/useAction/source.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { crawler, creature, mira, sheetIntent, sheetSpell, spellRecord, CLERIC } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { EncounterSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { AppRoutes } from "src/app/router.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { ITEM_LISTS, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { PlayerEncounter } from "../../PlayerEncounter.js";
import { LiveEncounter } from "./LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const RUN = "11111111-1111-4111-8111-111111111111";
const campaign = testCampaign();
const player = testUser({ id: 2, isGm: false });
const encounter: CurrentEncounterDTO = {
  id: 7, system: "dnd5e", campaignId: campaign.id, name: "Ford", description: "", location: "", difficulty: "", status: "active", createdAt: "2026-11-01T00:00:00.000Z",
};
const PC = 3, GOBLIN = 4, ORC = 5;

const sheet = (() => {
  // Cleric 7, so that a level 4 slot can stand in for the level 3 one.
  const base = mira({ instanceId: PC, build: build => { build.classes.find(row => row.origin.name === "Cleric")!.level = 7; } });
  return { ...base, context: { ...base.context, campaignId: campaign.id,
    authority: { ...base.context.authority, encounterId: 7, instanceId: PC } } } as PcSheet;
})();
const pc = { ...sheet.entity, controllerRevision: 2, controllerUserIds: [player.id] };
const block = creature([["Longsword", "Melee Attack Roll: +5, reach 5 ft. Hit: 7 (1d8 + 3) Slashing damage."]], { name: "Goblin", templateId: 202 });
const goblin = { ...pc, ...block, role: "creature", controllerUserIds: [] };
const orc = { ...goblin, templateId: 203, name: "Orc" };

const socket = () => fakeSocket("/encounter");
let proposals: ActionProposal[];
let commands: ProposalCommand[];

/** The request as its player sent it: 29 rolled on the Goblin, with the level 3 slot. */
function proposal(changes: Partial<ActionProposal> = {}): ActionProposal {
  const intent = { ...sheetIntent(sheet, { kind: "pcSpell", sourceId: CLERIC, spellId: "fireball" as never },
    { kind: "slot", poolId: "slot:3" as never, marked: false }, { kind: "save", damage: 29, marks: [] }),
  turn: { runId: RUN, turnGeneration: 0, slotId: `actor:${PC}` as never }, actor: { instanceId: PC, templateId: pc.templateId },
  targets: [{ instanceId: GOBLIN, templateId: goblin.templateId }] };
  return { useId: "22222222-2222-4222-8222-222222222222", revision: 1, status: "pending", controllerRevision: pc.controllerRevision, intent, dc: sheet.calculated.spells.find(row => row.id === "fireball" && row.sourceId === CLERIC)!.dc!, castLevel: 3, ...changes };
}

beforeEach(() => {
  installLayoutApis();
  proposals = [];
  commands = [];
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/7", () => json({ encounter })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.get("/api/dnd5e/encounters/7/history", () => json({ encounterId: 7, version: 41, phase: "running", runId: RUN, entries: [], nextCursor: null })),
    http.get("/api/dnd5e/encounters/7/history/:runId/uses/:useId", () => json({ saved: false })),
    http.get("/api/dnd5e/encounters/7/history/:runId/proposals", () => json({ proposals })),
    http.post("/api/dnd5e/encounters/7/history/:runId/proposals", async ({ request }) => {
      if (request.headers.get("Authorization") !== "Bearer test-session-token") return new Response(null, { status: 401 });
      const command = await request.json() as ProposalCommand;
      commands.push(command);
      proposals = command.kind === "withdraw" ? []
        : [proposal({ useId: command.useId, revision: command.revision + 1, status: command.kind === "send" ? "pending" : "returned",
          ...(command.kind === "send" && { intent: command.intent }) })];
      return json({ proposals });
    }),
    http.get("/api/dnd5e/encounters/7/damage-preview", ({ request }) => {
      const query = new URL(request.url).searchParams;
      const member = (instanceId: number) => ({ instanceId, templateId: [pc, goblin, orc][instanceId - PC].templateId });
      return json({ encounterId: 7, version: 41, runId: RUN, source: member(Number(query.get("sourceId"))),
        recipients: query.get("targetIds")!.split(",").map(Number).map(targetId => (
          { recipient: member(targetId), facts: { targetId, status: "known", defenses: [] } })) });
    }),
    http.get("/api/dnd5e/encounters/7/reactions", () => json({ characters: [] })),
    http.get("/api/campaigns/1/current-encounter", () => json({ encounter })),
    http.get("/api/campaigns/1/encounter-history", () => json({ encounters: [] })),
    http.get("/api/campaigns/1/members", () => json({ members: [] })),
    http.get("/api/campaigns/1/party", () => json({ party: [] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, goblin, orc] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [pc] })),
    http.get("/api/dnd5e/effects", () => json([])),
    http.get("/api/dnd5e/effects/suggestions/:id", () => json([])),
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(sheet)),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: state(3, {
    id: 7, version: 41, currentTurn: 0, initiativeOrder: [PC, GOBLIN, ORC], nextInstanceId: 6,
    entityStates: [entity({ instanceId: PC, templateId: pc.templateId, maxHp: 40, currentHp: 33 }),
      entity({ instanceId: GOBLIN, templateId: goblin.templateId, maxHp: 40, currentHp: 40 }),
      entity({ instanceId: ORC, templateId: orc.templateId, maxHp: 40, currentHp: 40, hidden: true })],
  }) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("pc-sheet:watch", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
});
afterEach(() => resetFakeSockets());

const requests = () => socket().emitsOf("encounter:request").map(([request]) => request as EncounterRequest<DnD5eEncounterEvent>);

function open(seat: "gm" | "desktop" | "phone") {
  installMatchMedia(seat === "phone" ? 390 : 1440, { pointer: seat === "phone" ? "coarse" : "fine" });
  const gm = seat === "gm";
  renderWithProviders(<KeyboardShortcutsProvider>
    {gm ? <LiveEncounter campaignId={campaign.id} encounterId={7} system="dnd5e" isGm /> : <PlayerEncounter />}
  </KeyboardShortcutsProvider>, { user: gm ? testUser() : player, campaigns: [campaign],
    route: `/encounter-manager/${campaign.id}${gm ? "/7" : `?sheet=${PC}`}` });
  return userEvent.setup();
}

// jsdom puts the resize handle and every input at (0, 0), so the field takes its focus by keyboard.
async function type(user: ReturnType<typeof userEvent.setup>, field: HTMLElement, text: string) {
  field.focus();
  await user.keyboard(text);
}

const review = () => screen.findByRole("region", { name: "Fireball action" }).then(within);

async function openPending(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /pending/i }));
  await user.click(await screen.findByRole("button", { name: /Review · .*Fireball/ }));
  return review();
}

test("a player sends Fireball from a phone's sheet, waits without spending anything and withdraws", async () => {
  const user = open("phone");
  const sheetView = within(await screen.findByRole("region", { name: "My Sheet" }));
  const use = await sheetView.findByRole("button", { name: "Use" });
  await waitFor(() => expect(use).toBeEnabled());
  await user.click(use);
  await user.click(await screen.findByRole("button", { name: /Fireball.*Cleric/ }));
  const form = await review();
  await user.click(form.getByRole("button", { name: "Change targets" }));
  await user.click(form.getByRole("button", { name: /Goblin/ }));
  await user.click(form.getByRole("button", { name: "Done" }));
  expect(form.queryByRole("button", { name: "Fail" })).toBeNull();
  const send = form.getByRole("button", { name: "Send to GM" });
  expect(send).toBeDisabled();
  await type(user, form.getByLabelText("Fire damage"), "29");
  await user.click(send);
  await screen.findByRole("group", { name: "Fireball request" });
  expect(commands).toMatchObject([{ kind: "send", revision: 0, controllerRevision: 2,
    intent: { targets: [{ instanceId: GOBLIN }], rolls: { kind: "save", damage: 29, marks: [] }, payment: { poolId: "slot:3", marked: false } } }]);
  expect(requests()).toEqual([]);

  await user.click(screen.getByRole("button", { name: "View Fireball" }));
  await user.click(await screen.findByRole("button", { name: "Withdraw" }));
  await waitFor(() => expect(screen.queryByRole("group", { name: "Fireball request" })).toBeNull());
  expect(commands[1]).toEqual({ kind: "withdraw", useId: commands[0].useId, revision: 1 });
});

test.each(["conflict", "lost reply"])("Apply wins a race with Withdraw (%s) and the player sees the result", async failure => {
  const row = proposal();
  proposals = [row];
  server.use(
    http.post("/api/dnd5e/encounters/7/history/:runId/proposals", () => {
      proposals = [];
      return failure === "conflict" ? new Response(null, { status: 409 }) : Response.error();
    }),
    http.get(`/api/dnd5e/encounters/7/history/${RUN}/uses/${row.useId}`, () =>
      json({ saved: true, operationId: "fireball", version: 42, isEffective: true })),
  );
  const user = open("desktop");
  await user.click(await screen.findByRole("button", { name: "View Fireball" }));
  await user.click(await screen.findByRole("button", { name: "Withdraw" }));
  expect(await screen.findByText(/· Applied/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
});

test("only the latest applied request keeps a line, even when an older receipt arrives last", async () => {
  const older = proposal({ useId: "older" }), newer = proposal({ useId: "newer" });
  newer.intent.definition = { ...newer.intent.definition, key: "xphb/bless" };
  proposals = [older, newer];
  let releaseOlder = () => {};
  const held = new Promise<void>(resolve => { releaseOlder = resolve; });
  const receipts: unknown[] = [];
  server.use(
    http.post("/api/dnd5e/encounters/7/history/:runId/proposals", () => {
      proposals = [];
      return new Response(null, { status: 409 });
    }),
    http.get(`/api/dnd5e/encounters/7/history/${RUN}/uses/:useId`, async ({ params }) => {
      if (params.useId === "older") await held;
      receipts.push(params.useId);
      return json({ saved: true, operationId: String(params.useId), version: params.useId === "older" ? 42 : 43, isEffective: true });
    }),
  );
  const user = open("phone");
  await user.click((await screen.findAllByRole("button", { name: /^View / }))[0]);
  await user.click(await screen.findByRole("button", { name: "Withdraw" }));
  await screen.findByText(/· Applied/);
  releaseOlder();
  await waitFor(() => expect(receipts).toEqual(["newer", "older"]));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(screen.getAllByText(/· Applied/).map(line => line.textContent)).toEqual(["Bless · Applied"]);
  await user.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText(/· Applied/)).toBeNull();
});

test("the GM records saves, adds a hidden target and applies the request once with its frozen control revision", async () => {
  proposals = [proposal()];
  const user = open("gm");
  const form = await openPending(user);
  const apply = form.getByRole("button", { name: "Apply" });
  expect(apply).toBeDisabled();
  // The slot and the choice of use belong to the player.
  expect(form.queryByLabelText("Spell slot")).toBeNull();
  expect(form.queryByLabelText("I already used this slot")).toBeNull();
  await user.click(within(form.getByRole("group", { name: /Goblin/ })).getByRole("button", { name: "Fail" }));
  await user.click(form.getByRole("button", { name: "Change targets" }));
  await user.click(form.getByRole("button", { name: /Orc/ }));
  await user.click(form.getByRole("button", { name: "Done" }));
  expect(within(form.getByRole("group", { name: /Goblin/ })).getByRole("button", { name: "Fail" })).toHaveAttribute("aria-pressed", "true");
  await user.click(within(form.getByRole("group", { name: /Orc/ })).getByRole("button", { name: "Pass" }));
  await waitFor(() => expect(apply).toBeEnabled());
  expect(form.getByText("29 damage")).toBeVisible();
  expect(form.getByText("Save halves · 14 damage")).toBeVisible();
  await user.click(apply);
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0].requestedEvents).toMatchObject([{ type: "useAction", values: {
    useId: proposals[0].useId, proposalRevision: 1, controllerRevision: pc.controllerRevision, saveDc: proposals[0].dc,
    saveDefenses: [{ targetId: GOBLIN }, { targetId: ORC }],
    intent: { targets: [{ instanceId: GOBLIN }, { instanceId: ORC }],
      rolls: { kind: "save", damage: 29, marks: [{ instanceId: GOBLIN, mark: "fail" }, { instanceId: ORC, mark: "pass" }] } },
  } }]);
  expect(commands).toEqual([]);
});

test("the GM sees a printed exception to half damage before Apply", async () => {
  proposals = [proposal()];
  const evasive = { ...goblin, traits: [{ name: "Avoidance", description: "This save changes damage." }] };
  server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, evasive, orc] })));
  const user = open("gm");
  const form = await openPending(user);
  await user.click(within(form.getByRole("group", { name: /Goblin/ })).getByRole("button", { name: "Pass" }));
  expect(await form.findByText(/Goblin has Avoidance/)).toBeVisible();
  expect(form.getByRole("button", { name: "Apply" })).toBeDisabled();
  expect(form.queryByText(/14 damage/)).toBeNull();
  expect(requests()).toEqual([]);
});

test("the GM sends a request back with a note and keeps the answers in the private review", async () => {
  proposals = [proposal()];
  const user = open("gm");
  const form = await openPending(user);
  await user.click(within(form.getByRole("group", { name: /Goblin/ })).getByRole("button", { name: "Pass" }));
  await user.click(form.getByRole("button", { name: "Send back" }));
  const note = form.getByRole("textbox");
  expect(note).toHaveAttribute("maxlength", "500");
  await type(user, note, "Check the blast");
  await user.click(form.getByRole("button", { name: "Return to player" }));
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({ kind: "return", revision: 1, note: "Check the blast",
    review: { targets: [{ instanceId: GOBLIN }], rolls: { damage: 29, marks: [{ instanceId: GOBLIN, mark: "pass" }] } } });
  await waitFor(() => expect(screen.queryByRole("region", { name: "Fireball action" })).toBeNull());
  expect(requests()).toEqual([]);
});

test("a returned request is resubmitted under the same use with the current control revision, and a new slot needs a new total", async () => {
  proposals = [proposal({ status: "returned", revision: 2, controllerRevision: 1, note: "Check the blast" })];
  const user = open("desktop");
  expect(await screen.findByRole("group", { name: "Fireball request" })).toHaveTextContent("Check the blast");
  // The sheet opened with the page covers nothing on a wide board; the request opens beside it.
  await user.click(screen.getByRole("button", { name: "Fix Fireball" }));
  const form = await review();
  expect(form.getByLabelText("Fire damage")).toHaveDisplayValue("29");
  await user.selectOptions(form.getByLabelText("Spell slot"), "1");
  expect(form.getByLabelText("Fire damage")).toHaveDisplayValue("");
  await type(user, form.getByLabelText("Fire damage"), "31");
  await user.click(form.getByRole("button", { name: "Send again" }));
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({ kind: "send", useId: "22222222-2222-4222-8222-222222222222", revision: 2, controllerRevision: 2,
    intent: { payment: { marked: false }, rolls: { damage: 31, marks: [] } } });
});

test("a request withdrawn during the GM's review can no longer be applied", async () => {
  proposals = [proposal()];
  const user = open("gm");
  await openPending(user);
  proposals = [];
  act(() => socket().serverEmit(EncounterSocketEvents.PROPOSALS_CHANGED, {}));
  expect(await screen.findByText("This request is no longer open.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  expect(requests()).toEqual([]);
});

test("Use beside a printed action opens it for the creature that is read, on the board selection", async () => {
  const user = open("gm");
  await user.click(await screen.findByRole("button", { name: "Goblin" }));
  await user.click(await screen.findByRole("button", { name: "Use Longsword" }));
  const form = within(await screen.findByRole("region", { name: "Longsword action" }));
  expect(form.getByText(/Goblin ·/)).toBeVisible();
});

/** A board on which Mira already concentrates, or not. */
const joined = (concentrating: boolean, goblinBlock: object = goblin, blessOrc = false) => {
  server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, goblinBlock, orc] })));
  const encounterState = state(3, {
    id: 7, version: 41, currentTurn: 0, initiativeOrder: [PC, GOBLIN, ORC], nextInstanceId: 6,
    entityStates: [entity({ instanceId: PC, templateId: pc.templateId, maxHp: 40, currentHp: 33, isConcentrating: concentrating }),
      entity({ instanceId: GOBLIN, templateId: goblin.templateId, maxHp: 40, currentHp: 40 }),
      entity({ instanceId: ORC, templateId: orc.templateId, maxHp: 40, currentHp: 40, hidden: true })],
  });
  if (blessOrc) {
    const board = rosterState(encounterState);
    encounterState.effects = changeEffects(normalizeEffects(board), board, {
      type: "apply", source: PC, targets: [{ instanceId: ORC }], preset: { name: "Bless", concentration: true },
    })!;
  }
  socket().autoAck("encounter:join", () => ({ success: true, encounterState }));
  return encounterState;
};
const HELD = { source: PC, manual: true, applications: [] };

function lasting(spell: "hold" | "ray", rolls: UseRolls, poolId: string, castLevel: number, changes: Partial<UseIntent> = {}): ActionProposal {
  const row = proposal();
  const intent = { ...sheetIntent(sheet, { kind: "pcSpell", sourceId: CLERIC, spellId: spell as never },
    { kind: "slot", poolId: poolId as never, marked: false }, rolls), turn: row.intent.turn, actor: row.intent.actor, targets: row.intent.targets, ...changes };
  return { ...row, intent, castLevel, dc: rolls.kind === "save" ? row.dc : undefined };
}

async function openFromSheet(user: ReturnType<typeof userEvent.setup>, action: RegExp, region: string, host: "phone" | "desktop" = "phone") {
  const sheetView = within(host === "phone"
    ? await screen.findByRole("region", { name: "My Sheet" })
    : await screen.findByRole("dialog", { name: pc.name }));
  const use = await sheetView.findByRole("button", { name: "Use" });
  await waitFor(() => expect(use).toBeEnabled());
  await user.click(use);
  await user.click(await screen.findByRole("button", { name: action }));
  return within(await screen.findByRole("region", { name: region }));
}

async function choose(user: ReturnType<typeof userEvent.setup>, form: ReturnType<typeof within>, name: RegExp) {
  await user.click(form.getByRole("button", { name: "Change targets" }));
  await user.click(form.getByRole("button", { name }));
  await user.click(form.getByRole("button", { name: "Done" }));
}

test("a player confirms the concentration that Hold Person ends before sending it", async () => {
  joined(true);
  const user = open("phone");
  const form = await openFromSheet(user, /Hold Person.*Cleric/, "Hold Person action");
  await choose(user, form, /Goblin/);
  expect(form.queryByLabelText(/damage/i)).toBeNull();
  expect(form.queryByRole("button", { name: "Fail" })).toBeNull();
  const send = form.getByRole("button", { name: "Send to GM" });
  expect(send).toBeDisabled();
  await user.click(form.getByRole("checkbox", { name: /End .* to cast Hold Person/ }));
  await user.click(send);
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({ kind: "send", intent: { replaces: HELD, rolls: { kind: "save", marks: [] } } });
  expect(requests()).toEqual([]);
});

test.each([
  ["was sent without consent", true, undefined],
  ["names a concentration that has ended", false, HELD],
])("the GM cannot apply a request that %s", async (_, concentrating, replaces) => {
  joined(concentrating);
  proposals = [lasting("hold", { kind: "save", marks: [] }, "slot:2", 2, { replaces })];
  const user = open("gm");
  await user.click(await screen.findByRole("button", { name: /pending/i }));
  await user.click(await screen.findByRole("button", { name: /Review · .*Hold Person/ }));
  const form = within(await screen.findByRole("region", { name: "Hold Person action" }));
  await user.click(within(form.getByRole("group", { name: /Goblin/ })).getByRole("button", { name: "Fail" }));
  expect(form.getByText(/Concentration changed since this was sent/)).toBeVisible();
  expect(form.getByRole("button", { name: "Apply" })).toBeDisabled();
  expect(form.queryByRole("checkbox", { name: /to cast/ })?.hasAttribute("disabled") ?? true).toBe(true);
  expect(form.getByRole("button", { name: "Send back" })).toBeEnabled();
});

test("the GM sees the name of the previous recipient even when its effect ID differs from its board ID", async () => {
  const prior = joined(false, goblin, true);
  const replaces = heldConcentration(prior.effects!, PC);
  expect(replaces.applications[0].recipients).not.toContain(ORC);
  proposals = [lasting("hold", { kind: "save", marks: [] }, "slot:2", 2, { replaces })];
  const user = open("gm");
  await user.click(await screen.findByRole("button", { name: /pending/i }));
  await user.click(await screen.findByRole("button", { name: /Review · .*Hold Person/ }));
  expect(await screen.findByRole("checkbox", { name: /End Bless on Orc .*to cast Hold Person/ })).toBeChecked();
});

test("the GM can return an attack after its chosen slot disappears", async () => {
  proposals = [lasting("ray", { kind: "attack", grade: "miss" }, "slot:9", 9)];
  const user = open("gm");
  await user.click(await screen.findByRole("button", { name: /pending/i }));
  await user.click(await screen.findByRole("button", { name: /Review · .*Ray of Sickness/ }));
  const form = within(await screen.findByRole("region", { name: "Ray of Sickness action" }));
  expect(form.getByRole("button", { name: "Apply" })).toBeDisabled();
  expect(form.getByText(/The chosen slot changed/)).toBeVisible();
  await user.click(form.getByRole("button", { name: "Send back" }));
  await user.click(form.getByRole("button", { name: "Return to player" }));
  await waitFor(() => expect(commands[0]).toMatchObject({ kind: "return", revision: 1 }));
  expect(requests()).toEqual([]);
});

test("the GM applies Hold Person with the submitted consent, a DC and no damage or defenses", async () => {
  joined(true);
  proposals = [lasting("hold", { kind: "save", marks: [] }, "slot:2", 2, { replaces: HELD })];
  const user = open("gm");
  await user.click(await screen.findByRole("button", { name: /pending/i }));
  await user.click(await screen.findByRole("button", { name: /Review · .*Hold Person/ }));
  const form = within(await screen.findByRole("region", { name: "Hold Person action" }));
  expect(form.getByRole("checkbox", { name: /to cast Hold Person/ })).toBeDisabled();
  await user.click(within(form.getByRole("group", { name: /Goblin/ })).getByRole("button", { name: "Fail" }));
  expect(form.getByText("Failed · Paralyzed")).toBeVisible();
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  const [{ values }] = requests()[0].requestedEvents as Extract<DnD5eEncounterEvent, { type: "useAction" }>[];
  expect(values).toMatchObject({ saveDc: proposals[0].dc, proposalRevision: 1, intent: { replaces: HELD } });
  expect(values).not.toHaveProperty("saveDefenses");
});

test.each([["while warded", "Needs a ruling"], ["", "Immune"]])("the GM sees the effect of immunity %s before applying Hold Person", async (conditionNote, result) => {
  joined(false, { ...goblin, conditionImmunities: [{ conditionName: "paralyzed", conditionNote }] });
  proposals = [lasting("hold", { kind: "save", marks: [] }, "slot:2", 2)];
  const user = open("gm");
  await user.click(await screen.findByRole("button", { name: /pending/i }));
  await user.click(await screen.findByRole("button", { name: /Review · .*Hold Person/ }));
  const form = within(await screen.findByRole("region", { name: "Hold Person action" }));
  await user.click(within(form.getByRole("group", { name: /Goblin/ })).getByRole("button", { name: "Fail" }));
  expect(form.getByText(`Failed · ${result}`)).toBeVisible();
  const apply = form.getByRole("button", { name: "Apply" });
  expect(form.getByText(conditionNote ? /Possible immunity to Paralyzed · while warded/ : /Immune to Paralyzed/)).toBeVisible();
  expect(apply.hasAttribute("disabled")).toBe(!!conditionNote);
});

function spareTheDying() {
  const spell = sheetSpell("sacredFlame", "spare", {
    spellId: 511, name: "Spare the Dying", availability: "learned",
    magic: { school: "necromancy", castingUnit: "action", rangeFeet: 15, damage: [] },
    details: {
      castingTime: "1 action", range: "15 feet", duration: "Instantaneous", components: "V, S",
      paragraphs: ["Choose a creature within range that has 0 Hit Points and isn't dead. The creature becomes Stable."],
      higherLevels: ["The range doubles when you reach levels 5 (30 feet), 11 (60 feet), and 17 (120 feet)."],
    },
  });
  const base = mira({ instanceId: PC, build: build => {
    build.classes[0].origin.applied = [pcSpellMark(spell.id, "level", 1, "classLevel")];
    build.spellSources[0].origin = { name: "Cleric", book: "XPHB", catalogId: build.classes[0].origin.catalogId };
    build.playChoices = { actions: { [`spell:${CLERIC}:${spell.id}`]: true } };
    build.spellSources[0].spells.push(spell);
  } });
  const current = { ...base, context: sheet.context };
  server.use(http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(current)));
  const row = proposal();
  const intent = sheetIntent(current, { kind: "pcSpell", sourceId: CLERIC, spellId: spell.id },
    { kind: "none" }, { kind: "stabilize" });
  return { ...row, castLevel: 0, dc: undefined,
    intent: { ...intent, actor: row.intent.actor, turn: row.intent.turn, targets: row.intent.targets } };
}

test("Spare the Dying applies directly to a stable ally without rolls or a slot", async () => {
  spareTheDying();
  const board = joined(false, { ...goblin, role: "pc" });
  Object.assign(board.entityStates[1], { affiliation: "ally", currentHp: 0, stable: true });
  const user = open("phone");
  const form = await openFromSheet(user, /Spare the Dying.*Cleric/, "Spare the Dying action");
  await choose(user, form, /Goblin/);
  expectNoSlot(form);
  expect(form.getByText(/Stable at 0 HP/)).toBeVisible();
  expect(form.getByText(/One creature at 0 HP that isn’t dead.*30 feet/)).toBeVisible();
  expect(form.queryByRole("textbox")).toBeNull();
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(requests()[0]?.requestedEvents).toMatchObject([{ type: "useAction", values: { intent: {
    payment: { kind: "none" }, rolls: { kind: "stabilize" }, targets: [{ instanceId: GOBLIN }],
  } } }]));
  expect(commands).toEqual([]);
});

test.each(["private HP", "a disguise"])("a player can send Spare the Dying without learning eligibility behind %s", async privacy => {
  spareTheDying();
  const board = joined(false);
  board.entityStates[1].affiliation = "ally";
  if (privacy === "a disguise") {
    board.settings = { ...board.settings, visibility: { monsterHp: "exact" } };
    board.entityStates[1].displayName = "Stranger";
  }
  const user = open("phone");
  const form = await openFromSheet(user, /Spare the Dying.*Cleric/, "Spare the Dying action");
  await choose(user, form, privacy === "a disguise" ? /Stranger/ : /Goblin/);
  expect(form.getByText("GM checks eligibility")).toBeVisible();
  expect(form.queryByText(/Stable at 0 HP|40 HP|Orc/)).toBeNull();
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "send", intent: {
    payment: { kind: "none" }, rolls: { kind: "stabilize" }, targets: [{ instanceId: GOBLIN }],
  } }]));
  expect(requests()).toEqual([]);
});

test("the GM can return an ineligible Spare the Dying with a private replacement and no save answers", async () => {
  proposals = [spareTheDying()];
  const user = open("gm");
  await user.click(await screen.findByRole("button", { name: /pending/i }));
  await user.click(await screen.findByRole("button", { name: /Review · .*Spare the Dying/ }));
  const form = within(await screen.findByRole("region", { name: "Spare the Dying action" }));
  expect(form.getByRole("button", { name: "Apply" })).toBeDisabled();
  await user.click(form.getByRole("button", { name: /Remove Goblin/ }));
  await choose(user, form, /Orc/);
  await user.click(form.getByRole("button", { name: "Send back" }));
  await user.click(form.getByRole("button", { name: "Return to player" }));
  await waitFor(() => expect(commands[0]).toMatchObject({ kind: "return", review: {
    targets: [{ instanceId: ORC }], rolls: { kind: "stabilize" },
  } }));
  expect(commands[0].kind === "return" && commands[0].review.rolls).toEqual({ kind: "stabilize" });
});

test("a returned Spare the Dying reopens only the player's target and goes back to the GM", async () => {
  const sent = spareTheDying();
  proposals = [{ ...sent, status: "returned", revision: 2, review: {
    targets: [{ instanceId: ORC, templateId: orc.templateId }], rolls: { kind: "stabilize" },
  } }];
  const user = open("desktop");
  await user.click(await screen.findByRole("button", { name: "Fix Spare the Dying" }));
  const form = within(await screen.findByRole("region", { name: "Spare the Dying action" }));
  expect(form.queryByText(/Orc/)).toBeNull();
  await user.click(form.getByRole("button", { name: "Send again" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "send", revision: 2,
    intent: { rolls: { kind: "stabilize" }, targets: sent.intent.targets } }]));
});

/** Mira's Guidance on the Goblin, whom the player cannot bless without the GM. */
function guidance() {
  const spell = sheetSpell("guidance", "guide", { availability: "learned" });
  const base = mira({ instanceId: PC, build: build => {
    build.classes[0].origin.applied = [pcSpellMark(spell.id, "level", 1, "classLevel")];
    build.spellSources[0].origin = { name: "Cleric", book: "XPHB", catalogId: build.classes[0].origin.catalogId };
    build.playChoices = { actions: { [`spell:${CLERIC}:${spell.id}`]: true } };
    build.spellSources[0].spells.push(spell);
  } });
  const current = { ...base, context: sheet.context };
  server.use(http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(current)));
  const row = proposal();
  const intent = sheetIntent(current, { kind: "pcSpell", sourceId: CLERIC, spellId: spell.id }, { kind: "none" }, { kind: "buff" });
  return { ...row, castLevel: 0, dc: undefined,
    intent: { ...intent, choice: "stealth", actor: row.intent.actor, turn: row.intent.turn, targets: row.intent.targets } };
}

test("a player picks Guidance's skill before it can be sent", async () => {
  guidance();
  joined(false);
  const user = open("phone");
  const form = await openFromSheet(user, /Guidance.*Cleric/, "Guidance action");
  await choose(user, form, /Goblin/);
  const send = form.getByRole("button", { name: "Send to GM" });
  expect(send).toBeDisabled();
  expect(form.getByText("Choose the skill for this cast.")).toBeVisible();
  await user.selectOptions(form.getByRole("combobox", { name: "Skill" }), "Sleight of Hand");
  await user.click(send);
  await waitFor(() => expect(commands).toMatchObject([{ kind: "send", intent: {
    choice: "sleight of hand", targets: [{ instanceId: GOBLIN }],
  } }]));
});

test("a returned Guidance keeps its skill and target while the player changes the skill", async () => {
  const sent = guidance();
  proposals = [{ ...sent, status: "returned", revision: 2 }];
  const user = open("desktop");
  await user.click(await screen.findByRole("button", { name: "Fix Guidance" }));
  const form = within(await screen.findByRole("region", { name: "Guidance action" }));
  const skill = form.getByRole("combobox", { name: "Skill" });
  expect(skill).toHaveDisplayValue("Stealth");
  await user.selectOptions(skill, "Arcana");
  await user.click(form.getByRole("button", { name: "Send again" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "send", revision: 2,
    intent: { choice: "arcana", targets: sent.intent.targets } }]));
});

test("the GM reads the chosen skill and applies it unchanged", async () => {
  proposals = [guidance()];
  joined(false);
  const user = open("gm");
  await user.click(await screen.findByRole("button", { name: /pending/i }));
  await user.click(await screen.findByRole("button", { name: /Review · .*Guidance/ }));
  const form = within(await screen.findByRole("region", { name: "Guidance action" }));
  expect(form.getByText("Stealth")).toBeVisible();
  expect(form.queryByRole("combobox", { name: "Skill" })).toBeNull();
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(requests()[0]?.requestedEvents).toMatchObject([{ type: "useAction",
    values: { proposalRevision: 1, intent: { choice: "stealth" } } }]));
});

function withSpell(key: "fireBolt" | "sacredFlame" | "massWord" | "scorchingRay" | "eldritchBlast", spent = {}) {
  const spell = sheetSpell(key, key);
  const base = mira({ instanceId: PC, spent, build: build => {
    build.spellSources[0].spells.push(spell);
    build.playChoices = { actions: { [`spell:${CLERIC}:${spell.id}`]: true } };
  } });
  const current = { ...base, context: sheet.context };
  server.use(http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(current)));
  return { current, spell };
}

function expectNoSlot(form: ReturnType<typeof within>) {
  expect(form.queryByLabelText(/slot/i)).toBeNull();
  expect(form.queryByText(/slot/i)).toBeNull();
  expect(form.queryByRole("checkbox")).toBeNull();
}

test("Fire Bolt goes to the GM without a slot in either review or the waiting dialog", async () => {
  withSpell("fireBolt");
  const { user } = fullSheet();
  await user.click(await screen.findByRole("button", { name: "Use in encounter: Fire Bolt" }));
  const form = within(await screen.findByRole("region", { name: "Fire Bolt action" }));
  await choose(user, form, /Goblin/);
  await user.click(form.getByRole("button", { name: "Hit" }));
  await type(user, form.getByLabelText("fire damage"), "8");
  expectNoSlot(form);
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await user.click(await screen.findByRole("button", { name: "View Fire Bolt" }));
  expectNoSlot(within(await screen.findByRole("region", { name: "Fire Bolt action" })));
  expect(commands).toMatchObject([{ kind: "send", intent: {
    payment: { kind: "none" }, rolls: { kind: "attack", grade: "hit", damage: { totals: [8] } },
  } }]);
  expect(requests()).toEqual([]);
});

function sacredFlame() {
  const { current, spell } = withSpell("sacredFlame");
  const row = proposal();
  const intent = sheetIntent(current, { kind: "pcSpell", sourceId: CLERIC, spellId: spell.id },
    { kind: "none" }, { kind: "save", damage: 7, marks: [] });
  return { ...row, castLevel: 0, dc: current.calculated.spells.find(item => item.id === spell.id)!.dc!,
    intent: { ...intent, actor: row.intent.actor, turn: row.intent.turn, targets: row.intent.targets } };
}

test("a returned Sacred Flame keeps the damage editable and leaves saves to the GM", async () => {
  proposals = [{ ...sacredFlame(), status: "returned", revision: 2 }];
  const user = open("desktop");
  await user.click(await screen.findByRole("button", { name: "Fix Sacred Flame" }));
  const form = within(await screen.findByRole("region", { name: "Sacred Flame action" }));
  expectNoSlot(form);
  expect(form.queryByRole("button", { name: "Pass" })).toBeNull();
  expect(form.queryByText(/Orc|Save [+-]/)).toBeNull();
  const damage = form.getByLabelText("Radiant damage");
  expect(damage).toHaveDisplayValue("7");
  await type(user, damage, "{End}{Backspace}8");
  await user.click(form.getByRole("button", { name: "Send again" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "send", revision: 2,
    intent: { payment: { kind: "none" }, rolls: { damage: 8, marks: [] } } }]));
});

test("the GM can apply a successful Sacred Flame save for zero damage even with Evasion", async () => {
  joined(false, { ...goblin, traits: [{ name: "Evasion", description: "Evasion" }] });
  proposals = [sacredFlame()];
  const user = open("gm");
  await user.click(await screen.findByRole("button", { name: /pending/i }));
  await user.click(await screen.findByRole("button", { name: /Review · .*Sacred Flame/ }));
  const form = within(await screen.findByRole("region", { name: "Sacred Flame action" }));
  expectNoSlot(form);
  await user.click(form.getByRole("button", { name: "Pass" }));
  expect(form.getByText(/Saved · no damage/)).toBeVisible();
  const apply = form.getByRole("button", { name: "Apply" });
  await waitFor(() => expect(apply).toBeEnabled());
  await user.click(apply);
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0].requestedEvents).toMatchObject([{ type: "useAction", values: {
    proposalRevision: 1, saveDefenses: [{ targetId: GOBLIN }],
    intent: { payment: { kind: "none" }, rolls: { marks: [{ instanceId: GOBLIN, mark: "pass" }] } },
  } }]);
});

async function mixedHealing() {
  withSpell("massWord");
  const board = joined(false);
  board.entityStates[1] = { ...board.entityStates[1], affiliation: "ally", currentHp: 21 };
  board.entityStates[2] = { ...board.entityStates[2], hidden: false, affiliation: "enemy" };
  const user = open("phone");
  const form = await openFromSheet(user, /Mass Healing Word.*Cleric/, "Mass Healing Word action");
  await user.click(form.getByRole("button", { name: "Change targets" }));
  await user.click(form.getByRole("button", { name: "Clear all" }));
  for (const name of [/Mira/, /Goblin/, /Orc/]) await user.click(form.getByRole("button", { name }));
  await user.click(form.getByRole("button", { name: "Done" }));
  await type(user, form.getByLabelText("Healing"), "9");
  expect(form.queryByRole("button", { name: "Apply" })).toBeNull();
  const send = form.getByRole("button", { name: "Send to GM" });
  expect(send).toBeEnabled();
  return { user, form, send };
}

test("Mass Healing Word with an enemy goes to the GM with the player's earlier slot mark", async () => {
  const { user, form, send } = await mixedHealing();
  await user.click(form.getByRole("checkbox", { name: "I already used this slot" }));
  await user.click(send);
  await waitFor(() => expect(commands).toMatchObject([{ kind: "send", intent: {
    payment: { kind: "slot", poolId: "slot:3", marked: true }, rolls: { kind: "heal", total: 9 },
    targets: [{ instanceId: PC }, { instanceId: GOBLIN }, { instanceId: ORC }],
  } }]));
  expect(requests()).toEqual([]);
});

test("removing the enemy lets the player apply one healing total with individual HP caps and private NPC HP", async () => {
  const { user, form } = await mixedHealing();
  await user.click(form.getByRole("button", { name: /Remove Orc/ }));
  expect(form.getByText(/\+7 HP · 33 → 40/)).toBeVisible();
  expect(form.queryByText(/21 →|→ 30/)).toBeNull();
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0].requestedEvents).toMatchObject([{ type: "useAction", values: { intent: {
    payment: { kind: "slot", poolId: "slot:3", marked: false }, rolls: { kind: "heal", total: 9 },
    targets: [{ instanceId: PC }, { instanceId: GOBLIN }],
  } } }]);
});

test("a phone divides Mass Heal between allies, one labelled amount each, and says what is left", async () => {
  spellDefinition("xphb/mass-heal")!.text = spellRecordText(spellRecord("massHeal"));
  const spell = sheetSpell("massHeal", "massHeal", { availability: "preparable" });
  const base = mira({ instanceId: PC, build: build => {
    const owner = build.classes.find(row => row.origin.name === "Cleric")!;
    owner.level = 17;
    owner.origin.applied = [pcSpellMark(spell.id, "level", 17, "classLevel")];
    build.spellSources[0].origin = { name: "Cleric", book: "XPHB", catalogId: owner.origin.catalogId };
    build.spellSources[0].spells = [spell];
    build.playChoices = { actions: { [`spell:${CLERIC}:${spell.id}`]: true } };
  } });
  const current = { ...projectPcSheet({ entity: base.entity, build: base.build, revisions: base.revisions, context: sheet.context,
    play: { ...base.play, preparedSpellIds: [spell.id] } }), featureCatalog: base.featureCatalog };
  server.use(http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(current)));
  const board = joined(false);
  board.entityStates[1] = { ...board.entityStates[1], affiliation: "ally", currentHp: 21 };
  const user = open("phone");
  const form = await openFromSheet(user, /Mass Heal.*Cleric/, "Mass Heal action");
  await user.click(form.getByRole("button", { name: "Change targets" }));
  await user.click(form.getByRole("button", { name: "Clear all" }));
  for (const name of [/Mira/, /Goblin/]) await user.click(form.getByRole("button", { name }));
  await user.click(form.getByRole("button", { name: "Done" }));
  await type(user, form.getByLabelText("Healing for Mira"), "650");
  expect(form.getByText(/50 left/)).toBeVisible();
  // Every chosen target needs its own amount.
  expect(form.getByRole("button", { name: "Apply" })).toBeDisabled();
  await type(user, form.getByLabelText("Healing for Goblin"), "60");
  expect(form.getByText(/10 too many/)).toBeVisible();
  expect(form.getByRole("button", { name: "Apply" })).toBeDisabled();
  await user.clear(form.getByLabelText("Healing for Goblin"));
  await type(user, form.getByLabelText("Healing for Goblin"), "30");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0].requestedEvents).toMatchObject([{ type: "useAction", values: { intent: {
    rolls: { kind: "heal", amounts: [{ instanceId: PC, amount: 650 }, { instanceId: GOBLIN, amount: 30 }] },
  } } }]);
});

test("a player enters a Ray of Sickness hit with its damage and sends it", async () => {
  const user = open("phone");
  const form = await openFromSheet(user, /Ray of Sickness.*Cleric/, "Ray of Sickness action");
  await choose(user, form, /Goblin/);
  const send = form.getByRole("button", { name: "Send to GM" });
  expect(send).toBeDisabled();
  await user.click(form.getByRole("button", { name: "Hit" }));
  expect(send).toBeDisabled();
  await type(user, form.getByLabelText("poison damage"), "9");
  await user.click(send);
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({ kind: "send", intent: { rolls: { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [9] } } } });
  expect(requests()).toEqual([]);
});

test.each([["Hit", true], ["Miss", false]])("the GM settles a Ray of Sickness request as a %s", async (grade, hit) => {
  proposals = [lasting("ray", { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [9] } }, "slot:1", 1)];
  const user = open("gm");
  await user.click(await screen.findByRole("button", { name: /pending/i }));
  await user.click(await screen.findByRole("button", { name: /Review · .*Ray of Sickness/ }));
  const form = within(await screen.findByRole("region", { name: "Ray of Sickness action" }));
  expect(form.getByLabelText("poison damage")).toHaveDisplayValue("9");
  await user.click(form.getByRole("button", { name: grade }));
  if (hit) await user.click(form.getByRole("button", { name: grade }));
  expect(!!form.queryByLabelText("poison damage")).toBe(hit);
  const apply = form.getByRole("button", { name: "Apply" });
  await waitFor(() => expect(apply).toBeEnabled());
  await user.click(apply);
  await waitFor(() => expect(requests()).toHaveLength(1));
  const [{ values }] = requests()[0].requestedEvents as Extract<DnD5eEncounterEvent, { type: "useAction" }>[];
  expect(values).toMatchObject({ proposalRevision: 1, intent: { rolls: { grade: grade.toLowerCase() } } });
  expect("defenses" in values).toBe(hit);
});

test("the GM resolves a Carrion Crawler's tentacles from its stat block", async () => {
  joined(false, { ...goblin, ...crawler(), templateId: goblin.templateId, name: "Carrion Crawler" });
  const user = open("gm");
  await user.click(await screen.findByRole("button", { name: "Carrion Crawler" }));
  await user.click(await screen.findByRole("button", { name: "Use Paralyzing Tentacles" }));
  const form = within(await screen.findByRole("region", { name: "Paralyzing Tentacles action" }));
  expect(form.getByText(/CON save · DC 12 · Up to 1 creature/)).toBeVisible();
  expect(form.queryByLabelText(/damage/i)).toBeNull();
});

test("a player applies Bless to their own side directly, after confirming the concentration it ends", async () => {
  joined(true);
  const user = open("desktop");
  const form = await openFromSheet(user, /Bless.*Cleric/, "Bless action", "desktop");
  await choose(user, form, /Mira/);
  expect(form.getByText(/adds 1d4 to its attack rolls and saving throws/)).toBeVisible();
  const apply = form.getByRole("button", { name: "Apply" });
  expect(apply).toBeDisabled();
  await user.click(form.getByRole("checkbox", { name: /to cast Bless/ }));
  expect(form.getByText("Apply uses a level 1 slot.")).toBeVisible();
  await user.click(form.getByRole("checkbox", { name: "I already used this slot" }));
  expect(form.getByText("Already marked on your sheet.")).toBeVisible();
  await user.click(apply);
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0].requestedEvents).toMatchObject([{ type: "useAction",
    values: { intent: { replaces: HELD, payment: { marked: true }, rolls: { kind: "buff" }, targets: [{ instanceId: PC }] } } }]);
  expect(commands).toEqual([]);
});

test("Bless on an enemy goes to the GM", async () => {
  const user = open("phone");
  const form = await openFromSheet(user, /Bless.*Cleric/, "Bless action");
  await choose(user, form, /Goblin/);
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({ kind: "send", intent: { rolls: { kind: "buff" }, targets: [{ instanceId: GOBLIN }] } });
  expect(requests()).toEqual([]);
});

function fullSheet(tab = "play") {
  installMatchMedia(390, { pointer: "coarse" });
  server.use(
    http.get("/api/campaigns", () => json({ campaigns: [campaign] })),
    http.get("/api/dnd5e/entities/mine/:id", () => json({ entity: pc })),
    http.get(ITEM_LISTS, () => json({ items: [] })),
    http.get("/api/dnd5e/pc-options/:id", () => json({ message: "Not found" }, 404)),
  );
  const route = `/compendium?entity=${pc.templateId}&tab=${tab}&view=mine`;
  renderWithProviders(<><AppRoutes /><RouterProbe /></>, { user: player, campaigns: [campaign], route });
  return { user: userEvent.setup(), route };
}

test("the full sheet opens the actor on the current board once, even after Back and Forward", async () => {
  const { user, route } = fullSheet();
  const use = await screen.findByRole("button", { name: "Use in encounter" });
  use.focus();
  await user.keyboard("{Enter}");
  await user.click(await screen.findByRole("button", { name: /Fireball.*Cleric/ }));
  const form = await review();
  expect(currentUrl()).toBe(`/encounter-manager/${campaign.id}`);
  await user.click(form.getByRole("button", { name: "Close action" }));
  await go(-1);
  await waitFor(() => expect(currentUrl()).toBe(route));
  await go(1);
  await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${campaign.id}`));
  expect(screen.queryByRole("region", { name: /Use a spell or ability|Fireball action/ })).toBeNull();
  expect(commands).toEqual([]);
  expect(requests()).toEqual([]);
});

test("the full sheet cannot launch on another copy when the bound PC leaves", async () => {
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: state(1, {
    id: 7, version: 41, currentTurn: 0, initiativeOrder: [6], nextInstanceId: 7,
    entityStates: [entity({ instanceId: 6, templateId: pc.templateId })],
  }) }));
  const { user } = fullSheet();
  await user.click(await screen.findByRole("button", { name: "Use in encounter" }));
  expect(await screen.findByText(/no longer act in this encounter/i)).toBeVisible();
  expect(screen.queryByRole("region", { name: "Use a spell or ability" })).toBeNull();
  expect(requests()).toEqual([]);
});

test("a spell on the full sheet reaches its own review without casting or guessing another slot", async () => {
  const { user } = fullSheet("spells");
  await user.click(await screen.findByRole("button", { name: "Use in encounter: Fireball" }));
  const form = await review();
  expect(form.getByRole("option", { name: /Level 3 spell slots/, selected: true })).toBeInTheDocument();
  expect(form.getByRole("checkbox", { name: "I already used this slot" })).not.toBeChecked();
  expect(form.getByRole("button", { name: "Send to GM" })).toBeDisabled();
  expect(commands).toEqual([]);
  expect(requests()).toEqual([]);
});

test("a phone sends independent beams with a corrected roll, a signed attack total and no slot", async () => {
  withSpell("eldritchBlast");
  const user = open("phone");
  const form = await openFromSheet(user, /Eldritch Blast.*Cleric/, "Eldritch Blast action");
  await choose(user, form, /Goblin/);
  expectNoSlot(form);
  const first = within(form.getByRole("group", { name: "Beam 1" }));
  const second = within(form.getByRole("group", { name: "Beam 2" }));
  await user.click(first.getByRole("button", { name: "Hit" }));
  await type(user, first.getByLabelText("Beam 1 damage"), "7");
  await user.click(first.getByRole("button", { name: "Roll Beam 1 attack" }));
  expect(first.queryByLabelText("Beam 1 damage")).toBeNull();
  await user.clear(first.getByLabelText("Beam 1 attack total"));
  await user.click(first.getByRole("button", { name: "Critical" }));
  expect(first.getByText("2d10")).toBeVisible();
  const damage = first.getByLabelText("Beam 1 damage");
  expect(damage).toHaveValue("");
  await user.click(first.getByRole("button", { name: "Roll Beam 1 damage" }));
  expect(damage).not.toHaveValue("");
  await user.clear(damage);
  await type(user, damage, "17");
  await user.click(second.getByRole("button", { name: "Miss" }));
  const send = form.getByRole("button", { name: "Send to GM" });
  await type(user, second.getByLabelText("Beam 2 attack total"), "-");
  expect(send).toBeDisabled();
  await user.keyboard("1");
  await user.click(send);
  await waitFor(() => expect(commands).toHaveLength(1));
  const sent = commands[0];
  expect(sent.kind === "send" && sent.intent.rolls).toEqual({ kind: "attacks", attacks: [
    { instanceId: GOBLIN, grade: "critical", damage: 17 }, { instanceId: GOBLIN, grade: "miss", attackTotal: -1 },
  ] });
});

test("changing slot adds a ray without changing earlier rolls and an earlier mark works at zero", async () => {
  withSpell("scorchingRay", { "slot:2": 3 });
  const user = open("phone");
  const form = await openFromSheet(user, /Scorching Ray.*Cleric/, "Scorching Ray action");
  await choose(user, form, /Goblin/);
  const slot = form.getByLabelText("Spell slot");
  await user.selectOptions(slot, "0");
  await user.click(form.getByLabelText("I already used this slot"));
  await user.click(form.getAllByRole("button", { name: "Hit" })[0]);
  await type(user, form.getByLabelText("Ray 1 damage"), "9");
  for (const miss of form.getAllByRole("button", { name: "Miss" }).slice(1)) await user.click(miss);
  await user.selectOptions(slot, "1");
  expect(form.getByLabelText("Ray 4 attack total")).toHaveValue("");
  expect(form.getByText("2d6")).toBeVisible();
  expect(form.getByLabelText("I already used this slot")).not.toBeChecked();
  const send = form.getByRole("button", { name: "Send to GM" });
  expect(send).toBeDisabled();
  await user.selectOptions(slot, "0");
  expect(send).toBeDisabled();
  await user.click(form.getByLabelText("I already used this slot"));
  await user.click(send);
  await waitFor(() => expect(commands).toMatchObject([{ kind: "send", intent: {
    payment: { poolId: "slot:2", marked: true }, rolls: { attacks: [{ damage: 9 }, { grade: "miss" }, { grade: "miss" }] },
  } }]));
});

function rays(): ActionProposal {
  const { current, spell } = withSpell("scorchingRay");
  const row = proposal();
  const intent = sheetIntent(current, { kind: "pcSpell", sourceId: CLERIC, spellId: spell.id },
    { kind: "slot", poolId: "slot:2" as never, marked: false }, { kind: "attacks", attacks: [
      { instanceId: GOBLIN, grade: "hit", attackTotal: 19, damage: 8 },
      { instanceId: GOBLIN, grade: "miss" },
      { instanceId: GOBLIN, grade: "critical", damage: 16 },
    ] });
  return { ...row, castLevel: 2, dc: undefined,
    intent: { ...intent, actor: row.intent.actor, turn: row.intent.turn, targets: row.intent.targets } };
}

async function reviewRays() {
  const user = open("gm");
  await user.click(await screen.findByRole("button", { name: /pending/i }));
  await user.click(await screen.findByRole("button", { name: /Review · .*Scorching Ray/ }));
  const form = within(await screen.findByRole("region", { name: "Scorching Ray action" }));
  expect(form.queryByLabelText("Spell slot")).toBeNull();
  return { user, form };
}

test("the GM can reassign a later ray before applying two hits that drop the original target", async () => {
  const row = rays();
  row.intent.rolls = { kind: "attacks", attacks: [
    { instanceId: GOBLIN, grade: "critical", damage: 22 }, { instanceId: GOBLIN, grade: "critical", damage: 18 },
    { instanceId: GOBLIN, grade: "miss" },
  ] };
  proposals = [row];
  const { user, form } = await reviewRays();
  expect(await form.findByText(/Ray 3 targets a creature at 0 HP/)).toBeVisible();
  const apply = form.getByRole("button", { name: "Apply" });
  expect(apply).toBeDisabled();
  await choose(user, form, /Orc/);
  await user.selectOptions(form.getByLabelText("Ray 3 target"), String(ORC));
  await waitFor(() => expect(apply).toBeEnabled());
});

test("the GM can privately reassign a miss and keep the other rays in order on return", async () => {
  proposals = [rays()];
  const { user, form } = await reviewRays();
  await choose(user, form, /Orc/);
  expect(form.getByRole("button", { name: "Apply" })).toBeDisabled();
  await user.selectOptions(form.getByLabelText("Ray 2 target"), String(ORC));
  await user.click(form.getByRole("button", { name: "Send back" }));
  await user.click(form.getByRole("button", { name: "Return to player" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "return", review: {
    targets: [{ instanceId: GOBLIN }, { instanceId: ORC }], rolls: { attacks: [
      { instanceId: GOBLIN, attackTotal: 19, damage: 8 }, { instanceId: ORC, grade: "miss" }, { instanceId: GOBLIN, damage: 16 },
    ] },
  } }]));
});

test("the GM reopens private corrections and sends defenses for each hit, skipping the miss", async () => {
  const row = rays();
  proposals = [{ ...row, review: { targets: [...row.intent.targets, { instanceId: ORC, templateId: orc.templateId }],
    rolls: { kind: "attacks", attacks: [
      { instanceId: ORC, grade: "hit", damage: 6 }, { instanceId: GOBLIN, grade: "miss" }, { instanceId: ORC, grade: "critical", damage: 17 },
    ] } } }];
  const { user, form } = await reviewRays();
  expect(await form.findByText("6 damage")).toBeVisible();
  expect(form.getByText("17 damage")).toBeVisible();
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0].requestedEvents).toMatchObject([{ type: "useAction", values: {
    attackDefenses: [{ targetId: ORC }, { targetId: ORC }], intent: { rolls: proposals[0].review!.rolls },
  } }]);
});

test("removing a recipient requires reassigning its rays and an all-miss cast sends empty defenses", async () => {
  proposals = [rays()];
  const { user, form } = await reviewRays();
  await choose(user, form, /Orc/);
  await user.selectOptions(form.getByLabelText("Ray 1 target"), String(ORC));
  await user.click(form.getByRole("button", { name: /Remove Orc/ }));
  const apply = form.getByRole("button", { name: "Apply" });
  expect(apply).toBeDisabled();
  expect(form.getByLabelText("Ray 1 target")).toHaveValue("");
  expect(form.getByLabelText("Ray 3 damage")).toHaveValue("16");
  await user.selectOptions(form.getByLabelText("Ray 1 target"), String(GOBLIN));
  for (const miss of form.getAllByRole("button", { name: "Miss" })) await user.click(miss);
  await user.click(apply);
  await waitFor(() => expect(requests()).toHaveLength(1));
  const [event] = requests()[0].requestedEvents;
  expect(event.type === "useAction" && event.values.attackDefenses).toEqual([]);
  expect(event.type === "useAction" && event.values.intent.rolls).toEqual({ kind: "attacks", attacks: [
    { instanceId: GOBLIN, grade: "miss", attackTotal: 19 }, { instanceId: GOBLIN, grade: "miss" }, { instanceId: GOBLIN, grade: "miss" },
  ] });
});

test("Vicious Mockery changes only the first beam and can be canceled without changing a physical result", async () => {
  withSpell("eldritchBlast");
  const encounter = joined(false);
  const board = rosterState(encounter);
  encounter.effects = changeEffects(normalizeEffects(board), board, {
    type: "apply", source: GOBLIN, targets: [{ instanceId: PC }], preset: { name: "A cruel joke" },
    cast: { name: "viciousMockery", printing: "revised" },
  })!;
  const user = open("phone");
  const form = await openFromSheet(user, /Eldritch Blast.*Cleric/, "Eldritch Blast action");
  await choose(user, form, /Goblin/);
  const first = within(form.getByRole("group", { name: "Beam 1" }));
  const second = within(form.getByRole("group", { name: "Beam 2" }));
  expect(first.getByText(/Lower of 2d20/)).toBeVisible();
  expect(second.queryByText(/Lower of 2d20/)).toBeNull();
  await user.click(first.getByRole("button", { name: "Miss" }));
  await user.click(form.getByRole("checkbox", { name: /Advantage cancels/ }));
  expect(first.queryByText(/Lower of 2d20/)).toBeNull();
  expect(first.getByRole("button", { name: "Miss" })).toHaveAttribute("aria-pressed", "true");
});

test("the first attack against each guided target gets Advantage, even after an earlier ray misses another target", async () => {
  proposals = [rays()];
  const encounter = joined(false);
  const board = rosterState(encounter);
  for (const instanceId of [GOBLIN, ORC]) {
    encounter.effects = changeEffects(encounter.effects ?? normalizeEffects(board), board, {
      type: "apply", source: PC, targets: [{ instanceId }], preset: { name: "A glimmer" },
      cast: { name: "guidingBolt", printing: "revised" },
    })!;
  }
  const { user, form } = await reviewRays();
  const ray = (n: number) => within(form.getByRole("group", { name: "Ray " + n }));
  expect(ray(1).getByText(/Higher of 2d20/)).toBeVisible();
  expect(ray(2).queryByText(/Higher of 2d20/)).toBeNull();
  await choose(user, form, /Orc/);
  await user.selectOptions(form.getByLabelText("Ray 1 target"), String(ORC));
  expect(ray(1).getByText(/Higher of 2d20/)).toBeVisible();
  expect(ray(2).getByText(/Higher of 2d20/)).toBeVisible();
  expect(ray(3).queryByText(/Higher of 2d20/)).toBeNull();
  await user.click(ray(2).getByRole("checkbox", { name: /Disadvantage cancels/ }));
  expect(ray(2).getByText(/^1d20/)).toBeVisible();
  expect(ray(2).getByRole("button", { name: "Miss" })).toHaveAttribute("aria-pressed", "true");
  expect(ray(1).getByText(/Higher of 2d20/)).toBeVisible();
});

test("the first target keeps a physical attack note and cancellation, removing it clears both", async () => {
  withSpell("fireBolt");
  const encounter = joined(false);
  const board = rosterState(encounter);
  encounter.effects = changeEffects(normalizeEffects(board), board, {
    type: "apply", source: GOBLIN, targets: [{ instanceId: PC }], preset: { name: "A cruel joke" },
    cast: { name: "viciousMockery", printing: "revised" },
  })!;
  const user = open("phone");
  const form = await openFromSheet(user, /Fire Bolt.*Cleric/, "Fire Bolt action");
  const cancel = () => form.getByRole("checkbox", { name: /Advantage cancels/ });
  await type(user, form.getByLabelText("Attack total"), "17");
  await user.click(cancel());
  await choose(user, form, /Goblin/);
  expect(form.getByLabelText("Attack total")).toHaveValue("17");
  expect(cancel()).toBeChecked();
  await user.click(form.getByRole("button", { name: /Remove Goblin/ }));
  expect(form.getByLabelText("Attack total")).toHaveValue("");
  expect(cancel()).not.toBeChecked();
});

test("a phone cancels Mockery against a guided recipient without exposing the hidden recipient or rolling on open", async () => {
  withSpell("fireBolt");
  const encounter = joined(false);
  const board = rosterState(encounter);
  encounter.effects = changeEffects(normalizeEffects(board), board, {
    type: "apply", source: GOBLIN, targets: [{ instanceId: PC }], preset: { name: "A cruel joke" },
    cast: { name: "viciousMockery", printing: "revised" },
  })!;
  encounter.effects = changeEffects(encounter.effects, board, {
    type: "apply", source: PC, targets: [{ instanceId: GOBLIN }, { instanceId: ORC }], preset: { name: "A glimmer" },
    cast: { name: "guidingBolt", printing: "revised" },
  })!;
  const user = open("phone");
  const form = await openFromSheet(user, /Fire Bolt.*Cleric/, "Fire Bolt action");
  await choose(user, form, /Goblin/);
  expect(form.getByText(/Guiding Bolt and Vicious Mockery cancel/)).toBeVisible();
  expect(form.getByText(/^1d20/)).toBeVisible();
  expect(form.getByLabelText("Attack total")).toHaveValue("");
  expect(form.queryByText(/Orc/)).toBeNull();
  await user.click(form.getByRole("button", { name: "Miss" }));
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({ kind: "send", intent: { targets: [{ instanceId: GOBLIN }], rolls: { kind: "attack", grade: "miss" } } });
});

function wardTarget(instanceId: number) {
  const encounter = joined(false);
  const board = rosterState(encounter);
  encounter.effects = changeEffects(normalizeEffects(board), board, {
    type: "apply", source: instanceId, targets: [{ instanceId }], preset: { name: "Protection", concentration: true },
    cast: { name: "bladeWard", printing: "revised" },
  })!;
  return encounter.effects.applications[0].id;
}

function hexedGoblin() {
  const encounter = joined(false);
  const board = rosterState(encounter);
  encounter.effects = changeEffects(normalizeEffects(board), board, {
    type: "apply", source: PC, targets: [{ instanceId: GOBLIN }], preset: { name: "Hex", concentration: true },
  })!;
}

test("a phone asks for the Hex die on each beam that hits and clears it when the grade changes", async () => {
  withSpell("eldritchBlast");
  hexedGoblin();
  const user = open("phone");
  const form = await openFromSheet(user, /Eldritch Blast.*Cleric/, "Eldritch Blast action");
  await choose(user, form, /Goblin/);
  const beam = (n: number) => within(form.getByRole("group", { name: "Beam " + n }));
  await user.click(beam(2).getByRole("button", { name: "Miss" }));
  expect(form.queryByLabelText(/Hex damage/)).toBeNull();
  await user.click(beam(1).getByRole("button", { name: "Hit" }));
  await type(user, form.getByLabelText("Beam 1 damage"), "7");
  const send = form.getByRole("button", { name: "Send to GM" });
  expect(send).toBeDisabled();
  await type(user, form.getByLabelText("Beam 1 Hex damage"), "4");
  expect(send).toBeEnabled();
  await user.click(beam(1).getByRole("button", { name: "Critical" }));
  expect(form.getByLabelText("Beam 1 Hex damage")).toHaveValue("");
  await type(user, form.getByLabelText("Beam 1 damage"), "17");
  await type(user, form.getByLabelText("Beam 1 Hex damage"), "11");
  await user.click(send);
  await waitFor(() => expect(commands).toMatchObject([{ kind: "send", intent: { rolls: { attacks: [
    { grade: "critical", damage: 17, hex: 11 }, { grade: "miss" },
  ] } } }]));
});

test("a single attack sends its Hex die beside the spell's own damage", async () => {
  withSpell("fireBolt");
  hexedGoblin();
  const user = open("phone");
  const form = await openFromSheet(user, /Fire Bolt.*Cleric/, "Fire Bolt action");
  await choose(user, form, /Goblin/);
  await user.click(form.getByRole("button", { name: "Hit" }));
  await type(user, form.getByLabelText("fire damage"), "9");
  await type(user, form.getByLabelText("Hex: necrotic damage"), "2");
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "send", intent: { rolls: { damage: { totals: [9] }, hex: 2 } } }]));
});

test("the GM's review drops a Hex die once the target is no longer hexed", async () => {
  const row = rays();
  row.intent.rolls = { kind: "attacks", attacks: [
    { instanceId: GOBLIN, grade: "hit", damage: 5, hex: 3 }, { instanceId: GOBLIN, grade: "miss" }, { instanceId: GOBLIN, grade: "miss" },
  ] };
  proposals = [row];
  const { user, form } = await reviewRays();
  expect(form.queryByLabelText(/Hex damage/)).toBeNull();
  expect(await form.findByText("5 damage")).toBeVisible();
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  const [event] = requests()[0].requestedEvents;
  expect(event.type === "useAction" && event.values.intent.rolls).toMatchObject({ attacks: [{ damage: 5 }, {}, {}] });
  expect(JSON.stringify(event)).not.toContain('"hex"');
});

test("a phone sends the edited final attack total including Blade Ward, even on a miss", async () => {
  withSpell("fireBolt");
  const bladeWard = wardTarget(GOBLIN);
  const user = open("phone");
  const form = await openFromSheet(user, /Fire Bolt.*Cleric/, "Fire Bolt action");
  const total = () => form.getByLabelText("Attack total");
  await type(user, total(), "18");
  await choose(user, form, /Goblin/);
  expect(total()).toHaveValue("");
  expect(form.getByText(/1d20.*− 1d4/)).toBeVisible();
  await user.click(form.getByRole("button", { name: "Roll" }));
  expect(total()).not.toHaveValue("");
  await user.clear(total());
  await type(user, total(), "-1");
  await user.click(form.getByRole("button", { name: "Miss" }));
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "send", intent: {
    rolls: { kind: "attack", grade: "miss", attackTotal: -1, bladeWard },
  } }]));
});

test("the GM rechecks a ray on a private warded target and cannot roll through a possible concentration loss", async () => {
  proposals = [rays()];
  const bladeWard = wardTarget(ORC);
  const { user, form } = await reviewRays();
  await choose(user, form, /Orc/);
  const ray = (n: number) => within(form.getByRole("group", { name: "Ray " + n }));
  for (const i of [1, 2]) await user.selectOptions(form.getByLabelText("Ray " + i + " target"), String(ORC));
  expect(form.getByLabelText("Ray 1 attack total")).toHaveValue("");
  expect(form.queryByLabelText("Ray 1 damage")).toBeNull();
  expect(form.queryByLabelText("Ray 2 attack total")).toBeNull();
  await user.click(ray(1).getByRole("button", { name: "Hit" }));
  expect(ray(2).getByText(/could end Blade Ward/)).toBeVisible();
  expect(form.getByRole("button", { name: "Apply" })).toBeDisabled();
  await user.click(ray(1).getByRole("button", { name: "Miss" }));
  await type(user, form.getByLabelText("Ray 2 attack total"), "11");
  await user.click(ray(2).getByRole("button", { name: "Miss" }));
  await user.click(form.getByRole("button", { name: "Send back" }));
  await user.click(form.getByRole("button", { name: "Return to player" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "return", review: { rolls: { attacks: [
    { instanceId: ORC, bladeWard, grade: "miss" }, { instanceId: ORC, bladeWard, grade: "miss", attackTotal: 11 },
    { instanceId: GOBLIN, grade: "critical", damage: 16 },
  ] } } }]));
});

/** Mira as a Wizard with one prepared level choice, whose stand-in text the definition accepts. */
function withWizardSpell(key: "orb" | "acidArrow" | "vampiricTouch" | "iceKnife" | "kill" | "stun", definitionKey: UseDefinitionKey, level: number) {
  const definition = spellDefinition(definitionKey)!;
  definition.text = spellRecordText(spellRecord(key));
  definition.ordinaryClass!.components = fingerprintOf("V, S", "");
  const spell = sheetSpell(key, key, { availability: "preparable" });
  const base = mira({ instanceId: PC, build: build => {
    const owner = build.classes.find(row => row.origin.name === "Wizard")!;
    owner.level = level;
    // A character stops at level 20.
    if (level > 12) for (const row of build.classes) if (row !== owner) row.level = 1;
    owner.origin.applied = [pcSpellMark(spell.id, "level", level, "classLevel")];
    build.spellSources = [{ ...build.spellSources[1], origin: { name: "Wizard", book: "XPHB", catalogId: owner.origin.catalogId }, spells: [spell] }];
    build.playChoices = { actions: { [`spell:${build.spellSources[0].id}:${spell.id}`]: true } };
  } });
  const current = { ...projectPcSheet({ entity: base.entity, build: base.build, revisions: base.revisions, context: sheet.context,
    play: { ...base.play, preparedSpellIds: [spell.id] } }), featureCatalog: base.featureCatalog };
  server.use(http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(current)));
  return { current, source: { kind: "pcSpell", sourceId: current.build.spellSources[0].id, spellId: spell.id } as const };
}

test("a phone sends a Chromatic Orb with the damage type changed after the roll was entered", async () => {
  withWizardSpell("orb", "xphb/chromatic-orb", 1);
  joined(false);
  const user = open("phone");
  const form = await openFromSheet(user, /Chromatic Orb.*Wizard/, "Chromatic Orb action");
  await choose(user, form, /Goblin/);
  await user.click(form.getByRole("button", { name: "Hit" }));
  await type(user, form.getByLabelText("Damage"), "14");
  expect(form.getByRole("button", { name: "Send to GM" })).toBeDisabled();
  await user.click(form.getByRole("radio", { name: "Fire" }));
  await user.click(form.getByRole("radio", { name: "Cold" }));
  expect(form.getByLabelText("cold damage")).toHaveValue("14");
  // The table needs the faces of a roll made here to see whether the orb leaps.
  await user.click(form.getAllByRole("button", { name: "Roll" }).at(-1)!);
  expect(form.getByText(/^3d8 · d8s: \d, \d, \d$/)).toBeInTheDocument();
  await user.clear(form.getByLabelText("cold damage"));
  await type(user, form.getByLabelText("cold damage"), "14");
  expect(form.queryByText(/d8s:/)).toBeNull();
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({ kind: "send", intent: { choice: "cold", rolls: { kind: "attack", damage: { totals: [14] } } } });
});

test("a phone sends a missed Acid Arrow with the damage to halve", async () => {
  withWizardSpell("acidArrow", "xphb/melfs-acid-arrow", 3);
  joined(false);
  const user = open("phone");
  const form = await openFromSheet(user, /Acid Arrow.*Wizard/, "Melf's Acid Arrow action");
  await choose(user, form, /Goblin/);
  await user.click(form.getByRole("button", { name: "Miss" }));
  const send = form.getByRole("button", { name: "Send to GM" });
  expect(send).toBeDisabled();
  expect(form.getByText("Miss · half damage")).toBeVisible();
  const damage = form.getByLabelText("acid damage before halving");
  await user.click(form.getAllByRole("button", { name: "Roll" }).at(-1)!);
  expect(damage).not.toHaveValue("");
  await user.clear(damage);
  await type(user, damage, "9");
  await user.click(send);
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({ kind: "send", intent: { rolls: { kind: "attack", grade: "miss", damage: { by: "rolled", totals: [9] } } } });
});

async function reviewWizard({ current, source }: ReturnType<typeof withWizardSpell>, castLevel: number, rolls: UseRolls, name: string, changes: Partial<ActionProposal> = {}) {
  const row = proposal();
  const intent = { ...sheetIntent(current, source, { kind: "slot", poolId: `slot:${castLevel}`, marked: false }, rolls),
    turn: row.intent.turn, actor: row.intent.actor, targets: row.intent.targets };
  proposals = [{ ...row, intent, castLevel, dc: undefined, ...changes }];
  const user = open("gm");
  await user.click(await screen.findByRole("button", { name: /pending/i }));
  await user.click(await screen.findByRole("button", { name: new RegExp(`Review · .*${name}`) }));
  return { user, form: within(await screen.findByRole("region", { name: name + " action" })) };
}

test("the GM returns a missed Acid Arrow with its damage corrected", async () => {
  const wizard = withWizardSpell("acidArrow", "xphb/melfs-acid-arrow", 3);
  const { user, form } = await reviewWizard(wizard, 2, { kind: "attack", grade: "miss", damage: { by: "rolled", totals: [9] } }, "Melf's Acid Arrow");
  expect(await form.findByText("Miss · 4 damage")).toBeVisible();
  const damage = form.getByLabelText("acid damage before halving");
  await user.clear(damage);
  await type(user, damage, "11");
  await user.click(form.getByRole("button", { name: "Send back" }));
  await user.click(form.getByRole("button", { name: "Return to player" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "return", review: { rolls: { grade: "miss", damage: { totals: [11] } } } }]));
});

test.each([[false, /Mira regains 5 HP/], [true, /Mira can’t regain HP until Chill Touch ends/]])(
  "the GM reads what a Vampiric Touch gives its caster (under Chill Touch: %s) and can apply it", async (chilled, text) => {
    const wizard = withWizardSpell("vampiricTouch", "xphb/vampiric-touch", 5);
    const encounter = joined(false);
    if (chilled) {
      const board = rosterState(encounter);
      encounter.effects = changeEffects(normalizeEffects(board), board, { type: "apply", source: GOBLIN, targets: [{ instanceId: PC }],
        preset: { name: "Chill", concentration: false }, cast: { name: "chillTouch", printing: "revised" } })!;
    }
    const { form } = await reviewWizard(wizard, 3, { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [11] } }, "Vampiric Touch");
    expect(await form.findByText(text)).toBeVisible();
    await waitFor(() => expect(form.getByRole("button", { name: "Apply" })).toBeEnabled());
  });

const HURLED: UseRolls = { kind: "attackSave", strike: { instanceId: GOBLIN, grade: "hit", attackTotal: 17, damage: 8 }, damage: 9, marks: [] };
const member = (instanceId: number) => ({ instanceId, templateId: [pc, goblin, orc][instanceId - PC].templateId });

/** The request on whatever board the test joined. */
function reviewKnife(changes: Partial<ActionProposal> = {}) {
  const wizard = withWizardSpell("iceKnife", "xphb/ice-knife", 1);
  return reviewWizard(wizard, 1, HURLED, "Ice Knife", { dc: wizard.current.calculated.spells[0].dc, ...changes });
}

test("a phone sends an Ice Knife with its attack and Cold for one target, and never the saves", async () => {
  withWizardSpell("iceKnife", "xphb/ice-knife", 1);
  joined(false);
  const user = open("phone");
  const form = await openFromSheet(user, /Ice Knife.*Wizard/, "Ice Knife action");
  await choose(user, form, /Goblin/);
  const send = form.getByRole("button", { name: "Send to GM" });
  await user.selectOptions(form.getByLabelText("Attack target"), String(GOBLIN));
  await user.click(form.getByRole("button", { name: "Hit" }));
  await type(user, form.getByLabelText("Attack damage"), "8");
  expect(send).toBeDisabled();
  await type(user, form.getByLabelText("Cold damage"), "9");
  expect(form.queryByRole("button", { name: "Fail" })).toBeNull();
  await user.click(send);
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({ kind: "send", intent: { targets: [{ instanceId: GOBLIN }],
    rolls: { kind: "attackSave", strike: { instanceId: GOBLIN, grade: "hit", damage: 8 }, damage: 9, marks: [] } } });
});

test("the GM who takes the attacked creature off an Ice Knife names another and starts its attack afresh", async () => {
  const { user, form } = await reviewKnife();
  const row = (name: RegExp) => within(form.getByRole("group", { name }));
  expect(form.getByLabelText("Attack target")).toHaveValue(String(GOBLIN));
  await choose(user, form, /Orc/);
  // Adding a target leaves the attack where it was.
  expect(form.getByLabelText("Attack target")).toHaveValue(String(GOBLIN));
  expect(form.getByLabelText("Attack damage")).toHaveValue("8");
  expect(form.getByText(/^Attacked · Also saves/).parentElement).toHaveTextContent("Goblin");
  expect(form.getByText(/^Only saves/).parentElement).toHaveTextContent("Orc");
  await user.click(row(/Orc/).getByRole("button", { name: "Fail" }));
  await user.click(form.getByRole("button", { name: /Remove Goblin/ }));
  expect(form.getByLabelText("Attack target")).toHaveValue("");
  expect(form.queryByLabelText("Attack damage")).toBeNull();
  expect(form.getByRole("button", { name: "Apply" })).toBeDisabled();
  await user.selectOptions(form.getByLabelText("Attack target"), String(ORC));
  expect(form.getByLabelText("Attack total")).toHaveValue("");
  await user.click(within(form.getByRole("group", { name: "Attack" })).getByRole("button", { name: "Miss" }));
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0].requestedEvents).toMatchObject([{ type: "useAction", values: { attackDefenses: [], saveDefenses: [{ targetId: ORC }],
    intent: { targets: [{ instanceId: ORC }], rolls: { strike: { instanceId: ORC, grade: "miss" }, damage: 9, marks: [{ instanceId: ORC, mark: "fail" }] } } } }]);
});

test("the GM who moves an Ice Knife's attack to another target rolls it again", async () => {
  wardTarget(ORC);
  const { user, form } = await reviewKnife();
  await choose(user, form, /Orc/);
  await user.selectOptions(form.getByLabelText("Attack target"), String(ORC));
  // Its Blade Ward was there before the attack, so nothing changed.
  expect(form.queryByText(/Blade Ward changed/)).toBeNull();
  expect(form.getByText(/1d20.*− 1d4/)).toBeVisible();
  expect(form.getByLabelText("Attack total")).toHaveValue("");
  expect(form.queryByLabelText("Attack damage")).toBeNull();
  expect(form.getByLabelText("Cold damage")).toHaveValue("9");
  expect(form.getByText(/^Attacked · Also saves/).parentElement).toHaveTextContent("Orc");
});

test.each([
  ["creature", "Dropped by the attack · takes no more", false], ["npc", /drops Goblin, who makes death saves/, true],
])("the GM reads that an Ice Knife drops a %s before it saves, and whether the app can go on", async (role, text, disabled) => {
  const block = { ...goblin, role, settings: { combat: { deathSaves: true } } };
  const encounter = joined(false, block);
  encounter.entityStates[1].currentHp = 8;
  const { user, form } = await reviewKnife();
  await user.click(within(form.getByRole("group", { name: /Goblin/ })).getByRole("button", { name: "Fail" }));
  expect(await form.findByText(/8 damage · Drops before its save/)).toBeVisible();
  expect(form.getByText(text)).toBeVisible();
  await waitFor(() => expect(form.getByRole("button", { name: "Apply" })).toHaveProperty("disabled", disabled));
});

test("the GM reopens their own Ice Knife answers and returns them as they changed them", async () => {
  const { user, form } = await reviewKnife({ review: { targets: [ORC, GOBLIN].map(member), rolls: { kind: "attackSave",
    strike: { instanceId: GOBLIN, grade: "critical", damage: 15 }, damage: 7, marks: [{ instanceId: ORC, mark: "fail" }] } } });
  expect(form.getByLabelText("Attack damage")).toHaveValue("15");
  await user.click(within(form.getByRole("group", { name: /Goblin/ })).getByRole("button", { name: "Pass" }));
  await user.click(form.getByRole("button", { name: "Send back" }));
  await user.click(form.getByRole("button", { name: "Return to player" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "return", review: { targets: [{ instanceId: ORC }, { instanceId: GOBLIN }],
    rolls: { strike: { instanceId: GOBLIN, grade: "critical", damage: 15 }, damage: 7,
      marks: [{ instanceId: ORC, mark: "fail" }, { instanceId: GOBLIN, mark: "pass" }] } } }]));
});

test("a player corrects a returned Ice Knife from their own answers", async () => {
  const wizard = withWizardSpell("iceKnife", "xphb/ice-knife", 1);
  joined(false);
  const row = proposal({ status: "returned", revision: 2, note: "Reroll the Cold", castLevel: 1 });
  proposals = [{ ...row, dc: wizard.current.calculated.spells[0].dc, intent: { ...sheetIntent(wizard.current, wizard.source,
    { kind: "slot", poolId: "slot:1" as never, marked: false }, HURLED), turn: row.intent.turn, actor: row.intent.actor, targets: row.intent.targets } }];
  const user = open("desktop");
  await user.click(await screen.findByRole("button", { name: "Fix Ice Knife" }));
  const form = within(await screen.findByRole("region", { name: "Ice Knife action" }));
  expect(form.getByLabelText("Attack target")).toHaveValue(String(GOBLIN));
  expect(form.getByLabelText("Attack damage")).toHaveValue("8");
  await user.clear(form.getByLabelText("Cold damage"));
  await type(user, form.getByLabelText("Cold damage"), "6");
  await user.click(form.getByRole("button", { name: "Send again" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "send", revision: 2,
    intent: { rolls: { strike: { instanceId: GOBLIN, grade: "hit", attackTotal: 17, damage: 8 }, damage: 6, marks: [] } } }]));
});

/** A level 17 Wizard's Power Word Kill or Stun as the GM reviews it, with the Goblin's current HP. */
async function reviewWord(word: "kill" | "stun", hp: number, block: object = goblin, changes: Partial<ActionProposal> = {}) {
  const wizard = withWizardSpell(word, `xphb/power-word-${word}`, 17);
  const encounter = joined(false, block);
  Object.assign(encounter.entityStates[1], { currentHp: hp, maxHp: 400, tempHp: 50 });
  const spell = wizard.current.calculated.spells[0];
  return { encounter, ...await reviewWizard(wizard, spell.level, { kind: "threshold" }, spell.name, { dc: word === "stun" ? spell.dc : undefined, ...changes }) };
}

test("a phone sends Power Word Kill with its target alone, and both branches in general words", async () => {
  withWizardSpell("kill", "xphb/power-word-kill", 17);
  joined(false);
  const user = open("phone");
  const form = await openFromSheet(user, /Power Word Kill.*Wizard/, "Power Word Kill action");
  await choose(user, form, /Goblin/);
  expect(form.getByText(/At 100 HP or fewer: it dies\. With more: it takes 12d12 Psychic damage/)).toBeVisible();
  expect(form.queryByRole("checkbox", { name: /Goblin/ })).toBeNull();
  expect(form.queryByLabelText("Psychic damage")).toBeNull();
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(commands).toHaveLength(1));
  expect((commands[0] as { intent: UseIntent }).intent.rolls).toEqual({ kind: "threshold" });
});

test("the GM confirms a death for the HP it was read from, and another target asks again", async () => {
  const { user, form } = await reviewWord("kill", 100);
  const apply = form.getByRole("button", { name: "Apply" });
  await user.click(form.getByRole("checkbox", { name: /Goblin has 100 HP, 100 or fewer: it dies outright/ }));
  expect(apply).toBeEnabled();
  await choose(user, form, /Orc/);
  await user.click(form.getByRole("button", { name: /Remove Goblin/ }));
  expect(form.getByRole("checkbox", { name: /Orc has/ })).not.toBeChecked();
  expect(apply).toBeDisabled();
  await user.click(form.getByRole("checkbox", { name: /Orc has/ }));
  await user.click(apply);
  await waitFor(() => expect(requests()).toHaveLength(1));
  const [{ values }] = requests()[0].requestedEvents as Extract<DnD5eEncounterEvent, { type: "useAction" }>[];
  expect(values).toMatchObject({ intent: { targets: [{ instanceId: ORC }], rolls: { kind: "threshold", branch: "atMost" } } });
  expect(values).not.toHaveProperty("defenses");
  expect(values).not.toHaveProperty("saveDc");
});

test("the GM enters Power Word Kill's damage above the limit, and another target clears it", async () => {
  const { user, form } = await reviewWord("kill", 101);
  expect(form.queryByRole("checkbox", { name: /Goblin has/ })).toBeNull();
  await type(user, form.getByLabelText("Psychic damage"), "78");
  expect(await form.findByText("78 damage")).toBeVisible();
  await waitFor(() => expect(form.getByRole("button", { name: "Apply" })).toBeEnabled());
  await choose(user, form, /Orc/);
  await user.click(form.getByRole("button", { name: /Remove Orc/ }));
  expect(form.getByLabelText("Psychic damage")).toHaveValue("");
});

test("the GM reads that a death-save target dies outright before confirming anything", async () => {
  // Damage entered while it still had more than 100 HP changes nothing about that.
  const review: ProposalReview = { targets: [member(GOBLIN)], rolls: { kind: "threshold", branch: "above", damage: 80 } };
  const { form } = await reviewWord("kill", 60, { ...goblin, role: "npc", settings: { combat: { deathSaves: true } } }, { review });
  expect(form.getByText(/makes death saves, but this kills it outright/)).toBeVisible();
  expect(form.queryByRole("checkbox", { name: /Goblin/ })).toBeNull();
  expect(form.getByRole("button", { name: "Apply" })).toBeDisabled();
});

test.each([
  [150, goblin, /it is Stunned/, "Stunned", "atMost"],
  [151, goblin, /only the weaker effect/, /^Speed is 0/, "above"],
  [90, { ...goblin, conditionImmunities: [{ conditionName: "Stunned" }] }, /it is immune, so nothing stays on it/, /Nothing stays on it, and the slot is still spent/, "atMost"],
])("the GM confirms Power Word Stun at %i HP and applies it with the save DC", async (hp, block, label, outcome, branch) => {
  const { user, form } = await reviewWord("stun", hp, block);
  expect(form.getByText(outcome)).toBeVisible();
  await user.click(form.getByRole("checkbox", { name: label }));
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0].requestedEvents).toMatchObject([{ values: { saveDc: expect.any(Number), intent: { rolls: { kind: "threshold", branch } } } }]);
});

test("the GM reopens the branch and damage they kept and returns them", async () => {
  const rolls: UseRolls = { kind: "threshold", branch: "above", damage: 80 };
  const { user, form } = await reviewWord("kill", 200, goblin, { review: { targets: [member(GOBLIN)], rolls } });
  expect(form.getByLabelText("Psychic damage")).toHaveValue("80");
  await user.click(form.getByRole("button", { name: "Send back" }));
  await user.click(form.getByRole("button", { name: "Return to player" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "return", review: { rolls } }]));
});
