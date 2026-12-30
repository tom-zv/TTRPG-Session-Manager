import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { EncounterErrorCode } from "shared/sockets/encounters/errors.js";
import type { CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterRequest } from "shared/sockets/encounters/types.js";
import { creature, mira, WIND_USES } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { effectSlice } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { NERIS_IDS, nerisVoss } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { PlayerEncounter } from "../../PlayerEncounter.js";
import { reactiveNeris, summaryOf } from "../Shared/Reactions/reactionBoard.js";
import { LiveEncounter } from "./LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const campaign = testCampaign();
const player = testUser({ id: 2, isGm: false });
const encounter: CurrentEncounterDTO = {
  id: 7, system: "dnd5e", campaignId: campaign.id, name: "Ford", description: "", location: "", difficulty: "", status: "active", createdAt: "2026-11-01T00:00:00.000Z",
};
const PC = 3, GOBLIN = 4;
type Host = "gm" | "desktop" | "phone";
const HOSTS: Host[] = ["gm", "desktop", "phone"];

const boundTo = (sheet: PcSheet, instanceId = PC) => ({ ...sheet, context: { ...sheet.context, campaignId: campaign.id,
  authority: { ...sheet.context.authority, encounterId: encounter.id, instanceId } } } as PcSheet);
const shown = (build: Partial<PcSheet["build"]> = {}) => boundTo(reactiveNeris(
  { play: { ...nerisVoss.play, spent: { ...nerisVoss.play.spent, [NERIS_IDS.magicalCunningPool]: 0 } } }, { playChoices: {}, ...build }));
const pc = { ...shown().entity, controllerRevision: 0, controllerUserIds: [player.id] };
const goblin = { ...pc, templateId: 202, role: "creature", name: "Goblin", controllerUserIds: [] };

const socket = () => fakeSocket("/encounter");
let sheet: PcSheet;
let commands: PcSheetCommand[];
let member: Partial<ReturnType<typeof entity>>;
let version: number;
let runId: string | null;
let acting: number;
/** What the server says to the next use. `undefined` is no answer. */
let answer: () => unknown;

beforeEach(() => {
  installLayoutApis();
  sheet = shown();
  commands = [];
  member = {};
  version = 41;
  runId = null;
  acting = 1;
  answer = () => ({ success: true });
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/7", () => json({ encounter })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.get("/api/dnd5e/encounters/7/history", () => json({ encounterId: 7, version, phase: "running", runId, entries: [], nextCursor: null })),
    http.get("/api/dnd5e/encounters/7/reactions", () => json({ ...summaryOf(sheet) })),
    http.get("/api/campaigns/1/current-encounter", () => json({ encounter })),
    http.get("/api/campaigns/1/encounter-history", () => json({ encounters: [] })),
    http.get("/api/campaigns/1/members", () => json({ members: [] })),
    http.get("/api/campaigns/1/party", () => json({ party: [] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, goblin] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [pc] })),
    http.get("/api/dnd5e/effects", () => json([])),
    http.get("/api/dnd5e/effects/suggestions/:id", () => json([])),
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(sheet)),
    http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
      commands.push(await request.json() as PcSheetCommand);
      return json(sheet);
    }),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: state(2, {
    id: 7, version, currentTurn: acting, initiativeOrder: [PC, GOBLIN], nextInstanceId: 5,
    entityStates: [entity({ instanceId: PC, templateId: pc.templateId, maxHp: 40, currentHp: 33, ...member }), entity({ instanceId: GOBLIN, templateId: goblin.templateId })],
  }) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("pc-sheet:watch", () => ({ success: true }));
  socket().autoAck("encounter:request", () => answer());
});
afterEach(() => resetFakeSockets());

const requests = () => socket().emitsOf("encounter:request").map(([request]) => request as EncounterRequest<DnD5eEncounterEvent>);
const uses = () => requests().flatMap(({ requestedEvents }) => requestedEvents).filter(event => event.type === "useReaction");
const deliver = (...events: DnD5eEncounterEvent[]) => act(() => socket().serverEmit("encounter:operation", {
  encounterId: 7, operationId: `op-${++version}`, version, createdAt: "2026-12-05T00:00:00.000Z", appliedEvents: events,
}));

async function open(host: Host, ready: string | null = "Fire Bolt") {
  installMatchMedia(host === "phone" ? 390 : 1440, { pointer: host === "phone" ? "coarse" : "fine" });
  const user = userEvent.setup();
  const gm = host === "gm";
  renderWithProviders(<KeyboardShortcutsProvider>
    {gm ? <LiveEncounter campaignId={campaign.id} encounterId={7} system="dnd5e" isGm /> : <PlayerEncounter />}
  </KeyboardShortcutsProvider>, { user: gm ? testUser() : player, campaigns: [campaign], route: `/encounter-manager/${campaign.id}${gm ? "/7" : ""}?sheet=${PC}` });
  const area = host === "phone" ? await screen.findByRole("region", { name: "My Sheet" }) : await screen.findByRole("dialog", { name: pc.name });
  if (ready) await within(area).findByRole("button", { name: ready });
  return { user, area: within(area) };
}
async function startUse(host: Host, spent = {}) {
  runId = "11111111-1111-4111-8111-111111111111";
  acting = 0;
  sheet = { ...boundTo(mira({ spent, instanceId: PC })), entity: pc };
  const { user, area } = await open(host, null);
  const button = await area.findByRole("button", { name: "Use" });
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
  return user;
}

// jsdom puts the resize handle and every input at (0, 0). Focus the field by keyboard
// so the panel splitter does not claim a simulated pointer press intended for the field.
async function enterHealing(user: ReturnType<typeof userEvent.setup>, field: HTMLElement, total: string) {
  field.focus();
  await user.keyboard(total);
  expect(field).toHaveDisplayValue(total);
}

describe.each(HOSTS)("use an action from the quick sheet on %s", host => {
  test("Second Wind targets its owner and sends the use with the entered healing", async () => {
    const user = await startUse(host);
    await user.click(await screen.findByRole("button", { name: /Second Wind.*bonus action/i }));
    const review = within(await screen.findByRole("region", { name: "Second Wind action" }));
    await enterHealing(user, review.getByLabelText("Healing"), "6");
    expect(requests()).toHaveLength(0);
    expect(review.queryByRole("status")?.textContent).toBeUndefined();
    expect(review.getByRole("button", { name: "Apply" })).toBeEnabled();
    await user.click(review.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(requests()).toHaveLength(1));
    expect(requests()[0]).toMatchObject({ baseVersion: 41, requestedEvents: [{ type: "useAction", values: {
      intent: { turn: { runId }, targets: [{ instanceId: PC, templateId: pc.templateId }],
        payment: { kind: "pool", poolId: WIND_USES, marked: false }, rolls: { kind: "heal", total: 6 } },
    } }] });
    expect(commands).toEqual([]);
  });
});

test("a GM can resolve a printed attack on the selection and a miss sends no damage", async () => {
  runId = "11111111-1111-4111-8111-111111111111";
  const block = creature([["Longsword", "Melee Attack Roll: +5, reach 5 ft. Hit: 7 (1d8 + 3) Slashing damage."]],
    { name: goblin.name, templateId: goblin.templateId });
  server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, { ...goblin, ...block }] })));
  const { user } = await open("gm");
  await user.keyboard("{Escape}");
  await user.keyboard("{Control>}");
  await user.click(screen.getByRole("button", { name: pc.name }));
  await user.keyboard("{/Control}");
  await user.click(within(screen.getByRole("group", { name: "Board selection" })).getByRole("button", { name: "Use" }));
  await user.click(await screen.findByRole("button", { name: /Longsword.*action/i }));
  const review = within(await screen.findByRole("region", { name: "Longsword action" }));
  const apply = review.getByRole("button", { name: "Apply" });
  expect(apply).toBeDisabled();
  await user.click(review.getByRole("button", { name: "Roll" }));
  expect(review.getByLabelText("Attack total")).not.toHaveDisplayValue("");
  await user.click(review.getByRole("button", { name: "Miss" }));
  await user.click(review.getByRole("button", { name: /^Remove / }));
  expect(apply).toBeDisabled();
  await user.click(review.getByRole("button", { name: "Change targets" }));
  await user.click(review.getByRole("button", { name: new RegExp(pc.name) }));
  await user.click(review.getByRole("button", { name: "Done" }));
  expect(apply).toBeDisabled();
  await user.click(review.getByRole("button", { name: "Miss" }));
  await user.click(apply);
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0].requestedEvents).toMatchObject([{ type: "useAction", values: { intent: {
    actor: { instanceId: GOBLIN }, targets: [{ instanceId: PC }], rolls: { kind: "attack", grade: "miss" },
  } } }]);
});

test("canceling a rolled draft leaves the sheet and board alone", async () => {
  const user = await startUse("phone");
  await user.click(await screen.findByRole("button", { name: /Second Wind.*bonus action/i }));
  const review = within(await screen.findByRole("region", { name: "Second Wind action" }));
  await user.click(review.getByRole("button", { name: /Roll/ }));
  expect(review.getByLabelText("Healing")).not.toHaveDisplayValue("");
  await user.click(review.getByRole("button", { name: "Close action" }));
  expect(screen.queryByRole("region", { name: "Second Wind action" })).toBeNull();
  expect(requests()).toHaveLength(0);
  expect(commands).toEqual([]);
});

test("a lost answer checks the private receipt before another Apply", async () => {
  const user = await startUse("desktop");
  answer = () => undefined;
  let lookedUp: string | undefined;
  server.use(http.get("/api/dnd5e/encounters/7/history/:runId/uses/:useId", ({ params }) => {
    lookedUp = String(params.useId);
    return json({ saved: true, isEffective: true, operationId: "op", version: 42 });
  }));
  await user.click(await screen.findByRole("button", { name: /Second Wind.*bonus action/i }));
  const review = within(await screen.findByRole("region", { name: "Second Wind action" }));
  await enterHealing(user, review.getByLabelText("Healing"), "6");
  expect(review.queryByRole("status")?.textContent).toBeUndefined();
  expect(review.getByRole("button", { name: "Apply" })).toBeEnabled();
  await user.click(review.getByRole("button", { name: "Apply" }));
  await user.click(await screen.findByRole("button", { name: "Check saved action" }));
  await screen.findByText("Saved. See Activity for the result.");
  expect(lookedUp).toBeTruthy();
  expect(requests()).toMatchObject([{ requestedEvents: [{ type: "useAction", values: { useId: lookedUp } }] }]);
});

test("a late original wins over an edited retry, which checks the same receipt again", async () => {
  const user = await startUse("desktop");
  answer = () => undefined;
  const lookups: string[] = [];
  server.use(http.get("/api/dnd5e/encounters/7/history/:runId/uses/:useId", ({ params }) => {
    lookups.push(String(params.useId));
    return json(lookups.length === 1 ? { saved: false } : { saved: true, isEffective: true, operationId: "op", version: 42 });
  }));
  await user.click(await screen.findByRole("button", { name: /Second Wind.*bonus action/i }));
  const apply = async (total: string) => {
    const review = within(await screen.findByRole("region", { name: "Second Wind action" }));
    const field = review.getByLabelText("Healing");
    await user.clear(field);
    await enterHealing(user, field, total);
    expect(review.queryByRole("status")?.textContent).toBeUndefined();
    expect(review.getByRole("button", { name: "Apply" })).toBeEnabled();
    await user.click(review.getByRole("button", { name: "Apply" }));
    await user.click(await screen.findByRole("button", { name: "Check saved action" }));
  };
  await apply("6");
  await user.click(await screen.findByRole("button", { name: "Review action" }));
  answer = () => ({ success: false, error: "This action has changed. Start a new use." });
  await apply("7");
  await screen.findByText("Saved. See Activity for the result.");
  expect(lookups).toEqual([lookups[0], lookups[0]]);
  for (const request of requests()) expect(request.requestedEvents).toMatchObject([{ type: "useAction", values: { useId: lookups[0] } }]);
  expect(requests()).toHaveLength(2);
});

test("switching slots resets an earlier mark and the roll, and a player can apply a marked slot at zero", async () => {
  const user = await startUse("desktop", { "slot:1": 4, "slot:2": 3, "slot:3": 3 });
  await user.click(await screen.findByRole("button", { name: /Cure Wounds.*Cleric/ }));
  const review = within(await screen.findByRole("region", { name: "Cure Wounds action" }));
  await user.click(review.getByRole("button", { name: "Change targets" }));
  await user.click(screen.getByRole("button", { name: "Clear all" }));
  const pick = within(screen.getByRole("region", { name: "Cure Wounds action" }));
  expect(pick.queryByText(/^(PC|Ally|Neutral)$/)).toBeNull();
  await user.keyboard("{Escape}");
  expect(review.getByRole("button", { name: "Change targets" })).toBeVisible();
  await user.click(review.getByRole("button", { name: "Change targets" }));
  await user.click(pick.getByRole("button", { name: new RegExp(pc.name) }));
  await user.click(pick.getByRole("button", { name: "Done" }));
  const prior = review.getByLabelText("I already used this slot");
  const amount = review.getByLabelText("Healing");
  const apply = review.getByRole("button", { name: "Apply" });
  await user.click(prior);
  await enterHealing(user, amount, "9");
  expect(review.queryByRole("status")?.textContent).toBeUndefined();
  expect(apply).toBeEnabled();
  await user.selectOptions(review.getByLabelText("Spell slot"), "1");
  expect(prior).not.toBeChecked();
  expect(amount).toHaveDisplayValue("");
  expect(review.getByText("4d8+1")).toBeVisible();
  await enterHealing(user, amount, "12");
  expect(apply).toBeDisabled();
  await user.click(prior);
  await user.click(apply);
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0]).toMatchObject({ requestedEvents: [{ type: "useAction", values: { intent: {
    payment: { kind: "slot", poolId: "slot:2", marked: true }, rolls: { kind: "heal", total: 12 },
  } } }] });
  expect(commands).toEqual([]);
});

const riposte = { name: /^Use Riposte/ };

describe.each(HOSTS)("a named reaction on the sheet of the %s", host => {
  test("incapacity arriving on the board disables Use and Cast, even with a payment chooser already open", async () => {
    const { user, area } = await open(host);
    const shield = { name: "Cast Shield" };
    await waitFor(() => expect(area.getByRole("button", shield)).toBeEnabled());
    await user.click(area.getByRole("button", shield));
    const chooser = within(screen.getByRole("dialog", shield));
    expect(chooser.getByRole("group", { name: "Use" })).toBeVisible();
    deliver({ type: "setConditions", values: { targetId: PC, conditions: [{ name: "Stunned", duration: 1, startedOnRound: 1 }] } });
    expect(await chooser.findByText("Stunned prevents reactions.")).toBeVisible();
    expect(chooser.queryByRole("group", { name: "Use" })).toBeNull();
    await user.keyboard("{Escape}");
    expect(area.getByRole("button", riposte)).toBeDisabled();
    expect(area.getByRole("button", shield)).toBeDisabled();
    expect(area.getByText("Stunned prevents reactions.")).toBeVisible();
    await user.click(area.getByRole("tab", { name: "Spells" }));
    expect(area.getByRole("button", shield)).toBeDisabled();
    expect(area.getByText("Stunned prevents reactions.")).toBeVisible();
    expect(uses()).toEqual([]);
    expect(commands).toEqual([]);
    deliver({ type: "setConditions", values: { targetId: PC, conditions: [] } });
    await waitFor(() => expect(area.getByRole("button", shield)).toBeEnabled());
    await user.click(area.getByRole("tab", { name: "Play" }));
    expect(area.getByRole("button", riposte)).toBeEnabled();
    expect(area.getByRole("button", shield)).toBeEnabled();
  });

  test("one press of Use pays with its counter and marks in one request, and nothing is sent to the sheet", async () => {
    const { user, area } = await open(host);
    await waitFor(() => expect(area.getByRole("button", riposte)).toBeEnabled());
    expect(area.getByRole("button", riposte).closest("li")).toHaveTextContent("Magical Cunning × 1");
    await user.dblClick(area.getByRole("button", riposte));
    await waitFor(() => expect(uses()).toHaveLength(1));
    expect(requests()[0]).toMatchObject({ baseVersion: 41, requestedEvents: [{ type: "useReaction", values: {
      targetId: PC, key: "riposte", payment: { kind: "pool", poolId: NERIS_IDS.magicalCunningPool }, override: false,
      expected: { build: sheet.revisions.build, play: sheet.revisions.play, reactionUsed: false },
    } }] });
    // The second press of a double-click must not open the exception behind the first.
    deliver({ type: "namedReaction", values: { targetId: PC } });
    await waitFor(() => expect(area.getByRole("button", riposte)).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Use anyway" })).toBeNull();
    expect(commands).toEqual([]);
  });

  test("Cast of a reaction names the reaction and goes to the board, on Play and on Spells", async () => {
    const { user, area } = await open(host);
    await waitFor(() => expect(area.getByRole("button", { name: "Cast Shield" })).toBeEnabled());
    await user.click(area.getByRole("button", { name: "Cast Shield" }));
    let chooser = within(screen.getByRole("dialog", { name: "Cast Shield" }));
    expect(chooser.getByText(`Also spends ${pc.name}’s reaction.`)).toBeInTheDocument();
    await user.click(within(chooser.getByRole("group", { name: "Use" })).getAllByRole("button")[0]);
    await waitFor(() => expect(uses()).toHaveLength(1));
    expect(uses()[0].values).toMatchObject({ key: `spell:${NERIS_IDS.wizardSource}:${NERIS_IDS.shield}`, override: false });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Cast Shield" })).toBeNull());

    await user.click(area.getByRole("tab", { name: "Spells" }));
    await waitFor(() => expect(area.getByRole("button", { name: "Cast Shield" })).toBeEnabled());
    await user.click(area.getByRole("button", { name: "Cast Shield" }));
    chooser = within(screen.getByRole("dialog", { name: "Cast Shield" }));
    await user.click(within(chooser.getByRole("group", { name: "Use" })).getAllByRole("button")[0]);
    await waitFor(() => expect(uses()).toHaveLength(2));
    expect(commands).toEqual([]);
  });

  test("a spent reaction asks for one exception, which another's turn keeps and the character's own turn ends", async () => {
    member = { reactionUsed: true };
    const { user, area } = await open(host);
    if (host === "gm") await user.click(screen.getByRole("button", { name: /Pin entity:/ }));
    await waitFor(() => expect(area.getByRole("button", riposte)).toBeEnabled());
    await user.click(area.getByRole("button", riposte));
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(screen.getByText("Magical Cunning · 1 → 0")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(uses()).toEqual([]);
    expect(area.getByRole("button", riposte)).toHaveFocus();

    await user.click(area.getByRole("button", riposte));
    deliver({ type: "setCurrentHp", values: { targetId: PC, hp: 32 } });
    expect(screen.getByRole("button", { name: "Use anyway" })).toBeInTheDocument();
    deliver({ type: "nextTurn", values: {} });
    expect(await screen.findByText(`${pc.name}’s reaction is ready again.`, { exact: false })).toHaveTextContent("Nothing was sent.");
    expect(screen.queryByRole("button", { name: "Use anyway" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Review the use" }));
    expect(uses()).toEqual([]);

    deliver({ type: "setReactionUsed", values: { targetId: PC, used: true } });
    await user.click(area.getByRole("button", riposte));
    // The next turn is the Goblin's. A GM's reader follows it unless this character is pinned.
    deliver({ type: "nextTurn", values: {} });
    await user.click(screen.getByRole("button", { name: "Use anyway" }));
    await waitFor(() => expect(uses()).toHaveLength(1));
    expect(uses()[0].values).toMatchObject({ override: true, expected: { reactionUsed: true } });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Use anyway" })).toBeNull());
  });

  test("the mark beside Reaction marks alone", async () => {
    const { user, area } = await open(host);
    const heading = area.getByRole("heading", { name: /^Reaction/ });
    await user.click(within(heading).getByRole("button", { name: "Reaction ready. Mark used" }));
    await waitFor(() => expect(requests()).toHaveLength(1));
    expect(requests()[0].requestedEvents).toEqual([{ type: "setReactionUsed", values: { targetId: PC, used: true } }]);
    expect(commands).toEqual([]);
  });

  test("a copy the sheet is not bound to keeps its ordinary Cast and gets no Use", async () => {
    sheet = boundTo(shown(), 9);
    const { user, area } = await open(host);
    await waitFor(() => expect(area.getByRole("button", { name: "Cast Shield" })).toBeEnabled());
    expect(area.queryByRole("button", riposte)).toBeNull();
    await user.click(area.getByRole("button", { name: "Cast Shield" }));
    const chooser = within(screen.getByRole("dialog", { name: "Cast Shield" }));
    expect(chooser.queryByText(/reaction\.$/)).toBeNull();
    await user.click(within(chooser.getByRole("group", { name: "Use" })).getAllByRole("button")[0]);
    await waitFor(() => expect(commands).toEqual([expect.objectContaining({ kind: "cast" })]));
    expect(requests()).toEqual([]);
  });

  test("in the Grave no reaction can be cast, used or marked, also in a feature's detail, and reading stays", async () => {
    member = { inGrave: true, currentHp: 0 };
    const { user, area } = await open(host);
    const casts = () => area.queryAllByRole("button", { name: /^Cast / }).map(button => button.getAttribute("aria-label"));
    expect(area.queryByRole("button", { name: /^(Cast Shield|Use )/ })).toBeNull();
    expect(area.queryByRole("button", { name: /^Reaction (ready|spent)/ })).toBeNull();
    // The GM keeps everything that is no reaction.
    expect(casts().length > 0).toBe(host === "gm");
    await user.click(area.getByRole("button", { name: "Riposte" }));
    expect(await screen.findByText("Riposte text.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(area.getByRole("tab", { name: "Spells" }));
    await area.findByRole("button", { name: "Shield" });
    expect(area.queryByRole("button", { name: "Cast Shield" })).toBeNull();
  });

  test("a lost reply reads the board and the sheet again, sends nothing and never says that nothing was sent", async () => {
    const { user, area } = await open(host);
    await waitFor(() => expect(area.getByRole("button", riposte)).toBeEnabled());
    answer = () => undefined;
    let join: (() => void) | undefined;
    const joins = socket().emitsOf("encounter:join").length;
    const held = new Promise<void>(resolve => { join = resolve; });
    let reads = 0;
    server.use(http.get("/api/dnd5e/entities/:id/pc-sheet", async () => { reads += 1; await held; return json(sheet); }));
    await user.click(area.getByRole("button", riposte));
    const note = await screen.findByText(/No answer came for Riposte\./);
    await waitFor(() => expect(socket().emitsOf("encounter:join")).toHaveLength(joins + 1));
    await waitFor(() => expect(reads).toBeGreaterThan(0));
    act(() => join!());
    await waitFor(() => expect(note).toHaveTextContent("Check Activity before trying again."));
    expect(screen.queryByText(/not (sent|recorded)|nothing was sent/i)).toBeNull();
    expect(screen.queryByText(/The server did not answer/)).toBeNull();
    expect(uses()).toHaveLength(1);
    await waitFor(() => expect(area.getByRole("button", riposte)).not.toHaveAttribute("aria-disabled"));
  });
});

test("a reaction block closes a pending exception but permits inspection and clearing the mark until the next turn", async () => {
  member = { reactionUsed: true };
  const { user, area } = await open("desktop");
  await waitFor(() => expect(area.getByRole("button", riposte)).toBeEnabled());
  await user.click(area.getByRole("button", riposte));
  expect(screen.getByRole("button", { name: "Use anyway" })).toBeVisible();

  const board = rosterState(state(5, { currentTurn: GOBLIN }));
  const before = normalizeEffects(board);
  const after = changeEffects(before, board, {
    type: "apply", source: GOBLIN, targets: [{ instanceId: PC }],
    preset: { name: "Arms of Hadar", duration: { kind: "nextTurn", anchor: "target", boundary: "start" } },
    cast: { name: "armsOfHadar", printing: "revised" },
  })!;
  const keys = { applications: [after.applications[0].id], pending: [], manualConcentration: [], fallenProne: [], legacy: [] };
  const change = { keys, nextId: after.nextId, affectedIds: [PC], references: [GOBLIN] };
  deliver({ type: "effectChange", values: { kind: "placement", ...change, resolved: effectSlice(after, keys) } });
  await waitFor(() => expect(area.getByRole("button", riposte)).toBeDisabled());
  expect(screen.queryByRole("button", { name: "Use anyway" })).toBeNull();
  expect(area.getByRole("button", { name: "Cast Shield" })).toBeDisabled();
  await user.click(area.getByRole("button", { name: "Riposte" }));
  expect(await screen.findByText("Riposte text.")).toBeVisible();
  await user.keyboard("{Escape}");
  await user.click(area.getByRole("button", { name: /Clear mark/ }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0].requestedEvents).toEqual([{ type: "setReactionUsed", values: { targetId: PC, used: false } }]);
  deliver({ type: "setReactionUsed", values: { targetId: PC, used: false } });
  expect(await area.findByRole("button", { name: /Reaction blocked/ })).toBeDisabled();
  expect(area.getByRole("button", riposte)).toBeDisabled();
  deliver({ type: "nextTurn", values: {} },
    { type: "effectChange", values: { kind: "turn", results: [], ...change, resolved: effectSlice(before, keys) } });
  await waitFor(() => expect(area.getByRole("button", riposte)).toBeEnabled());
  expect(area.getByRole("button", { name: "Reaction ready. Mark used" })).toBeEnabled();
  expect(area.getByRole("button", { name: "Cast Shield" })).toBeEnabled();
  expect(uses()).toEqual([]);
  expect(commands).toEqual([]);
});

test("until the board has been read whole, a lost use says only that, and no reaction can be used or marked", async () => {
  const { user, area } = await open("desktop");
  await waitFor(() => expect(area.getByRole("button", riposte)).toBeEnabled());
  answer = () => undefined;
  socket().autoAck("encounter:join", () => ({ success: false, code: EncounterErrorCode.REQUEST_FAILED, error: "The server is busy" }));
  await user.click(area.getByRole("button", riposte));
  const note = (await screen.findByText(/No answer came for Riposte\./)).closest("[data-lost-use]")!;
  await waitFor(() => expect(note).toHaveTextContent("The board could not be read again."));
  expect(note).not.toHaveTextContent(/Activity|not sent|not recorded/);
  expect(area.getByRole("button", { name: /^Reaction ready/ })).toBeDisabled();
  await user.click(area.getByRole("button", riposte));
  expect(uses()).toHaveLength(1);
});

/** The counters of the open sheet change under it: only `left` can still pay a slot. */
async function leaveSlots(...left: string[]) {
  const spent = Object.fromEntries(sheet.calculated.pools.filter(pool => pool.kind === "slot" || pool.kind === "pact")
    .map(pool => [pool.id, left.includes(pool.id) ? pool.capacity - 1 : pool.capacity]));
  sheet = boundTo(reactiveNeris({ play: { ...sheet.play, spent: { ...sheet.play.spent, ...spent } }, revisions: { ...sheet.revisions, play: sheet.revisions.play + 1 } }, { playChoices: {} }));
  act(() => socket().serverEmit("pc-sheet:changed", { reason: "sheet" }));
}

test("a cast reviewed for one slot is never sent for another: with that slot gone the payment is asked again", async () => {
  member = { reactionUsed: true };
  const { user, area } = await open("desktop");
  await waitFor(() => expect(area.getByRole("button", { name: "Cast Shield" })).toBeEnabled());
  await user.click(area.getByRole("button", { name: "Cast Shield" }));
  const chooser = within(screen.getByRole("dialog", { name: "Cast Shield" }));
  await user.click(chooser.getByRole("button", { name: /^Level 1 slot/ }));
  expect(chooser.getByText(/^Level 1 spell slots · /)).toBeInTheDocument();

  await leaveSlots("slot:2");
  const other = await chooser.findByRole("button", { name: /^Level 2 slot/ });
  expect(chooser.queryByRole("button", { name: "Cast anyway" })).toBeNull();
  expect(other).toHaveFocus();
  await user.click(other);
  expect(chooser.getByText("Level 2 spell slots · 1 → 0")).toBeInTheDocument();
  expect(uses()).toEqual([]);
  await user.click(chooser.getByRole("button", { name: "Cast anyway" }));
  await waitFor(() => expect(uses()).toHaveLength(1));
  expect(uses()[0].values).toMatchObject({ payment: { kind: "slot", poolId: "slot:2" }, override: true });
});

test("the only payment at opening is reviewed at once, and another one in its place is asked for", async () => {
  member = { reactionUsed: true };
  const { user, area } = await open("desktop");
  await leaveSlots("slot:1");
  await waitFor(() => expect(area.getByRole("button", { name: "Cast Shield" })).toBeEnabled());
  await user.click(area.getByRole("button", { name: "Cast Shield" }));
  const chooser = within(screen.getByRole("dialog", { name: "Cast Shield" }));
  await waitFor(() => expect(chooser.getByRole("button", { name: "Cast anyway" })).toBeInTheDocument());
  await leaveSlots("slot:2");
  expect(await chooser.findByRole("button", { name: /^Level 2 slot/ })).toHaveFocus();
  expect(chooser.queryByRole("button", { name: "Cast anyway" })).toBeNull();
});

test("the exception of a grant cast with a Pact Magic slot names the slot and the grant's own use", async () => {
  member = { reactionUsed: true };
  const use = NERIS_IDS.magicalCunningPool, bound = shown();
  sheet = { ...bound, calculated: { ...bound.calculated, spells: bound.calculated.spells.map(spell => spell.id !== NERIS_IDS.shield ? spell
    : { ...spell, eligible: true, freeUsePoolId: use, binding: { kind: "pactSlot", poolId: use }, rights: { ...spell.rights, poolId: use } }) } } as PcSheet;
  const { user, area } = await open("desktop");
  await waitFor(() => expect(area.getByRole("button", { name: "Cast Shield" })).toBeEnabled());
  await user.click(area.getByRole("button", { name: "Cast Shield" }));
  const chooser = within(screen.getByRole("dialog", { name: "Cast Shield" }));
  await user.click(chooser.getByRole("button", { name: /^Pact Magic/ }));
  expect(await chooser.findByText(/^Pact Magic .* → /)).toBeInTheDocument();
  expect(chooser.getByText("Magical Cunning · 1 → 0")).toBeInTheDocument();
});

test("a feature with several counters asks which one pays, and a refusal says why and pays nothing", async () => {
  const [first, second] = sheet.calculated.pools.filter(pool => pool.current > 0 && pool.kind !== "hitDie");
  const build = shown().build;
  sheet = shown({ features: build.features.map(feature => feature.id === ("riposte" as typeof feature.id) ? { ...feature, poolIds: [first.id, second.id] } : feature) });
  answer = () => ({ success: false, error: "The character has changed. Review the reaction and try again." });
  const { user, area } = await open("desktop");
  await waitFor(() => expect(area.getByRole("button", riposte)).toBeEnabled());
  await user.click(area.getByRole("button", riposte));
  expect(uses()).toEqual([]);
  const chooser = within(screen.getByRole("dialog", { name: "Use Riposte" }));
  await user.click(chooser.getByRole("button", { name: text => text.startsWith(second.label) }));
  await waitFor(() => expect(uses()).toHaveLength(1));
  expect(uses()[0].values).toMatchObject({ payment: { kind: "pool", poolId: second.id } });
  expect(await chooser.findByText("The character has changed. Review the reaction and try again.")).toBeInTheDocument();
});

test("Use stands in the feature's full detail on Features, and its exception asks there", async () => {
  member = { reactionUsed: true };
  const { user, area } = await open("desktop");
  await user.click(area.getByRole("tab", { name: "Features" }));
  await user.click((await area.findAllByRole("button", { name: /Intercept/ }))[0]);
  await user.click((await screen.findAllByRole("button", { name: /^Use Intercept/ }))[0]);
  expect(screen.getByText("No other cost")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Use anyway" }));
  await waitFor(() => expect(uses()).toHaveLength(1));
  expect(uses()[0].values).toMatchObject({ key: "intercept", override: true });
  expect(uses()[0].values).not.toHaveProperty("payment.kind");
});
