import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ActionProposal, ProposalCommand } from "shared/DTO/actionProposals.js";
import type { CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterRequest } from "shared/sockets/encounters/types.js";
import { projectPcSheet } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { pcSpellMark } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { spellDefinition } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { spellRecordText, useFingerprint as fingerprintOf } from "shared/domain/encounters/dnd5e/useAction/source.js";
import { CLERIC, creature, mira, sheetIntent, sheetSpell, spellRecord, type SpellKey } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { PlayerEncounter } from "../../PlayerEncounter.js";
import { LiveEncounter } from "./LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

// The fixture has stand-in text for this spell, so the review accepts that text here.
const wave = spellDefinition("xphb/destructive-wave")!;
wave.text = spellRecordText(spellRecord("destructiveWave"));
spellDefinition("xphb/calm-emotions")!.text = spellRecordText(spellRecord("calmEmotions"));
const stone = spellDefinition("xphb/flesh-to-stone")!;
stone.text = spellRecordText(spellRecord("stone"));
stone.ordinaryClass!.components = fingerprintOf("V, S", "");
const vigor = spellDefinition("xphb/arcane-vigor")!;
vigor.text = spellRecordText(spellRecord("vigor"));
vigor.ordinaryClass!.components = fingerprintOf("V, S", "");

const RUN = "11111111-1111-4111-8111-111111111111";
const USE = "22222222-2222-4222-8222-222222222222";
const campaign = testCampaign();
const player = testUser({ id: 2, isGm: false });
const encounter: CurrentEncounterDTO = {
  id: 7, system: "dnd5e", campaignId: campaign.id, name: "Ford", description: "", location: "", difficulty: "", status: "active", createdAt: "2026-11-01T00:00:00.000Z",
};
const PC = 3, GOBLIN = 4, ORC = 5;

const SPELLS = {
  banishment: { className: "Cleric", level: 7, components: "V, S, M (a pentacle)" },
  destructiveWave: { className: "Paladin", level: 17, components: "V" },
  flameStrike: { className: "Cleric", level: 11, components: "V, S, M (a pinch of sulfur)" },
  sunburst: { className: "Cleric", level: 15, components: "V, S, M (a piece of sunstone)" },
  energy: { className: "Cleric", level: 5, components: "V, S" },
  calmEmotions: { className: "Cleric", level: 5, components: "V, S" },
  stone: { className: "Druid", level: 11, components: "V, S" },
  vigor: { className: "Sorcerer", level: 5, components: "V, S" },
} satisfies Partial<Record<SpellKey, { className: string; level: number; components: string }>>;
type Cast = keyof typeof SPELLS;

/** Mira with one spell taken as an ordinary class level choice. */
function casterSheet(key: Cast): PcSheet {
  const { className, level, components } = SPELLS[key];
  const spell = sheetSpell(key, key, { availability: "preparable" });
  spell.details = { ...spell.details!, components, higherLevels: [spellRecord(key).higherLevels ?? ""] };
  const base = mira({ instanceId: PC, build: build => {
    const owner = build.classes[0];
    owner.spellcasting = className === "Paladin" ? "half" : "full";
    owner.origin = { ...owner.origin, name: className, applied: [pcSpellMark(spell.id, "level", 1, "classLevel")] };
    owner.level = level;
    if (className === "Sorcerer") owner.hitDie = 6;
    build.classes = build.classes.filter(row => row.origin.name !== "Wizard");
    build.spellSources = [{ ...build.spellSources[0], origin: { name: className, book: "XPHB", catalogId: owner.origin.catalogId },
      ability: className === "Paladin" || className === "Sorcerer" ? "cha" : "wis", spells: [spell] }];
  } });
  const current = projectPcSheet({ entity: base.entity, build: base.build, revisions: base.revisions, context: base.context,
    play: { ...base.play, preparedSpellIds: [spell.id] } });
  return { ...current, featureCatalog: base.featureCatalog, context: { ...base.context, campaignId: campaign.id,
    authority: { ...base.context.authority, encounterId: 7, instanceId: PC } } } as PcSheet;
}

const socket = () => fakeSocket("/encounter");
const requests = () => socket().emitsOf("encounter:request").map(([request]) => request as EncounterRequest<DnD5eEncounterEvent>);
let proposals: ActionProposal[];
let commands: ProposalCommand[];

/** Puts the caster, a Goblin and an Orc on the board, and optionally a request the player already sent. */
function table(key: Cast, { goblin: goblinChanges = {}, sent }: {
  goblin?: object; sent?: Partial<ActionProposal> & { damage?: number; others?: number[]; choice?: string };
} = {}) {
  const sheet = casterSheet(key);
  const pc = { ...sheet.entity, controllerRevision: 2, controllerUserIds: [player.id] };
  const goblin = { ...pc, ...creature([], { name: "Goblin", templateId: 202 }), role: "creature", controllerUserIds: [], ...goblinChanges };
  const orc = { ...goblin, templateId: 203, name: "Orc", conditionImmunities: [] };
  const board = [pc, goblin, orc];
  const member = (instanceId: number) => ({ instanceId, templateId: board[instanceId - PC].templateId });
  if (sent) {
    const { damage, others, choice, ...row } = sent;
    const spell = sheet.calculated.spells[0];
    const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: CLERIC, spellId: spell.id },
      { kind: "slot", poolId: `slot:${spell.level}` as never, marked: false }, { kind: "save", damage, ...(others && { others }), marks: [] });
    proposals = [{ useId: USE, revision: 1, status: "pending", controllerRevision: pc.controllerRevision, dc: spell.dc!, castLevel: spell.level,
      ...row, intent: { ...intent, turn: { runId: RUN, turnGeneration: 0, slotId: `actor:${PC}` as never }, actor: member(PC),
        targets: [member(GOBLIN), member(ORC)], ...(choice && { choice }), ...(key === "destructiveWave" && { damageType: "radiant" as const }) } }];
  }
  server.use(
    http.post("/api/dnd5e/encounters/7/history/:runId/proposals", async ({ request }) => {
      const command = await request.json() as ProposalCommand;
      commands.push(command);
      if (command.kind === "return") proposals = [{ ...proposals[0], status: "returned", revision: command.revision + 1, note: command.note }];
      if (command.kind === "send") proposals = [{ useId: command.useId, revision: command.revision + 1, status: "pending",
        controllerRevision: pc.controllerRevision, intent: command.intent, dc: sheet.calculated.spells[0].dc!, castLevel: sheet.calculated.spells[0].level }];
      return json({ proposals });
    }),
    // Resistance to one of the two types only.
    http.get("/api/dnd5e/encounters/7/damage-preview", ({ request }) => {
      const query = new URL(request.url).searchParams;
      return json({ encounterId: 7, version: 41, runId: RUN, source: member(Number(query.get("sourceId"))),
        recipients: query.get("targetIds")!.split(",").map(Number).map(targetId => ({ recipient: member(targetId),
          facts: { targetId, status: "known", defenses: [{ damageType: "radiant", kind: "resistance" }] } })) });
    }),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: board })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [pc] })),
    http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(sheet)),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: state(3, {
    id: 7, version: 41, currentTurn: 0, initiativeOrder: [PC, GOBLIN, ORC], nextInstanceId: 6,
    entityStates: board.map(({ templateId }, index) => entity({ instanceId: PC + index, templateId, maxHp: 90, currentHp: 90 })),
  }) }));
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
    http.get("/api/dnd5e/encounters/7/reactions", () => json({ characters: [] })),
    http.get("/api/campaigns/1/current-encounter", () => json({ encounter })),
    http.get("/api/campaigns/1/encounter-history", () => json({ encounters: [] })),
    http.get("/api/campaigns/1/members", () => json({ members: [] })),
    http.get("/api/campaigns/1/party", () => json({ party: [] })),
    http.get("/api/dnd5e/effects", () => json([])),
    http.get("/api/dnd5e/effects/suggestions/:id", () => json([])),
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
  );
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("pc-sheet:watch", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
});
afterEach(() => resetFakeSockets());

function open(seat: "gm" | "desktop" | "phone") {
  installMatchMedia(seat === "phone" ? 390 : 1440, { pointer: seat === "phone" ? "coarse" : "fine" });
  const gm = seat === "gm";
  renderWithProviders(<KeyboardShortcutsProvider>
    {gm ? <LiveEncounter campaignId={campaign.id} encounterId={7} system="dnd5e" isGm /> : <PlayerEncounter />}
  </KeyboardShortcutsProvider>, { user: gm ? testUser() : player, campaigns: [campaign],
    route: `/encounter-manager/${campaign.id}${gm ? "/7" : `?sheet=${PC}`}` });
  return userEvent.setup();
}
type User = ReturnType<typeof open>;

// jsdom puts the resize handle and every input at (0, 0), so the field takes its focus by keyboard.
async function type(user: User, field: HTMLElement, text: string) {
  field.focus();
  await user.keyboard(text);
}

const review = (spell: string) => screen.findByRole("region", { name: `${spell} action` }).then(within);

async function openPending(user: User, spell: string) {
  await user.click(await screen.findByRole("button", { name: /pending/i }));
  await user.click(await screen.findByRole("button", { name: new RegExp(`Review · .*${spell}`) }));
  return review(spell);
}

async function reopenReturned(user: User, spell: string) {
  await user.click(await screen.findByRole("button", { name: `Fix ${spell}` }));
  return review(spell);
}

const row = (form: Awaited<ReturnType<typeof review>>, name: RegExp) => within(form.getByRole("group", { name }));

test("a Paladin sends Destructive Wave only with both totals and a chosen second damage type", async () => {
  table("destructiveWave");
  const user = open("phone");
  const sheetView = within(await screen.findByRole("region", { name: "My Sheet" }));
  const use = await sheetView.findByRole("button", { name: "Use" });
  await waitFor(() => expect(use).toBeEnabled());
  await user.click(use);
  await user.click(await screen.findByRole("button", { name: /Destructive Wave.*Paladin/ }));
  const form = await review("Destructive Wave");
  await user.click(form.getByRole("button", { name: "Change targets" }));
  await user.click(form.getByRole("button", { name: /Goblin/ }));
  await user.click(form.getByRole("button", { name: "Done" }));
  const send = form.getByRole("button", { name: "Send to GM" });
  await type(user, form.getByLabelText("Thunder damage"), "21");
  await type(user, form.getByLabelText("Radiant or Necrotic damage"), "17");
  expect(send).toBeDisabled();
  const choice = within(form.getByRole("group", { name: "Second damage type" }));
  await user.click(choice.getByRole("radio", { name: "Radiant" }));
  expect(send).toBeEnabled();
  await user.clear(form.getByLabelText("Radiant damage"));
  expect(send).toBeDisabled();
  await type(user, form.getByLabelText("Radiant damage"), "17");
  await user.click(send);
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({ kind: "send", intent: { damageType: "radiant", rolls: { kind: "save", damage: 21, others: [17] } } });
});

test("the GM sees the player’s damage type fixed, each type halved and resisted on its own, and applies both totals", async () => {
  table("destructiveWave", { sent: { damage: 21, others: [17] } });
  const user = open("gm");
  const form = await openPending(user, "Destructive Wave");
  const choice = within(form.getByRole("group", { name: "Second damage type" }));
  expect(choice.getByText("Radiant")).toBeVisible();
  expect(choice.queryByRole("radio")).toBeNull();
  await user.click(row(form, /Goblin/).getByRole("button", { name: "Fail" }));
  await user.click(row(form, /Orc/).getByRole("button", { name: "Pass" }));
  // Failed: 21 + 17 resisted to 8. Passed: 21 halved to 10, and 17 halved then resisted to 4.
  expect(await form.findByText("29 damage (21 thunder, 8 radiant) · Prone")).toBeVisible();
  expect(form.getByText("Save halves · 14 damage (10 thunder, 4 radiant)")).toBeVisible();
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0].requestedEvents).toMatchObject([{ type: "useAction", values: {
    intent: { damageType: "radiant", rolls: { damage: 21, others: [17] } },
  } }]);
});

test("a Destructive Wave the GM sends back reopens for the player with both totals and the type", async () => {
  table("destructiveWave", { sent: { damage: 21, others: [17] } });
  let user = open("gm");
  let form = await openPending(user, "Destructive Wave");
  await user.click(form.getByRole("button", { name: "Send back" }));
  await user.click(form.getByRole("button", { name: "Return to player" }));
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({ kind: "return", review: { rolls: { damage: 21, others: [17] } } });

  cleanup();
  user = open("desktop");
  form = await reopenReturned(user, "Destructive Wave");
  expect(form.getByLabelText("Thunder damage")).toHaveDisplayValue("21");
  expect(form.getByLabelText("Radiant damage")).toHaveDisplayValue("17");
  expect(within(form.getByRole("group", { name: "Second damage type" })).getByRole("radio", { name: "Radiant" })).toBeChecked();
});

test("choosing another slot for a returned Flame Strike clears both totals", async () => {
  table("flameStrike", { sent: { damage: 21, others: [17], status: "returned" } });
  const user = open("desktop");
  const form = await reopenReturned(user, "Flame Strike");
  expect(form.getByLabelText("Fire damage")).toHaveDisplayValue("21");
  expect(form.getByLabelText("Radiant damage")).toHaveDisplayValue("17");
  await user.click(form.getByRole("button", { name: "Roll Radiant damage" }));
  expect(form.getByLabelText("Fire damage")).toHaveDisplayValue("21");
  await user.selectOptions(form.getByLabelText("Spell slot"), "1");
  expect(form.getByLabelText("Fire damage")).toHaveDisplayValue("");
  expect(form.getByLabelText("Radiant damage")).toHaveDisplayValue("");
});

test.each([
  { immunity: "a plain", note: undefined, line: "Immune", applies: true },
  { immunity: "a conditional", note: "while in bright light", line: "Needs a ruling", applies: false },
])("Sunburst against $immunity immunity to Blinded", async ({ note, line, applies }) => {
  table("sunburst", { sent: { damage: 42 }, goblin: { conditionImmunities: [{ conditionName: "Blinded", ...(note && { conditionNote: note }) }] } });
  const user = open("gm");
  const form = await openPending(user, "Sunburst");
  await user.click(row(form, /Goblin/).getByRole("button", { name: "Fail" }));
  await user.click(row(form, /Orc/).getByRole("button", { name: "Pass" }));
  // The damage stands either way: 42 radiant, resisted.
  expect(await form.findByText(`21 damage · ${line}`)).toBeVisible();
  await waitFor(() => expect(form.getByRole("button", { name: "Apply" }).hasAttribute("disabled")).toBe(!applies));
  expect(form.queryAllByText(/Goblin has a conditional immunity/)).toHaveLength(applies ? 0 : 1);
});

test("Protection from Energy waits for a damage type, chosen with the keyboard", async () => {
  table("energy");
  const user = open("phone");
  const use = await within(await screen.findByRole("region", { name: "My Sheet" })).findByRole("button", { name: "Use" });
  await waitFor(() => expect(use).toBeEnabled());
  await user.click(use);
  await user.click(await screen.findByRole("button", { name: /Protection from Energy.*Cleric/ }));
  const form = await review("Protection from Energy");
  await user.click(form.getByRole("button", { name: "Change targets" }));
  await user.click(form.getByRole("button", { name: /Goblin/ }));
  await user.click(form.getByRole("button", { name: "Done" }));
  const send = form.getByRole("button", { name: "Send to GM" });
  expect(send).toBeDisabled();
  expect(form.getByText("Choose the damage type for this cast.")).toBeVisible();
  const choice = within(form.getByRole("radiogroup", { name: "Damage type" }));
  choice.getByRole("radio", { name: "Acid" }).focus();
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(choice.getByRole("radio", { name: "Fire" })).toBeChecked();
  await user.click(send);
  await waitFor(() => expect(commands).toMatchObject([{ kind: "send", intent: { choice: "fire" } }]));
});

test("a target immune to Incapacitated still reads as banished", async () => {
  table("banishment", { goblin: { conditionImmunities: [{ conditionName: "incapacitated" }] } });
  const user = open("gm");
  await user.keyboard("{Escape}{Control>}");
  await user.click(await screen.findByRole("button", { name: "Mira" }));
  await user.keyboard("{/Control}");
  await user.click(within(screen.getByRole("group", { name: "Board selection" })).getByRole("button", { name: "Use" }));
  await user.click(await screen.findByRole("button", { name: /Banishment.*action/i }));
  const form = await review("Banishment");
  await user.click(form.getByRole("button", { name: "Change targets" }));
  await user.click(form.getByRole("button", { name: /Goblin/ }));
  await user.click(form.getByRole("button", { name: "Done" }));
  await user.click(row(form, /Goblin/).getByRole("button", { name: "Fail" }));
  expect(form.getByText(/Failed · Banished · Immune to Incapacitated/)).toBeVisible();
});

test("a returned Calm Emotions keeps the player's outcome, which the GM reads and cannot change", async () => {
  table("calmEmotions", { sent: { choice: "indifference" } });
  let user = open("gm");
  let form = await openPending(user, "Calm Emotions");
  expect(form.getByText("Indifference")).toBeVisible();
  expect(form.queryByRole("radiogroup", { name: "Outcome" })).toBeNull();
  await user.click(form.getByRole("button", { name: "Send back" }));
  await user.click(form.getByRole("button", { name: "Return to player" }));
  await waitFor(() => expect(commands).toHaveLength(1));

  cleanup();
  user = open("desktop");
  form = await reopenReturned(user, "Calm Emotions");
  const choice = within(form.getByRole("radiogroup", { name: "Outcome" }));
  expect(choice.getByRole("radio", { name: "Indifference" })).toBeChecked();
  await user.click(choice.getByRole("radio", { name: "Suppress charm and fear" }));
  await user.click(form.getByRole("button", { name: "Send again" }));
  await waitFor(() => expect(commands).toHaveLength(2));
  expect(commands[1]).toMatchObject({ kind: "send", intent: { choice: "suppress-charm-and-fear" } });
});

/** The GM opens the caster's own use and points it at the Goblin. */
async function pointAtGoblin(user: User, spell: string) {
  await user.keyboard("{Escape}{Control>}");
  await user.click(await screen.findByRole("button", { name: "Mira" }));
  await user.keyboard("{/Control}");
  await user.click(within(screen.getByRole("group", { name: "Board selection" })).getByRole("button", { name: "Use" }));
  await user.click(await screen.findByRole("button", { name: new RegExp(`${spell}.*action`, "i") }));
  const form = await review(spell);
  await user.click(form.getByRole("button", { name: "Change targets" }));
  await user.click(form.getByRole("button", { name: /Mira/, pressed: true }));
  await user.click(form.getByRole("button", { name: /Goblin/ }));
  await user.click(form.getByRole("button", { name: "Done" }));
  return form;
}

test("the GM reads what a success and a failure leave, and that an immune target keeps nothing", async () => {
  table("stone", { goblin: { creatureType: "Humanoid", conditionImmunities: [{ conditionName: "restrained" }] } });
  const user = open("gm");
  const form = await pointAtGoblin(user, "Flesh to Stone");
  await user.click(row(form, /Goblin/).getByRole("button", { name: "Fail" }));
  expect(form.getByText("Failed · Immune · Nothing stays on it")).toBeVisible();
  await user.click(row(form, /Goblin/).getByRole("button", { name: "Pass" }));
  expect(form.getByText("Saved · Speed 0 until the start of the caster’s next turn")).toBeVisible();
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0].requestedEvents).toMatchObject([{ type: "useAction", values: { intent: { rolls: { marks: [{ instanceId: GOBLIN, mark: "pass" }] } } } }]);
});

test("a Construct offers the GM a success alone", async () => {
  table("stone", { goblin: { creatureType: "Construct" } });
  const form = await pointAtGoblin(open("gm"), "Flesh to Stone");
  expect(row(form, /Goblin/).getByRole("button", { name: "Pass" })).toBeVisible();
  expect(row(form, /Goblin/).queryByRole("button", { name: "Fail" })).toBeNull();
  expect(form.getByText(/Construct · Automatically passes CON/)).toBeVisible();
});

test("the player reads both outcomes and never the target's type", async () => {
  table("stone", { goblin: { creatureType: "Construct" } });
  const user = open("phone");
  const use = await within(await screen.findByRole("region", { name: "My Sheet" })).findByRole("button", { name: "Use" });
  await waitFor(() => expect(use).toBeEnabled());
  await user.click(use);
  await user.click(await screen.findByRole("button", { name: /Flesh to Stone.*Druid/ }));
  const form = await review("Flesh to Stone");
  await user.click(form.getByRole("button", { name: "Change targets" }));
  await user.click(form.getByRole("button", { name: /Goblin/ }));
  await user.click(form.getByRole("button", { name: "Done" }));
  expect(form.getByText(/Failure: Restrained.*Success: Speed 0/)).toBeVisible();
  expect(form.queryByText(/Construct · /)).toBeNull();
  expect(form.queryByRole("button", { name: "Pass" })).toBeNull();
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "send", intent: { rolls: { kind: "save", marks: [] } } }]));
});

test("a Sorcerer picks Hit Dice of two sizes, enters one total and applies it themselves", async () => {
  table("vigor");
  const user = open("phone");
  const use = await within(await screen.findByRole("region", { name: "My Sheet" })).findByRole("button", { name: "Use" });
  await waitFor(() => expect(use).toBeEnabled());
  await user.click(use);
  await user.click(await screen.findByRole("button", { name: /Arcane Vigor.*Sorcerer/ }));
  const form = await review("Arcane Vigor");
  const apply = form.getByRole("button", { name: "Apply" });
  expect(form.getByText("Choose 1 to 2 Hit Dice to spend.")).toBeVisible();
  expect(form.queryByLabelText("Healing")).toBeNull();
  const dice = within(form.getByRole("group", { name: "Hit Dice to spend" }));
  await user.selectOptions(dice.getByRole("combobox", { name: /Sorcerer d6 · 5 left/ }), "1");
  await type(user, form.getByLabelText("Healing"), "4");
  expect(apply).toBeEnabled();
  // Another pick rolls other dice, so the total is asked for again.
  await user.selectOptions(dice.getByRole("combobox", { name: /Fighter d8 · 3 left/ }), "2");
  expect(form.getByText("This slot spends at most 2 Hit Dice.")).toBeVisible();
  await user.selectOptions(dice.getByRole("combobox", { name: /Fighter d8/ }), "1");
  expect(form.getByLabelText("Healing")).toHaveDisplayValue("");
  expect(apply).toBeDisabled();
  await user.click(form.getByRole("button", { name: "Roll" }));
  const total = Number((form.getByLabelText("Healing") as HTMLInputElement).value);
  expect(total).toBeGreaterThanOrEqual(2);
  expect(total).toBeLessThanOrEqual(14);
  expect(form.getByRole("checkbox", { name: "I already used this slot and the Hit Dice" })).not.toBeChecked();
  await user.click(apply);
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0].requestedEvents).toMatchObject([{ type: "useAction", values: { intent: { payment: { marked: false }, rolls: { kind: "heal", total,
    dice: [{ poolId: expect.stringContaining("hd:"), count: 1 }, { poolId: expect.stringContaining("hd:"), count: 1 }] } } } }]);
});
