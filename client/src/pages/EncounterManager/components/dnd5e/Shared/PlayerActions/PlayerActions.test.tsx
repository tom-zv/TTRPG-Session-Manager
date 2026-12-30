import { StrictMode } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { EncounterErrorCode } from "shared/sockets/encounters/errors.js";
import type { CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { resolveEncounterSettings } from "shared/domain/encounters/dnd5e/settings.js";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { boundNeris } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";
import { turnLabel } from "src/test/turnLabel.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { PlayerEncounter } from "../../../PlayerEncounter.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const player = testUser({ id: 2, isGm: false });
const campaign = testCampaign();
const encounter: CurrentEncounterDTO = {
  id: 7, system: "dnd5e", campaignId: campaign.id, name: "Ford", description: "", location: "",
  difficulty: "", status: "active", createdAt: "2026-11-01T00:00:00.000Z",
};
const run = "00000000-0000-4000-8000-000000000001";
const seren = { ...boundNeris.entity, name: "Seren", controllerRevision: 0, controllerUserIds: [player.id] };
const hale = { ...seren, templateId: 204, name: "Hale", role: "npc", controllerUserIds: [player.id] };
const goblin = { ...seren, templateId: 202, role: "creature", name: "Goblin", ac: 19, controllerUserIds: [] };
const ogre = { ...goblin, templateId: 205, name: "Ogre" };
const hidden = { ...goblin, templateId: 203, name: "Invisible foe" };
const templates = [seren, hale, goblin, ogre, hidden];
// Instances: 3 Seren, 6 Hale, 4 Goblin, 7 Ogre, 5 hidden. The first two belong to this player.
const SEREN = 3, GOBLIN = 4, HALE = 6, OGRE = 7;
const socket = () => fakeSocket("/encounter");

const fight = (turn: number, overrides: Partial<DnD5eEncounterState> = {}) => state(3, {
  id: encounter.id, version: 41, currentTurn: turn,
  settings: resolveEncounterSettings({ visibility: { monsterHp: "hidden" } }),
  initiativeOrder: [SEREN, HALE, GOBLIN, OGRE, 5], nextInstanceId: 8,
  entityStates: [
    entity({ instanceId: SEREN, templateId: seren.templateId, maxHp: 40, currentHp: 33 }),
    entity({ instanceId: HALE, templateId: hale.templateId, maxHp: 20, currentHp: 20 }),
    entity({ instanceId: GOBLIN, templateId: goblin.templateId, maxHp: 7, currentHp: 6 }),
    entity({ instanceId: OGRE, templateId: ogre.templateId, maxHp: 59, currentHp: 59 }),
    entity({ instanceId: 5, templateId: hidden.templateId, hidden: true }),
  ],
  ...overrides,
});

let snapshot: DnD5eEncounterState;
let previews: string[];
let own: number[];
let defenses: { kind: string; damageType: string }[];
/** While set, every defense read waits for it. The test releases the reads when it chooses. */
let held: Promise<void> | undefined;
const holdReads = () => {
  let release!: () => void;
  held = new Promise<void>(resolve => { release = () => { held = undefined; resolve(); }; });
  return release;
};

beforeEach(() => {
  installLayoutApis();
  previews = [];
  held = undefined;
  own = [SEREN];
  defenses = [];
  snapshot = fight(2);
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get(`/api/dnd5e/encounters/${encounter.id}/history`, () => json({
      encounterId: encounter.id, version: snapshot.version, phase: snapshot.phase, runId: run, entries: [], nextCursor: null,
    })),
    http.get("/api/campaigns/1/current-encounter", () => json({ encounter })),
    http.get("/api/campaigns/1/encounter-history", () => json({ encounters: [] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: templates })),
    http.get("/api/dnd5e/effects", () => json([])),
    http.get("/api/dnd5e/effects/suggestions/:id", () => json([])),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [seren] })),
    http.get(`/api/dnd5e/encounters/${encounter.id}/damage-preview`, async ({ request }) => {
      await held;
      const query = new URL(request.url).searchParams;
      previews.push(request.url);
      const source = query.get("sourceId");
      const member = (instanceId: number) => ({
        instanceId, templateId: snapshot.entityStates.find(candidate => candidate.instanceId === instanceId)!.templateId,
      });
      return json({
        encounterId: encounter.id, version: snapshot.version, runId: run,
        source: source === "none" ? null : member(Number(source)),
        recipients: query.get("targetIds")!.split(",").map(Number).map(targetId => ({
          recipient: member(targetId),
          facts: own.includes(targetId) ? { targetId, status: "known", defenses } : { targetId, status: "settled" },
        })),
      });
    }),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  socket().autoAck("pc-sheet:watch", () => ({ success: true }));
});
afterEach(() => resetFakeSockets());

async function board(phone: boolean, strict = false) {
  if (phone) installMatchMedia(360, { pointer: "coarse" });
  else installMatchMedia(1440);
  const page = <KeyboardShortcutsProvider><PlayerEncounter /></KeyboardShortcutsProvider>;
  renderWithProviders(strict ? <StrictMode>{page}</StrictMode> : page,
    { user: player, campaigns: [campaign], route: "/encounter-manager/1" });
  await screen.findByText(turnLabel(/^(Your|Current) turn$/));
  return userEvent.setup();
}

const row = (name: string) => {
  const rows = screen.getAllByRole("button", { name: new RegExp(name) }).filter(element => element.hasAttribute("aria-pressed") && !/^My sheet/i.test(element.getAttribute("aria-label") ?? ""));
  expect(rows).toHaveLength(1);
  return rows[0];
};
const requests = () => socket().emitsOf("encounter:request").map(([request]) => request as { requestedEvents: { type: string; values: Record<string, unknown> }[] });
const last = () => requests().at(-1)?.requestedEvents[0];
const deliver = (version: number, event: object) => {
  snapshot = { ...snapshot, version };
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: encounter.id, operationId: `op-${version}`, version, createdAt: encounter.createdAt, appliedEvents: [event],
  }));
};
/** The submit button, which also names a batch or a source the turn has passed. */
const applyButton = () => screen.getByRole("button", { name: /^Apply/ });
const share = (name: string, value: "Full" | "Half" | "Zero") => within(screen.getByRole("group", { name: `Share for ${name}` })).getByRole("button", { name: value });
const apply = async (user: ReturnType<typeof userEvent.setup>) => {
  const button = applyButton();
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
};

/** Open an action for a combatant the way the player does: choose the row, then the action. */
async function start(user: ReturnType<typeof userEvent.setup>, name: string, action: "Damage" | "Heal" | "Effect") {
  await user.click(row(name));
  await user.click(await screen.findByRole("button", { name: action }));
}

test.each(["Damage", "Heal"] as const)("a player's %s for a creature that went to the grave says so without naming it", async action => {
  const user = await board(true);
  await start(user, "Goblin", action);
  await user.type(screen.getByRole("textbox", { name: /Amount/ }), "5");
  deliver(42, { type: "moveToGrave", values: { targetId: GOBLIN } });
  expect(await screen.findByRole("button", { name: "Remove unavailable target" })).toBeVisible();
  const drawer = screen.getByRole("dialog", { name: action });
  expect(drawer).toHaveTextContent("Unavailable target");
  expect(drawer.outerHTML).not.toMatch(/Goblin|#\d/);
  expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  expect(requests()).toHaveLength(0);
});

test.each([true, false])("Take 6: a hit on the player's own character starts uncredited and sends only on Apply (phone %s)", async phone => {
  const user = await board(phone);
  await start(user, "Seren", "Damage");
  // Opening, typing and focus changes send nothing, and no HP controls sit on the rows.
  await user.keyboard("6");
  expect(await screen.findByText("Seren · 33 → 27 HP")).toBeVisible();
  expect(screen.getByRole("button", { name: "Add source" })).toBeVisible();
  expect(requests()).toHaveLength(0);
  await apply(user);
  expect(last()).toMatchObject({ type: "reviewDamage", values: {
    mode: "rolled", expression: "6", source: null, actionSource: { kind: "unknown" },
    portions: [{ amount: 6 }], recipients: [{ recipient: { instanceId: SEREN }, share: "full", facts: { status: "known" } }],
  } });
  expect(requests()).toHaveLength(1);
  // The apply is acknowledged before the operation: the board and its quiet confirmation agree.
  deliver(42, { type: "damage", values: { targetId: SEREN, amount: 6, source: { kind: "unknown" } } });
  expect(await screen.findByText("Seren 33 → 27 HP")).toBeVisible();
});

test.each([true, false])("Mastery applies only by choice on the current lethal hit (phone %s)", async phone => {
  Object.assign(snapshot.entityStates[0], { currentHp: 5, tempHp: 4 });
  const mastery = { build: 8, play: 5, inventory: 1, threshold: 9 };
  server.use(http.get(`/api/dnd5e/encounters/${encounter.id}/damage-preview`, () => json({
    encounterId: encounter.id, version: snapshot.version, runId: run, source: null,
    recipients: [{ recipient: { instanceId: SEREN, templateId: seren.templateId },
      facts: { targetId: SEREN, status: "known", defenses: [] }, masteryOffer: mastery }],
  })));
  const user = await board(phone);
  await start(user, "Seren", "Damage");
  await user.keyboard("8");
  const option = { name: /Mastery of Death.*1 Focus/ };
  expect(await screen.findByText(/Seren · 5 → 1 HP/)).toBeVisible();
  expect(screen.queryByRole("checkbox", option)).toBeNull();
  const amount = screen.getByRole("textbox", { name: /Amount/ });
  fireEvent.change(amount, { target: { value: "9" } });
  expect(await screen.findByText(/Seren · 5 → 0 HP/)).toBeVisible();
  const choice = await screen.findByRole("checkbox", option);
  expect(choice).not.toBeChecked();
  await user.click(choice);
  expect(screen.getByText(/Seren · 5 → 1 HP/)).toHaveTextContent("4 absorbed");
  fireEvent.change(amount, { target: { value: "12" } });
  expect(screen.getByRole("checkbox", option)).not.toBeChecked();
  await user.click(screen.getByRole("checkbox", option));
  expect(requests()).toHaveLength(0);
  await apply(user);
  expect(last()).toMatchObject({ type: "reviewDamage", values: { expression: "12", recipients: [{ mastery }] } });
  deliver(42, { type: "damage", values: { targetId: SEREN, amount: 12, stayAtOne: true, source: { kind: "unknown" } } });
  expect(await screen.findByText("Seren 5 → 1 HP")).toBeVisible();
});

test("a missing Mastery offer after a refresh needs review before the hit can instead drop the Monk to zero", async () => {
  let available = true;
  server.use(http.get(`/api/dnd5e/encounters/${encounter.id}/damage-preview`, () => json({
    encounterId: encounter.id, version: snapshot.version, runId: run, source: null,
    recipients: [{ recipient: { instanceId: SEREN, templateId: seren.templateId },
      facts: { targetId: SEREN, status: "known", defenses: [] },
      ...(available && { masteryOffer: { build: 8, play: 5, inventory: 1, threshold: 33 } }) }],
  })));
  const user = await board(true);
  await start(user, "Seren", "Damage");
  await user.keyboard("33");
  await user.click(await screen.findByRole("checkbox", { name: /Mastery of Death/ }));
  expect(screen.getByText(/Seren · 33 → 1 HP/)).toBeVisible();
  available = false;
  deliver(42, elsewhere);
  expect(await screen.findByText(/Defenses changed · Seren/)).toBeVisible();
  expect(screen.queryByRole("checkbox", { name: /Mastery of Death/ })).toBeNull();
  expect(applyButton()).toBeDisabled();
  expect(requests()).toHaveLength(0);
});

test("an incoming 8 never credits the character who took it, and a deliberate self-hit keeps its hint", async () => {
  const user = await board(false);
  await start(user, "Hale", "Damage");
  await user.keyboard("8");
  await apply(user);
  expect(last()).toMatchObject({ values: { actionSource: { kind: "unknown" }, source: null, recipients: [{ recipient: { instanceId: HALE } }] } });

  await start(user, "Hale", "Damage");
  await user.keyboard("8");
  await user.click(screen.getByRole("button", { name: "Add source" }));
  const choices = within(screen.getByRole("listbox", { name: "Source" }));
  expect(choices.getAllByRole("option").map(option => option.textContent)).toEqual(["—No source", "Seren PC", "Hale Self-inflicted"]);
  await user.click(choices.getByRole("option", { name: "Hale Self-inflicted" }));
  expect(screen.getByRole("button", { name: "Self-inflicted" })).toBeVisible();
  expect(screen.getByText("Hale will also take damage.")).toBeVisible();
  await apply(user);
  expect(last()).toMatchObject({ values: { actionSource: { kind: "combatant", instanceId: HALE }, source: { instanceId: HALE } } });
});

test("two controlled actors off turn start an outgoing hit without a source, and a sole acting one is used", async () => {
  const user = await board(false);
  // The goblin's turn: neither of the player's characters acts.
  await start(user, "Ogre", "Damage");
  await user.keyboard("4");
  expect(await screen.findByRole("button", { name: "Add source" })).toBeVisible();
  await apply(user);
  expect(last()).toMatchObject({ values: { mode: "settled", actionSource: { kind: "unknown" }, source: null } });

  deliver(42, { type: "nextTurn", values: {} });
  deliver(43, { type: "nextTurn", values: {} });
  deliver(44, { type: "nextTurn", values: {} });
  await screen.findByText(turnLabel("Your turn", "Seren"));
  await start(user, "Ogre", "Damage");
  await user.keyboard("4");
  expect(await screen.findByRole("button", { name: "From Seren" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "From Seren" }));
  await user.click(screen.getByRole("option", { name: "No source" }));
  expect(screen.getByRole("button", { name: "Add source" })).toBeVisible();
  await apply(user);
  expect(last()).toMatchObject({ values: { actionSource: { kind: "unknown" }, source: null } });
});

test("the choice belongs to one action: a blank or named source survives a target change and a turn, then resets", async () => {
  const user = await board(false);
  await start(user, "Seren", "Damage");
  await user.keyboard("5");
  await screen.findByText("Seren · 33 → 28 HP");
  // Adding an enemy makes the hit mixed. The blank choice stays and nothing credits anyone.
  await user.selectOptions(screen.getByRole("combobox", { name: "Add target" }), "Goblin");
  expect(screen.getByRole("button", { name: "Add source" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Add source" }));
  await user.click(within(screen.getByRole("listbox", { name: "Source" })).getByRole("option", { name: "Hale Companion" }));
  deliver(42, { type: "nextTurn", values: {} });
  await screen.findByText(turnLabel("Current turn", "Ogre"));
  expect(screen.getByRole("button", { name: "From Hale" })).toBeVisible();
  await waitFor(() => expect(applyButton()).toBeDisabled());
  // The hit is on both and Goblin needs the amount agreed at the table.
  const goblinAmount = await screen.findByLabelText("Table amount for Goblin");
  fireEvent.change(goblinAmount, { target: { value: "5" } });
  await apply(user);
  expect(last()).toMatchObject({ values: {
    actionSource: { kind: "combatant", instanceId: HALE },
    recipients: [{ recipient: { instanceId: SEREN } }, { recipient: { instanceId: GOBLIN }, settledAmount: 5 }],
  } });
  // A new action starts from its own default again.
  await start(user, "Seren", "Damage");
  expect(await screen.findByRole("button", { name: "Add source" })).toBeVisible();
});

test.each([true, false])("a concealed or defended target gets the same table prompt and is confirmed by amount only (phone %s)", async phone => {
  const user = await board(phone);
  await start(user, "Goblin", "Damage");
  const amount = await screen.findByLabelText("Amount agreed at the table");
  expect(screen.getByText(/settled at the table, after any defenses/)).toBeVisible();
  await user.keyboard("4");
  expect(screen.queryByText(/→/)).toBeNull();
  await apply(user);
  expect(last()).toMatchObject({ type: "reviewDamage", values: {
    mode: "settled", actionSource: { kind: "unknown" }, recipients: [{ recipient: { instanceId: GOBLIN }, settledAmount: 4, facts: { status: "settled" } }],
  } });
  expect(await screen.findByText("Sent 4 damage to Goblin.")).toBeVisible();
  expect(document.body).not.toHaveTextContent(/Invisible foe/);
  expect(amount).not.toBeInTheDocument();
  // The same prompt for a target that happens to have no defenses.
  await start(user, "Ogre", "Damage");
  expect(await screen.findByLabelText("Amount agreed at the table")).toBeVisible();
  expect(screen.getByText(/settled at the table, after any defenses/)).toBeVisible();
});

test("End, a lost control and a changed run close the action and refuse a late Apply", async () => {
  const user = await board(false);
  await start(user, "Goblin", "Damage");
  await user.keyboard("4");
  await screen.findByRole("button", { name: "Apply" });
  deliver(42, { type: "endCombat", values: {} });
  await waitFor(() => expect(screen.queryByRole("form", { name: "Damage" })).toBeNull());
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  expect(requests()).toHaveLength(0);
});

test("Apply waits while the board changes under a calculated hit, and a late preview cannot be applied", async () => {
  const user = await board(false);
  await start(user, "Seren", "Damage");
  await user.keyboard("6");
  await screen.findByText("Seren · 33 → 27 HP");
  const held = Promise.withResolvers<void>();
  server.use(http.get(`/api/dnd5e/encounters/${encounter.id}/damage-preview`, async () => {
    await held.promise;
    return json({ encounterId: encounter.id, version: 42, runId: run, source: null,
      recipients: [{ recipient: { instanceId: SEREN, templateId: seren.templateId }, facts: { targetId: SEREN, status: "known", defenses: [] } }] });
  }));
  deliver(42, { type: "damage", values: { targetId: OGRE, amount: 1, source: { kind: "unknown" } } });
  expect(await screen.findByText("Checking defenses…")).toBeVisible();
  expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  held.resolve();
  await apply(user);
  expect(requests()).toHaveLength(1);
  // Held Enter does not repeat a send.
  expect(requests()).toHaveLength(1);
});

test("a desktop player reaches the actions by keyboard: D on a focused row opens damage and Escape leaves nothing sent", async () => {
  const user = await board(false);
  row("Ogre").focus();
  await user.keyboard("d");
  expect(await screen.findByRole("form", { name: "Damage" })).toBeVisible();
  expect(screen.getByRole("textbox", { name: /Amount/ })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("form", { name: "Damage" })).toBeNull();
  expect(requests()).toHaveLength(0);
});

test("Effect opens the existing picker without sending, and the row tap alone changes nothing", async () => {
  const user = await board(true);
  await user.click(row("Goblin"));
  expect(requests()).toHaveLength(0);
  await user.click(screen.getByRole("button", { name: "Effect" }));
  expect(await screen.findByRole("button", { name: "Prone" })).toBeVisible();
  expect(requests()).toHaveLength(0);
  expect(previews).toHaveLength(0);
});

test("losing every controlled character mid-action closes it and leaves nothing to apply", async () => {
  const user = await board(false);
  await start(user, "Goblin", "Damage");
  await user.keyboard("4");
  await screen.findByRole("button", { name: "Apply" });
  server.use(http.post("/api/dnd5e/entities/batch", () => json({
    entities: templates.map(template => ({ ...template, controllerUserIds: [] })),
  })));
  act(() => {
    socket().serverEmit("encounter:templateUpdated", { templateId: seren.templateId });
    socket().serverEmit("encounter:templateUpdated", { templateId: hale.templateId });
  });
  await waitFor(() => expect(screen.queryByRole("form", { name: "Damage" })).toBeNull());
  expect(screen.getByText("Watching")).toBeVisible();
  expect(requests()).toHaveLength(0);
});

test("a preview refused for access revokes the open action instead of leaving it to retry", async () => {
  const user = await board(true);
  server.use(http.get(`/api/dnd5e/encounters/${encounter.id}/damage-preview`, () => apiError(403, "Forbidden")));
  await start(user, "Goblin", "Damage");
  await waitFor(() => expect(screen.queryByRole("form", { name: "Damage" })).toBeNull());
  expect(requests()).toHaveLength(0);
});

test("Hale acting alone is the source of an outgoing hit but never of an incoming 8", async () => {
  snapshot = fight(1);
  const user = await board(false);
  await screen.findByText(turnLabel("Your turn", "Hale"));
  await start(user, "Hale", "Damage");
  await user.keyboard("8");
  expect(await screen.findByRole("button", { name: "Add source" })).toBeVisible();
  await apply(user);
  expect(last()).toMatchObject({ values: { actionSource: { kind: "unknown" }, source: null } });

  await start(user, "Ogre", "Damage");
  await user.keyboard("3");
  expect(await screen.findByRole("button", { name: "From Hale" })).toBeVisible();
  await apply(user);
  expect(last()).toMatchObject({ values: { actionSource: { kind: "combatant", instanceId: HALE }, source: { instanceId: HALE } } });
});

test("a phone with a keyboard keeps the action a key opened in the combatant's drawer", async () => {
  const user = await board(true);
  row("Ogre").focus();
  await user.keyboard("d");
  const drawer = await screen.findByRole("dialog", { name: "Damage" });
  expect(within(drawer).getByRole("form", { name: "Damage" })).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(requests()).toHaveLength(0);
});

const withGoblin = (patch: Partial<ReturnType<typeof entity>>) => {
  snapshot = fight(2, { entityStates: fight(2).entityStates.map(member => member.instanceId === GOBLIN ? { ...member, ...patch } : member) });
};
const queryAmount = () => screen.queryByRole("textbox", { name: /^Amount( agreed at the table)?$/ });
const amountField = () => screen.getByRole("textbox", { name: /^Amount( agreed at the table)?$/ });

test.each([true, false])("a mixed hit shows a concealed target's agreed amount and nothing derived from its HP, in Adjust too (phone %s)", async phone => {
  withGoblin({ isConcentrating: true, tempHp: 3, privateLabel: "Boss-in-waiting" });
  const user = await board(phone);
  await start(user, "Seren", "Damage");
  await user.keyboard("5");
  await user.selectOptions(screen.getByRole("combobox", { name: "Add target" }), "Goblin");
  fireEvent.change(await screen.findByLabelText("Table amount for Goblin"), { target: { value: "5" } });
  const form = () => screen.getByRole("form", { name: "Damage" });
  const hidden = /\b1 HP\b|absorbed|concentration|Boss-in-waiting|was \d/;
  await screen.findByText("Seren · 33 → 28 HP");
  expect(form()).not.toHaveTextContent(hidden);
  await user.click(screen.getByRole("button", { name: /Adjust damage/ }));
  expect(form()).not.toHaveTextContent(hidden);
  expect(form()).toHaveTextContent(/Goblin5 damage/);
  expect(screen.queryByLabelText(/Boss-in-waiting/)).toBeNull();
  expect(share("Goblin", "Full")).toBeVisible();
  // The calculated character keeps every detail of their own.
  expect(form()).toHaveTextContent(/SerenHP 33 → 28/);
});

test("two agreed amounts: a changed target amount follows the targets left, and clearing one never refills it", async () => {
  const user = await board(false);
  await start(user, "Goblin", "Damage");
  await user.keyboard("8");
  await user.selectOptions(screen.getByRole("combobox", { name: "Add target" }), "Ogre");
  await user.click(await screen.findByRole("button", { name: "Adjust damage by target" }));
  expect(screen.getByLabelText("Amount for Goblin")).toHaveValue("8");
  expect(screen.getByLabelText("Amount for Ogre")).toHaveValue("8");
  fireEvent.change(screen.getByLabelText("Amount for Goblin"), { target: { value: "3" } });
  // A cleared field stays empty and blocks Apply. It is not silently refilled with the roll.
  fireEvent.change(screen.getByLabelText("Amount for Ogre"), { target: { value: "" } });
  expect(screen.getByLabelText("Amount for Ogre")).toHaveValue("");
  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(applyButton()).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Adjust damage by target" }));
  fireEvent.change(screen.getByLabelText("Amount for Ogre"), { target: { value: "6" } });
  await user.click(screen.getByRole("button", { name: "Done" }));
  await user.click(screen.getByRole("button", { name: "Remove Ogre from targets" }));
  // One target left: the one field shows what will be sent, which is what was given for the one who stays.
  expect(screen.queryByLabelText("Amount for Goblin")).toBeNull();
  expect(amountField()).toHaveValue("3");
  await apply(user);
  expect(last()).toMatchObject({ values: { mode: "settled", recipients: [{ recipient: { instanceId: GOBLIN }, settledAmount: 3 }] } });
});

test("a roll typed for a calculated character never becomes a concealed target's agreed amount", async () => {
  const user = await board(false);
  await start(user, "Seren", "Damage");
  await user.keyboard("8");
  await user.selectOptions(screen.getByRole("combobox", { name: "Add target" }), "Goblin");
  await screen.findByLabelText("Table amount for Goblin");
  await user.click(screen.getByRole("button", { name: "Remove Seren from targets" }));
  // Only agreed amounts remain, so the old roll is gone and a fresh amount is needed.
  await waitFor(() => expect(amountField()).toHaveValue(""));
  expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  fireEvent.change(amountField(), { target: { value: "3" } });
  await user.click(screen.getByRole("button", { name: "Use 3" }));
  await apply(user);
  expect(last()).toMatchObject({ values: { mode: "settled", recipients: [{ recipient: { instanceId: GOBLIN }, settledAmount: 3 }] } });
  expect(requests()).toHaveLength(1);
});

test("an agreed amount typed the moment the old roll clears is kept", async () => {
  const user = await board(false);
  await start(user, "Seren", "Damage");
  await user.keyboard("8");
  await user.selectOptions(screen.getByRole("combobox", { name: "Add target" }), "Goblin");
  await screen.findByLabelText("Table amount for Goblin");
  // Runs right after the commit that empties the field, before that render's effects.
  const typed = new Promise<void>(resolve => {
    const observer = new MutationObserver(() => {
      const field = screen.queryByRole<HTMLInputElement>("textbox", { name: "Amount agreed at the table" });
      if (field?.value !== "") return;
      observer.disconnect();
      fireEvent.change(field, { target: { value: "3" } });
      resolve();
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  // Outside act, so React schedules its effects as it does in a browser.
  screen.getByRole("button", { name: "Remove Seren from targets" }).click();
  await waitFor(() => typed);
  await user.click(await screen.findByRole("button", { name: "Use 3" }));
  await apply(user);
  expect(last()).toMatchObject({ values: { mode: "settled", recipients: [{ recipient: { instanceId: GOBLIN }, settledAmount: 3 }] } });
});

test("Adjust exits with its last calculated target, restores the roll's answers on Cancel and leaves by Escape", async () => {
  const user = await board(false);
  await start(user, "Seren", "Damage");
  await user.keyboard("8");
  await user.selectOptions(screen.getByRole("combobox", { name: "Add target" }), "Goblin");
  fireEvent.change(await screen.findByLabelText("Table amount for Goblin"), { target: { value: "5" } });
  await user.click(screen.getByRole("button", { name: /Adjust damage/ }));
  // The roll cannot change underneath an adjustment, so Cancel can restore exactly what was shown.
  expect(queryAmount()).toBeNull();
  await user.click(share("Seren", "Half"));
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(amountField()).toBeEnabled();
  expect(amountField()).toHaveValue("8");
  expect(screen.getByLabelText("Table amount for Goblin")).toHaveValue("5");
  expect(screen.getByText("Seren · 33 → 25 HP")).toBeVisible();
  await user.click(screen.getByRole("button", { name: /Adjust damage/ }));
  await user.keyboard("{Escape}");
  // Escape leaves the innermost choice, and the action stays.
  expect(amountField()).toHaveValue("8");
  expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  // Targets change through the roster while adjusting: the last calculated target leaves.
  await user.click(screen.getByRole("button", { name: /Adjust damage/ }));
  await user.click(row("Seren"));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Done" })).toBeNull());
  expect(applyButton()).toBeVisible();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
  expect(screen.getByText("Change targets")).toBeVisible();
  expect(amountField()).toBeEnabled();
  // What the table agreed for the one who is left is the amount now.
  expect(amountField()).toHaveValue("5");
});

test.each([true, false])("a held acknowledgement is worded for the board it arrives on and never sends twice (phone %s)", async phone => {
  snapshot = fight(2, { settings: resolveEncounterSettings({ visibility: { monsterHp: "exact" } }) });
  const user = await board(phone);
  await start(user, "Hale", "Damage");
  await user.keyboard("8");
  socket().holdAcks("encounter:request");
  await apply(user);
  expect(requests()).toHaveLength(1);
  // While the answer is out, Enter and a second press send nothing more.
  amountField().focus();
  await user.keyboard("{Enter}{Enter}");
  expect(requests()).toHaveLength(1);
  // Exact HP becomes status while the answer is out.
  deliver(42, { type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "status" } } } });
  await act(async () => socket().ack("encounter:request", { success: true }));
  expect(await screen.findByText("Sent 8 damage to Hale.")).toBeVisible();
  expect(document.body).not.toHaveTextContent(/Hale 20 → 12/);
  expect(requests()).toHaveLength(1);
});

test.each([true, false])("a held acknowledgement for a combatant who became hidden shows nothing (phone %s)", async phone => {
  const user = await board(phone);
  await start(user, "Ogre", "Damage");
  await user.keyboard("4");
  socket().holdAcks("encounter:request");
  await apply(user);
  deliver(42, { type: "setHidden", values: { targetId: OGRE, hidden: true } });
  await act(async () => socket().ack("encounter:request", { success: true }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(document.body).not.toHaveTextContent(/Ogre/);
  expect(screen.queryByText(/Sent 4 damage/)).toBeNull();
});

test.each([true, false])("the reaction mark is separate from every other action and sets only itself (phone %s)", async phone => {
  const user = await board(phone);
  // The row's own control is separate. Hale's is his own, and a combatant the player does not run has none to press.
  expect(within(row("Seren")).getByRole("button", { name: "Reaction ready. Mark used" })).toBeVisible();
  expect(within(row("Hale")).getByRole("button", { name: "Reaction ready. Mark used" })).toBeVisible();
  expect(within(row("Goblin")).queryByRole("button", { name: /Reaction/ })).toBeNull();
  await user.click(row("Seren"));
  const labeled = await screen.findByRole("button", { name: "Reaction ready · Mark used" });
  expect(labeled).toHaveAttribute("aria-pressed", "false");
  socket().holdAcks("encounter:request");
  await user.click(labeled);
  expect(requests()).toHaveLength(1);
  expect(last()).toEqual({ type: "setReactionUsed", values: { targetId: SEREN, used: true } });
  expect(screen.queryByRole("form")).toBeNull();
  expect(labeled).toBeDisabled();
  await act(async () => socket().ack("encounter:request", { success: true }));
  deliver(42, { type: "setReactionUsed", values: { targetId: SEREN, used: true } });
  expect(await screen.findByRole("button", { name: "Reaction used · Mark ready" })).toHaveAttribute("aria-pressed", "true");
});

test("a hidden caster blocks spending from the row and player actions, but Shocking Grasp leaves another reaction alone", async () => {
  server.use(http.get("/api/dnd5e/encounters/7/reactions", () => json({ characters: [
    { entityId: seren.templateId, reactions: [{ key: "shield", name: "Shield", shown: true, costs: [] }] },
  ] })));
  const roster = rosterState(snapshot);
  const restricted = changeEffects(normalizeEffects(roster), roster, {
    type: "apply", source: 5, targets: [{ instanceId: SEREN }], preset: { name: "Darkness" },
    cast: { name: "armsOfHadar", printing: "revised" },
  })!;
  snapshot.effects = changeEffects(restricted, roster, {
    type: "apply", source: GOBLIN, targets: [{ instanceId: HALE }], preset: { name: "Shocking Grasp" },
    cast: { name: "shockingGrasp", printing: "revised" },
  })!;
  const user = await board(true);
  expect(within(row("Hale")).getByRole("button", { name: "Reaction ready. Mark used" })).toBeEnabled();
  const mark = within(row("Seren")).getByRole("button", { name: /Reaction blocked/i });
  expect(mark).toHaveAttribute("aria-pressed", "false");
  await waitFor(() => expect(mark).toHaveAttribute("aria-haspopup", "dialog"));
  expect(mark).toHaveAttribute("aria-disabled", "true");
  await user.click(mark);
  await user.keyboard("{ArrowDown}");
  const preview = await screen.findByRole("dialog", { name: "Reactions of Seren" });
  expect(preview).toHaveTextContent(/blocked.*next turn/i);
  expect(preview).toHaveTextContent("Shield");
  await user.keyboard("{Escape}");
  await user.click(row("Seren"));
  const actions = within(await screen.findByRole("group", { name: "Actions for Seren" }));
  expect(actions.getByRole("button", { name: /Reaction blocked/i })).toBeDisabled();
  expect(document.body.innerHTML).not.toContain(hidden.name);
  expect(requests()).toEqual([]);
  deliver(42, { type: "setReactionUsed", values: { targetId: SEREN, used: true } });
  await user.click(await actions.findByRole("button", { name: /Clear mark/ }));
  expect(last()).toEqual({ type: "setReactionUsed", values: { targetId: SEREN, used: false } });
});

test("another combatant's turn leaves a spent reaction alone, and the member's own turn start refreshes it", async () => {
  const user = await board(false);
  deliver(42, { type: "setReactionUsed", values: { targetId: SEREN, used: true } });
  expect(await within(row("Seren")).findByRole("button", { name: "Reaction spent. Mark ready" })).toBeVisible();
  // Goblin finishes: Ogre's turn begins, then the hidden foe's. Neither is Seren's.
  deliver(43, { type: "nextTurn", values: {} });
  await screen.findByText(turnLabel("Current turn", "Ogre"));
  expect(within(row("Seren")).getByRole("button", { name: "Reaction spent. Mark ready" })).toBeVisible();
  deliver(44, { type: "nextTurn", values: {} });
  deliver(45, { type: "nextTurn", values: {} });
  await screen.findByText(turnLabel("Your turn", "Seren"));
  expect(await within(row("Seren")).findByRole("button", { name: "Reaction ready. Mark used" })).toBeVisible();
  expect(user).toBeDefined();
});

test("4 temporary HP absorbs 4 of a 6 hit, and only a character the player runs with exact HP can be corrected", async () => {
  snapshot = fight(2, { entityStates: fight(2).entityStates.map(member => member.instanceId === SEREN ? { ...member, tempHp: 4 } : member) });
  const user = await board(false);
  await start(user, "Seren", "Damage");
  await user.keyboard("6");
  expect(await screen.findByText("Seren · 33 → 31 HP · 4 absorbed")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  // A hidden-HP creature of the player's own is a table prompt and offers neither correction.
  await user.click(row("Hale"));
  expect(await screen.findByRole("button", { name: "Damage" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Set HP" })).toBeNull();
  expect(within(row("Hale")).queryByRole("button", { name: /Temporary HP/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Heal" }));
  expect(screen.queryByRole("button", { name: "Temporary HP instead" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await user.click(row("Goblin"));
  expect(await screen.findByRole("button", { name: "Damage" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Set HP" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Reaction (ready|used) ·/ })).toBeNull();
  expect(within(row("Goblin")).queryByRole("button", { name: /^Reaction/ })).toBeNull();
});

test("a roll typed before the first read answers never becomes an agreed amount unseen when that answer is table-only", async () => {
  const release = holdReads();
  const user = await board(false);
  await start(user, "Seren", "Damage");
  await user.keyboard("8");
  await user.selectOptions(screen.getByRole("combobox", { name: "Add target" }), "Goblin");
  await user.click(screen.getByRole("button", { name: "Remove Seren from targets" }));
  expect(requests()).toHaveLength(0);
  await act(async () => release());
  // The first answer to arrive is the table prompt, and the 8 was typed before anyone saw it.
  await screen.findByRole("textbox", { name: "Amount agreed at the table" });
  expect(amountField()).toHaveValue("8");
  expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  await user.keyboard("{Enter}");
  expect(requests()).toHaveLength(0);
  fireEvent.change(amountField(), { target: { value: "3" } });
  await apply(user);
  expect(requests()).toHaveLength(1);
  expect(last()).toMatchObject({ values: { mode: "settled", recipients: [{ recipient: { instanceId: GOBLIN }, settledAmount: 3 }] } });
});

test("a roll typed before the first answer still counts when that answer is calculated", async () => {
  const release = holdReads();
  const user = await board(false);
  await start(user, "Seren", "Damage");
  await user.keyboard("6");
  await act(async () => release());
  expect(await screen.findByText("Seren · 33 → 27 HP")).toBeVisible();
  await apply(user);
  expect(last()).toMatchObject({ values: { mode: "rolled", expression: "6" } });
});

/** Types 12 and lets the answer about the defenses through at one place: before a digit, after both, or after an early press on Apply. */
async function typeTwelve(user: ReturnType<typeof userEvent.setup>, release: () => void, answered: number) {
  const answer = async () => {
    expect(await screen.findByText("Checking defenses…")).toBeVisible();
    await act(async () => release());
    await waitFor(() => expect(screen.queryByText("Checking defenses…")).toBeNull());
  };
  for (const [place, digit] of ["1", "2", ""].entries()) {
    if (place === answered) await answer();
    if (digit) await user.keyboard(digit);
  }
  if (answered < 3) return;
  await user.click(applyButton());
  await user.keyboard("{Enter}");
  await answer();
}
const settledAmounts = () => (last() as unknown as { values: { recipients: { settledAmount?: number }[] } }).values.recipients.map(entry => entry.settledAmount);

describe.each([["one target", 1], ["two targets", 2]] as const)("12 typed for %s while the first answer is on its way", (_, count) => {
  test.each([["before the digits", 0], ["between them", 1], ["after them", 2], ["after a press on Apply", 3]] as const)(
    "is sent whole as an agreed amount, with the answer %s", async (_, answered) => {
      const user = await board(false), release = holdReads();
      await start(user, "Goblin", "Damage");
      if (count === 2) await user.click(row("Ogre"));
      amountField().focus();
      await typeTwelve(user, release, answered);
      await screen.findByRole("textbox", { name: "Amount agreed at the table" });
      expect(amountField()).toHaveValue("12");
      expect(requests()).toHaveLength(0);
      // After the last digit nobody has seen the amount under this question yet.
      const unseen = answered > 1;
      await waitFor(() => expect(applyButton().hasAttribute("disabled")).toBe(unseen));
      if (unseen) await user.click(await screen.findByRole("button", { name: "Use 12" }));
      expect(screen.queryByText(/The question changed/)).toBeNull();
      await apply(user);
      expect(settledAmounts()).toEqual(Array(count).fill(12));
      expect(requests()).toHaveLength(1);
    });
  test.each([0, 1, 2, 3])("is a roll at once where the defenses are known (answer at %s)", async answered => {
    own = [SEREN, HALE];
    const user = await board(false), release = holdReads();
    await start(user, "Seren", "Damage");
    if (count === 2) await user.click(row("Hale"));
    amountField().focus();
    await typeTwelve(user, release, answered);
    expect(requests()).toHaveLength(0);
    await apply(user);
    expect(screen.queryByText(/The question changed/)).toBeNull();
    expect(last()).toMatchObject({ values: { mode: "rolled", expression: "12" } });
  });
});

test("a press on Apply as the question changes sends nothing that was typed before it", async () => {
  const user = await board(false), release = holdReads();
  await start(user, "Goblin", "Damage");
  await user.keyboard("12");
  // Runs right after the commit that shows the new question, before that render's effects.
  const pressed = new Promise<void>(resolve => {
    const observer = new MutationObserver(() => {
      if (!screen.queryByRole("textbox", { name: "Amount agreed at the table" })) return;
      observer.disconnect();
      applyButton().click();
      resolve();
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  release();
  await waitFor(() => pressed);
  expect(await screen.findByRole("button", { name: "Use 12" })).toBeVisible();
  expect(requests()).toHaveLength(0);
});

/** The first 1 of 12 is typed for a roll, or for the table, when the defenses can no longer or now be read. */
test.each([["a roll", [GOBLIN], []], ["the table", [], [GOBLIN]]] as const)(
  "a 12 begun for %s is never cut to a 2 when the other question comes between its digits", async (_, before, after) => {
    own = [...before];
    const user = await board(false);
    await start(user, "Goblin", "Damage");
    await waitFor(() => expect(screen.queryByText("Checking defenses…")).toBeNull());
    await user.keyboard("1");
    own = [...after];
    deliver(42, elsewhere);
    await waitFor(() => expect(amountField()).toHaveValue(""));
    await user.keyboard("2");
    expect(amountField()).toHaveValue("2");
    await user.click(await screen.findByRole("button", { name: "Use updated defenses" }));
    amountField().focus();
    await user.keyboard("{Enter}");
    expect(applyButton()).toBeDisabled();
    // More digits do not make up for the one that went.
    await user.keyboard("3");
    expect(applyButton()).toBeDisabled();
    await user.keyboard("{Backspace}{Backspace}12");
    expect(requests()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Use 12" }));
    await apply(user);
    expect(last()).toMatchObject({ values: after.length ? { mode: "rolled", expression: "12" } : { mode: "settled", recipients: [{ settledAmount: 12 }] } });
  });

test("12 typed for the only one left, who had half of the roll, is not cut either when it becomes the table's", async () => {
  const user = await board(false);
  await start(user, "Seren", "Damage");
  await user.click(row("Goblin"));
  await user.click(await screen.findByRole("button", { name: /Adjust damage/ }));
  await user.click(share("Goblin", "Half"));
  await user.click(screen.getByRole("button", { name: "Done" }));
  const release = holdReads();
  await user.click(row("Seren"));
  amountField().focus();
  await user.keyboard("1");
  await act(async () => release());
  await screen.findByRole("textbox", { name: "Amount agreed at the table" });
  await waitFor(() => expect(amountField()).toHaveValue(""));
  amountField().focus();
  await user.keyboard("2");
  expect(await screen.findByRole("button", { name: "Use 2" })).toBeVisible();
  expect(applyButton()).toBeDisabled();
});

test("a second answer of the other kind clears an amount that was still to be looked at, and what follows waits too", async () => {
  const user = await board(false), release = holdReads();
  await start(user, "Goblin", "Damage");
  await user.keyboard("1");
  await act(async () => release());
  expect(await screen.findByRole("button", { name: "Use 1" })).toBeVisible();
  own = [GOBLIN];
  deliver(42, elsewhere);
  await waitFor(() => expect(amountField()).toHaveValue(""));
  await user.keyboard("2");
  expect(await screen.findByRole("button", { name: "Use 2" })).toBeVisible();
  expect(applyButton()).toBeDisabled();
});

test("an amount set aside before its first answer comes back whole and waits for a look", async () => {
  const user = await board(true), release = holdReads();
  await start(user, "Goblin", "Damage");
  await user.keyboard("12{Escape}");
  await act(async () => release());
  await user.click(await screen.findByRole("button", { name: /^Resume/ }));
  await user.click(await screen.findByRole("button", { name: "Use 12" }));
  expect(amountField()).toHaveFocus();
  await apply(user);
  expect(settledAmounts()).toEqual([12]);
});

/** Types the 1 of 12 for the Goblin, and has the first read refused. */
async function refusedRead(status: number) {
  const user = await board(false), release = holdReads();
  server.use(http.get(`/api/dnd5e/encounters/${encounter.id}/damage-preview`, async () => {
    await held;
    return apiError(status, "No");
  }, { once: true }));
  await start(user, "Goblin", "Damage");
  await user.keyboard("1");
  await act(async () => release());
  return user;
}

test("an amount whose first read is refused for access goes whole with its form", async () => {
  const user = await refusedRead(403);
  await waitFor(() => expect(queryAmount()).toBeNull());
  await user.keyboard("2{Enter}");
  expect(requests()).toHaveLength(0);
});

test("an amount whose first read failed stays whole until another read answers, and then waits for a look", async () => {
  const user = await refusedRead(400);
  const again = await screen.findByRole("button", { name: "Refresh defenses" });
  amountField().focus();
  await user.keyboard("2");
  expect(applyButton()).toBeDisabled();
  await user.click(again);
  await user.click(await screen.findByRole("button", { name: "Use 12" }));
  await apply(user);
  expect(settledAmounts()).toEqual([12]);
});

test("healing typed while the board is busy is sent as typed, without a question", async () => {
  const user = await board(false);
  holdReads();
  await start(user, "Goblin", "Heal");
  await user.keyboard("1");
  deliver(42, elsewhere);
  await user.keyboard("2");
  await apply(user);
  expect(JSON.stringify(last())).toMatch(/"amount":12\b/);
});

/** Seren and the Goblin hit for 16, with the final amount for Seren open in Adjust. */
async function overriding(phone: boolean) {
  const user = await board(phone);
  await start(user, "Seren", "Damage");
  await user.keyboard("16");
  await user.selectOptions(screen.getByRole("combobox", { name: "Add target" }), "Goblin");
  fireEvent.change(await screen.findByLabelText("Table amount for Goblin"), { target: { value: "5" } });
  await user.click(screen.getByRole("button", { name: /Adjust damage/ }));
  await user.click(screen.getByRole("button", { name: "Set final damage" }));
  const field = screen.getByLabelText("Final damage for Seren");
  expect(field).toHaveFocus();
  return { user, field };
}
const elsewhere = { type: "damage", values: { targetId: OGRE, amount: 1, source: { kind: "unknown" } } };

test.each([true, false])("a final override keeps the keyboard and what is typed while the defenses are read again (phone %s)", async phone => {
  const { user, field } = await overriding(phone);
  await user.keyboard("1");
  const release = holdReads();
  deliver(42, elsewhere);
  expect(await screen.findByText("Checking defenses…")).toBeVisible();
  await user.keyboard("2");
  expect(field).toHaveFocus();
  expect(field).toHaveValue("12");
  expect(queryAmount()).toBeNull();
  await act(async () => release());
  await waitFor(() => expect(screen.queryByText("Checking defenses…")).toBeNull());
  expect(field).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Done" }));
  await apply(user);
  expect(last()).toMatchObject({ values: { expression: "16", recipients: [{ finalAmount: 12 }, { settledAmount: 5 }] } });
});

test("a final override survives another target leaving during the read", async () => {
  const { user, field } = await overriding(true);
  const release = holdReads();
  await user.keyboard("1");
  deliver(42, { type: "moveToGrave", values: { targetId: GOBLIN } });
  await screen.findByText("Unavailable target");
  await user.keyboard("2");
  expect(field).toHaveFocus();
  expect(field).toHaveValue("12");
  await act(async () => release());
  await user.click(screen.getByRole("button", { name: "Remove unavailable target" }));
  await user.click(screen.getByRole("button", { name: "Done" }));
  await apply(user);
  expect(last()).toMatchObject({ values: { expression: "16", recipients: [{ recipient: { instanceId: SEREN }, finalAmount: 12 }] } });
});

test("a final override typed on defenses that turn out to have changed is never kept or sent", async () => {
  const { user, field } = await overriding(true);
  const release = holdReads();
  deliver(42, elsewhere);
  await screen.findByText("Checking defenses…");
  await user.keyboard("12");
  expect(field).toHaveValue("12");
  defenses = [{ kind: "resistance", damageType: "fire" }];
  await act(async () => release());
  expect(await screen.findByText(/Defenses changed · Seren/)).toBeVisible();
  expect(field).toHaveValue("");
  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(applyButton()).toBeDisabled();
  expect(requests()).toHaveLength(0);
});

test("an amount agreed at the table keeps what is typed across a read", async () => {
  const user = await board(true);
  await start(user, "Goblin", "Damage");
  await screen.findByRole("textbox", { name: "Amount agreed at the table" });
  await user.type(amountField(), "1");
  const release = holdReads();
  deliver(42, elsewhere);
  await screen.findByText("Checking defenses…");
  await user.keyboard("2");
  await act(async () => release());
  expect(amountField()).toHaveValue("12");
  await apply(user);
  expect(last()).toMatchObject({ values: { mode: "settled", recipients: [{ settledAmount: 12 }] } });
});

test("changing the targets during Adjust ends it, so a cancelled adjustment never restores a settled amount against a new roll", async () => {
  const user = await board(false);
  await start(user, "Seren", "Damage");
  await user.keyboard("8");
  await user.selectOptions(screen.getByRole("combobox", { name: "Add target" }), "Goblin");
  fireEvent.change(await screen.findByLabelText("Table amount for Goblin"), { target: { value: "5" } });
  await user.click(screen.getByRole("button", { name: /Adjust damage/ }));
  expect(queryAmount()).toBeNull();
  // The roster adds Ogre while the new read is still out.
  const release = holdReads();
  await user.click(row("Ogre"));
  await waitFor(() => expect(amountField()).toBeEnabled());
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  fireEvent.change(amountField(), { target: { value: "12" } });
  await act(async () => release());
  await screen.findByLabelText("Table amount for Goblin");
  // Nothing is left to roll back to, and the old 5 is gone.
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  expect(screen.getByLabelText("Table amount for Goblin")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("Table amount for Goblin"), { target: { value: "4" } });
  fireEvent.change(screen.getByLabelText("Table amount for Ogre"), { target: { value: "2" } });
  await apply(user);
  const sent = last() as unknown as { values: { expression: string; recipients: { recipient: { instanceId: number }; settledAmount?: number }[] } };
  expect(sent.values.expression).toBe("12");
  expect(sent.values.recipients.map(entry => [entry.recipient.instanceId, entry.settledAmount])).toEqual([[SEREN, undefined], [GOBLIN, 4], [OGRE, 2]]);
  expect(requests()).toHaveLength(1);
});

test("Adjust ends when the roll or the targets change, but stays through its own edits", async () => {
  const user = await board(false);
  await start(user, "Seren", "Damage");
  await user.keyboard("8");
  await user.selectOptions(screen.getByRole("combobox", { name: "Add target" }), "Goblin");
  await screen.findByLabelText("Table amount for Goblin");
  await user.click(screen.getByRole("button", { name: /Adjust damage/ }));
  await user.click(share("Seren", "Half"));
  expect(screen.getByRole("button", { name: "Back" })).toBeVisible();
  await user.click(row("Goblin"));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Back" })).toBeNull());
});

test.each([true, false])("a temporary HP grant never turns into ordinary healing when its target changes (phone %s)", async phone => {
  const user = await board(phone);
  await start(user, "Seren", "Heal");
  await user.click(await screen.findByRole("button", { name: "Temporary HP instead" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Temporary HP" }), { target: { value: "4" } });
  expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled();
  if (phone) return;
  // A second target arrives through the roster. The grant stays a grant and cannot be sent.
  await user.click(row("Hale"));
  expect(screen.getByRole("form", { name: "Temporary HP" })).toBeVisible();
  expect(screen.queryByRole("form", { name: "Heal" })).toBeNull();
  expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  expect(screen.getByRole("alert")).toHaveTextContent(/one character you run with exact HP/);
  await user.keyboard("{Enter}");
  expect(requests()).toHaveLength(0);
  // Back to the one exact target, and Apply sends the grant and no healing.
  await user.click(row("Hale"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled());
  await apply(user);
  expect(requests().map(request => request.requestedEvents)).toEqual([[
    { type: "setTempHp", values: { targetId: SEREN, tempHp: 4, source: { kind: "unknown" } } },
  ]]);
});

const PRIVATE = { type: "schedule", values: { type: "create", id: 1, plan: { text: "ZZ gate", round: 2, repeat: false, count: 20, side: "end" } } };

test.each([true, false])("temporary HP typed before a private GM edit is sent as it stands, and a hit in between still asks for a look (phone %s)", async phone => {
  const user = await board(phone);
  await start(user, "Seren", "Heal");
  await user.click(await screen.findByRole("button", { name: "Temporary HP instead" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Temporary HP" }), { target: { value: "4" } });
  const form = screen.getByRole("form", { name: "Temporary HP" }).textContent;
  deliver(42, PRIVATE);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(screen.getByRole("form", { name: "Temporary HP" }).textContent).toBe(form);
  await apply(user);
  expect(requests()).toMatchObject([{ baseVersion: 42, requestedEvents: [{ type: "setTempHp", values: { tempHp: 4 } }] }]);

  await start(user, "Seren", "Heal");
  await user.click(await screen.findByRole("button", { name: "Temporary HP instead" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Temporary HP" }), { target: { value: "5" } });
  deliver(43, { type: "damage", values: { targetId: GOBLIN, amount: 1, source: { kind: "unknown" } } });
  await new Promise(resolve => setTimeout(resolve, 20));
  await apply(user);
  expect(await screen.findByText(/Action failed. Review before retrying./)).toBeVisible();
  expect(requests()).toHaveLength(1);
});

test("a temporary HP grant stays a grant when its character stops being a target the player can correct", async () => {
  const user = await board(false);
  await start(user, "Seren", "Heal");
  await user.click(await screen.findByRole("button", { name: "Temporary HP instead" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Temporary HP" }), { target: { value: "4" } });
  // The only target stops being listed for this player.
  deliver(42, { type: "setHidden", values: { targetId: SEREN, hidden: true } });
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("form", { name: "Heal" })).toBeNull();
  // Whatever happens to the form, no request carries healing.
  expect(requests().flatMap(request => request.requestedEvents).filter(event => event.type !== "setTempHp")).toEqual([]);
});

test("the reaction controls keep working under StrictMode after an acknowledgement, a correction and a refusal", async () => {
  const user = await board(false, true);
  const rowMark = () => within(row("Seren")).getByRole("button", { name: /^Reaction (ready|spent)/ });
  const used = { type: "setReactionUsed", values: { targetId: SEREN, used: true } };
  const ready = { type: "setReactionUsed", values: { targetId: SEREN, used: false } };
  // Acknowledged, and the operation marks it spent.
  await user.click(rowMark());
  expect(last()).toEqual(used);
  await waitFor(() => expect(rowMark()).toBeEnabled());
  deliver(42, used);
  await waitFor(() => expect(rowMark()).toHaveAttribute("aria-pressed", "true"));
  // The same mounted control corrects it.
  await user.click(rowMark());
  expect(last()).toEqual(ready);
  await waitFor(() => expect(rowMark()).toBeEnabled());
  deliver(43, ready);
  await waitFor(() => expect(rowMark()).toHaveAttribute("aria-pressed", "false"));
  // A refusal frees it again, and the next tap sends once more.
  socket().autoAck("encounter:request", () => ({ success: false, error: "Refused" }));
  await user.click(rowMark());
  await waitFor(() => expect(rowMark()).toBeEnabled());
  await user.click(rowMark());
  expect(requests()).toHaveLength(4);
  await waitFor(() => expect(rowMark()).toBeEnabled());
  // The labeled form in the actions behaves the same.
  socket().autoAck("encounter:request", () => ({ success: true }));
  await user.click(row("Seren"));
  const labeled = () => screen.getByRole("button", { name: /^Reaction (ready|used) ·/ });
  await user.click(labeled());
  expect(requests()).toHaveLength(5);
  await waitFor(() => expect(labeled()).toBeEnabled());
  deliver(44, used);
  await waitFor(() => expect(labeled()).toHaveAttribute("aria-pressed", "true"));
  await user.click(labeled());
  expect(last()).toEqual(ready);
  await waitFor(() => expect(labeled()).toBeEnabled());
  socket().autoAck("encounter:request", () => ({ success: false, error: "Refused" }));
  await user.click(labeled());
  await waitFor(() => expect(labeled()).toBeEnabled());
});

test.each([true, false])("End retires a personal HP correction and both reaction controls (phone %s)", async phone => {
  const user = await board(phone);
  await user.click(row("Seren"));
  await user.click(await screen.findByRole("button", { name: "Set HP" }));
  await user.keyboard("7");
  expect(screen.getByRole("button", { name: "Apply" })).toBeVisible();
  deliver(42, { type: "endCombat", values: {} });
  await screen.findByText(/Combat has ended/);
  expect(screen.queryByRole("button", { name: /Apply|Set HP|^Reaction.*Mark/, hidden: true })).toBeNull();
  await user.keyboard("{Enter}");
  expect(requests()).toHaveLength(0);
});

test.each([true, false])("1617 · a drop retires the player's unsent hit and says so, and a reconnect never sends it (phone %s)", async phone => {
  const user = await board(phone);
  await start(user, "Seren", "Damage");
  await user.keyboard("6");
  expect(await screen.findByText("Seren · 33 → 27 HP")).toBeVisible();

  act(() => socket().serverDisconnect());
  expect(await screen.findByText("Reconnecting… Unsent actions canceled.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  act(() => socket().serverConnect());
  await waitFor(() => expect(screen.queryByText(/^Reconnecting|Connection lost\. The board/)).toBeNull());
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  expect(screen.queryByText("Seren · 33 → 27 HP")).toBeNull();
  expect(requests()).toHaveLength(0);
});

test.each([true, false])("1617 · a player's hit whose reply was lost is read again and checked in Activity, never resent (phone %s)", async phone => {
  const user = await board(phone);
  await start(user, "Seren", "Damage");
  await user.keyboard("6");
  await screen.findByText("Seren · 33 → 27 HP");
  let answer!: (error: Error | null, response?: unknown) => void;
  vi.spyOn(socket(), "timeout").mockReturnValueOnce({
    emit: (event, ...args) => {
      answer = args.pop() as typeof answer;
      return socket().emit(event, ...args);
    },
  });
  const joins = socket().emitsOf("encounter:join").length;
  await apply(user);
  await act(async () => answer(new Error("operation has timed out")));

  // Its reply is lost; the draft is kept, the board is read again and nothing is sent twice.
  await screen.findByRole("button", { name: "Review again" });
  expect(socket().emitsOf("encounter:join")).toHaveLength(joins + 1);
  expect(requests()).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Open Activity" }));
  expect(await screen.findByRole("dialog", { name: "Activity" })).toBeVisible();
});

test("1617 · a reaction mark whose reply was lost keeps the server's state after the rejoin, and a stale-version refusal frees the control", async () => {
  const user = await board(false);
  const rowMark = () => within(row("Seren")).getByRole("button", { name: /^Reaction (ready|spent)/ });
  socket().autoAck("encounter:request", () => undefined);
  await user.click(rowMark());
  await waitFor(() => expect(rowMark()).toBeEnabled());
  expect(screen.getByText(/The server did not answer/)).toBeVisible();

  // The mark did apply. The rejoin carries it, and nothing is sent to produce it a second time.
  snapshot = { ...snapshot, version: 42, entityStates: snapshot.entityStates.map(member =>
    member.instanceId === SEREN ? { ...member, reactionUsed: true } : member) };
  act(() => { socket().serverDisconnect(); socket().serverConnect(); });
  await waitFor(() => expect(rowMark()).toHaveAttribute("aria-pressed", "true"));
  expect(requests()).toHaveLength(1);

  // A mark against an earlier board is refused on the active board, the control stays usable, and only
  // another gesture sends a fresh one.
  socket().autoAck("encounter:request", () => ({ success: false, error: "The board changed. Try again." }));
  await user.click(rowMark());
  expect(await screen.findByText("Action failed: The board changed. Try again.")).toBeVisible();
  await waitFor(() => expect(rowMark()).toBeEnabled());
  expect(requests()).toHaveLength(2);
  socket().autoAck("encounter:request", () => ({ success: true }));
  await user.click(rowMark());
  expect(requests()).toHaveLength(3);
});

test.each([
  ["row mark", false, false],
  ["labeled control", false, true],
  ["labeled control on the phone", true, true],
])("P09-R5 · a %s whose reply was lost reads the board before another decision, with a retry when that read fails, and sends no second mark", async (_name, phone, labeled) => {
  const user = await board(phone);
  if (labeled) await user.click(row("Seren"));
  const mark = () => labeled
    ? screen.getByRole("button", { name: /^Reaction (ready|used) · Mark/ })
    : within(row("Seren")).getByRole("button", { name: /^Reaction (ready|spent)/ });
  expect(mark()).toBeEnabled();

  // No answer on a connected board. The recovery read also fails once.
  socket().autoAck("encounter:request", () => undefined);
  socket().autoAck("encounter:join", () => ({ success: false, code: EncounterErrorCode.REQUEST_FAILED, error: "Server unavailable" }));
  const joins = socket().emitsOf("encounter:join").length;
  await user.click(mark());
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Read the board again" }).length).toBeGreaterThan(0));
  expect(socket().emitsOf("encounter:join")).toHaveLength(joins + 1);
  // Nothing may be decided from the control until a read has worked.
  expect(mark()).toBeDisabled();
  expect(mark()).toHaveAttribute("aria-pressed", "false");

  // The mark did apply. The retry reads it, and no second mark is sent.
  snapshot = { ...snapshot, version: 42, entityStates: snapshot.entityStates.map(member =>
    member.instanceId === SEREN ? { ...member, reactionUsed: true } : member) };
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  await user.click(screen.getAllByRole("button", { name: "Read the board again" })[0]);
  await waitFor(() => expect(mark()).toBeEnabled());
  expect(mark()).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryAllByRole("button", { name: "Read the board again" })).toHaveLength(0);
  expect(socket().emitsOf("encounter:join")).toHaveLength(joins + 2);
  expect(requests()).toHaveLength(1);
});

test.each(["first", "last"])("a missed operation overtaking reaction recovery still offers a retry when the older read fails %s", async order => {
  const user = await board(false);
  const mark = () => within(row("Seren")).getByRole("button", { name: /^Reaction (ready|spent)/ });
  const joins = socket().emitsOf("encounter:join").length;
  socket().autoAck("encounter:request", () => undefined);
  socket().holdAcks("encounter:join");
  await user.click(mark());
  await waitFor(() => expect(socket().emitsOf("encounter:join")).toHaveLength(joins + 1));

  const failOlder = () => act(async () => socket().ack("encounter:join", {
    success: false, code: EncounterErrorCode.REQUEST_FAILED, error: "Join superseded",
  }));
  const failure = { success: false, code: EncounterErrorCode.REQUEST_FAILED, error: "Server unavailable" };
  if (order === "last") socket().autoAck("encounter:join", () => failure);
  deliver(43, { type: "nextTurn", values: {} });
  await waitFor(() => expect(socket().emitsOf("encounter:join")).toHaveLength(joins + 2));
  if (order === "first") {
    await failOlder();
    await act(async () => socket().ack("encounter:join", failure));
  }

  expect(mark()).toBeDisabled();
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  await user.click(screen.getAllByRole("button", { name: "Read the board again" })[0]);
  await waitFor(() => expect(mark()).toBeEnabled());
  if (order === "last") await failOlder();
  expect(screen.queryByRole("button", { name: "Read the board again" })).toBeNull();
  expect(requests()).toHaveLength(1);
});

test.each([false, true])("P09-R3 · a rejoin retires the recent result, even when the same combatant is still visible (phone %s)", async phone => {
  const user = await board(phone);
  await start(user, "Seren", "Heal");
  await user.keyboard("5");
  await apply(user);
  expect(await screen.findByText("Seren 33 → 38 HP")).toBeVisible();

  // The board is read again with Seren concealed from this player by a changed control: nothing of the old result may stay.
  snapshot = { ...snapshot, version: 42, entityStates: snapshot.entityStates.map(member =>
    member.instanceId === SEREN ? { ...member, currentHp: 38, hidden: true } : member) };
  act(() => { socket().serverDisconnect(); socket().serverConnect(); });
  await waitFor(() => expect(screen.queryByText(/Seren 33 → 38 HP|Updated Seren/)).toBeNull());
  expect(requests()).toHaveLength(1);
});

test.each([true, false])("a choice to lower temporary HP is about the balance it was made on, and a new one asks again (phone %s)", async phone => {
  snapshot.entityStates[0].tempHp = 6;
  const user = await board(phone);
  await start(user, "Seren", "Heal");
  await user.click(await screen.findByRole("button", { name: "Temporary HP instead" }));
  await user.click(screen.getByRole("radio", { name: "Replace the balance" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Temporary HP" }), { target: { value: "5" } });
  expect(screen.getByRole("form", { name: "Temporary HP" })).toHaveTextContent("Temporary HP 6 → 5");
  deliver(42, { type: "setTempHp", values: { targetId: SEREN, tempHp: 9 } });
  expect(await screen.findByText(/Your choice was cleared, choose again/)).toBeVisible();
  expect(screen.getByRole("radio", { name: "Keep the higher" })).toBeChecked();
  expect(screen.getByRole("form", { name: "Temporary HP" })).toHaveTextContent("Keeps 9 temporary HP");
  expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "Temporary HP" })).toHaveValue("5");
  expect(requests()).toHaveLength(0);
});

test("a player's exact HP waits for a look after anything in play changed, and a zero is confirmed on the HP shown", async () => {
  const user = await board(false);
  await user.click(row("Seren"));
  await user.click(await screen.findByRole("button", { name: "Set HP" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Current HP" }), { target: { value: "0" } });
  await user.click(screen.getByRole("button", { name: "Review" }));
  expect(screen.getByRole("button", { name: "Set to 0 HP" })).toBeEnabled();
  deliver(42, { type: "damage", values: { targetId: SEREN, amount: 3, source: { kind: "unknown" } } });
  expect(await screen.findByText(/Board changed. Review before applying/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Use current board" }));
  expect(document.body).not.toHaveFocus();
  expect(screen.getByRole("textbox", { name: "Current HP" })).toHaveValue("0");
  await user.click(screen.getByRole("button", { name: "Review" }));
  expect(requests()).toHaveLength(0);
  await user.click(screen.getByRole("button", { name: "Set to 0 HP" }));
  expect(requests()).toMatchObject([{ baseVersion: 42, requestedEvents: [{ type: "setCurrentHp", values: { targetId: SEREN, hp: 0 } }] }]);
});
