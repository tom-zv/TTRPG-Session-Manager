import type { ReactElement } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { EncounterErrorCode } from "shared/sockets/encounters/errors.js";
import type { CampaignDTO, CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import { knight } from "shared/domain/encounters/dnd5e/pcPaladin/fixtures.testSupport.js";
import type { EffectApplication, EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { WIZARD_MARK } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import type { PrimalBeast } from "shared/DTO/pcSheets/ranger.js";
import type { PcClassId, PcFeatureId, PcManualPoolId, PcCondition, PcSheet, PcSheetCommand, PcSpellId, PcSpellSourceId, PcSheetConflict, PcSheetContext } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEncounterState, DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { entity, reactionMark, spentReactions, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { beast, druidFixture } from "shared/domain/encounters/dnd5e/pcDruid/fixture.testSupport.js";
import { held as monkBuild, sheetOf, use as useMonkAction } from "shared/domain/encounters/dnd5e/pcMonk/monk.testSupport.js";
import { PALADIN_ID } from "shared/domain/encounters/dnd5e/pcPaladin/fixtures.testSupport.js";
import { beastMaster, companion, drakewarden, petHunter, rangerFixture } from "shared/domain/encounters/dnd5e/pcRanger.testSupport.js";
import { turnLabel } from "src/test/turnLabel.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { installLayoutApis, installMatchMedia, setViewportWidth } from "src/test/fakes/matchMedia.js";
import "src/test/preloadPrepSections.js";
import { AppRoutes } from "src/app/router.js";
import { usePcSheet } from "src/pages/Compendium/api/query/usePcSheet.js";
import { PC_SHEET_KEYS } from "src/pages/Compendium/api/query/pcSheetKeys.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import { MY_CHARACTER_KEYS } from "src/pages/Compendium/api/query/myCharacterKeys.js";
import { ALL_PC_COMMANDS, GEAR_IDS, NERIS_IDS, gearHeavyNeris, nerisVoss, newPc, reprojectSheet } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
vi.mock("src/pages/SoundManager/components/SoundManager.js", () => ({ default: () => null }));
vi.mock("src/pages/Compendium/components/Compendium.js", () => ({ Compendium: () => null }));

const player = testUser({ id: 2, username: "table-player", isGm: false });
const gm = testUser({ id: 1, username: "table-gm", isGm: true });
const ashes: CampaignDTO = { id: 11, name: "Ashes", description: "", driveUrl: null, archived: false };
const AMBUSH = 101;
const ambush: CurrentEncounterDTO = {
  id: AMBUSH, system: "dnd5e", campaignId: ashes.id, name: "Ambush at the ford", description: "", location: "",
  difficulty: "", status: "active", createdAt: "2026-11-01T00:00:00.000Z",
};
const ambushSummary: DnD5eEncounterSummary = { ...ambush, status: "active", entityCount: 4 } as DnD5eEncounterSummary;

const template = (templateId: number, name: string, role: DnD5eEntityDetails["role"], controllerUserIds: number[] = []): DnD5eEntityDetails => ({
  templateId, name, role, controllerUserIds, createdAt: "2026-01-01T00:00:00.000Z", source: "homebrew", imported: false,
  locallyEdited: false, ac: 15, hp: 40, speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
});
const NERIS = nerisVoss.entity.templateId;
const neris = template(NERIS, "Neris Voss", "pc", [player.id]);
const goblin = template(200, "Goblin", "creature");
const ember = template(201, "Ember", "npc", [player.id]);
const bram = template(202, "Bram", "pc", [player.id]);
const cora = template(203, "Cora", "pc", [7]);
const TEMPLATES = [neris, goblin, ember, bram, cora];
const summary = (details: DnD5eEntityDetails): DnD5eEntitySummary => ({
  templateId: details.templateId, name: details.name, role: details.role, hp: details.hp, size: details.size,
  featuredNpc: false, source: details.source, imported: false, locallyEdited: false,
});

/** The goblin holds the turn; Neris is concentrating and has used her reaction. */
const fight = (extra: DnD5eEncounterState["entityStates"] = []): DnD5eEncounterState => spentReactions(state(3, {
  id: AMBUSH,
  version: 4,
  currentTurn: 1,
  entityStates: [
    entity({ instanceId: 0, templateId: NERIS, maxHp: 40, currentHp: 33, isConcentrating: true }),
    entity({ instanceId: 1, templateId: goblin.templateId, maxHp: 7, currentHp: 7 }),
    entity({ instanceId: 2, templateId: ember.templateId, maxHp: 10, currentHp: 10 }),
    ...extra,
  ],
  initiativeOrder: [0, 1, 2, ...extra.map(added => added.instanceId)],
  nextInstanceId: 3 + extra.length,
}), 0);

const COMMANDS = ALL_PC_COMMANDS.filter(kind => !["setHp", "setTempHp", "setConditions", "setExhaustion", "rest"].includes(kind));
const liveContext = (campaignId = ashes.id): PcSheetContext => ({
  campaignId,
  authority: {
    kind: "live", encounterId: AMBUSH, instanceId: 0, operationVersion: 4,
    // Deliberately unlike the board: the quick header must show the board's numbers.
    vitals: { currentHp: 12, maxHp: 99, tempHp: 0, exhaustion: 0, conditions: [] },
    combat: { conditions: [], deathSaveSuccesses: 0, deathSaveFailures: 0, reactionSpent: false, isConcentrating: false },
  },
  capabilities: { editBuild: true, commands: COMMANDS, liveActions: true },
});
const unspentPlay = { ...nerisVoss.play, spent: { ...nerisVoss.play.spent, [NERIS_IDS.magicalCunningPool]: 0 } };
const liveNeris: PcSheet = reprojectSheet(nerisVoss, { play: unspentPlay, context: liveContext() });
const spentNeris: PcSheet = reprojectSheet(liveNeris, {
  play: { ...unspentPlay, spent: { ...unspentPlay.spent, [NERIS_IDS.magicalCunningPool]: 1 } },
  revisions: { ...liveNeris.revisions, play: liveNeris.revisions.play + 1 },
});

let sheetReads: string[];
let served: PcSheet;
let commands: PcSheetCommand[];
let myCharacters: DnD5eEntityDetails[];
let joinState: DnD5eEncounterState;

beforeEach(() => {
  installLayoutApis();
  installMatchMedia();
  localStorage.setItem(`ttrpg.lastCampaign.${player.id}`, String(ashes.id));
  localStorage.setItem(`ttrpg.lastCampaign.${gm.id}`, String(ashes.id));
  sheetReads = [];
  served = liveNeris;
  commands = [];
  myCharacters = [neris];
  joinState = fight();
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/campaigns", () => json({ campaigns: [ashes] })),
    http.get("/api/campaigns/:id/current-encounter", () => json({ encounter: ambush })),
    http.get("/api/campaigns/:id/encounter-history", () => json({ encounters: [] })),
    http.get("/api/campaigns/:id/party", () => json({ party: [] })),
    http.get("/api/campaigns/:id/invitations", () => json({ invitations: [] })),
    http.get("/api/campaigns/:id/members", () => json({ members: [] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: TEMPLATES })),
    http.get("/api/dnd5e/entities/summary", () => json({ entities: [] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: myCharacters.map(summary) })),
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [ambushSummary] })),
    http.get("/api/dnd5e/encounters/:id/history", () => json({
      encounterId: AMBUSH, version: joinState.version, phase: joinState.phase, runId: null, entries: [], nextCursor: null,
    })),
    http.get("/api/dnd5e/encounters/:id/details", () => json({ encounterDetails: ambushSummary })),
    http.get("/api/users", () => json({ users: [] })),
    http.get("/api/dnd5e/entities/:id/pc-sheet", ({ request, params }) => {
      sheetReads.push(`${params.id}?${new URL(request.url).searchParams.toString()}`);
      return json(served);
    }),
  );
  const socket = fakeSocket("/encounter");
  socket.autoAck("campaign:watch", () => ({ success: true }));
  socket.autoAck("encounter:leave", () => ({ success: true }));
  socket.autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(joinState) }));
  socket.autoAck("pc-sheet:watch", () => ({ success: true }));
});

afterEach(() => resetFakeSockets());

const socket = () => fakeSocket("/encounter");
const page = () => within(document.getElementById("encounter-manager-page")!);
const row = (name: string) => {
  const rows = page().getAllByRole("button", { name: new RegExp(name) }).filter(element => element.hasAttribute("aria-pressed")
    && element.closest("[role=dialog]") === null && !/^My sheet/i.test(element.getAttribute("aria-label") ?? ""));
  expect(rows).toHaveLength(1);
  return rows[0];
};
const panel = () => screen.getByRole("dialog", { name: "Neris Voss" });
const queryPanel = () => screen.queryByRole("dialog", { name: "Neris Voss" });
const mySheet = () => page().getByRole("button", { name: /^My sheet/i });
const operation = (version: number, appliedEvents: EncounterOperation["appliedEvents"]): EncounterOperation => ({
  encounterId: AMBUSH, operationId: `op-${version}`, version, createdAt: "2026-12-05T00:00:00.000Z", appliedEvents,
});
const deliver = (op: EncounterOperation) => act(() => socket().serverEmit("encounter:operation", op));
const sheetSignal = (reason: "sheet" | "live-vitals") => act(() => socket().serverEmit("pc-sheet:changed", { reason }));

async function openPlayerBoard(route = `/encounter-manager/${ashes.id}`, beside?: ReactElement, turn = turnLabel("Current turn", "Goblin")) {
  const rendered = renderWithProviders(<><AppRoutes /><RouterProbe />{beside}</>, { route, user: player, sessionToken: "player-token" });
  await waitFor(() => expect(document.getElementById("encounter-manager-page")).not.toBeNull());
  expect(await page().findByRole("heading", { name: ambush.name })).toBeInTheDocument();
  expect(await page().findByText(turn)).toBeInTheDocument();
  return rendered;
}
/** The panel's Limited uses section (Actions repeats a pinned counter). */
const limitedUses = () => within(within(panel()).getByRole("region", { name: "Limited uses" }));

function liveGuardian() {
  const classId = "inventor" as PcClassId;
  const poolId = "pull" as PcManualPoolId;
  const context = liveContext();
  context.capabilities.commands = [...COMMANDS, "artificer"];
  const origin = (name: string, catalogId: number) => ({ name, catalogId, book: "EFA", choices: [] });
  return reprojectSheet(newPc, {
    entity: neris, context, inventory: [{ rowId: "suit", name: "Plate", equipped: true, category: "heavy armor", quantity: 1 }],
    play: { ...newPc.play, artificer: { classId, armor: "suit" } },
    build: {
      ...newPc.build, classes: [{ id: classId, origin: origin("Artificer", 1), level: 15, hitDie: 8, subclass: origin("Armorer", 2) }],
      features: ["Arcane Armor", "Guardian", "Perfected Armor"].map((name, i) => ({
        name, classId, id: ("art-" + i) as PcFeatureId, choices: [], source: origin(name, 3 + i),
        category: "subclass", paragraphs: [], ...(name === "Guardian" && { poolIds: [poolId] }),
      })),
      pools: [{ id: poolId, label: "Guardian", source: origin("Guardian", 4), resourceKey: "guardian", capacity: 4,
        scaling: { kind: "fixed", amount: 4, classId }, recovery: [{ on: "long", kind: "all" }] }],
    },
  });
}

/** Neris as a Ranger with the free Hunter's Mark, on a board with someone hidden, in reserve and in the Grave. */
function liveRanger() {
  const base = rangerFixture(5);
  const bless = { ...base.build.spellSources[0].spells[0], id: "bless" as PcSpellId, name: "Bless", spellId: undefined };
  base.build.spellSources[0].spells.push(bless);
  served = { ...reprojectSheet(base, { entity: neris, ranger: base.ranger, context: liveContext() }),
    huntersMarks: [{ sourceId: "source" as PcSpellSourceId, spellId: "mark" as PcSpellId, printing: "revised" }] };
  const other = (instanceId: number, displayName: string, more = {}) => entity({ instanceId, templateId: goblin.templateId, displayName, maxHp: 7, currentHp: 7, ...more });
  joinState = fight([other(3, "Lurker", { hidden: true }), other(4, "Late", { inReserve: true }), other(5, "Fallen", { inGrave: true })]);
  joinState.entityStates[0].isConcentrating = false;
}
/** What the server recorded for a mark by Neris. */
const markedBy = (id: number, quarry: number, name = "Hunter's Mark", cast = true): EffectApplication => ({
  id, revision: 1, source: 0, clock: null, recipients: [{ id: id + 1, instanceId: quarry, overrides: {} }],
  ...(cast && { cast: { name: "huntersMark", printing: "revised" } }),
  snapshot: { name, concentration: true, duration: { kind: "manual" }, sources: [], saves: [], conditions: [], suppress: [], implications: [] },
});
const effectsOf = (...applications: EffectApplication[]): EffectsState =>
  ({ version: 1, nextId: 50, applications, pending: [], legacy: [], manualConcentration: [], fallenProne: [] });
const marked = (version: number, ...applications: EffectApplication[]) => operation(version, [{ type: "effectChange", values: {
  kind: "manual", affectedIds: [1], references: [0], nextId: 50, keys: { applications: [7, 9], legacy: [], pending: [], manualConcentration: [], fallenProne: [] },
  resolved: { applications, legacy: [], pending: [], manualConcentration: [], fallenProne: [] } } }]);
const castDialog = async (user: ReturnType<typeof userEvent.setup>, spell: string) => {
  await user.click(await screen.findByRole("button", { name: `Cast ${spell}` }));
  return within(screen.getByRole("dialog", { name: `Cast ${spell}` }));
};
const asked = () => socket().emitsOf("encounter:request");

describe("Hunter's Mark on the board", () => {
  test.each([390, 1440])("asks for a quarry the player can see before it takes a payment at %i px", async width => {
    installMatchMedia(width, width < 500 ? { pointer: "coarse" } : {});
    liveRanger();
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    let dialog = await castDialog(user, "Hunter's Mark");
    const quarry = dialog.getByRole("combobox", { name: /Quarry/ });
    expect(quarry).toHaveFocus();
    expect(within(quarry).getAllByRole("option").map(option => option.textContent)).toEqual(["Choose a creature", "Goblin", "Ember", "Not on the board"]);
    await user.click(dialog.getByRole("button", { name: /Favored Enemy/ })); // Nobody is chosen yet.
    await user.selectOptions(quarry, "Goblin");
    await user.keyboard("{Escape}");
    expect(asked()).toEqual([]);
    dialog = await castDialog(user, "Hunter's Mark");
    expect(dialog.getByRole("combobox", { name: /Quarry/ })).toHaveValue("");
    await user.selectOptions(dialog.getByRole("combobox", { name: /Quarry/ }), "Goblin");
    await user.click(dialog.getByRole("button", { name: /Favored Enemy/ }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0][0]).toMatchObject({ baseVersion: 4, requestedEvents: [{ type: "useMark", values: { targetId: 0, quarryId: 1,
      command: { kind: "cast", sourceId: "source", spellId: "mark", payment: { kind: "freeUse" } } } }] });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Cast Hunter's Mark" })).toBeNull());
    expect(commands).toEqual([]);
  });

  test("a quarry off the board pays on the sheet alone", async () => {
    liveRanger();
    const user = userEvent.setup();
    server.use(http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
      commands.push(await request.json() as PcSheetCommand);
      return json(served);
    }));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const dialog = await castDialog(user, "Hunter's Mark");
    await user.selectOptions(dialog.getByRole("combobox", { name: /Quarry/ }), "Not on the board");
    expect(dialog.getByText("Pays for the cast. The board shows no mark.")).toBeVisible();
    await user.click(dialog.getByRole("button", { name: /Level 1 slot/ }));
    await waitFor(() => expect(commands).toMatchObject([{ kind: "cast", noQuarry: true, payment: { kind: "slot" } }]));
    expect(asked()).toEqual([]);
  });

  test.each([390, 1440])("a Winter Walker's roll and form go to the board with the mark, and new temporary HP asks again at %i px", async width => {
    installMatchMedia(width, width < 500 ? { pointer: "coarse" } : {});
    liveRanger();
    served = { ...served, winterWalker: { level: 5, marks: [{ sourceId: "source" as PcSpellSourceId, spellId: "mark" as PcSpellId }] } };
    joinState.entityStates[0].tempHp = 3;
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const dialog = await castDialog(user, "Hunter's Mark");
    const quarry = dialog.getByRole("combobox", { name: /Quarry/ });
    await user.selectOptions(quarry, "Goblin");
    await user.click(dialog.getByRole("button", { name: /Favored Enemy/ }));
    await user.type(dialog.getByRole("spinbutton", { name: "d10 result" }), "6");
    await user.selectOptions(dialog.getByRole("combobox", { name: /Temporary HP/ }), "Replace with new 11");
    expect(dialog.queryByRole("combobox", { name: /Frozen Haunt/ })).toBeNull();
    // Someone gives them better temporary HP before they press.
    deliver(operation(5, [{ type: "setTempHp", values: { targetId: 0, tempHp: 12 } }]));
    expect(await dialog.findByRole("option", { name: "Keep existing 12" })).toBeInTheDocument();
    expect(dialog.getByRole("combobox", { name: /Temporary HP/ })).toHaveValue("");
    await user.click(dialog.getByRole("button", { name: /Favored Enemy/ }));
    expect(asked()).toEqual([]);
    await user.selectOptions(dialog.getByRole("combobox", { name: /Temporary HP/ }), "Replace with new 11");
    await user.click(dialog.getByRole("button", { name: /Favored Enemy/ }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0][0]).toMatchObject({ baseVersion: 5, requestedEvents: [{ type: "useMark", values: { targetId: 0, quarryId: 1,
      command: { winter: { roll: 6, tempHp: { choice: "replace", over: 12 } } } } }] });
    expect(commands).toEqual([]);
  });

  test("a Winter Walker's quarry off the board still brings temporary HP there, unless they keep what they have", async () => {
    liveRanger();
    served = { ...served, winterWalker: { level: 5, marks: [{ sourceId: "source" as PcSpellSourceId, spellId: "mark" as PcSpellId }] } };
    joinState.entityStates[0].tempHp = 3;
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => ({ success: true }));
    server.use(http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
      commands.push(await request.json() as PcSheetCommand);
      return json(served);
    }));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    for (const choice of ["Keep existing 3", "Replace with new 11"]) {
      const dialog = await castDialog(user, "Hunter's Mark");
      await user.selectOptions(dialog.getByRole("combobox", { name: /Quarry/ }), "Not on the board");
      await user.type(dialog.getByRole("spinbutton", { name: "d10 result" }), "6");
      await user.selectOptions(dialog.getByRole("combobox", { name: /Temporary HP/ }), choice);
      await user.click(dialog.getByRole("button", { name: /Favored Enemy/ }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Cast Hunter's Mark" })).toBeNull());
    }
    expect(commands).toMatchObject([{ noQuarry: true, winter: { roll: 6, tempHp: { choice: "keep", over: 3 } } }]);
    expect(asked()).toHaveLength(1);
    expect(asked()[0][0]).toMatchObject({ requestedEvents: [{ type: "useMark", values: { targetId: 0, command: { noQuarry: true, winter: { roll: 6, tempHp: { choice: "replace", over: 3 } } } } }] });
  });

  test("a refused answer about temporary HP that a hit has since changed is asked again in the same dialog", async () => {
    liveRanger();
    served = { ...served, winterWalker: { level: 5, marks: [{ sourceId: "source" as PcSpellSourceId, spellId: "mark" as PcSpellId }] } };
    joinState.entityStates[0].tempHp = 23;
    const user = userEvent.setup();
    const message = "Your temporary HP changed. Choose again whether to keep or replace it.";
    server.use(http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
      commands.push(await request.json() as PcSheetCommand);
      return commands.length > 1 ? json(served) : json({ message, reason: "stale", domain: "play", sheet: served }, 409);
    }));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const dialog = await castDialog(user, "Hunter's Mark");
    await user.selectOptions(dialog.getByRole("combobox", { name: /Quarry/ }), "Not on the board");
    await user.type(dialog.getByRole("spinbutton", { name: "d10 result" }), "6");
    await user.selectOptions(dialog.getByRole("combobox", { name: /Temporary HP/ }), "Keep existing 23");
    await user.click(dialog.getByRole("button", { name: /Favored Enemy/ }));
    expect(await dialog.findByText(/Your temporary HP changed/)).toBeVisible();
    // The hit that the server already knew of arrives.
    deliver(operation(5, [{ type: "setTempHp", values: { targetId: 0, tempHp: 3 } }]));
    expect(await dialog.findByRole("option", { name: "Keep existing 3" })).toBeInTheDocument();
    expect(dialog.getByRole("combobox", { name: /Temporary HP/ })).toHaveValue("");
    await user.click(dialog.getByRole("button", { name: /Favored Enemy/ }));
    expect(commands).toHaveLength(1);
    await user.selectOptions(dialog.getByRole("combobox", { name: /Temporary HP/ }), "Keep existing 3");
    await user.click(dialog.getByRole("button", { name: /Favored Enemy/ }));
    await waitFor(() => expect(commands).toMatchObject([{ winter: { tempHp: { over: 23 } } }, { winter: { tempHp: { over: 3 } } }]));
  });

  test("names what ends, and asks again when that or the quarry changed", async () => {
    liveRanger();
    joinState.effects = effectsOf(markedBy(7, 1, "Bane", false));
    joinState.entityStates[0].isConcentrating = true;
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const dialog = await castDialog(user, "Hunter's Mark");
    const quarry = dialog.getByRole("combobox", { name: /Quarry/ });
    await user.selectOptions(quarry, "Ember");
    expect(dialog.getByText("Ends Bane on Goblin.")).toBeVisible();
    deliver(marked(5, markedBy(9, 3, "Hex", false)));
    expect(await dialog.findByRole("alert")).toHaveTextContent("Concentration changed. Choose again. Nothing was spent.");
    // It is on someone the player does not see, so only that something ends is said.
    expect(dialog.getByText("Ends your current concentration.")).toBeVisible();
    await user.click(dialog.getByRole("button", { name: /Favored Enemy/ }));
    expect(asked()).toEqual([]);
    await user.selectOptions(quarry, "Ember");
    deliver(operation(6, [{ type: "moveToGrave", values: { targetId: 2 } }]));
    expect(await dialog.findByRole("alert")).toHaveTextContent("That creature is no longer available. Choose again. Nothing was spent.");
    await user.selectOptions(quarry, "Goblin");
    await user.click(dialog.getByRole("button", { name: /Favored Enemy/ }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0][0]).toMatchObject({ baseVersion: 6, requestedEvents: [{ values: { quarryId: 1,
      replaces: { source: 0, manual: false, applications: [{ id: 9, recipients: [10] }] } } }] });
  });

  test("another spell with concentration says that it ends the mark and does so on the board", async () => {
    liveRanger();
    joinState.effects = effectsOf(markedBy(7, 1));
    joinState.entityStates[0].isConcentrating = true;
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const dialog = await castDialog(user, "Bless");
    expect(dialog.queryByRole("combobox", { name: /Quarry/ })).toBeNull();
    await user.click(dialog.getByRole("button", { name: /Level 1 slot · Ends Hunter's Mark on Goblin/ }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    const { values } = (asked()[0][0] as { requestedEvents: { values: object }[] }).requestedEvents[0];
    expect(values).toMatchObject({ targetId: 0, command: { spellId: "bless" }, replaces: { applications: [{ id: 7 }] } });
    expect(values).not.toHaveProperty("quarryId");
  });

  test("a pick made before the sheet's own focus or the creature changed is dropped, not kept in hiding", async () => {
    const base = rangerFixture(5);
    const monk = monkBuild(5, "shadow", ["darkness"]);
    base.build.classes.push(...monk.classes);
    base.build.features.push(...monk.features);
    base.build.pools.push(...monk.pools);
    liveRanger();
    const { huntersMarks } = served;
    const calm = { ...reprojectSheet(base, { entity: neris, ranger: base.ranger, context: liveContext() }), huntersMarks };
    served = calm;
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const dialog = await castDialog(user, "Hunter's Mark");
    const quarry = dialog.getByRole("combobox", { name: /Quarry/ });
    await user.selectOptions(quarry, "Goblin");
    // Someone else who runs this character starts Darkness.
    const dark = (rounds: number, play: number) => ({ ...reprojectSheet(calm, {
      play: { ...calm.play, monk: { classId: monk.classes[0].id, effects: [{ grant: "darkness", featureId: monk.features.find(row => row.id.startsWith("darkness"))!.id,
        key: "darkness", label: "Darkness · Concentration", duration: "tenMinutes", rounds, castAt: 9 }] } },
      revisions: { ...calm.revisions, play } }), huntersMarks });
    served = dark(100, calm.revisions.play + 1);
    await sheetSignal("sheet");
    expect(await dialog.findByRole("alert")).toHaveTextContent("Concentration changed. Choose again. Nothing was spent.");
    expect(dialog.getByText("Ends Darkness.")).toBeVisible();
    expect(quarry).toHaveValue("");
    await user.click(dialog.getByRole("button", { name: /Favored Enemy/ }));
    await user.selectOptions(quarry, "Goblin");
    expect(dialog.queryByRole("alert")).toBeNull();
    // A passing round changes nothing that was agreed to.
    const reads = sheetReads.length;
    served = dark(99, calm.revisions.play + 2);
    await sheetSignal("sheet");
    await waitFor(() => expect(sheetReads.length).toBeGreaterThan(reads));
    expect(quarry).toHaveValue("1");
    deliver(operation(5, [{ type: "setHidden", values: { targetId: 1, hidden: true } }]));
    expect(await dialog.findByRole("alert")).toHaveTextContent("That creature is no longer available.");
    deliver(operation(6, [{ type: "setHidden", values: { targetId: 1, hidden: false } }]));
    expect(await within(quarry).findByRole("option", { name: "Goblin" })).toBeInTheDocument();
    expect(quarry).toHaveValue("");
    await user.click(dialog.getByRole("button", { name: /Favored Enemy/ }));
    expect(asked()).toEqual([]);
    await user.selectOptions(quarry, "Goblin");
    await user.click(dialog.getByRole("button", { name: /Favored Enemy/ }));
    await waitFor(() => expect(asked()).toHaveLength(1));
  });

  test.each([["a player", player, "Ends Hex on Ember."], ["the GM", gm, "Ends Goblin — Hex on Ember."]] as const)(
    "%s reads what ends without a creature that only the GM knows", async (_who, viewer, ends) => {
      liveRanger();
      // The GM moved a creature's effect to Neris, then hid that creature.
      joinState.effects = effectsOf({ ...markedBy(7, 2, "Goblin — Hex", false), formerSources: [3] });
      joinState.entityStates[0].isConcentrating = true;
      const user = userEvent.setup();
      if (viewer.isGm) {
        renderWithProviders(<AppRoutes />, { route: `/encounter-manager/${ashes.id}/${AMBUSH}`, user: gm, sessionToken: "gm-token" });
        await screen.findByText("Next: Ember");
        await user.click(row("Neris Voss"));
      } else {
        await openPlayerBoard();
        await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
      }
      const dialog = await castDialog(user, "Hunter's Mark");
      await user.selectOptions(dialog.getByRole("combobox", { name: /Quarry/ }), "Goblin");
      expect(dialog.getByText(ends)).toBeVisible();
    });

  test("a refused cast says why, and one without an answer is never sent again", async () => {
    liveRanger();
    const user = userEvent.setup();
    let answer: unknown = { success: false, error: "Concentration changed. Choose again." };
    socket().autoAck("encounter:request", () => answer);
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const dialog = await castDialog(user, "Hunter's Mark");
    await user.selectOptions(dialog.getByRole("combobox", { name: /Quarry/ }), "Goblin");
    await user.click(dialog.getByRole("button", { name: /Favored Enemy/ }));
    expect(await dialog.findByText(/Concentration changed\. Choose again\./)).toBeVisible();
    answer = undefined;
    const joins = socket().emitsOf("encounter:join").length;
    await user.selectOptions(dialog.getByRole("combobox", { name: /Quarry/ }), "Goblin");
    await user.click(dialog.getByRole("button", { name: /Favored Enemy/ }));
    expect(await screen.findByText(/No answer came for the cast/)).toBeVisible();
    // Whether it was paid is unknown until the board has been read, so nothing here may say that it was not.
    deliver(operation(5, [{ type: "moveToGrave", values: { targetId: 1 } }]));
    expect(screen.queryByText(/Nothing was spent/)).toBeNull();
    await waitFor(() => expect(socket().emitsOf("encounter:join")).toHaveLength(joins + 1));
    expect(asked()).toHaveLength(2);
  });

  describe("after the quarry fell", () => {
    /** Neris marked the goblin, which has dropped since. On her own turn unless told otherwise. */
    const fallen = (currentTurn = 0, printing: "revised" | "older" = "revised") => {
      liveRanger();
      joinState.effects = { ...effectsOf({ ...markedBy(7, 1), cast: { name: "huntersMark", printing } }), markDrops: [{ id: 7, turn: null }] };
      joinState.currentTurn = currentTurn;
      joinState.entityStates[0].isConcentrating = true;
      joinState.entityStates[1].currentHp = 0;
    };
    const openSheet = async (user: ReturnType<typeof userEvent.setup>, turn = turnLabel("Your turn", "Neris Voss")) => {
      await openPlayerBoard(undefined, undefined, turn);
      await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
      await screen.findByRole("button", { name: "Cast Hunter's Mark" });
    };
    const strip = () => within(screen.getByRole("region", { name: "Move Hunter's Mark" }));
    const anyStrip = () => screen.queryByRole("region", { name: "Move Hunter's Mark" });
    const pick = (user: ReturnType<typeof userEvent.setup>, name: string) => user.selectOptions(strip().getByRole("combobox", { name: "New quarry" }), name);
    const press = (user: ReturnType<typeof userEvent.setup>) => user.click(strip().getByRole("button", { name: "Move · Bonus Action" }));

    test.each([390, 1440])("moves the same mark to a creature the player can see, without a payment, at %i px", async width => {
      installMatchMedia(width, width < 500 ? { pointer: "coarse" } : {});
      fallen();
      const user = userEvent.setup();
      socket().autoAck("encounter:request", () => ({ success: true }));
      await openSheet(user);
      expect(strip().getByText("Goblin dropped to 0 HP. Hunter's Mark can move.")).toBeVisible();
      expect(strip().getAllByRole("option").map(option => option.textContent)).toEqual(["New quarry", "Ember"]);
      expect(strip().getByRole("button", { name: "Move · Bonus Action" })).toBeDisabled();
      await pick(user, "Ember");
      expect(asked()).toEqual([]);
      await press(user);
      await waitFor(() => expect(asked()).toHaveLength(1));
      expect(asked()[0][0]).toMatchObject({ baseVersion: 4, requestedEvents: [
        { type: "moveMark", values: { targetId: 0, applicationId: 7, quarryId: 2 } }] });
      expect(commands).toEqual([]);
      deliver(operation(5, [{ type: "effectChange", values: { kind: "moveMark", affectedIds: [2], references: [0, 1], nextId: 50,
        keys: { applications: [7], legacy: [], pending: [], manualConcentration: [], fallenProne: [], markDrops: [7] },
        resolved: { applications: [{ ...markedBy(7, 2), revision: 2 }], legacy: [], pending: [], manualConcentration: [], fallenProne: [], markDrops: [] } } }]));
      await waitFor(() => expect(anyStrip()).toBeNull());
    });

    test("says when it can move and offers nothing until then", async () => {
      fallen(1);
      const user = userEvent.setup();
      await openSheet(user, turnLabel("Current turn", "Goblin"));
      expect(strip().getByText("Goblin dropped to 0 HP. Hunter's Mark can move on Neris Voss's turn.")).toBeVisible();
      expect(strip().queryByRole("combobox")).toBeNull();
      expect(strip().queryByRole("button")).toBeNull();
    });

    test("an older mark waits for a later turn than the one of the fall", async () => {
      fallen(0, "older");
      joinState.effects!.markDrops = [{ id: 7, turn: {
        occurrence: null, round: joinState.currentRound, slotId: currentSlot(rosterState(joinState))!.id } }];
      const user = userEvent.setup();
      await openSheet(user);
      expect(strip().getByText(/can move on a later turn of Neris Voss\./)).toBeVisible();
      expect(strip().queryByRole("combobox")).toBeNull();
    });

    test.each<[string, () => void]>([
      ["a mark whose quarry never fell", () => { delete joinState.effects!.markDrops; }],
      ["a quarry hidden from the player", () => { joinState.entityStates[1].hidden = true; }],
      ["a table that hides monster HP", () => { joinState.settings = { ...joinState.settings, visibility: { ...joinState.settings.visibility, monsterHp: "hidden" } }; }],
      ["a sheet bound to another copy", () => {
        const { authority } = served.context;
        if (authority.kind === "live") authority.instanceId = 9;
      }],
    ])("offers nothing for %s", async (_case, change) => {
      fallen();
      change();
      await openSheet(userEvent.setup());
      expect(anyStrip()).toBeNull();
    });

    test("drops a pick that left, and gives the reason of a refusal", async () => {
      fallen();
      const user = userEvent.setup();
      socket().autoAck("encounter:request", () => ({ success: false, error: "There is no mark to move. Review the board and try again." }));
      await openSheet(user);
      await pick(user, "Ember");
      deliver(operation(5, [{ type: "setHidden", values: { targetId: 2, hidden: true } }]));
      expect(await strip().findByRole("alert")).toHaveTextContent("That creature is no longer available. Choose again.");
      deliver(operation(6, [{ type: "setHidden", values: { targetId: 2, hidden: false } }]));
      await strip().findByRole("option", { name: "Ember" });
      expect(strip().getByRole("combobox")).toHaveValue("");
      expect(strip().getByRole("button")).toBeDisabled();
      await pick(user, "Ember");
      await press(user);
      expect(await strip().findByRole("alert")).toHaveTextContent("There is no mark to move. Review the board and try again.");
      expect(asked()).toHaveLength(1);
      expect(asked()[0][0]).toMatchObject({ baseVersion: 6 });
    });

    test("a move without an answer is read back and never sent again", async () => {
      fallen();
      const user = userEvent.setup();
      socket().autoAck("encounter:request", () => undefined);
      await openSheet(user);
      const joins = socket().emitsOf("encounter:join").length;
      await pick(user, "Ember");
      await press(user);
      expect(await screen.findByText(/No answer came for the moved mark/)).toBeVisible();
      await waitFor(() => expect(socket().emitsOf("encounter:join")).toHaveLength(joins + 1));
      expect(asked()).toHaveLength(1);
    });

    test("the GM can move a mark whose hidden quarry the player is not told about", async () => {
      fallen();
      joinState.entityStates[1].hidden = true;
      const user = userEvent.setup();
      renderWithProviders(<AppRoutes />, { route: `/encounter-manager/${ashes.id}/${AMBUSH}`, user: gm, sessionToken: "gm-token" });
      await screen.findByText("Next: Goblin");
      await user.click(row("Neris Voss"));
      expect(await screen.findByRole("region", { name: "Move Hunter's Mark" })).toHaveTextContent("Goblin dropped to 0 HP.");
    });
  });
});

describe("encounter quick sheet", () => {
  test("the bound Wizard sees the live grant and ends Shape-Shifter through one versioned board request", async () => {
    const user = userEvent.setup();
    served = structuredClone(liveNeris);
    served.context.capabilities.commands.push("wizard");
    const entry = served.build.classes[0];
    entry.level = 10;
    entry.origin.applied = [WIZARD_MARK + "wizard"];
    entry.subclass = { name: "Transmuter", applied: [WIZARD_MARK + "transmuter"] };
    served.build.features.push({
      id: "shape" as PcFeatureId, name: "Shape-Shifter", source: { name: "Shape-Shifter", applied: [WIZARD_MARK + "shapeShifter"] },
      classId: entry.id, choices: [], category: "subclass", paragraphs: [], poolIds: [],
    });
    served.play.wizards = [{ classId: entry.id, form: { temporary: true, at: 8, beast: {
      name: "Wolf", size: "Medium", source: "XMM", cr: 0.25, ac: 12, hp: 11, speeds: { walk: 40 },
      abilityScores: { str: 14, dex: 15, con: 12, int: 3, wis: 12, cha: 6 },
    } } }];
    joinState.entityStates[0].tempHp = 6;
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard();
    await user.click(await page().findByRole("button", { name: /^My sheet/i }));
    await user.click(await screen.findByRole("button", { name: "Transmuter · Wolf" }));
    const dialog = within(screen.getByRole("dialog", { name: /Wizard · Level 10/ }));
    await user.click(dialog.getByRole("button", { name: "End concentration · lose 6 Temporary HP" }));
    await waitFor(() => expect(socket().emitsOf("encounter:request")[0]?.[0]).toMatchObject({
      baseVersion: 4, requestedEvents: [{ type: "useWizard", values: { targetId: 0,
        command: { kind: "wizard", classId: entry.id, action: { kind: "endShape" } } } }],
    }));
    expect(commands).toEqual([]);
    expect(socket().emitsOf("encounter:request")).toHaveLength(1);
  });

  test("the closed sheet's roster AC follows a sheet-only change, expiry and a reconnect", async () => {
    const character = { ...neris, ac: 17 };
    let ac: number | undefined;
    server.use(
      http.post("/api/dnd5e/entities/batch", () => json({ entities: [character, ...TEMPLATES.slice(1)] })),
      http.get("/api/dnd5e/encounters/:id/roster-armor", () => json({ version: 4, armor: ac ? [{ instanceId: 0, ac }] : [] })),
    );
    await openPlayerBoard();
    const shown = (value: number) => waitFor(() => expect(within(row("Neris Voss")).getByText(String(value))).toBeInTheDocument());
    await shown(17);
    ac = 18;
    act(() => socket().serverEmit("encounter:armorChanged"));
    await shown(18);
    ac = undefined;
    act(() => socket().serverEmit("encounter:armorChanged"));
    await shown(17);
    act(() => socket().serverDisconnect());
    ac = 18;
    act(() => socket().serverConnect());
    await shown(18);
    expect(sheetReads).toHaveLength(0);
  });

  test.each([390, 1440])("Paladin healing, auras and cover use the bound board vitals at %i px", async width => {
    installMatchMedia(width, width < 500 ? { pointer: "coarse" } : {});
    const user = userEvent.setup();
    const base = knight(15);
    const context = liveContext();
    context.capabilities.commands.push("paladin");
    const character = { ...neris, ac: 16 };
    const owner = base.build.classes[0].id;
    const play = { ...base.play, paladin: { owner, effects: { smiteProtection: { rounds: 1 } } } };
    served = reprojectSheet(base, { entity: character, play, context });
    const normal = reprojectSheet(base, { entity: character, context }).calculated.ac.total;
    expect(served.calculated.ac.total).toBe(normal + 2);
    server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [character, ...TEMPLATES.slice(1)] })));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const hp = await screen.findByText("33 / 40", { selector: "header strong" });
    expect(hp.parentElement).toHaveTextContent("AC " + (normal + 2));
    const panel = within(await screen.findByRole("group", { name: "Paladin actions" }));
    await user.click(panel.getByRole("button", { name: "Lay on Hands" }));
    expect(await screen.findByRole("button", { name: "Myself · 33/40 HP" })).toBeVisible();
    deliver(operation(5, [{ type: "setConditions", values: { targetId: 0,
      conditions: [{ name: "Stunned", duration: 1, startedOnRound: 1 }] } }]));
    await waitFor(() => expect(hp.parentElement).toHaveTextContent("AC " + normal));
    expect(commands).toHaveLength(0);
  });

  test.each([390, 1440])("Moon's active form supplies AC while the board supplies HP at %i px", async width => {
    installMatchMedia(width, width < 500 ? { pointer: "coarse" } : {});
    const user = userEvent.setup();
    const base = druidFixture(3, "moon", { known: [{ ...beast, name: "Brown Bear", cr: 1 }] });
    const character = { ...neris, ac: 17, abilityScores: { ...neris.abilityScores, wis: 20 } };
    const play = { ...base.play, druid: { ...base.play.druid!, shape: { form: 0, hours: 1, worn: [] } } };
    served = reprojectSheet(base, { entity: character, play, context: liveContext() });
    expect(served.calculated.ac.total).toBe(18);
    server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [character, ...TEMPLATES.slice(1)] })));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const hp = await screen.findByText("33 / 40", { selector: "header strong" });
    expect(hp.parentElement).toHaveTextContent("AC 18");
  });

  test("a Guardian reacts only after the live turn and conditions allow a pull", async () => {
    const user = userEvent.setup();
    served = liveGuardian();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    await user.click(await screen.findByRole("button", { name: "Artificer workshop" }));
    await user.click(screen.getByRole("button", { name: "Armorer" }));
    await user.type(screen.getByRole("textbox", { name: "Creature in range" }), "Ogre");
    const pull = () => screen.getByRole("button", { name: "Use pull reaction" });
    expect(pull()).toBeDisabled();
    expect(screen.getByText("Your reaction is already spent.")).toBeVisible();
    deliver(operation(5, [
      reactionMark(fight(), 0, false),
      { type: "setConditions", values: { targetId: 0, conditions: [{ name: "Stunned", duration: null, startedOnRound: null }] } },
    ]));
    expect(await screen.findByText("Stunned prevents reactions.")).toBeVisible();
    expect(pull()).toBeDisabled();
    deliver(operation(6, [{ type: "setConditions", values: { targetId: 0, conditions: [] } }]));
    await waitFor(() => expect(pull()).toBeEnabled());
    await user.click(pull());
    await waitFor(() => expect(socket().emitsOf("encounter:request").map(args => args[0])).toMatchObject([
      { baseVersion: 6, requestedEvents: [{ type: "useArtificer", values: { targetId: 0, command: {
        kind: "artificer", expected: served.revisions, action: { type: "guardianPull", target: "Ogre", inRange: true },
      } } }] },
    ]));
    expect(commands).toHaveLength(0);
  });

  test.each([1440, 390])("a Guardian sees the live Bloodied threshold and confirms a Field replacement on a %i px board", async width => {
    installMatchMedia(width, width < 500 ? { pointer: "coarse" } : {});
    const user = userEvent.setup();
    served = liveGuardian();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    await user.click(await screen.findByRole("button", { name: "Artificer workshop" }));
    await user.click(screen.getByRole("button", { name: "Armorer" }));
    const raise = () => screen.getByRole("button", { name: "Raise field" });
    // The sheet was Bloodied at its last read, but the board has 33 out of 40 HP.
    expect(raise()).toBeDisabled();
    deliver(operation(5, [{ type: "damage", values: { targetId: 0, amount: 13 } }]));
    await waitFor(() => expect(raise()).toBeEnabled());
    deliver(operation(6, [{ type: "setTempHp", values: { targetId: 0, tempHp: 15 } }]));
    await user.selectOptions(await screen.findByRole("combobox", { name: "Temporary HP · You" }), "keep");
    expect(raise()).toBeDisabled();
    await user.selectOptions(screen.getByRole("combobox", { name: "Temporary HP · You" }), "replace");
    await user.click(raise());
    await waitFor(() => expect(socket().emitsOf("encounter:request").map(args => args[0])).toMatchObject([
      { baseVersion: 6, requestedEvents: [{ type: "useArtificer", values: { targetId: 0,
        command: { kind: "artificer", expected: served.revisions, action: { type: "defensiveField", tempHp: "replace" } },
      } }] },
    ]));
    expect(commands).toHaveLength(0);
  });

  test.each([true, false])("a Druid accepts an equal live grant on the board and keeps the old one on the sheet (replace %s)", async replace => {
    const user = userEvent.setup();
    const context = liveContext();
    context.capabilities.commands = [...COMMANDS, "druid"];
    served = reprojectSheet(druidFixture(3, "spores"), { entity: neris, context });
    joinState.entityStates[0].tempHp = 12;
    server.use(http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
      commands.push(await request.json() as PcSheetCommand);
      return json(served);
    }));
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard();
    await user.click(await page().findByRole("button", { name: /^My sheet/i }));
    await user.click(await within(panel()).findByRole("button", { name: "Spores" }));
    const keep = screen.getByLabelText("Keep 12 temporary HP instead of taking 12");
    if (!replace) await user.click(keep);
    await user.click(screen.getByRole("button", { name: replace ? "Awaken spores · 1 Wild Shape" : "Spend 1 Wild Shape without activating benefits" }));
    const events = () => socket().emitsOf("encounter:request").map(args => args[0]);
    await waitFor(() => expect(events().length + commands.length).toBe(1));
    expect(events()).toMatchObject(replace ? [{ baseVersion: 4, requestedEvents: [{ type: "useDruid", values: {
      targetId: 0, command: { kind: "druid", action: { kind: "symbiosis" } },
    } }] }] : []);
    expect(commands).toMatchObject(replace ? [] : [{ kind: "druid", action: { kind: "symbiosis", keepTemp: true } }]);
  });

  test("the player can use Monk actions on a bound sheet and still see the new resistances after a refresh", async () => {
    const user = userEvent.setup();
    const build = monkBuild(18, undefined, ["superior"]);
    const original = sheetOf(build);
    served = reprojectSheet(liveNeris, { build, play: original.play });
    server.use(http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
      commands.push(await request.json() as PcSheetCommand);
      served = reprojectSheet(served, {
        play: useMonkAction(original, "superior", "resist").play,
        revisions: { ...served.revisions, play: served.revisions.play + 1 },
      });
      return json(served);
    }));
    await openPlayerBoard();
    await user.click(await page().findByRole("button", { name: /^My sheet/i }));
    const reader = within(panel());
    await user.click(await reader.findByRole("button", { name: /^Monk actions.*18\/18/ }));
    const menu = within(await screen.findByRole("dialog", { name: "Monk actions" }));
    await user.click(menu.getByRole("button", { name: "Defense" }));
    await user.click(menu.getByRole("button", { name: "Use Superior Defense" }));
    await waitFor(() => expect(commands).toEqual([expect.objectContaining({ kind: "monk", action: "superior", option: "resist" })]));
    await user.click(menu.getByRole("button", { name: "Close" }));
    await sheetSignal("sheet");
    expect(await reader.findByRole("button", { name: /^Monk actions.*15\/18/ })).toBeEnabled();
    expect(reader.getByText("thunder")).toBeInTheDocument();
  });

  test("one tap opens the player's sheet over the board, and Escape leaves the board exactly as it was", async () => {
    const user = userEvent.setup();
    await openPlayerBoard();
    // Board state that the panel must not touch: a selected row and an amount typed for it.
    await user.click(row("Goblin"));
    expect(row("Goblin")).toHaveAttribute("aria-pressed", "true");
    await user.click(page().getByRole("button", { name: "Heal" }));
    await user.keyboard("7");
    const joins = socket().emitsOf("encounter:join").length;
    const leaves = socket().emitsOf("encounter:leave").length;

    await user.click(await page().findByRole("button", { name: /^My sheet/i }));
    const sheet = within(panel());
    expect(panel()).toHaveAttribute("aria-modal", "false");
    expect(await sheet.findByRole("button", { name: "Fire Bolt" })).toBeInTheDocument();
    expect(limitedUses().getByRole("button", { name: "Spend one Magical Cunning use (pip 1)" })).toBeInTheDocument();
    await waitFor(() => expect(sheet.getByRole("heading", { name: "Neris Voss", level: 2 })).toHaveFocus());
    // The board stays mounted underneath.
    expect(page().getByText(turnLabel("Current turn", "Goblin"))).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(queryPanel()).not.toBeInTheDocument());
    expect(mySheet()).toHaveFocus();
    expect(page().getByRole("textbox", { name: /Amount/ })).toHaveValue("7");
    expect(row("Goblin")).toHaveAttribute("aria-pressed", "true");
    expect(socket().emitsOf("encounter:join")).toHaveLength(joins);
    expect(socket().emitsOf("encounter:leave")).toHaveLength(leaves);
    expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`);
  });

  test.each([1440, 390])("My sheet marks what the turn was spent on with one tap each at %i px, and has no such line after the fight", async width => {
    installMatchMedia(width, width < 500 ? { pointer: "coarse" } : {});
    const user = userEvent.setup();
    socket().holdAcks("encounter:request");
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const line = within(await screen.findByRole("group", { name: "This turn" }));
    expect(line.getAllByRole("button").map(button => button.getAttribute("aria-label"))).toEqual(["Action ready", "Bonus action ready", "Reaction used"]);
    await user.click(line.getByRole("button", { name: "Bonus action ready" }));
    const mark = { type: "setSpend", values: { targetId: 0, kind: "bonus", used: true, seen: { start: 0, count: 0 } } } as const;
    expect(socket().emitsOf("encounter:request").map(args => args[0])).toMatchObject([{ requestedEvents: [mark] }]);
    // A second mark waits for the answer to the first.
    expect(line.getByRole("button", { name: "Action ready" })).toBeDisabled();
    await act(async () => socket().ack("encounter:request", { success: true }));
    deliver(operation(5, [mark]));
    await user.click(await line.findByRole("button", { name: "Bonus action used" }));
    expect(socket().emitsOf("encounter:request").at(-1)![0]).toMatchObject({ requestedEvents: [{ values: { kind: "bonus", used: false, seen: { count: 1 } } }] });
    await act(async () => socket().ack("encounter:request", { success: true }));
    deliver(operation(6, [{ type: "endCombat", values: {} }]));
    await waitFor(() => expect(screen.queryByRole("group", { name: "This turn" })).toBeNull());
  });

  test("live vitals come from the board stream without rereading the sheet, and the panel offers no HP, death-save or rest controls", async () => {
    const user = userEvent.setup();
    await openPlayerBoard();
    await user.click(await page().findByRole("button", { name: /^My sheet/i }));
    const sheet = within(panel());
    await sheet.findByRole("button", { name: "Fire Bolt" });
    expect(sheet.getByText("33 / 40")).toBeInTheDocument();
    const status = () => within(sheet.getByRole("list", { name: "Status" }));
    expect(status().getByText("Concentrating")).toBeInTheDocument();
    expect(sheet.getByRole("button", { name: "Reaction used" })).toHaveAttribute("aria-pressed", "true");
    const reads = sheetReads.length;

    deliver(operation(5, [{ type: "damage", values: { targetId: 0, amount: 33 } }]));
    await sheetSignal("live-vitals");
    expect(await sheet.findByText("0 / 40")).toBeInTheDocument();
    deliver(operation(6, [
      { type: "setConditions", values: { targetId: 0, conditions: [{ name: "Prone", duration: null, startedOnRound: null }] } },
      { type: "setDeathSaves", values: { targetId: 0, successes: 1, failures: 2 } },
    ]));
    expect(await status().findByText("Prone")).toBeInTheDocument();
    expect(status().getByText(/Death saves 1✓ 2✗/)).toBeInTheDocument();
    deliver(operation(7, [{ type: "stabilize", values: { targetId: 0 } }]));
    expect(await status().findByText("Stable")).toBeVisible();
    expect(status().queryByText(/Death saves/)).toBeNull();
    expect(sheetReads).toHaveLength(reads);

    for (const name of [/hit points/i, /damage/i, /heal/i, /death save/i, /short rest/i, /long rest/i, /temporary/i]) {
      expect(sheet.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(sheet.queryByRole("spinbutton")).not.toBeInTheDocument();
    expect(sheet.getByText("Change HP on the board.")).toBeInTheDocument();
  });

  test("a lasting condition and the same temporary condition remain distinct on the read-only quick header", async () => {
    const carry: PcCondition = { id: "scar" as PcCondition["id"], name: "Blinded" };
    const blind = { name: carry.name, duration: null, startedOnRound: null };
    joinState.entityStates[0].conditions = [{ ...blind, carry }, blind];
    await openPlayerBoard();
    await userEvent.setup().click(await page().findByRole("button", { name: /^My sheet/i }));
    const sheet = within(panel());
    const status = within(await sheet.findByRole("list", { name: "Status" }));
    expect(status.getByText("Blinded · lasting")).toBeInTheDocument();
    expect(status.getByText("Blinded")).toBeInTheDocument();
    expect(sheet.queryByRole("button", { name: /edit conditions/i })).toBeNull();
  });

  test("the private sheet is read and watched only while the panel is open", async () => {
    const user = userEvent.setup();
    await openPlayerBoard();
    await page().findByRole("button", { name: /^My sheet/i });
    expect(sheetReads).toEqual([]);
    expect(socket().emitsOf("pc-sheet:watch")).toEqual([]);

    await user.click(mySheet());
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    expect(sheetReads).toEqual([`${NERIS}?campaignId=${ashes.id}`]);
    expect(socket().emitsOf("pc-sheet:watch")).toEqual([[expect.objectContaining({ campaignId: ashes.id, entityId: NERIS })]]);

    await sheetSignal("sheet");
    await waitFor(() => expect(sheetReads).toHaveLength(2));

    await user.click(within(panel()).getByRole("button", { name: "Board: close Neris Voss quick sheet" }));
    await waitFor(() => expect(queryPanel()).not.toBeInTheDocument());
    expect(socket().emitsOf("pc-sheet:unwatch")).toHaveLength(1);
    await sheetSignal("sheet");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(sheetReads).toHaveLength(2);
  });

  test("a spend sends one command; a conflict shows the current count and keeps the panel and board", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
      commands.push(await request.json() as PcSheetCommand);
      return json({ message: "Already spent elsewhere.", reason: "resource", sheet: spentNeris } satisfies PcSheetConflict, 409);
    }));
    await openPlayerBoard();
    await user.click(await page().findByRole("button", { name: /^My sheet/i }));
    const sheet = within(panel());
    await sheet.findByRole("button", { name: "Fire Bolt" });
    expect(limitedUses().getByLabelText("Magical Cunning remaining")).toHaveTextContent("1 / 1");
    await waitFor(() => expect(limitedUses().getByRole("button", { name: "Spend one Magical Cunning use (pip 1)" })).toBeEnabled());

    await user.click(limitedUses().getByRole("button", { name: "Spend one Magical Cunning use (pip 1)" }));
    await waitFor(() => expect(limitedUses().getByLabelText("Magical Cunning remaining")).toHaveTextContent("0 / 1"));
    expect(limitedUses().getByText(/Changed elsewhere/)).toBeInTheDocument();
    expect(commands).toEqual([expect.objectContaining({ kind: "spendPool", poolId: NERIS_IDS.magicalCunningPool, amount: 1 })]);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(commands).toHaveLength(1);
    expect(queryPanel()).toBeInTheDocument();
    expect(within(row("Neris Voss")).getByText("33")).toBeInTheDocument();
  });

  test("Back closes the panel; switching copies replaces the entry; ineligible deep links are dropped without a read", async () => {
    const user = userEvent.setup();
    joinState = fight([
      { ...entity({ instanceId: 3, templateId: NERIS, maxHp: 40, currentHp: 18 }), displayName: "Neris Voss" },
      entity({ instanceId: 4, templateId: cora.templateId, maxHp: 30, currentHp: 30 }),
      entity({ instanceId: 5, templateId: bram.templateId, maxHp: 30, currentHp: 30 }),
    ]);
    await openPlayerBoard();
    await user.click(await page().findByRole("button", { name: /^My sheet/i }));
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}?sheet=0`);
    expect(within(panel()).getByText("33 / 40")).toBeInTheDocument();
    expect(within(panel()).getByRole("link", { name: "Open in Compendium" }))
      .toHaveAttribute("href", `/compendium?entity=${NERIS}&tab=play&view=mine`);

    // Bram is controlled but not in My Characters; Cora is another player's: neither is offered.
    await user.click(within(panel()).getByRole("button", { name: /^Switch sheet/ }));
    const choices = within(screen.getByRole("dialog", { name: "Switch sheet" })).getAllByRole("button", { name: /Initiative/ });
    expect(choices.map(choice => choice.querySelector("span")?.firstChild?.textContent)).toEqual(["Neris Voss (copy 1)", "Neris Voss (copy 2)"]);
    await user.click(choices[1]);
    expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}?sheet=3`);
    expect(await within(panel()).findByText("18 / 40")).toBeInTheDocument();
    expect(new Set(sheetReads)).toEqual(new Set([`${NERIS}?campaignId=${ashes.id}`]));

    await go(-1);
    await waitFor(() => expect(queryPanel()).not.toBeInTheDocument());
    expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`);
    expect(mySheet()).toHaveFocus();
  });

  test.each([
    { who: "another player's PC", instance: 4 },
    { who: "a controlled PC outside My Characters", instance: 5 },
    { who: "an instance that is not on the board", instance: 9 },
  ])("a deep link to $who is removed in place with no panel and no sheet read", async ({ instance }) => {
    joinState = fight([
      entity({ instanceId: 4, templateId: cora.templateId, maxHp: 30, currentHp: 30 }),
      entity({ instanceId: 5, templateId: bram.templateId, maxHp: 30, currentHp: 30 }),
    ]);
    await openPlayerBoard(`/encounter-manager/${ashes.id}?sheet=${instance}`);
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`));
    expect(queryPanel()).not.toBeInTheDocument();
    await go(-1);
    expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`);
    expect(document.activeElement).toBe(document.body);
    expect(sheetReads).toEqual([]);
  });

  test("an eligible deep link opens the panel once the board and My Characters are known", async () => {
    await openPlayerBoard(`/encounter-manager/${ashes.id}?sheet=0`);
    await within(await screen.findByRole("dialog", { name: "Neris Voss" })).findByRole("button", { name: "Fire Bolt" });
    expect(sheetReads).toHaveLength(1);
    // Not opened by this board: Close drops the param in place.
    await userEvent.setup().click(within(panel()).getByRole("button", { name: "Board: close Neris Voss quick sheet" }));
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`));
    expect(mySheet()).toHaveFocus();
  });

  test("removing the PC or deleting the encounter closes the panel and returns focus to the board", async () => {
    const user = userEvent.setup();
    await openPlayerBoard();
    await user.click(await page().findByRole("button", { name: /^My sheet/i }));
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    deliver(operation(5, [{ type: "removeEntity", values: { instanceId: 0 } }]));
    await waitFor(() => expect(queryPanel()).not.toBeInTheDocument());
    expect(page().queryByRole("button", { name: /^My sheet/i })).not.toBeInTheDocument();
    expect(page().getByRole("heading", { level: 1 })).toHaveFocus();
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`));
  });

  test("a deleted encounter closes an open panel and drops its URL", async () => {
    const user = userEvent.setup();
    await openPlayerBoard();
    await user.click(await page().findByRole("button", { name: /^My sheet/i }));
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    act(() => socket().serverEmit("encounter:end", { encounterId: AMBUSH }));
    await waitFor(() => expect(queryPanel()).not.toBeInTheDocument());
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`));
    expect(page().getByRole("heading", { level: 1 })).toHaveFocus();
  });

  test("the GM pins a PC whose sheet is already open and sees who starts the next round", async () => {
    const user = userEvent.setup();
    renderWithProviders(<><AppRoutes /><RouterProbe /></>, { route: `/encounter-manager/${ashes.id}/${AMBUSH}`, user: gm, sessionToken: "gm-token" });
    await screen.findByText("Next: Ember");
    await user.click(row("Neris Voss"));
    const inspector = within(page().getByRole("complementary", { name: "Stat block" }));
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    // No Sheet / Stat block toggle, no chooser, no Close, and the open added no history entry.
    expect(page().queryByRole("button", { name: /quick sheet|Show stat block/ })).toBeNull();
    expect(within(panel()).queryByRole("button", { name: /^Close/ })).toBeNull();
    expect(within(panel()).queryByLabelText("Character")).toBeNull();
    expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}/${AMBUSH}`);
    await user.click(inspector.getByRole("button", { name: /Pin entity:/ }));
    deliver(operation(5, [{ type: "nextTurn", values: {} }]));
    expect(await page().findByText("Current turn: Ember")).toBeInTheDocument();
    expect(page().getByText("Next: Neris Voss")).toBeInTheDocument();
    expect(inspector.getByRole("button", { name: /Unpin entity:/ })).toBeInTheDocument();
    expect(within(panel()).getByRole("button", { name: "Fire Bolt" })).toBeInTheDocument();
  });

  test("a GM leaving a pinned PC releases its watch and restores the chosen sheet view on return", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, { route: `/encounter-manager/${ashes.id}/${AMBUSH}`, user: gm, sessionToken: "gm-token" });
    await screen.findByText("Next: Ember");
    await user.click(row("Neris Voss"));
    await user.click(page().getByRole("button", { name: /^Pin entity:/ }));
    await user.click(await within(panel()).findByRole("tab", { name: "Features" }));
    expect(sheetReads).toHaveLength(1);
    expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(1);
    const body = within(panel()).getByRole("region", { name: "Sheet reader" });
    body.scrollTop = 92;
    fireEvent.scroll(body);
    await user.click(within(panel()).getByRole("tab", { name: "Play" }));
    expect(body.scrollTop).toBe(0);
    body.scrollTop = 21;
    fireEvent.scroll(body);
    await user.click(within(panel()).getByRole("tab", { name: "Features" }));
    expect(body.scrollTop).toBe(92);
    await user.click(page().getByRole("button", { name: "Current" }));
    await waitFor(() => expect(queryPanel()).toBeNull());
    await waitFor(() => expect(socket().emitsOf("pc-sheet:unwatch")).toHaveLength(1));
    expect(sheetReads).toHaveLength(1);
    const pin = page().getByRole("button", { name: "Pinned · Neris Voss" });
    pin.focus();
    await user.keyboard("{Enter}");
    expect(await within(panel()).findByRole("tab", { name: "Features", selected: true })).toBeVisible();
    expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(2);
    expect(socket().emitsOf("pc-sheet:unwatch")).toHaveLength(1);
    expect(within(panel()).getByRole("region", { name: "Sheet reader" }).scrollTop).toBe(92);
    expect(pin).toHaveFocus();
  });

  test("Next Turn pressed with Enter keeps the keyboard when the turn leaves a PC and their sheet closes", async () => {
    const user = userEvent.setup();
    joinState = { ...fight(), currentTurn: 0 };
    server.use(http.post("/api/dnd5e/entities/batch", () =>
      json({ entities: TEMPLATES.map(details => ({ ...details, controllerRevision: 1 })) })));
    renderWithProviders(<AppRoutes />, { route: `/encounter-manager/${ashes.id}/${AMBUSH}`, user: gm, sessionToken: "gm-token" });
    await screen.findByText("Next: Goblin");
    await waitFor(() => expect(queryPanel()).not.toBeNull());
    const next = page().getByRole("button", { name: /Next Turn/ });
    await waitFor(() => expect(next).toBeEnabled());
    next.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(next).toBeDisabled());
    // A browser drops focus to the page when the pressed button is disabled; jsdom leaves it there.
    act(() => next.blur());
    deliver(operation(5, [{ type: "nextTurn", values: {} }]));
    await waitFor(() => expect(queryPanel()).toBeNull());
    act(() => socket().ack("encounter:request", { success: true }));
    await waitFor(() => expect(next).toHaveFocus());
  });

  test("a GM reads a PC straight from the roster; the Compendium link is the full sheet, Escape keeps the sheet, and removal closes it", async () => {
    const user = userEvent.setup();
    renderWithProviders(<><AppRoutes /><RouterProbe /></>, { route: `/encounter-manager/${ashes.id}/${AMBUSH}`, user: gm, sessionToken: "gm-token" });
    await waitFor(() => expect(document.getElementById("encounter-manager-page")).not.toBeNull());
    expect(await page().findByRole("heading", { name: ambush.name })).toBeInTheDocument();
    await waitFor(() => expect(row("Neris Voss")).toBeInTheDocument());
    expect(page().queryByRole("button", { name: /^My sheet/i })).not.toBeInTheDocument();

    await user.click(row("Goblin"));
    expect(queryPanel()).not.toBeInTheDocument();
    expect(sheetReads).toEqual([]);
    await user.click(row("Neris Voss"));
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}/${AMBUSH}`);
    expect(within(panel()).getByRole("link", { name: /Open in Compendium/ })).toHaveAttribute("href", `/compendium?entity=${NERIS}&tab=play`);
    // The header is the sheet's own: one name heading, board vitals, no second toolbar.
    expect(within(panel()).getAllByRole("heading", { name: "Neris Voss", level: 2 })).toHaveLength(1);
    expect(within(panel()).getByText("33 / 40")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(queryPanel()).toBeInTheDocument();

    deliver(operation(5, [{ type: "removeEntity", values: { instanceId: 0 } }]));
    await waitFor(() => expect(queryPanel()).not.toBeInTheDocument());
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}/${AMBUSH}`));
  });

  test("R7 · a GM keeps Cast and the action-source default for a PC in the Grave", async () => {
    const user = userEvent.setup();
    renderWithProviders(<><AppRoutes /><RouterProbe /></>, { route: `/encounter-manager/${ashes.id}/${AMBUSH}`, user: gm, sessionToken: "gm-token" });
    await waitFor(() => expect(row("Neris Voss")).toBeInTheDocument());
    await user.click(row("Neris Voss"));
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    const casts = () => within(panel()).queryAllByRole("button", { name: /^Cast / }).length;
    const before = casts();
    expect(before).toBeGreaterThan(0);
    deliver(operation(5, [{ type: "moveToGrave", values: { targetId: 0 } }]));
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    expect(casts()).toBe(before);
    expect(within(panel()).queryByText(/Grave/)).toBeNull();
  });

  test("a turn change to a PC opens its sheet with no history entry and no focus move", async () => {
    const user = userEvent.setup();
    renderWithProviders(<><AppRoutes /><RouterProbe /></>, { route: `/encounter-manager/${ashes.id}/${AMBUSH}`, user: gm, sessionToken: "gm-token" });
    await screen.findByText("Next: Ember");
    expect(queryPanel()).toBeNull();
    const before = document.activeElement;
    deliver(operation(5, [{ type: "nextTurn", values: {} }]));
    deliver(operation(6, [{ type: "nextTurn", values: {} }]));
    expect(await within(await screen.findByRole("dialog", { name: "Neris Voss" })).findByRole("button", { name: "Fire Bolt" })).toBeInTheDocument();
    expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}/${AMBUSH}`);
    expect(panel().contains(document.activeElement)).toBe(false);
    expect(document.activeElement).toBe(before);
    await user.click(row("Goblin"));
    await waitFor(() => expect(queryPanel()).toBeNull());
  });

  test("an ended fight reads no private sheet", async () => {
    renderWithProviders(<AppRoutes />, { route: `/encounter-manager/${ashes.id}/${AMBUSH}`, user: gm, sessionToken: "gm-token" });
    await screen.findByText("Next: Ember");
    act(() => socket().serverEmit("encounter:end", { encounterId: AMBUSH }));
    await waitFor(() => expect(page().queryByText("Next: Ember")).toBeNull());
    expect(sheetReads).toEqual([]);
    expect(queryPanel()).toBeNull();
  });

  test("a refused sheet read shows board vitals with a retry and no sheet content; retrying reads it", async () => {
    const user = userEvent.setup();
    let allowed = false;
    server.use(http.get("/api/dnd5e/entities/:id/pc-sheet", () => {
      sheetReads.push("read");
      return allowed ? json(liveNeris) : HttpResponse.json({ error: "No access" }, { status: 403 });
    }));
    renderWithProviders(<AppRoutes />, { route: `/encounter-manager/${ashes.id}/${AMBUSH}`, user: gm, sessionToken: "gm-token" });
    await screen.findByText("Next: Ember");
    await user.click(row("Neris Voss"));
    const retry = await within(panel()).findByRole("button", { name: "Retry sheet" });
    expect(within(panel()).getByText("33 / 40")).toBeInTheDocument();
    expect(within(panel()).queryByRole("button", { name: "Fire Bolt" })).toBeNull();
    allowed = true;
    await user.click(retry);
    expect(await within(panel()).findByRole("button", { name: "Fire Bolt" })).toBeInTheDocument();
  });

  test("a wand charge spent on Play shows on Gear, and the GM has no inventory controls", async () => {
    const user = userEvent.setup();
    const wand = (sheet: PcSheet, current: number) => reprojectSheet(sheet, {
      inventory: sheet.inventory.items.map(item => item.rowId === GEAR_IDS.wand ? { ...item, copy: { ...item.copy, charges: { current, max: 7 } } } : item),
      revisions: { ...sheet.revisions, inventory: sheet.inventory.revision + 1 },
    });
    served = reprojectSheet(gearHeavyNeris, { play: unspentPlay, context: liveContext() });
    server.use(http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
      commands.push(await request.json() as PcSheetCommand);
      served = wand(served, 4);
      return json(served);
    }));
    renderWithProviders(<AppRoutes />, { route: `/encounter-manager/${ashes.id}/${AMBUSH}`, user: gm, sessionToken: "gm-token" });
    await screen.findByText("Next: Ember");
    await user.click(row("Neris Voss"));
    const charges = () => screen.getByRole("status", { name: "Wand of Magic Missiles charges remaining" });
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    expect(charges()).toHaveTextContent("5 / 7");
    await user.click(screen.getByRole("button", { name: "Spend one Wand of Magic Missiles charges use (pip 5)" }));
    await waitFor(() => expect(commands).toEqual([expect.objectContaining({ kind: "spendCharge", rowId: GEAR_IDS.wand, amount: 1 })]));
    await user.click(within(panel()).getByRole("tab", { name: "Gear" }));
    await waitFor(() => expect(charges()).toHaveTextContent("4 / 7"));
    expect(within(panel()).getByText("Potion of Healing")).toBeInTheDocument();
    const names = within(panel()).queryAllByRole("button").map(button => button.getAttribute("aria-label") ?? button.textContent ?? "");
    expect(names.filter(name => /equip|attune|consume|quantity|remove|add|drop|use one|transfer/i.test(name) && !/charges use/.test(name))).toEqual([]);
    expect(commands).toHaveLength(1);
  });
});

describe("P16 fix round 1: the GM sheet reader", () => {
  const openGm = async (route = `/encounter-manager/${ashes.id}/${AMBUSH}`) => {
    renderWithProviders(<><AppRoutes /><RouterProbe /></>, { route, user: gm, sessionToken: "gm-token" });
    await screen.findByText(/Current turn:/);
  };
  const fireBolt = () => within(panel()).queryByRole("button", { name: "Fire Bolt" });

  test.each([[500, "Could not refresh"], [403, "not available"]])("R1 · a refresh answered %i drops the sheet for board vitals and a retry until a read succeeds", async (status, wording) => {
    const user = userEvent.setup();
    let failing = false;
    server.use(http.get("/api/dnd5e/entities/:id/pc-sheet", () => {
      sheetReads.push("read");
      return failing ? HttpResponse.json({ error: "Nope" }, { status }) : json(liveNeris);
    }));
    await openGm();
    await user.click(row("Neris Voss"));
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    failing = true;
    sheetSignal("sheet");
    const retry = await within(panel()).findByRole("button", { name: "Retry sheet" });
    expect(within(panel()).getByText(new RegExp(wording))).toBeInTheDocument();
    expect(within(panel()).getByText("33 / 40")).toBeInTheDocument();
    expect(fireBolt()).toBeNull();
    expect(within(panel()).queryByRole("tab")).toBeNull();
    failing = false;
    await user.click(retry);
    expect(await within(panel()).findByRole("button", { name: "Fire Bolt" })).toBeInTheDocument();
    expect(within(panel()).queryByRole("button", { name: "Retry sheet" })).toBeNull();
  });

  test("R1 · a plain reconnect keeps the sheet readable with commands paused", async () => {
    const user = userEvent.setup();
    await openGm();
    await user.click(row("Neris Voss"));
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    act(() => socket().serverDisconnect());
    expect(await within(panel()).findByText(/Reconnecting/)).toBeInTheDocument();
    expect(fireBolt()).not.toBeNull();
    expect(within(panel()).queryByRole("button", { name: "Retry sheet" })).toBeNull();
  });

  test("R2 · the GM frame is not a clipping container, so the saves row can stick to the reader's scroll", async () => {
    const user = userEvent.setup();
    await openGm();
    await user.click(row("Neris Voss"));
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    const article = within(panel()).getByRole("article");
    expect(article).toHaveAttribute("data-gm-reader", "true");
    expect(within(panel()).getByRole("list", { name: "Saving throws" })).toBeInTheDocument();
  });

  test("R3 · Escape inside the automatic sheet is left to the board and does not close it", async () => {
    const user = userEvent.setup();
    await openGm();
    await user.click(row("Neris Voss"));
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    expect(queryPanel()).toBeInTheDocument();
    // Inside the sheet the key is not consumed: the sheet stays and nothing closes.
    const heading = within(panel()).getByRole("heading", { name: "Neris Voss", level: 2 });
    heading.focus();
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    heading.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(queryPanel()).toBeInTheDocument();
  });

  test("R4 · Q from a pinned creature opens a PC, Back returns to the pin, Forward and Q work again, and Q on an open sheet focuses it", async () => {
    const user = userEvent.setup();
    await openGm();
    await user.click(row("Ember"));
    await user.keyboard("p");
    const url = `/encounter-manager/${ashes.id}/${AMBUSH}`;
    await user.keyboard("q");
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    expect(currentUrl()).toBe(`${url}?sheet=0`);
    await go(-1);
    await waitFor(() => expect(queryPanel()).toBeNull());
    expect(currentUrl()).toBe(url);
    expect(page().getByRole("button", { name: "Pinned · Ember" })).toBeInTheDocument();
    await go(1);
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    for (let round = 0; round < 2; round += 1) {
      await user.keyboard("q");
      await waitFor(() => expect(queryPanel()).toBeNull());
      await user.keyboard("q");
      await within(panel()).findByRole("button", { name: "Fire Bolt" });
    }
    // Reading automatically: Q has nothing to close and moves focus to the sheet's heading.
    await go(-1);
    await waitFor(() => expect(queryPanel()).toBeNull());
    await user.click(row("Neris Voss"));
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard("q");
    expect(within(panel()).getByRole("heading", { name: "Neris Voss", level: 2 })).toHaveFocus();
    expect(queryPanel()).toBeInTheDocument();
  });

  test("R4 · an explicit ?sheet= link opens that PC and Back returns to Current", async () => {
    await openGm(`/encounter-manager/${ashes.id}/${AMBUSH}?sheet=0`);
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    await go(`/encounter-manager/${ashes.id}/${AMBUSH}`);
    expect(row("Goblin")).toHaveAttribute("aria-pressed", "true");
    expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}/${AMBUSH}`);
    expect(queryPanel()).toBeNull();
  });

  test("R8 declined · End releases the watch of a PC that was already open", async () => {
    const user = userEvent.setup();
    await openGm();
    await user.click(row("Neris Voss"));
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(1);
    act(() => socket().serverEmit("encounter:end", { encounterId: AMBUSH }));
    await waitFor(() => expect(queryPanel()).toBeNull());
    await waitFor(() => expect(socket().emitsOf("pc-sheet:unwatch")).toHaveLength(1));
  });

  describe("a turn advancing while an amount is typed", () => {
    const bram2 = entity({ instanceId: 3, templateId: bram.templateId, maxHp: 30, currentHp: 30 });
    const typed = async (user: ReturnType<typeof userEvent.setup>) => {
      // A 12-use pool, so the counter is a stepper with a typed amount.
      const large = structuredClone(liveNeris);
      const pool = large.calculated.pools.find(entry => entry.id === NERIS_IDS.magicalCunningPool)!;
      pool.capacity = 12;
      pool.current = 9;
      served = large;
      joinState = { ...fight([bram2]), currentTurn: 0, initiativeOrder: [0, 3, 1, 2] };
      server.use(http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
        commands.push(await request.json() as PcSheetCommand);
        return json(served);
      }));
      await openGm();
      await user.click(row("Neris Voss"));
      await within(panel()).findByRole("button", { name: /Magical Cunning remaining/ });
      await user.click(within(panel()).getAllByRole("button", { name: /Magical Cunning remaining/ })[0]);
      await user.type(within(panel()).getByRole("textbox", { name: "Magical Cunning amount" }), "4");
    };
    const requests = () => socket().emitsOf("encounter:request").length;

    test.each([["a creature", 2], ["another PC", 1]] as const)("PC to %s sends nothing and no shortcut fires", async (_label, advances) => {
      const user = userEvent.setup();
      await typed(user);
      const before = requests();
      for (let step = 0; step < advances; step += 1) deliver(operation(5 + step, [{ type: "nextTurn", values: {} }]));
      await waitFor(() => expect(page().queryByText("Current turn: Neris Voss")).toBeNull());
      await user.keyboard("4t5");
      expect(commands).toEqual([]);
      expect(requests()).toBe(before);
    });
  });
});

const playerViewer = { userId: player.id, isGm: false, campaignId: ashes.id };
/** Another mounted reader of the panel's sheet key, as a Compendium sheet host is (pages stay mounted). */
function OtherSheetReader() {
  const sheet = usePcSheet(playerViewer, NERIS);
  return <p>{sheet.data ? "Other reader has the sheet" : "Other reader is loading"}</p>;
}
const spendButton = () => limitedUses().getByRole("button", { name: "Spend one Magical Cunning use (pip 1)" });

/** Neris as a level 3 Beast Master whose sheet belongs to copy 0. */
function beastSheet(hp: number, bound = true): PcSheet {
  const base = beastMaster(rangerFixture(3));
  const context = liveContext();
  return reprojectSheet(base, {
    entity: neris, revisions: { build: 1, play: bound ? 4 : 5, inventory: 1 },
    context: { ...context, authority: bound ? context.authority : { kind: "persistent" } },
    play: { ...base.play, primalBeast: { classId: base.build.classes[0].id, featureId: companion, form: "land", damage: "slashing", hp, stamp: 2 } },
  });
}
/** Neris as a level 7 Beast Mastery Hunter with a wolf. */
function petSheet(play: Partial<PcSheet["play"]> = {}, body: Partial<PrimalBeast> = {}): PcSheet {
  const base = petHunter(7);
  return reprojectSheet(base, {
    entity: neris, revisions: { build: 1, play: 4, inventory: 1 }, context: liveContext(),
    play: { ...base.play, ...play, primalBeast: { classId: base.build.classes[0].id, featureId: companion, form: "land", damage: "slashing", family: "wolf", hp: 30, stamp: 2, ...body } },
  });
}
const twoCopies = () => fight([{ ...entity({ instanceId: 3, templateId: NERIS, maxHp: 40, currentHp: 18 }), displayName: "Neris Voss" }]);
function drakeSheet(level = 3): PcSheet {
  const base = drakewarden(level);
  const { classId, featureId } = base.ranger!.drake!;
  return reprojectSheet(base, {
    entity: neris, context: liveContext(),
    play: { ...base.play, drake: { classId, featureId, essence: "cold", hp: 12, stamp: 2 } },
  });
}
const beastWindow = async (user: ReturnType<typeof userEvent.setup>, title = "Primal Companion") => {
  const open = within(await screen.findByRole("dialog", { name: "Neris Voss" }));
  await user.click(await open.findByRole("button", { name: new RegExp(`^${title} ·`) }));
  return within(screen.getByRole("dialog", { name: title }));
};
const recordCommands = () => server.use(http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
  commands.push(await request.json() as PcSheetCommand);
  return json(served);
}));

describe("a Ranger companion on a quick sheet", () => {
  test.each([320, 1440])("an order sends the board version and current body once at %i px", async width => {
    installMatchMedia(width, width < 500 ? { pointer: "coarse" } : {});
    served = beastSheet(12);
    joinState.currentTurn = 0;
    recordCommands();
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard(undefined, undefined, turnLabel("Your turn", "Neris Voss"));
    await user.click(await page().findByRole("button", { name: /^My sheet/i }));
    await user.click(await screen.findByRole("button", { name: /^Primal Companion ·/ }));
    const sheet = within(screen.getByRole("dialog", { name: "Primal Companion" }));
    await user.click(await sheet.findByRole("button", { name: "Command · Bonus Action" }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0][0]).toMatchObject({ baseVersion: 4, requestedEvents: [{ type: "useBeast", values: {
      targetId: 0, command: { kind: "primalBeast", expected: { build: 1, play: 4 }, action: { type: "order", stamp: 2, cost: "bonus", order: "strike" } },
    } }] });
    expect(commands).toEqual([]);
  });

  test.each([320, 1440])("a Hunter's beast casts its spell as its action once at %i px, and then no more", async width => {
    installMatchMedia(width, width < 500 ? { pointer: "coarse" } : {});
    served = petSheet();
    joinState.currentTurn = 0;
    recordCommands();
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => {
      served = petSheet({ beastSpellSpent: true }, { turn: { order: "spell", cost: "bonus", maneuver: "dash", bonus: true } });
      served.revisions.play++;
      return undefined;
    });
    await openPlayerBoard(undefined, undefined, turnLabel("Your turn", "Neris Voss"));
    await user.click(await page().findByRole("button", { name: /^My sheet/i }));
    await user.click(await screen.findByRole("button", { name: /^Primal Companion ·/ }));
    const sheet = within(screen.getByRole("dialog", { name: "Primal Companion" }));
    await user.selectOptions(await sheet.findByRole("combobox", { name: "Beast action" }), "Cast Haste");
    await user.selectOptions(sheet.getByRole("combobox", { name: /Extra maneuver/ }), "Dash");
    await user.click(sheet.getByRole("button", { name: "Command · Bonus Action" }));
    expect(await sheet.findByText("Cast Haste + Dash · Bonus Action spent")).toBeVisible();
    expect(sheet.getByText("Beast’s spell used")).toBeVisible();
    expect(asked()).toHaveLength(1);
    expect(asked()[0][0]).toMatchObject({ requestedEvents: [{ type: "useBeast", values: { targetId: 0, command: { kind: "primalBeast",
      expected: { build: 1, play: 4 }, action: { type: "spell", stamp: 2, cost: "bonus", maneuver: "dash" } } } }] });
    expect(commands).toEqual([]);
  });

  test("a picked spell that is gone asks for another action instead of ordering a Strike", async () => {
    served = petSheet();
    joinState.currentTurn = 0;
    const user = userEvent.setup();
    await openPlayerBoard(`/encounter-manager/${ashes.id}?sheet=0`, undefined, turnLabel("Your turn", "Neris Voss"));
    const sheet = await beastWindow(user);
    await user.selectOptions(await sheet.findByRole("combobox", { name: "Beast action" }), "Cast Haste");
    served = petSheet({}, { apart: true });
    served.revisions.play++;
    await sheetSignal("sheet");
    expect(await sheet.findByText("Out of range")).toBeVisible();
    expect(sheet.getByRole("combobox", { name: "Beast action" })).toHaveDisplayValue("Choose one");
    expect(sheet.getByRole("button", { name: "Command · Bonus Action" })).toBeDisabled();
    await user.selectOptions(sheet.getByRole("combobox", { name: "Beast action" }), "Help");
    expect(sheet.getByRole("button", { name: "Command · Bonus Action" })).toBeEnabled();
  });

  test("the companion panel counts what a tracked Paladin turn spent", async () => {
    served = petSheet({ paladin: { owner: PALADIN_ID, turn: { "bonus action": "Lay on Hands", action: "Longsword" }, attacks: { count: 1 } } });
    joinState.currentTurn = 0;
    const user = userEvent.setup();
    await openPlayerBoard(`/encounter-manager/${ashes.id}?sheet=0`, undefined, turnLabel("Your turn", "Neris Voss"));
    const sheet = await beastWindow(user);
    expect(await sheet.findByText("Bonus Action spent · 0 Ranger attacks left")).toBeVisible();
    expect(sheet.getByRole("button", { name: "Command · Bonus Action" })).toBeDisabled();
    expect(sheet.getByRole("button", { name: "Trade one attack for Strike" })).toBeDisabled();
    expect(sheet.getByRole("button", { name: "Dodge for free" })).toBeEnabled();
  });

  test("the spell hint waits for a standing beast within range", async () => {
    served = petSheet({}, { hp: 0 });
    joinState.currentTurn = 0;
    const user = userEvent.setup();
    const hint = "Choose the spell as the beast’s action in Companion turn.";
    const change = async (body: Partial<PrimalBeast>) => {
      const { play } = served.revisions;
      served = petSheet({}, body);
      served.revisions.play = play + 1;
      await sheetSignal("sheet");
    };
    await openPlayerBoard(`/encounter-manager/${ashes.id}?sheet=0`, undefined, turnLabel("Your turn", "Neris Voss"));
    const sheet = await beastWindow(user);
    expect(await sheet.findByRole("heading", { name: /Pet Specialization/ })).toBeVisible();
    expect(sheet.queryByText(hint)).toBeNull();
    await change({ apart: true });
    expect(await sheet.findByText("Out of range")).toBeVisible();
    expect(sheet.queryByText(hint)).toBeNull();
    await change({});
    expect(await sheet.findByText(hint)).toBeVisible();
  });

  test("a missing revival answer rereads the paid body without spending again", async () => {
    served = beastSheet(0);
    joinState.currentTurn = 0;
    recordCommands();
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => {
      served = beastSheet(0);
      served.play.primalBeast!.returning = true;
      served.play.primalBeast!.returnRound = 11;
      served.revisions.play++;
      return undefined;
    });
    await openPlayerBoard(`/encounter-manager/${ashes.id}?sheet=0`, undefined, turnLabel("Your turn", "Neris Voss"));
    const sheet = await beastWindow(user);
    await user.selectOptions(sheet.getByRole("combobox", { name: "Spend a spell slot" }), "slot:1");
    await user.click(sheet.getByRole("checkbox"));
    await user.click(sheet.getByRole("button", { name: "Spend the slot" }));
    expect(await screen.findByText(/No answer came for the companion action/)).toBeVisible();
    expect(await screen.findByText(/Ready on your turn in round 11/)).toBeVisible();
    expect(screen.getByRole("button", { name: "1 minute has passed" })).toBeDisabled();
    expect(asked()).toHaveLength(1);
    expect(commands).toEqual([]);
  });

  test("a beast can react on another turn while the Ranger’s own reaction is spent", async () => {
    served = beastSheet(12);
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard(`/encounter-manager/${ashes.id}?sheet=0`);
    const sheet = await beastWindow(user);
    expect(sheet.queryByRole("button", { name: "Command · Bonus Action" })).toBeNull();
    await user.click(await sheet.findByRole("button", { name: "Use beast reaction" }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0][0]).toMatchObject({ requestedEvents: [{ type: "useBeast", values: {
      targetId: 0, command: { action: { type: "reaction", stamp: 2 } },
    } }] });
  });

  test("a drake's order and Breath go to the board, and Reflexive Resistance asks about its Ranger's own reaction", async () => {
    served = drakeSheet(15);
    joinState.currentTurn = 0;
    recordCommands();
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard(`/encounter-manager/${ashes.id}?sheet=0`, undefined, turnLabel("Your turn", "Neris Voss"));
    const sheet = await beastWindow(user, "Drake Companion");
    await user.click(await sheet.findByRole("button", { name: "Command · Bonus Action" }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    await user.click(sheet.getByRole("checkbox", { name: "The cone starts at the drake" }));
    await user.selectOptions(sheet.getByRole("combobox", { name: "Breath damage" }), "Acid");
    await waitFor(() => expect(sheet.getByRole("button", { name: "Use Breath · free" })).toBeEnabled());
    await user.click(sheet.getByRole("button", { name: "Use Breath · free" }));
    await waitFor(() => expect(asked()).toHaveLength(2));
    const use = sheet.getByRole("button", { name: /^Use Reflexive Resistance · .*Reaction$/ });
    await waitFor(() => expect(use).not.toHaveAttribute("aria-disabled"));
    await user.click(use);
    // This Ranger's own reaction is spent already. The drake's order and Breath took none of it.
    await user.click(await sheet.findByRole("button", { name: "Use anyway" }));
    await waitFor(() => expect(asked()).toHaveLength(3));
    const events = asked().map(([request]) => (request as { requestedEvents: unknown[] }).requestedEvents[0]);
    expect(events).toMatchObject([
      { type: "useBeast", values: { targetId: 0, command: { action: { type: "order", stamp: 2, cost: "bonus", order: "strike" } } } },
      { type: "useBeast", values: { targetId: 0, command: { action: { type: "breath", stamp: 2, damage: "acid" } } } },
      { type: "useReaction", values: { targetId: 0, payment: { kind: "pool", poolId: "reflexive-resistance" }, override: true } },
    ]);
    expect(commands).toEqual([]);
  });

  test("only the copy that holds the sheet changes the beast, and a second copy cannot after a switch or a refresh", async () => {
    const user = userEvent.setup();
    served = beastSheet(12);
    joinState = twoCopies();
    recordCommands();
    await openPlayerBoard(`/encounter-manager/${ashes.id}?sheet=0`);
    let sheet = await beastWindow(user);
    await user.type(sheet.getByRole("spinbutton", { name: "Amount" }), "5");
    await waitFor(() => expect(sheet.getByRole("button", { name: "Damage" })).toBeEnabled());
    await user.keyboard("{Escape}");
    await go(`/encounter-manager/${ashes.id}?sheet=3`);
    await within(panel()).findByText("18 / 40");
    sheet = await beastWindow(user);
    await user.type(sheet.getByRole("spinbutton", { name: "Amount" }), "5");
    expect(sheet.getByRole("button", { name: "Damage" })).toBeDisabled();
    expect(sheet.getByText(/full sheet/i)).toBeVisible();
    const reads = sheetReads.length;
    await sheetSignal("sheet");
    await waitFor(() => expect(sheetReads.length).toBeGreaterThan(reads));
    expect(sheet.getByRole("button", { name: "Damage" })).toBeDisabled();
    expect(commands).toEqual([]);
  });

  test("a copy left behind after the binding is gone cannot pay for the beast", async () => {
    const user = userEvent.setup();
    served = beastSheet(0, false);
    joinState = twoCopies();
    recordCommands();
    await openPlayerBoard(`/encounter-manager/${ashes.id}?sheet=3`);
    const sheet = await beastWindow(user);
    await user.selectOptions(await sheet.findByRole("combobox", { name: "Spend a spell slot" }), "slot:1");
    await user.click(sheet.getByRole("checkbox"));
    expect(sheet.getByRole("button", { name: "Spend the slot" })).toBeDisabled();
    expect(sheet.getByText(/full sheet/i)).toBeVisible();
    expect(commands).toEqual([]);
  });

  test("damage pressed while the refresh that releases the sheet is under way is not sent", async () => {
    const user = userEvent.setup();
    served = beastSheet(12);
    recordCommands();
    await openPlayerBoard(`/encounter-manager/${ashes.id}?sheet=0`);
    const sheet = await beastWindow(user);
    await user.type(sheet.getByRole("spinbutton", { name: "Amount" }), "5");
    await waitFor(() => expect(sheet.getByRole("button", { name: "Damage" })).toBeEnabled());
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    server.use(http.get("/api/dnd5e/entities/:id/pc-sheet", async () => {
      sheetReads.push("held");
      await gate;
      return json(beastSheet(12, false));
    }));
    await sheetSignal("sheet");
    await waitFor(() => expect(sheetReads).toContain("held"));
    await user.click(sheet.getByRole("button", { name: "Damage" }));
    await act(async () => { release(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(commands).toEqual([]);
    expect(sheet.getAllByText(/full sheet/i).length).toBeGreaterThan(0);
  });

  test.each([
    ["Primal Companion", () => beastSheet(12)],
    ["Drake Companion", () => drakeSheet()],
  ] as const)("the %s window follows the bound Ranger down to 0 HP and back up on the board", async (title, makeSheet) => {
    const user = userEvent.setup();
    served = makeSheet();
    await openPlayerBoard(`/encounter-manager/${ashes.id}?sheet=0`);
    const sheet = await beastWindow(user, title);
    expect(sheet.queryByRole("button", { name: "My Ranger died" })).toBeNull();
    const reads = sheetReads.length;
    deliver(operation(5, [{ type: "damage", values: { targetId: 0, amount: 33 } }]));
    await sheetSignal("live-vitals");
    expect(await sheet.findByRole("button", { name: "My Ranger died" })).toBeEnabled();
    deliver(operation(6, [{ type: "setCurrentHp", values: { targetId: 0, hp: 9 } }]));
    await waitFor(() => expect(sheet.queryByRole("button", { name: "My Ranger died" })).toBeNull());
    expect(sheetReads).toHaveLength(reads);
  });
});

describe("encounter quick sheet: review fixes", () => {
  test("11-R1: a sheet another reader already holds still opens in the panel", async () => {
    const user = userEvent.setup();
    await openPlayerBoard(undefined, <OtherSheetReader />);
    expect(await screen.findByText("Other reader has the sheet")).toBeInTheDocument();

    await user.click(await page().findByRole("button", { name: /^My sheet/i }));
    expect(await within(panel()).findByRole("button", { name: "Fire Bolt" })).toBeInTheDocument();
    await waitFor(() => expect(spendButton()).toBeEnabled());
    expect(within(panel()).queryByText("Loading the character sheet…")).not.toBeInTheDocument();
  });

  test("11-R1: a cached sheet with no reader opens without a 'not active' failure", async () => {
    const user = userEvent.setup();
    const { queryClient } = await openPlayerBoard();
    queryClient.setQueryData(PC_SHEET_KEYS.detail(playerViewer, NERIS), liveNeris);

    await user.click(await page().findByRole("button", { name: /^My sheet/i }));
    expect(await within(panel()).findByRole("button", { name: "Fire Bolt" })).toBeInTheDocument();
    await waitFor(() => expect(spendButton()).toBeEnabled());
    expect(within(panel()).queryByRole("alert")).not.toBeInTheDocument();
    expect(sheetReads).toHaveLength(1);
  });

  test("11-R2: a spend tapped while a sheet refresh is in flight is sent once after it, with no failure", async () => {
    const user = userEvent.setup();
    let gate: Promise<void> | undefined;
    let release = () => {};
    server.use(
      http.get("/api/dnd5e/entities/:id/pc-sheet", async ({ request, params }) => {
        sheetReads.push(`${params.id}?${new URL(request.url).searchParams.toString()}`);
        if (gate) await gate;
        return json(liveNeris);
      }),
      http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
        commands.push(await request.json() as PcSheetCommand);
        return json(spentNeris);
      }),
    );
    await openPlayerBoard();
    await user.click(await page().findByRole("button", { name: /^My sheet/i }));
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    await waitFor(() => expect(spendButton()).toBeEnabled());

    gate = new Promise(resolve => { release = resolve; });
    await sheetSignal("sheet");
    await waitFor(() => expect(sheetReads).toHaveLength(2));
    await user.click(spendButton());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(commands).toEqual([]);

    await act(async () => { release(); });
    gate = undefined;
    await waitFor(() => expect(limitedUses().getByLabelText("Magical Cunning remaining")).toHaveTextContent("0 / 1"));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(commands).toEqual([expect.objectContaining({ kind: "spendPool", poolId: NERIS_IDS.magicalCunningPool, amount: 1 })]);
    expect(within(panel()).queryByText(/Refresh the character sheet before making changes/)).not.toBeInTheDocument();
    expect(within(panel()).queryByText(/could not be confirmed/)).not.toBeInTheDocument();
  });

  test("11-R4: a spend tapped during a refresh is not sent if the connection drops before the refresh settles", async () => {
    const user = userEvent.setup();
    let gate: Promise<void> | undefined;
    let release = () => {};
    server.use(
      http.get("/api/dnd5e/entities/:id/pc-sheet", async ({ request, params }) => {
        sheetReads.push(`${params.id}?${new URL(request.url).searchParams.toString()}`);
        if (gate) await gate;
        return json(liveNeris);
      }),
      http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
        commands.push(await request.json() as PcSheetCommand);
        return json(spentNeris);
      }),
    );
    await openPlayerBoard();
    await user.click(await page().findByRole("button", { name: /^My sheet/i }));
    await within(panel()).findByRole("button", { name: "Fire Bolt" });
    await waitFor(() => expect(spendButton()).toBeEnabled());

    gate = new Promise(resolve => { release = resolve; });
    await sheetSignal("sheet");
    await waitFor(() => expect(sheetReads).toHaveLength(2));
    await user.click(spendButton());
    act(() => socket().serverDisconnect());
    expect(await screen.findByText(/Changes paused\./)).toBeInTheDocument();

    await act(async () => { release(); });
    gate = undefined;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(commands).toEqual([]);
    expect(limitedUses().getByLabelText("Magical Cunning remaining")).toHaveTextContent("1 / 1");
  });

  describe("P18-D1 · a player spend pressed before a drop never leaves after the rejoin", () => {
    const DROPPED = /This action was canceled before it was sent/;
    const slot = () => within(panel()).getAllByRole("button", { name: /^Spend one .*slot.* use$/i })[0];
    const rejoin = async () => {
      act(() => socket().serverDisconnect());
      await screen.findByText(/Changes paused\./);
      act(() => socket().serverConnect());
    };
    const open = async () => {
      const user = userEvent.setup();
      await openPlayerBoard();
      await user.click(await page().findByRole("button", { name: /^My sheet/i }));
      await within(panel()).findByRole("button", { name: "Fire Bolt" });
      await waitFor(() => expect(slot()).toBeEnabled());
      return user;
    };

    test("a press queued behind a held write is canceled and explained; the first write is left alone", async () => {
      let release = () => {};
      let held: Promise<void> | undefined = new Promise(resolve => { release = resolve; });
      server.use(http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
        commands.push(await request.json() as PcSheetCommand);
        const wait = held;
        held = undefined;
        await wait;
        return json(liveNeris);
      }));
      const user = await open();
      await user.click(slot());
      await waitFor(() => expect(commands).toHaveLength(1));
      await user.click(slot());

      const reads = sheetReads.length;
      await rejoin();
      await waitFor(() => expect(sheetReads.length).toBeGreaterThan(reads));
      await waitFor(() => expect(screen.queryByText(/Changes paused\./)).not.toBeInTheDocument());
      await act(async () => { release(); });

      expect((await within(panel()).findAllByText(DROPPED)).length).toBeGreaterThan(0);
      expect(page().getByText(DROPPED, { selector: "p" })).toBeInTheDocument();
      expect(commands).toHaveLength(1);
      await waitFor(() => expect(slot()).toBeEnabled());
      await user.click(slot());
      await waitFor(() => expect(commands).toHaveLength(2));
    });

    test("a press waiting on a refresh that outlives the drop and rejoin is not sent", async () => {
      let release = () => {};
      let held: Promise<void> | undefined;
      server.use(
        http.get("/api/dnd5e/entities/:id/pc-sheet", async ({ request, params }) => {
          sheetReads.push(`${params.id}?${new URL(request.url).searchParams.toString()}`);
          const wait = held;
          held = undefined;
          await wait;
          return json(liveNeris);
        }),
        http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
          commands.push(await request.json() as PcSheetCommand);
          return json(liveNeris);
        }),
      );
      const user = await open();
      const reads = sheetReads.length;
      held = new Promise(resolve => { release = resolve; });
      await sheetSignal("sheet");
      await waitFor(() => expect(sheetReads).toHaveLength(reads + 1));
      await user.click(slot());

      await rejoin();
      await waitFor(() => expect(sheetReads.length).toBeGreaterThan(reads + 1));
      await waitFor(() => expect(screen.queryByText(/Changes paused\./)).not.toBeInTheDocument());
      await act(async () => { release(); });

      expect((await within(panel()).findAllByText(DROPPED)).length).toBeGreaterThan(0);
      expect(page().getByText(DROPPED, { selector: "p" })).toBeInTheDocument();
      expect(commands).toEqual([]);
      await waitFor(() => expect(slot()).toBeEnabled());
      await user.click(slot());
      await waitFor(() => expect(commands).toHaveLength(1));
    });

    test("losing board admission alone retires a waiting press; the watch stays up and a fresh press sends", async () => {
      let release = () => {};
      let held: Promise<void> | undefined;
      let listHeld: Promise<void> | undefined;
      let releaseList = () => {};
      server.use(
        http.get("/api/dnd5e/entities/mine", async () => { await listHeld; return json({ entities: myCharacters.map(summary) }); }),
        http.get("/api/dnd5e/entities/:id/pc-sheet", async ({ request, params }) => {
          sheetReads.push(`${params.id}?${new URL(request.url).searchParams.toString()}`);
          const wait = held;
          held = undefined;
          await wait;
          return json(liveNeris);
        }),
        http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
          commands.push(await request.json() as PcSheetCommand);
          return json(liveNeris);
        }),
      );
      const user = userEvent.setup();
      const { queryClient } = await openPlayerBoard();
      await user.click(await page().findByRole("button", { name: /^My sheet/i }));
      await within(panel()).findByRole("button", { name: "Fire Bolt" });
      await waitFor(() => expect(slot()).toBeEnabled());
      const watches = socket().emitsOf("pc-sheet:watch").length;
      const reads = sheetReads.length;
      held = new Promise(resolve => { release = resolve; });
      await sheetSignal("live-vitals");
      await sheetSignal("sheet");
      await waitFor(() => expect(sheetReads.length).toBeGreaterThan(reads));
      await user.click(slot());

      // The My Characters list is read from nothing again: the board cannot admit anyone until it answers.
      listHeld = new Promise(resolve => { releaseList = resolve; });
      act(() => { void queryClient.resetQueries({ queryKey: MY_CHARACTER_KEYS.list(player.id, ashes.id) }); });
      await waitFor(() => expect(slot()).toBeDisabled());
      await act(async () => { releaseList(); });
      listHeld = undefined;
      await act(async () => { release(); });

      expect((await within(panel()).findAllByText(DROPPED)).length).toBeGreaterThan(0);
      expect(commands).toEqual([]);
      expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(watches);
      await waitFor(() => expect(slot()).toBeEnabled());
      await user.click(slot());
      await waitFor(() => expect(commands).toHaveLength(1));
    });
  });

  describe("P18-C1 · a spend is bound to the board copy it was made for and read at dispatch", () => {
    const burialIn = (client: { getQueryData: (key: readonly unknown[]) => unknown; setQueryData: (key: readonly unknown[], value: unknown) => void }, instanceId: number) => {
      const key = ENCOUNTER_KEYS.state(AMBUSH);
      const cached = client.getQueryData(key) as { encounterState: DnD5eEncounterState };
      client.setQueryData(key, { ...cached, encounterState: { ...cached.encounterState,
        entityStates: cached.encounterState.entityStates.map(member => member.instanceId === instanceId ? { ...member, inGrave: true } : member) } });
    };
    const gated = () => {
      const gate = { open: Promise.resolve(), release: () => {} };
      server.use(
        http.get("/api/dnd5e/entities/:id/pc-sheet", async () => { await gate.open; return json(liveNeris); }),
        http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
          commands.push(await request.json() as PcSheetCommand);
          return json(spentNeris);
        }),
      );
      return gate;
    };

    test("a spend waiting on a refresh is refused when the burial is already in the cache, before React renders it", async () => {
      const user = userEvent.setup();
      const gate = gated();
      const { queryClient } = await openPlayerBoard();
      await user.click(await page().findByRole("button", { name: /^My sheet/i }));
      await within(panel()).findByRole("button", { name: "Fire Bolt" });
      await waitFor(() => expect(spendButton()).toBeEnabled());
      gate.open = new Promise(resolve => { gate.release = resolve; });
      await sheetSignal("sheet");
      await user.click(spendButton());
      burialIn(queryClient, 0);
      gate.release();
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
      expect(commands).toEqual([]);
    });

    test("a spend queued for one copy is not sent for another copy of the template after the original is buried", async () => {
      const user = userEvent.setup();
      joinState = fight([entity({ instanceId: 3, templateId: NERIS, maxHp: 40, currentHp: 20 })]);
      joinState.initiativeOrder = [0, 1, 2, 3];
      const gate = gated();
      const { queryClient } = await openPlayerBoard();
      await user.click(await page().findByRole("button", { name: /^My sheet/i }));
      await within(panel()).findByRole("button", { name: "Fire Bolt" });
      await waitFor(() => expect(spendButton()).toBeEnabled());
      gate.open = new Promise(resolve => { gate.release = resolve; });
      await sheetSignal("sheet");
      await user.click(spendButton());
      await user.click(within(panel()).getByRole("button", { name: /^Switch sheet/ }));
      const other = within(screen.getByRole("dialog", { name: "Switch sheet" })).getAllByRole("button", { name: /Neris Voss/ })
        .find(button => button.getAttribute("aria-current") !== "true")!;
      await user.click(other);
      burialIn(queryClient, 0);
      gate.release();
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
      expect(commands).toEqual([]);
    });

    test("a GM Cast goes out for a PC in the Grave (R7 executed spend)", async () => {
      const user = userEvent.setup();
      server.use(http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
        commands.push(await request.json() as PcSheetCommand);
        return json(spentNeris);
      }));
      renderWithProviders(<><AppRoutes /><RouterProbe /></>, { route: `/encounter-manager/${ashes.id}/${AMBUSH}`, user: gm, sessionToken: "gm-token" });
      await waitFor(() => expect(row("Neris Voss")).toBeInTheDocument());
      await user.click(row("Neris Voss"));
      await within(panel()).findByRole("button", { name: "Fire Bolt" });
      deliver(operation(5, [{ type: "moveToGrave", values: { targetId: 0 } }]));
      await within(panel()).findByRole("button", { name: "Fire Bolt" });
      await user.click((await within(panel()).findAllByRole("button", { name: /^Cast / }))[0]);
      const chooser = await screen.findByRole("dialog", { name: /^Cast / });
      await user.click(within(chooser).getByRole("button", { name: /Level 1 slot/ }));
      await waitFor(() => expect(commands).toEqual([expect.objectContaining({ kind: "cast" })]));
    });
  });

  describe("11-R3: the docked panel takes the side panel's box", () => {
    const observers = new Set<FakeResizeObserver>();
    class FakeResizeObserver {
      readonly targets = new Set<Element>();
      constructor(private readonly callback: ResizeObserverCallback) { observers.add(this); }
      observe(target: Element) { this.targets.add(target); }
      unobserve(target: Element) { this.targets.delete(target); }
      disconnect() { this.targets.clear(); observers.delete(this); }
      fire() { this.callback([], this as unknown as ResizeObserver); }
    }
    const box = (left: number, width: number) => ({
      left, width, x: left, right: left + width, top: 150, y: 150, height: 700, bottom: 850, toJSON: () => ({}),
    }) as DOMRect;
    beforeEach(() => {
      observers.clear();
      vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    });
    afterEach(() => vi.unstubAllGlobals());

    async function openAt(width: number, side: { left: number; width: number }) {
      installMatchMedia(width);
      const user = userEvent.setup();
      await openPlayerBoard();
      const group = document.querySelector("[data-group]")!;
      const area = group.parentElement!;
      const sidePanel = group.querySelectorAll("[data-panel]")[1];
      vi.spyOn(area, "getBoundingClientRect").mockReturnValue(box(16, width - 32));
      const sideRect = vi.spyOn(sidePanel, "getBoundingClientRect").mockReturnValue(box(side.left, side.width));
      await user.click(await page().findByRole("button", { name: /^My sheet/i }));
      await within(panel()).findByRole("button", { name: "Fire Bolt" });
      /** A separator drag or window resize: the side panel's box changes and the observers report it. */
      const resize = (next: { left: number; width: number }) => act(() => {
        sideRect.mockReturnValue(box(next.left, next.width));
        [...observers].filter(observer => observer.targets.has(area)).forEach(observer => observer.fire());
      });
      return { resize };
    }
    const dock = () => ({
      placement: panel().getAttribute("data-placement"),
      left: panel().style.getPropertyValue("--quick-dock-left"),
      width: panel().style.getPropertyValue("--quick-dock-width"),
    });

    test("at 1440 it covers exactly the side card and follows a separator drag", async () => {
      const { resize } = await openAt(1440, { left: 1034, width: 374 });
      expect(dock()).toEqual({ placement: "dock", left: "1018px", width: "374px" });
      resize({ left: 900, width: 508 });
      expect(dock()).toEqual({ placement: "dock", left: "884px", width: "508px" });
      // Dragged narrower than 320px: the bottom sheet instead.
      resize({ left: 1120, width: 288 });
      expect(dock().placement).toBe("sheet");
    });

    test("at 1280 it docks over the side card only", async () => {
      await openAt(1280, { left: 919, width: 329 });
      expect(dock()).toEqual({ placement: "dock", left: "903px", width: "329px" });
    });

    test("at 1024 the side card is under 320px, so it is a bottom sheet until the side panel is dragged wider", async () => {
      const { resize } = await openAt(1024, { left: 735, width: 257 });
      expect(dock().placement).toBe("sheet");
      resize({ left: 600, width: 392 });
      expect(dock()).toEqual({ placement: "dock", left: "584px", width: "392px" });
      setViewportWidth(880);
      expect(dock().placement).toBe("dock");
      resize({ left: 580, width: 284 });
      expect(dock().placement).toBe("sheet");
    });
  });
});

describe.each([["desktop", 1440, false], ["phone", 390, true]] as const)("P09 recovery of the private sheet on the %s", (_host, width, phone) => {
  const setup = async () => {
    installMatchMedia(width, phone ? { pointer: "coarse" } : {});
    const user = userEvent.setup();
    await openPlayerBoard();
    return user;
  };
  const opener = () => screen.getByRole("button", { name: /^My sheet/i });
  const sheetArea = () => phone ? screen.getByRole("region", { name: /^My Sheet/i }) : panel();
  const sheetOpen = () => phone ? screen.queryByRole("region", { name: /^My Sheet/i }) !== null : queryPanel() !== null;
  const spend = () => {
    const uses = within(sheetArea()).queryByRole("region", { name: "Limited uses" });
    return uses && within(uses).queryByRole("button", { name: "Spend one Magical Cunning use (pip 1)" });
  };
  const closeSheet = async (user: ReturnType<typeof userEvent.setup>) => {
    if (phone) await user.click(screen.getByRole("button", { name: "Board" }));
    else await user.keyboard("{Escape}");
    await waitFor(() => expect(sheetOpen()).toBe(false));
  };
  /** Answers the join this test left pending, the way the server's reply would arrive. */
  const answerJoin = (response: unknown) => act(() => {
    const pending = socket().emitted.filter(entry => entry.event === "encounter:join").at(-1)!;
    pending.ack!(response);
  });

  test("P09-R2 · a watch that answers does not admit the player: the open sheet stays readable but paused, nothing new opens, and nothing is spent until the board's own join is answered", async () => {
    const user = await setup();
    server.use(http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
      commands.push(await request.json() as PcSheetCommand);
      return json(spentNeris);
    }));
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    await within(sheetArea()).findByRole("button", { name: "Fire Bolt" });
    await waitFor(() => expect(spend()).toBeEnabled());

    // The socket reconnects. The sheet watch answers at once; the board's join is still waiting.
    socket().holdAcks("encounter:join");
    const reads = sheetReads.length;
    act(() => { socket().serverDisconnect(); socket().serverConnect(); });
    await waitFor(() => expect(sheetReads.length).toBeGreaterThan(reads));
    await waitFor(() => expect(socket().emitsOf("pc-sheet:watch").length).toBeGreaterThan(1));
    expect(within(sheetArea()).getByRole("button", { name: "Fire Bolt" })).toBeVisible();
    expect(await screen.findByText(/Changes paused\./)).toBeVisible();
    expect(spend() === null || (spend() as HTMLButtonElement).disabled).toBe(true);

    // Leaving the sheet, a new opening waits for the board too, and reads nothing private.
    await closeSheet(user);
    expect(opener()).toBeDisabled();
    const before = sheetReads.length;
    await user.click(opener());
    expect(sheetOpen()).toBe(false);
    expect(sheetReads).toHaveLength(before);
    expect(commands).toEqual([]);

    // Once the board's own join is answered the player is admitted again.
    answerJoin({ success: true, encounterState: structuredClone(joinState) });
    await waitFor(() => expect(opener()).toBeEnabled());
    await user.click(opener());
    await within(sheetArea()).findByRole("button", { name: "Fire Bolt" });
    await waitFor(() => expect(spend()).toBeEnabled());
    expect(screen.queryByText(/Changes paused\./)).toBeNull();
  });

  test("P09-R2 · Forward cannot create a sheet panel, watch or read while the board join is held; a reader open all along stays, and Forward works once admitted", async () => {
    const user = await setup();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    await within(sheetArea()).findByRole("button", { name: "Fire Bolt" });
    const sheetUrl = currentUrl();
    await closeSheet(user);
    expect(currentUrl()).not.toBe(sheetUrl);

    // The connection drops and comes back; the board's join stays unanswered.
    socket().holdAcks("encounter:join");
    act(() => { socket().serverDisconnect(); socket().serverConnect(); });
    await waitFor(() => expect(opener()).toBeDisabled());
    const reads = sheetReads.length;
    const watches = socket().emitsOf("pc-sheet:watch").length;

    await go(1);
    expect(currentUrl()).toBe(sheetUrl);
    expect(sheetOpen()).toBe(false);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(sheetOpen()).toBe(false);
    expect(sheetReads).toHaveLength(reads);
    expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(watches);
    expect(commands).toEqual([]);

    // Admission opens the sheet the URL already names.
    answerJoin({ success: true, encounterState: structuredClone(joinState) });
    await waitFor(() => expect(sheetOpen()).toBe(true));
    await within(sheetArea()).findByRole("button", { name: "Fire Bolt" });
    await waitFor(() => expect(spend()).toBeEnabled());
  });

  test("P09-R2 · a reader open all along stays readable and paused through a drop and is not remounted", async () => {
    const user = await setup();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const fire = await within(sheetArea()).findByRole("button", { name: "Fire Bolt" });
    socket().holdAcks("encounter:join");
    act(() => { socket().serverDisconnect(); socket().serverConnect(); });
    expect(await screen.findByText(/Changes paused\./)).toBeVisible();
    expect(within(sheetArea()).getByRole("button", { name: "Fire Bolt" })).toBe(fire);
    expect(spend() === null || (spend() as HTMLButtonElement).disabled).toBe(true);
  });

  test("P09-R2 · a character switch is held back too until the board is admitted again", async () => {
    myCharacters = [neris, bram];
    joinState = fight([entity({ instanceId: 3, templateId: bram.templateId, maxHp: 30, currentHp: 30 })]);
    const user = await setup();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const switcher = () => within(sheetArea()).getByRole("button", { name: /^Switch sheet/ });
    await waitFor(() => expect(switcher()).toBeEnabled());
    socket().holdAcks("encounter:join");
    act(() => { socket().serverDisconnect(); socket().serverConnect(); });
    await waitFor(() => expect(switcher()).toBeDisabled());
    answerJoin({ success: true, encounterState: structuredClone(joinState) });
    await waitFor(() => expect(switcher()).toBeEnabled());
  });

  const refuse = () => {
    const gate = Promise.withResolvers<void>();
    server.use(
      http.get("/api/campaigns/:id/current-encounter", async () => { await gate.promise; return json({ encounter: ambush }); }),
      http.get("/api/campaigns", async () => { await gate.promise; return json({ campaigns: [ashes] }); }),
    );
    return gate;
  };
  const recentResult = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(row("Neris"));
    await user.click(screen.getByRole("button", { name: "Heal" }));
    await user.keyboard("5");
    socket().autoAck("encounter:request", () => ({ success: true }));
    const apply = screen.getByRole("button", { name: "Apply" });
    await waitFor(() => expect(apply).toBeEnabled());
    await user.click(apply);
    expect(await screen.findByText("Neris Voss 33 → 38 HP")).toBeVisible();
  };

  /** The player's next action gets no answer, so the board is read again over a live connection. */
  const loseNextAction = async (user: ReturnType<typeof userEvent.setup>) => {
    await closeSheet(user);
    await user.click(row("Neris"));
    await user.click(screen.getByRole("button", { name: "Heal" }));
    await user.keyboard("1");
    socket().autoAck("encounter:request", () => undefined);
    const apply = screen.getByRole("button", { name: "Apply" });
    await waitFor(() => expect(apply).toBeEnabled());
    await user.click(apply);
  };
  test.each(["a live reread after an action without an answer", "a transport reconnect"])("P09-R3 · %s that the server refuses hides the board, actor, recent result and open sheet until a fresh admission commits", async via => {
    const user = await setup();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    await within(sheetArea()).findByRole("button", { name: "Fire Bolt" });
    await closeSheet(user);
    await recentResult(user);
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    await within(sheetArea()).findByRole("button", { name: "Fire Bolt" });
    const gate = refuse();
    socket().autoAck("encounter:join", () => ({ success: false, code: EncounterErrorCode.ENCOUNTER_NOT_FOUND, error: "Admission declined" }));

    if (via === "a transport reconnect") act(() => { socket().serverDisconnect(); socket().serverConnect(); });
    else await loseNextAction(user);

    expect(await screen.findByText("This encounter is no longer available to you. Checking your access…")).toBeVisible();
    // The selection and campaign reads are held, so nothing yet says why: nothing of the old board may stay.
    expect(sheetOpen()).toBe(false);
    expect(screen.queryByText(/Neris/)).toBeNull();
    expect(screen.queryByText(/33 → 38/)).toBeNull();
    expect(screen.queryByText(/Goblin/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Heal" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^(My sheet|Activity)$/i })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    // A later join that commits brings the board back, and the result is not revived with it.
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(joinState) }));
    await user.click(await screen.findByRole("button", { name: "Reconnect" }));
    await screen.findByText(turnLabel("Current turn", "Goblin"));
    expect(screen.queryByText(/no longer available to you/)).toBeNull();
    expect(screen.queryByText(/33 → 38/)).toBeNull();
    gate.resolve();
  });
});
