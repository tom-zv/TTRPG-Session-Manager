import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ActionProposal, ProposalCommand } from "shared/DTO/actionProposals.js";
import type { CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { Spell } from "shared/domain/dnd5e/spell.js";
import type { SpellCast } from "shared/domain/dnd5e/spellCast.js";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { UseIntent } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { EncounterSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import type { EncounterRequest } from "shared/sockets/encounters/types.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { ALL_PC_COMMANDS, nerisVoss, reprojectSheet } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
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

const creatures = (base: number, perLevel?: number) => ({ who: "creatures", count: { base, ...(perLevel && { perLevel }) } }) as const;
/** One spell for each shape a cast can have. The last has no data in the Compendium. */
const CASTS: Record<string, { level: number; concentration?: true; cast?: SpellCast }> = {
  "Cure Wounds": { level: 1, cast: { steps: [{ targets: creatures(1), test: null, results: [{ on: "always", kind: "heal", amount: { dice: { base: 2, sides: 8, perLevel: 2 }, modifier: true } }] }] } },
  "Misty Step": { level: 2, cast: { steps: [] } },
  Fireball: { level: 3, cast: { steps: [{ targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" },
    results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], half: true, amount: { dice: { base: 8, sides: 6, perLevel: 1 } } }] }] } },
  "Scorching Ray": { level: 2, cast: { steps: [{ targets: { ...creatures(3, 1), repeat: true }, test: { kind: "attack", reach: "ranged" },
    results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 2, sides: 6 } } }] }] } },
  Bless: { level: 1, concentration: true, cast: { steps: [{ targets: creatures(3, 1), test: null, results: [{ on: "always", kind: "effect" }] }],
    effect: { duration: { kind: "manual" } } } },
  Armor: { level: 1, cast: { steps: [{ targets: creatures(1), test: null, results: [{ on: "always", kind: "tempHp", amount: { flat: { base: 5 } } }] }] } },
  Moonfire: { level: 2, concentration: true, cast: { steps: [
    { targets: creatures(1), test: null, results: [{ on: "always", kind: "effect" }] },
    { when: ["targetTurnStart"], targets: creatures(1), test: null, results: [{ on: "always", kind: "damage", damageTypes: ["radiant"], amount: { dice: { base: 2, sides: 10 } } }] },
  ], effect: { duration: { kind: "manual" } } } },
  Oddity: { level: 1 },
};
const NAMES = Object.keys(CASTS);
const idOf = (name: string) => NAMES.indexOf(name) + 1;
const spellOf = (name: string): Spell => {
  const { level, concentration = false, cast = { steps: [] } } = CASTS[name];
  return { id: idOf(name), name, source: "TEST", level, school: "evocation", ritual: false, concentration, castingTime: "1 action", castingUnit: "action",
    components: { v: true, s: true, m: false }, classes: [], damageTypes: [], saves: [], aliases: [], range: "60 feet", materialConsumed: false,
    duration: "Instantaneous", description: "Text.", conditions: [], cast, revision: 1, locallyEdited: false };
};

const wizard = nerisVoss.build.classes[0];
/** A level 7 wizard with every spell above and one level 1 slot spent. */
const sheet: PcSheet = reprojectSheet(nerisVoss, {
  build: { ...nerisVoss.build, features: [], pools: [], attacks: [], startingClassId: wizard.id,
    levels: [1, 2, 3, 4, 5, 6, 7].map(level => ({ level, classId: wizard.id, spells: [] })), classes: [{ ...wizard, level: 7, spellcasting: "full" }],
    spellSources: [{ id: "book" as never, origin: { name: "Wizard" }, classId: wizard.id, ability: "int",
      spells: NAMES.map(name => ({ id: name as never, name, level: CASTS[name].level, availability: "alwaysPrepared", ...(CASTS[name].cast && { spellId: idOf(name) }) })) }] },
  play: { ...nerisVoss.play, preparedSpellIds: [], spent: { "slot:1": 1 } },
  currentHp: undefined,
  context: { campaignId: campaign.id, authority: { kind: "live", encounterId: 7, instanceId: PC, operationVersion: 41,
    vitals: { currentHp: 33, maxHp: 40, tempHp: 0, exhaustion: 0, conditions: [] },
    combat: { conditions: [], deathSaveSuccesses: 0, deathSaveFailures: 0, reactionUsed: false, isConcentrating: false } },
  capabilities: { editBuild: true, commands: ALL_PC_COMMANDS, liveActions: true } },
});
const pc = { ...sheet.entity, controllerRevision: 2, controllerUserIds: [player.id] };
const goblin = { ...pc, templateId: 202, name: "Goblin", role: "creature", controllerUserIds: [],
  actions: [{ name: "Longsword", actionType: "action", description: "Melee Attack Roll: +5, reach 5 ft. Hit: 7 (1d8 + 3) Slashing damage." }] };
const orc = { ...goblin, templateId: 203, name: "Orc" };
const blocks = [pc, goblin, orc];
const copy = (instanceId: number) => ({ instanceId, templateId: blocks[instanceId - PC].templateId });

const socket = () => fakeSocket("/encounter");
let proposals: ActionProposal[];
let commands: ProposalCommand[];
let resistant: number[];

/** Fireball as its player sent it: 29 rolled on the Goblin with the level 3 slot, and the saves left to the GM. */
function fireball(changes: Partial<ActionProposal> = {}, intent: Partial<UseIntent> = {}): ActionProposal {
  return { useId: "22222222-2222-4222-8222-222222222222", revision: 1, status: "pending", controllerRevision: 2, name: "Fireball", dc: 15, castLevel: 3,
    intent: { runId: RUN, actor: copy(PC), source: { kind: "spell", sourceId: "book" as never, entryId: "Fireball" as never, spell: { id: idOf("Fireball"), revision: 1 } },
      payment: { kind: "cast", casting: { kind: "slot", poolId: "slot:3" as never } }, rows: [{ step: 0, target: copy(GOBLIN) }],
      totals: [{ step: 0, result: 0, amount: 29 }], effect: null, added: [], ...intent }, ...changes };
}

/** The board they join. With `held`, Neris already concentrates on that spell for the Orc. */
function board(held?: string, tempHp = 0) {
  const encounterState = state(3, { id: 7, version: 41, currentTurn: 0, initiativeOrder: [PC, GOBLIN, ORC], nextInstanceId: 6,
    entityStates: [entity({ ...copy(PC), maxHp: 40, currentHp: 33, tempHp }), entity({ ...copy(GOBLIN), maxHp: 40, currentHp: 40 }),
      entity({ ...copy(ORC), maxHp: 40, currentHp: 40 })] });
  if (held) {
    const roster = rosterState(encounterState);
    encounterState.effects = changeEffects(normalizeEffects(roster), roster, {
      type: "apply", source: PC, targets: [{ instanceId: ORC }], preset: { name: held, concentration: true } })!;
  }
  socket().autoAck("encounter:join", () => ({ success: true, encounterState }));
}

beforeEach(() => {
  installLayoutApis();
  sessionStorage.removeItem(`openUse.1.7.${RUN}`);
  sessionStorage.removeItem(`openUse.2.7.${RUN}`);
  proposals = [];
  commands = [];
  resistant = [];
  const history = "/api/dnd5e/encounters/7/history";
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/7", () => json({ encounter })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.get(history, () => json({ encounterId: 7, version: 41, phase: "running", runId: RUN, entries: [], nextCursor: null })),
    http.get(`${history}/:runId/uses/:useId`, () => json({ saved: false })),
    http.get(`${history}/:runId/proposals`, () => json({ proposals })),
    http.post(`${history}/:runId/proposals`, async ({ request }) => {
      const command = await request.json() as ProposalCommand;
      commands.push(command);
      proposals = command.kind === "withdraw" ? []
        : [fireball({ useId: command.useId, revision: command.revision + 1, status: command.kind === "send" ? "pending" : "returned",
          ...(command.kind === "send" && { intent: command.intent }) })];
      return json({ proposals });
    }),
    http.get("/api/dnd5e/encounters/7/damage-preview", ({ request }) => {
      const query = new URL(request.url).searchParams;
      return json({ encounterId: 7, version: 41, runId: RUN, source: copy(Number(query.get("sourceId"))),
        recipients: query.get("targetIds")!.split(",").map(Number).map(targetId => ({ recipient: copy(targetId), facts: { targetId, status: "known",
          defenses: resistant.includes(targetId) ? [{ kind: "resistance", damageType: "fire", source: "base" }] : [] } })) });
    }),
    http.get("/api/dnd5e/encounters/7/reactions", () => json({ characters: [] })),
    http.get("/api/campaigns/1/current-encounter", () => json({ encounter })),
    http.get("/api/campaigns/1/encounter-history", () => json({ encounters: [] })),
    http.get("/api/campaigns/1/members", () => json({ members: [] })),
    http.get("/api/campaigns/1/party", () => json({ party: [] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: blocks })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [pc] })),
    http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(sheet)),
    http.get("/api/dnd5e/effects", () => json([])),
    http.get("/api/dnd5e/effects/suggestions/:id", () => json([])),
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get("/api/dnd5e/spells/:id", ({ params }) => json({ spell: spellOf(NAMES[Number(params.id) - 1]) })),
  );
  board();
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("pc-sheet:watch", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
});
afterEach(() => resetFakeSockets());

type User = ReturnType<typeof userEvent.setup>;
type Region = ReturnType<typeof within>;
const requests = () => socket().emitsOf("encounter:request").map(([request]) => request as EncounterRequest<DnD5eEncounterEvent>);
const used = () => requests().flatMap(({ requestedEvents }) => requestedEvents).map(event => {
  if (event.type !== "useAction") throw new Error(event.type);
  return event.values;
});

function open(seat: "gm" | "desktop" | "phone", sheetOpen = true) {
  installMatchMedia(seat === "phone" ? 390 : 1440, { pointer: seat === "phone" ? "coarse" : "fine" });
  const gm = seat === "gm";
  const view = renderWithProviders(<KeyboardShortcutsProvider>
    {gm ? <LiveEncounter campaignId={campaign.id} encounterId={7} system="dnd5e" isGm /> : <PlayerEncounter />}
  </KeyboardShortcutsProvider>, { user: gm ? testUser() : player, campaigns: [campaign],
    route: `/encounter-manager/${campaign.id}${gm ? "/7" : sheetOpen ? `?sheet=${PC}` : ""}` });
  return { user: userEvent.setup(), view };
}

const formOf = async (name: string) => within(await screen.findByRole("region", { name }));
// jsdom puts every input at (0, 0), so a field takes its focus by keyboard.
async function type(user: User, field: HTMLElement, text: string) {
  field.focus();
  await user.keyboard(text);
}
/** From the sheet's Use, on either seat of the player. */
async function useSpell(user: User, name: string, host: "phone" | "desktop" = "phone") {
  const view = within(host === "phone" ? await screen.findByRole("region", { name: "My Sheet" }) : await screen.findByRole("dialog", { name: pc.name }));
  const use = await view.findByRole("button", { name: "Use" });
  await waitFor(() => expect(use).toBeEnabled());
  await user.click(use);
  await user.click(await screen.findByRole("button", { name: new RegExp(`^${name}`) }));
  return formOf(name);
}
async function choose(user: User, form: Region, ...names: string[]) {
  if (!form.queryByRole("group", { name: "Choose targets" })) await user.click(form.getByRole("button", { name: "Choose" }));
  for (const name of names) await user.click(form.getByRole("checkbox", { name: new RegExp(name) }));
  // The list closes by itself once the spell reaches nobody more.
  const done = form.queryByRole("button", { name: "Done" });
  if (done) await user.click(done);
}
async function review(user: User) {
  await user.click(await screen.findByRole("button", { name: /pending/i }));
  await user.click(await screen.findByRole("button", { name: /Review · .*Fireball/ }));
  return formOf("Fireball");
}
const mark = (form: Region, target: string, label: string) => within(form.getByRole("group", { name: `Result for ${target}` })).getByRole("button", { name: label });
const buttons = (form: Region) => form.getAllByRole("button").map((button: HTMLElement) => button.getAttribute("aria-label") ?? button.textContent);

test("Cure Wounds is target, slot, healing and Apply, and an ally's healing needs no GM", async () => {
  const { user } = open("phone");
  const form = await useSpell(user, "Cure Wounds");
  await choose(user, form, "Neris");
  expect(form.getByText("1 of 1")).toBeVisible();
  expect(form.getByText("2d8+4")).toBeVisible();
  expect(form.getAllByRole("textbox")).toHaveLength(1);
  expect(buttons(form)).toEqual(["Cancel", "Choose", expect.stringMatching(/^Roll Healing/), "Add result", "Back", "Apply"]);
  await type(user, form.getByRole("textbox", { name: "Healing" }), "11{Enter}");
  expect(form.getByRole("button", { name: "Apply" })).toHaveFocus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0]).toMatchObject({ controllerRevision: 2, intent: {
    payment: { kind: "cast", casting: { kind: "slot", poolId: "slot:1" } }, rows: [{ step: 0, target: copy(PC) }], totals: [{ step: 0, result: 0, amount: 11 }] } });
  expect(commands).toEqual([]);
});

test("Misty Step is a slot and Apply, and a higher slot is one choice", async () => {
  const { user } = open("phone");
  const form = await useSpell(user, "Misty Step");
  expect(form.queryByRole("textbox")).toBeNull();
  expect(buttons(form)).toEqual(["Cancel", "Add result", "Back", "Apply"]);
  await user.selectOptions(form.getByRole("combobox"), form.getByRole("option", { name: /Level 3 slot/ }));
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].intent).toMatchObject({ payment: { casting: { poolId: "slot:3" } }, rows: [], totals: [], effect: null });
});

test("a player sends Fireball without the saves, spends nothing while it waits and can withdraw it", async () => {
  const { user } = open("phone");
  const form = await useSpell(user, "Fireball");
  await choose(user, form, "Goblin", "Orc");
  expect(form.queryByRole("button", { name: /^(Failed|Saved|All failed)$/ })).toBeNull();
  await type(user, form.getByRole("textbox", { name: "Fire damage" }), "29");
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await screen.findByRole("group", { name: "Fireball request" });
  expect(commands).toMatchObject([{ kind: "send", revision: 0, controllerRevision: 2,
    intent: { rows: [{ target: copy(GOBLIN) }, { target: copy(ORC) }], totals: [{ amount: 29 }] } }]);
  await user.click(screen.getByRole("button", { name: "View Fireball" }));
  await user.click(await screen.findByRole("button", { name: "Withdraw" }));
  await waitFor(() => expect(screen.queryByRole("group", { name: "Fireball request" })).toBeNull());
  expect(commands[1]).toEqual({ kind: "withdraw", useId: commands[0].useId, revision: 1 });
  expect(requests()).toEqual([]);
});

test("the GM adds a target, marks all at once, corrects one and reads 29, 14 and 7 before applying the request once", async () => {
  proposals = [fireball()];
  resistant = [ORC];
  const { user } = open("gm");
  const form = await review(user);
  // The slot belongs to the player.
  expect(form.queryByRole("combobox")).toBeNull();
  await choose(user, form, "Orc", "Neris");
  await user.click(form.getByRole("button", { name: "All saved" }));
  await user.click(mark(form, "Goblin", "Failed"));
  const told = (name: string) => form.getByRole("group", { name });
  await waitFor(() => expect(told("Goblin")).toHaveTextContent(/29/));
  expect(told("Neris Voss")).toHaveTextContent(/14/);
  expect(told("Orc")).toHaveTextContent("7 damage · 14 before defenses");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0]).toMatchObject({ useId: proposals[0].useId, proposalRevision: 1, controllerRevision: 2, saveDc: sheet.calculated.spells.find(row => row.name === "Fireball")!.dc });
  expect(Object.fromEntries(used()[0].intent.rows.map(row => [row.target.instanceId, row.outcome]))).toEqual({ [GOBLIN]: "landed", [ORC]: "resisted", [PC]: "resisted" });
  expect(used()[0].defenses!.map(({ facts }) => facts.targetId).toSorted()).toEqual([PC, GOBLIN, ORC]);
  expect(commands).toEqual([]);
});

test("the GM returns a request with a note, and the marks stay in the private review", async () => {
  proposals = [fireball()];
  const { user } = open("gm");
  const form = await review(user);
  await user.click(mark(form, "Goblin", "Saved"));
  await user.click(form.getByRole("button", { name: "Send back" }));
  const back = await formOf("Return Fireball");
  await type(user, back.getByRole("textbox"), "Check the blast");
  await user.click(back.getByRole("button", { name: "Return to player" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "return", revision: 1, note: "Check the blast",
    review: { rows: [{ target: copy(GOBLIN), outcome: "resisted" }], totals: [{ amount: 29 }] } }]));
  await waitFor(() => expect(screen.queryByRole("region", { name: /Fireball/ })).toBeNull());
  expect(requests()).toEqual([]);
});

test("a returned request opens as it was sent and goes again under the same use", async () => {
  proposals = [fireball({ status: "returned", revision: 2, controllerRevision: 1, note: "Check the blast" })];
  const { user } = open("desktop");
  await user.click(await screen.findByRole("button", { name: "Fix Fireball" }));
  const form = await formOf("Fireball");
  expect(form.getByText(/Check the blast/)).toBeVisible();
  const total = form.getByRole("textbox", { name: "Fire damage" });
  expect(total).toHaveDisplayValue("29");
  await user.clear(total);
  await type(user, total, "31");
  await user.click(form.getByRole("button", { name: "Send again" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "send", useId: proposals[0].useId, revision: 2, controllerRevision: 2,
    intent: { rows: [{ target: copy(GOBLIN) }], totals: [{ amount: 31 }] } }]));
});

test("rays go around the targets, move from one to another, and each hit takes its own damage", async () => {
  const { user } = open("phone");
  const form = await useSpell(user, "Scorching Ray");
  await choose(user, form, "Goblin");
  expect(form.getByText("3 of 3")).toBeVisible();
  await user.click(form.getByRole("button", { name: "One fewer on Goblin" }));
  await choose(user, form, "Orc");
  expect(form.getAllByRole("group", { name: /^(Goblin|Orc)( \d)?$/ }).map(row => row.getAttribute("aria-label"))).toEqual(["Goblin 1", "Goblin 2", "Orc"]);
  await user.click(mark(form, "Goblin 1", "Hit"));
  await user.click(mark(form, "Goblin 2", "Miss"));
  await user.click(mark(form, "Orc", "Crit"));
  expect(form.queryByRole("textbox", { name: "Fire damage for Goblin 2" })).toBeNull();
  await type(user, form.getByRole("textbox", { name: "Fire damage for Goblin 1" }), "7{Enter}");
  expect(form.getByRole("textbox", { name: "Fire damage for Orc" })).toHaveFocus();
  expect(form.getByText("4d6")).toBeVisible();
  await user.keyboard("15");
  await user.click(form.getByRole("button", { name: /^(Apply|Send to GM)$/ }));
  await waitFor(() => expect(commands.length + requests().length).toBe(1));
  const intent = commands[0]?.kind === "send" ? commands[0].intent : used()[0].intent;
  expect(intent.rows).toEqual([
    { step: 0, target: copy(GOBLIN), outcome: "landed", results: [{ result: 0, amount: 7 }] },
    { step: 0, target: copy(GOBLIN), outcome: "resisted" },
    { step: 0, target: copy(ORC), outcome: "critical", results: [{ result: 0, amount: 15 }] }]);
});

test("Bless says which concentration it ends, and a higher slot makes room for one more", async () => {
  board("Bless");
  const { user } = open("phone");
  const form = await useSpell(user, "Bless");
  await choose(user, form, "Neris");
  expect(form.getByText(/^Concentration · ends .*Bless/)).toBeVisible();
  expect(form.getByText("1 of 3")).toBeVisible();
  await user.selectOptions(form.getByRole("combobox"), form.getByRole("option", { name: /Level 2 slot/ }));
  expect(form.getByText("1 of 4")).toBeVisible();
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].intent).toMatchObject({ effect: { kind: "spell" }, replaces: { source: PC, applications: [{}] }, rows: [{ target: copy(PC) }] });
});

test("fewer temporary HP keep what is there, unless the player replaces their own", async () => {
  board(undefined, 9);
  const { user } = open("phone");
  const form = await useSpell(user, "Armor");
  await choose(user, form, "Neris");
  expect(form.getByText("Keeps 9 temporary HP")).toBeVisible();
  await user.click(form.getByRole("checkbox", { name: "Replace the 9 they have" }));
  expect(form.getByText("5 temporary HP")).toBeVisible();
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { rows: [{ target: copy(PC), results: [{ result: 0, replace: true }] }] } }]));
});

test("a later step is hidden at the cast, and continuing asks for it alone, pays nothing and names the effect", async () => {
  board("Moonfire");
  const { user } = open("phone");
  const form = await useSpell(user, "Moonfire");
  expect(form.queryByRole("textbox")).toBeNull();
  await user.selectOptions(form.getByRole("combobox", { name: "Pay with" }), "Continue an earlier cast");
  await choose(user, form, "Orc");
  expect(form.queryByText(/^Concentration/)).toBeNull();
  await type(user, form.getByRole("textbox", { name: "Radiant damage" }), "12");
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "send", intent: { payment: { kind: "continues", castLevel: 2, applicationId: expect.any(Number) },
    effect: null, rows: [{ step: 1, target: copy(ORC) }], totals: [{ step: 1, result: 0, amount: 12 }] } }]));
  expect(commands[0]).not.toHaveProperty("intent.replaces");
});

test("a spell without data asks nothing, and Add result records what it did", async () => {
  const { user } = open("phone");
  const form = await useSpell(user, "Oddity");
  expect(form.queryByRole("textbox")).toBeNull();
  await user.click(form.getByRole("button", { name: "Add result" }));
  expect(form.getByRole("combobox", { name: "Kind of added result" })).toHaveDisplayValue("Damage");
  await choose(user, form, "Goblin");
  await type(user, form.getByRole("textbox", { name: /damage/i }), "9");
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(commands).toMatchObject([{ kind: "send", intent: { rows: [], added: [{ kind: "damage", target: copy(GOBLIN), amount: 9 }] } }]));
});

test("targets picked on the board first are those of the creature's action", async () => {
  const { user } = open("gm");
  await user.click(await screen.findByRole("button", { name: "Goblin" }));
  await user.click(await screen.findByRole("button", { name: "Use Longsword" }));
  const form = await formOf("Longsword");
  expect(form.getByText("Goblin")).toBeVisible();
  await choose(user, form, "Orc");
  await user.click(mark(form, "Orc", "Hit"));
  await type(user, form.getByRole("textbox", { name: "Slashing damage for Orc" }), "7");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { actor: copy(GOBLIN), payment: { kind: "none" }, rows: [{ target: copy(ORC), outcome: "landed" }] } }]));
});

test("a draft outlives a reload, and one sent without a reply is checked before it can go again", async () => {
  const first = open("phone");
  const form = await useSpell(first.user, "Cure Wounds");
  await choose(first.user, form, "Neris");
  await type(first.user, form.getByRole("textbox", { name: "Healing" }), "11");
  first.view.unmount();

  // The sheet left the address when the form opened.
  const { user } = open("phone", false);
  const again = await formOf("Cure Wounds");
  expect(again.getByRole("textbox", { name: "Healing" })).toHaveDisplayValue("11");
  socket().autoAck("encounter:request", () => undefined);
  await user.click(again.getByRole("button", { name: "Apply" }));
  await user.click(await screen.findByRole("button", { name: "Check saved action" }));
  await user.click(await screen.findByRole("button", { name: "Review action" }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  await user.click((await formOf("Cure Wounds")).getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toHaveLength(2));
  expect(used()[1].useId).toBe(used()[0].useId);
});

test("a refusal comes back to the form with everything still filled in", async () => {
  socket().autoAck("encounter:request", () => ({ success: false, error: "Neris Voss cannot regain HP." }));
  const { user } = open("phone");
  const form = await useSpell(user, "Cure Wounds");
  await choose(user, form, "Neris");
  await type(user, form.getByRole("textbox", { name: "Healing" }), "11");
  await user.click(form.getByRole("button", { name: "Apply" }));
  const row = within(await screen.findByRole("group", { name: "Neris Voss" }));
  expect(await row.findByRole("alert")).toHaveTextContent("Neris Voss cannot regain HP.");
  expect((await formOf("Cure Wounds")).getByRole("textbox", { name: "Healing" })).toHaveDisplayValue("11");
});

test("a request withdrawn during the GM's review can no longer be applied", async () => {
  proposals = [fireball()];
  const { user } = open("gm");
  await review(user);
  proposals = [];
  act(() => socket().serverEmit(EncounterSocketEvents.PROPOSALS_CHANGED, {}));
  expect(await screen.findByText("This request is no longer open.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
});

test.each(["conflict", "lost reply"])("Apply wins a race with Withdraw (%s) and the player sees the result", async failure => {
  proposals = [fireball()];
  const { useId } = proposals[0];
  server.use(
    http.post("/api/dnd5e/encounters/7/history/:runId/proposals", () => {
      proposals = [];
      return failure === "conflict" ? new Response(null, { status: 409 }) : Response.error();
    }),
    http.get(`/api/dnd5e/encounters/7/history/${RUN}/uses/${useId}`, () => json({ saved: true, operationId: "fireball", version: 42, isEffective: true })),
  );
  const { user } = open("desktop");
  await user.click(await screen.findByRole("button", { name: "View Fireball" }));
  await user.click(await screen.findByRole("button", { name: "Withdraw" }));
  expect(await screen.findByText(/· Applied/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
});
