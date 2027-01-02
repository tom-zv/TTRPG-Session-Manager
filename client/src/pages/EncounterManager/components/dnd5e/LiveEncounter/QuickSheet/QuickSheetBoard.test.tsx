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
import { liveDruid } from "./druidSheet.js";
import type { PcClassId, PcFeatureId, PcManualPoolId, PcCondition, PcSheet, PcSheetCommand, PcSpellId, PcSpellSourceId, PcSheetConflict, PcSheetContext } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEncounterState, DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { entity, reactionMark, spentReactions, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { inThisTurn, spend } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { beast, druidFixture } from "shared/domain/encounters/dnd5e/pcDruid/fixture.testSupport.js";
import { beastMaster, companion, drakewarden, rangerFixture } from "shared/domain/encounters/dnd5e/pcRanger.testSupport.js";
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

describe("Trades on the board", () => {
  /** Neris with one of four points spent that make slots, which takes a bonus action. */
  const liveFont = () => {
    const classId = NERIS_IDS.wizard, id = "sorcery" as PcManualPoolId;
    const source = { name: "Font of Magic", applied: ["effect.slotConversion=sorcery-points:create:2,3@4,5@5;slot=bonus"] };
    served = reprojectSheet(nerisVoss, { context: liveContext(),
      build: { ...nerisVoss.build,
        features: [...nerisVoss.build.features, { id: "font" as PcFeatureId, name: source.name, source, classId, category: "class", choices: [], paragraphs: [] }],
        pools: [...nerisVoss.build.pools, { id, source, label: "Sorcery Points", capacity: 4, resourceKey: "sorcery-points",
          scaling: { kind: "fixed", amount: 4, classId }, recovery: [{ on: "long", kind: "all" }] }] },
      play: { ...nerisVoss.play, spent: { ...nerisVoss.play.spent, [id]: 1 } } });
  };
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole("button", { name: "Convert Sorcery Points and spell slots" }));
    return within(screen.getByRole("dialog", { name: "Convert Sorcery Points" }));
  };
  const trades = () => asked().map(([request]) => (request as { requestId: string; requestedEvents: { type: string; values: { spends: { kind: string } | null; command: object } }[] }))
    .map(({ requestId, requestedEvents: [{ type, values }] }) => ({ requestId, type, takes: values.spends?.kind ?? null, command: values.command }));

  test.each([390, 1440])("go to the board with what each way takes of the turn, which the player can change, at %i px", async width => {
    installMatchMedia(width, width < 500 ? { pointer: "coarse" } : {});
    liveFont();
    joinState.spends = spend(joinState, joinState.entityStates[0], "bonus", "Lay on Hands");
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const send = async (title: string, name: RegExp, pick?: string) => {
      const dialog = await open(user), group = within(dialog.getByRole("group", { name: title }));
      if (pick) await user.selectOptions(group.getByRole("combobox"), pick);
      const said = group.queryByText("Bonus action already used: Lay on Hands") !== null;
      await user.click(group.getByRole("button", { name }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Convert Sorcery Points" })).toBeNull());
      return said;
    };
    expect(await send("Points to spell slot", /Extra level 1 slot/)).toBe(true);
    expect(await send("Spell slot to points", /Level 1 slot/)).toBe(false);
    expect(await send("Points to spell slot", /Extra level 1 slot/, "Nothing")).toBe(false);
    expect(trades().map(({ type, takes, command }) => [type, takes, command])).toEqual([
      ["useTrade", "bonus", expect.objectContaining({ kind: "convertSlot", gain: "slot", slotPoolId: "slot:1" })],
      ["useTrade", null, expect.objectContaining({ gain: "points" })],
      ["useTrade", null, expect.objectContaining({ gain: "slot" })],
    ]);
    expect(commands).toEqual([]);
  });

  /** The sheet as the server has it once the slot was made, which is not what the request was sent from. */
  const committed = () => {
    const id = "sorcery" as PcManualPoolId;
    return reprojectSheet(served, { revisions: { ...served.revisions, play: served.revisions.play + 1 },
      play: { ...served.play, spent: { ...served.play.spent, [id]: 3 }, createdSlots: { "slot:1": 1 } } });
  };
  const takes = () => within(screen.getByRole("group", { name: "Points to spell slot" })).getByRole("combobox");
  const slotButton = () => screen.getByRole("button", { name: /Extra level 1 slot/ });
  /** One slot whose answer is lost, and a popover that is still open over the sheet read again after it. */
  const lose = async (pick?: string) => {
    liveFont();
    served = reprojectSheet(served, { build: { ...served.build, pools: served.build.pools.map(pool => pool.id === "sorcery" ? { ...pool, scaling: { ...pool.scaling!, kind: "fixed", amount: 9 } } : pool) } });
    const user = userEvent.setup(), reply: { now: unknown } = { now: undefined };
    socket().autoAck("encounter:request", () => reply.now);
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const dialog = await open(user);
    if (pick) await user.selectOptions(takes(), pick);
    await user.click(slotButton());
    expect(await screen.findByText(/No answer came for the trade/)).toBeVisible();
    served = committed();
    joinState = { ...joinState, version: 5, spends: spend(joinState, joinState.entityStates[0], "bonus", "Lay on Hands") };
    deliver(operation(5, [{ type: "setSpend", values: { targetId: 0, kind: "bonus", used: true } }]));
    const before = sheetReads.length;
    await user.click(await dialog.findByRole("button", { name: /Refresh|Try again|Retry/i }));
    await waitFor(() => expect(sheetReads.length).toBeGreaterThan(before));
    await waitFor(() => expect(slotButton()).not.toHaveAttribute("aria-disabled"));
    reply.now = { success: true };
    return { user, reply };
  };
  const nth = async (count: number) => { await waitFor(() => expect(trades()).toHaveLength(count)); return trades()[count - 1]; };
  const closed = () => waitFor(() => expect(screen.queryByRole("dialog", { name: "Convert Sorcery Points" })).toBeNull());

  test("the same trade pressed again after a lost answer is the first request, whatever the sheet and the mark say by now, and a new one is not", async () => {
    const { user } = await lose();
    const first = trades()[0];
    await user.click(slotButton());
    expect(await nth(2)).toEqual(first);
    await closed();
    await open(user);
    await user.click(slotButton());
    const next = await nth(3);
    expect(next.requestId).not.toBe(first.requestId);
    expect(next.command).toMatchObject({ expected: { play: served.revisions.play } });
  });

  test.each<[string, (user: ReturnType<typeof userEvent.setup>, reply: { now: unknown }) => Promise<number>]>([
    ["another choice of what it takes", async user => {
      await user.selectOptions(takes(), "Nothing");
      await user.selectOptions(takes(), "Bonus action");
      return 2;
    }],
    ["a closed popover", async user => { await user.keyboard("{Escape}"); await closed(); await open(user); return 2; }],
    ["a refusal", async (user, reply) => {
      reply.now = { success: false, error: "The character changed." };
      await user.click(slotButton());
      expect((await nth(2)).requestId).toBe(trades()[0].requestId);
      await waitFor(() => expect(slotButton()).not.toHaveAttribute("aria-disabled"));
      reply.now = { success: true };
      return 3;
    }],
  ])("%s ends the trade whose answer was lost", async (_, end) => {
    const { user, reply } = await lose();
    const count = await end(user, reply);
    await user.click(slotButton());
    const sent = await nth(count);
    expect(sent.requestId).not.toBe(trades()[0].requestId);
    expect(sent.command).toMatchObject({ expected: { play: served.revisions.play } });
  });

  /** Neris with a spent use that three of her twelve dice pay for again, and the sheet once they have. */
  const rend = "rend" as PcManualPoolId, dice = "dice" as PcManualPoolId;
  const liveRend = (spentDice = 1) => {
    const mark = (rule: string) => [`effect.fighterUse=${rule}Tce`];
    const [wizard] = nerisVoss.build.classes, classId = wizard.id;
    const power = { name: "Psionic Power", applied: mark("soulknifeDice") }, mind = { name: "Rend Mind", applied: mark("soulknifeUse") };
    const held = (id: string, source: typeof power, poolId: PcManualPoolId) =>
      ({ id: id as PcFeatureId, name: source.name, source, classId, category: "subclass" as const, poolIds: [poolId], choices: [], paragraphs: [] });
    const counter = (id: PcManualPoolId, source: typeof power, label: string, resourceKey: string, amount: number) =>
      ({ id, source, label, capacity: 0, resourceKey, scaling: { kind: "fixed" as const, amount, classId }, recovery: [] });
    const context = liveContext();
    context.capabilities.commands = [...COMMANDS, "exchangePool"];
    return reprojectSheet(nerisVoss, { context,
      build: { ...nerisVoss.build,
        classes: [{ ...wizard, level: 17, subclass: { name: "Soulknife", applied: mark("soulknife") } }, ...nerisVoss.build.classes.slice(1)],
        features: [...nerisVoss.build.features, held("power", power, dice), held("mind", mind, rend)],
        pools: [...nerisVoss.build.pools, counter(dice, power, "Psionic Energy Dice", "psionic-energy-dice", 12), counter(rend, mind, "Rend Mind", "rend-mind", 1)] },
      play: { ...nerisVoss.play, spent: { ...nerisVoss.play.spent, [dice]: spentDice, [rend]: 1 } },
      revisions: { ...nerisVoss.revisions, play: nerisVoss.revisions.play + spentDice } });
  };
  const repeatButton = () => screen.getAllByRole("button", { name: "Use for 3 Psionic Energy Dice" })[0];
  /** A use paid for again whose answer is lost, over the sheet read again after it. */
  const loseRepeat = async () => {
    served = liveRend();
    const user = userEvent.setup(), reply: { now: unknown } = { now: undefined };
    socket().autoAck("encounter:request", () => reply.now);
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    await waitFor(() => expect(repeatButton()).toBeEnabled());
    await user.click(repeatButton());
    expect(await screen.findByText(/No answer came for the trade/)).toBeVisible();
    served = liveRend(4);
    joinState = { ...joinState, version: 5 };
    deliver(operation(5, [{ type: "privateWork", values: {} }]));
    const before = sheetReads.length;
    await user.click((await screen.findAllByRole("button", { name: /Refresh|Try again|Retry/i }))[0]);
    await waitFor(() => expect(sheetReads.length).toBeGreaterThan(before));
    await waitFor(() => expect(repeatButton()).toBeEnabled());
    reply.now = { success: true };
    return { user, reply };
  };
  const ready = { slot: () => waitFor(() => expect(slotButton()).not.toHaveAttribute("aria-disabled")), use: () => waitFor(() => expect(repeatButton()).toBeEnabled()) };
  const button = { slot: slotButton, use: repeatButton };

  test.each([
    ["slot", "the same board", 390], ["slot", "a newer board while Activity still loads", 1440],
    ["use", "the same board", 1440], ["use", "a newer board while Activity still loads", 390],
  ] as const)("a %s whose answer was lost is the first request also after a reconnect to %s", async (kind, board, width) => {
    installMatchMedia(width, width < 500 ? { pointer: "coarse" } : {});
    const { user } = await (kind === "slot" ? lose("Nothing") : loseRepeat());
    const first = trades()[0];
    let load = () => {};
    act(() => socket().serverDisconnect());
    await waitFor(() => expect(screen.queryByRole("button", { name: /Extra level 1 slot|Use for 3 Psionic/ })).toBeNull());
    if (board !== "the same board") {
      joinState = { ...joinState, version: 8 };
      const loaded = new Promise<void>(resolve => { load = resolve; });
      server.use(http.get("/api/dnd5e/encounters/:id/history", async () => {
        await loaded;
        return json({ encounterId: AMBUSH, version: 8, phase: "running", runId: null, entries: [], nextCursor: null });
      }));
    }
    const joins = socket().emitsOf("encounter:join").length;
    act(() => socket().serverConnect());
    await waitFor(() => expect(socket().emitsOf("encounter:join").length).toBeGreaterThan(joins));
    await act(async () => { await new Promise(done => setTimeout(done, 30)); });
    expect(screen.queryAllByRole("button", { name: /Extra level 1 slot|Use for 3 Psionic/ }).length > 0).toBe(board === "the same board");
    load();
    await ready[kind]();
    await user.click(button[kind]());
    expect(await nth(2)).toEqual(first);
    // That was its answer, so the next one is another trade.
    if (kind === "slot") { await closed(); await open(user); }
    await ready[kind]();
    await user.click(button[kind]());
    expect((await nth(3)).requestId).not.toBe(first.requestId);
  });

  test.each(["slot", "use"] as const)("a %s wanted again on the next turn of somebody else is another trade", async kind => {
    const { user } = await (kind === "slot" ? lose() : loseRepeat());
    deliver(operation(6, [{ type: "nextTurn", values: {} }]));
    await waitFor(() => expect(screen.queryByText(turnLabel("Current turn", "Goblin"))).toBeNull());
    await ready[kind]();
    await user.click(button[kind]());
    const next = await nth(2);
    expect(next.requestId).not.toBe(trades()[0].requestId);
    expect(next.command).toMatchObject({ expected: { play: served.revisions.play } });
  });

  test("a second try that never left says nothing about the first", async () => {
    const { user } = await loseRepeat();
    // Asleep: the page does not know yet that the connection is gone.
    socket().connected = false;
    await user.click(repeatButton());
    expect(await screen.findAllByText(/Not sent\. The connection was down\./)).not.toHaveLength(0);
    expect(trades()).toHaveLength(1);
    socket().connected = true;
    await ready.use();
    await user.click(repeatButton());
    expect(await nth(2)).toEqual(trades()[0]);
  });

  test("a use that came back and was spent again is paid for anew", async () => {
    const { user } = await loseRepeat();
    const read = async (spent: 0 | 1) => {
      served = reprojectSheet(served, { revisions: { ...served.revisions, play: served.revisions.play + 1 }, play: { ...served.play, spent: { ...served.play.spent, [rend]: spent } } });
      sheetSignal("sheet");
      await waitFor(() => expect((repeatButton() as HTMLButtonElement).disabled).toBe(spent === 0));
    };
    await read(0);
    await read(1);
    await user.click(repeatButton());
    expect((await nth(2)).requestId).not.toBe(trades()[0].requestId);
  });

  /** Neris with two of three songs spent, which any slot gives back, and the sheet once the last level 1 slot paid for one. */
  const songs = "songs" as PcManualPoolId;
  const liveSongs = (paid: boolean) => {
    const classId = NERIS_IDS.wizard, source = { name: "Font of Songs", applied: ["effect.useRestore=songs:slot1+"] };
    const context = liveContext();
    context.capabilities.commands = [...COMMANDS, "exchangePool"];
    const first = nerisVoss.calculated.pools.find(pool => pool.id === "slot:1")!.capacity, pact = nerisVoss.calculated.pools.find(pool => pool.kind === "pact")!;
    return reprojectSheet(nerisVoss, { context,
      build: { ...nerisVoss.build,
        features: [...nerisVoss.build.features, { id: "songs" as PcFeatureId, name: source.name, source, classId, category: "class", choices: [], paragraphs: [] }],
        pools: [...nerisVoss.build.pools, { id: songs, source, label: "Songs", capacity: 0, resourceKey: "songs", scaling: { kind: "fixed", amount: 3, classId }, recovery: [] }] },
      play: { ...nerisVoss.play, spent: { [songs]: paid ? 1 : 2, "slot:1": paid ? first : first - 1, [pact.id]: pact.capacity } },
      revisions: { ...nerisVoss.revisions, play: nerisVoss.revisions.play + (paid ? 1 : 0) } });
  };
  const pressFor = (level: number) => screen.getAllByRole("button", { name: `Restore for a level ${level} slot` })[0];
  /** The last level 1 slot paid and the answer was lost, over the sheet read again after it. */
  const loseSong = async () => {
    served = liveSongs(false);
    const user = userEvent.setup(), reply: { now: unknown } = { now: undefined };
    socket().autoAck("encounter:request", () => reply.now);
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    await waitFor(() => expect(pressFor(1)).toBeEnabled());
    await user.click(pressFor(1));
    expect(await screen.findByText(/No answer came for the trade/)).toBeVisible();
    served = liveSongs(true);
    joinState = { ...joinState, version: 5 };
    deliver(operation(5, [{ type: "privateWork", values: {} }]));
    const before = sheetReads.length;
    await user.click((await screen.findAllByRole("button", { name: /Refresh|Try again|Retry/i }))[0]);
    await waitFor(() => expect(sheetReads.length).toBeGreaterThan(before));
    // That level is empty by now, and still the one that was sent.
    await waitFor(() => expect(pressFor(1)).toBeEnabled());
    reply.now = { success: true };
    const [first] = trades();
    expect(first).toMatchObject({ type: "useTrade", takes: null, command: { kind: "exchangePool", poolId: songs, payerId: "slot:1" } });
    return { user, first };
  };

  test("a last level 1 slot whose answer was lost stays what pays", async () => {
    const { user, first } = await loseSong();
    await user.click(pressFor(1));
    expect(await nth(2)).toEqual(first);
  });

  test("another slot picked after a lost answer is another trade", async () => {
    const { user, first } = await loseSong();
    await user.selectOptions(screen.getAllByRole("combobox", { name: "Songs pay with" })[0], "slot:2");
    await user.click(pressFor(2));
    const sent = await nth(2);
    expect(sent.requestId).not.toBe(first.requestId);
    expect(sent.command).toMatchObject({ payerId: "slot:2", expected: { play: served.revisions.play } });
  });

  test("somebody else's private trade and its Undo leave an open review, here and after a rejoin, and a public change ends it", async () => {
    const turn = { operationId: "turn", version: 4, summary: "Turn advanced", source: "player", actorUserId: player.id, round: 1, createdAt: "", isEffective: true,
      affected: [], results: [], reversal: null };
    server.use(http.get("/api/dnd5e/encounters/:id/history", () => json({
      encounterId: AMBUSH, version: joinState.version, phase: "running", runId: "fight", nextCursor: null,
      entries: [{ ...turn, correction: { ok: true, review: true, outcomes: [{ kind: "turn", instanceId: null, name: "", before: "Goblin", after: "Neris" }],
        preview: { encounterId: AMBUSH, runId: "fight", version: joinState.version, kind: "undo", anchorOperationId: "turn", targets: [{ operationId: "turn", expectedLastReversalId: null }] } } }],
    })));
    const user = userEvent.setup();
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^Activity/ }));
    await user.click(await screen.findByRole("button", { name: /^Review Undo/ }));
    const review = () => screen.queryByRole("dialog", { name: /^Undo .*\?$/ });
    expect(review()).not.toBeNull();
    const quiet = { type: "privateWork" as const, values: {} };
    const pass = async (version: number, events: EncounterOperation["appliedEvents"]) => {
      joinState = structuredClone(joinState);
      joinState.version = version;
      for (const event of events) DnD5eEventProcessor.applyEvent(joinState, event as never);
      deliver(operation(version, events));
      await act(async () => { await new Promise(done => setTimeout(done, 30)); });
    };
    await pass(5, [quiet]);
    await pass(6, [{ type: "restoreCombat", values: { direction: "before", steps: [], advanceTurn: false } }, quiet]);
    expect(review()).not.toBeNull();
    // The next one is missed, so the whole board is read again.
    joinState = { ...structuredClone(joinState), version: 7, schedule: { ...joinState.schedule!, edits: joinState.schedule!.edits + 1 } };
    const joins = socket().emitsOf("encounter:join").length;
    await pass(8, [quiet]);
    await waitFor(() => expect(socket().emitsOf("encounter:join").length).toBeGreaterThan(joins));
    await act(async () => { await new Promise(done => setTimeout(done, 30)); });
    expect(review()).not.toBeNull();
    // Nothing on the board changes with this either, but it is the Undo of something that players were told.
    await pass(9, [{ type: "restoreCombat", values: { direction: "before", steps: [], advanceTurn: false } }]);
    await waitFor(() => expect(review()).toBeNull());
    expect(await screen.findByText(/Activity changed\. Review the latest actions/)).toBeVisible();
  });
});

describe("Hunter's Mark on the board", () => {
  test.each([390, 1440])("asks for a quarry the player can see before it takes a payment at %i px", async width => {
    installMatchMedia(width, width < 500 ? { pointer: "coarse" } : {});
    liveRanger();
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    await screen.findByRole("button", { name: "Cast Hunter's Mark" });
    expect(screen.queryByRole("button", { name: "Use in encounter: Hunter's Mark" })).toBeNull();
    expect(screen.getByRole("button", { name: "Use in encounter: Bless" })).toBeVisible();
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
    expect(asked()[0][0]).toMatchObject({ baseVersion: 4, requestedEvents: [{ type: "useCast", values: { targetId: 0, quarryId: 1,
      command: { kind: "cast", sourceId: "source", spellId: "mark", payment: { kind: "freeUse" } } } }] });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Cast Hunter's Mark" })).toBeNull());
    expect(commands).toEqual([]);
  });

  test("a quarry off the board pays there without a mark on anyone", async () => {
    liveRanger();
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const dialog = await castDialog(user, "Hunter's Mark");
    await user.selectOptions(dialog.getByRole("combobox", { name: /Quarry/ }), "Not on the board");
    expect(dialog.getByText("Pays for the cast. The board shows no mark.")).toBeVisible();
    await user.click(dialog.getByRole("button", { name: /Level 1 slot/ }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    const [{ type, values }] = (asked()[0][0] as { requestedEvents: { type: string; values: object }[] }).requestedEvents;
    expect([type, values]).toMatchObject(["useCast", { command: { kind: "cast", noQuarry: true, payment: { kind: "slot" } } }]);
    expect(values).not.toHaveProperty("quarryId");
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
    expect(asked()[0][0]).toMatchObject({ baseVersion: 5, requestedEvents: [{ type: "useCast", values: { targetId: 0, quarryId: 1,
      command: { winter: { roll: 6, tempHp: { choice: "replace", over: 12 } } } } }] });
    expect(commands).toEqual([]);
  });

  test("a Winter Walker's quarry off the board still brings temporary HP there, unless they keep what they have", async () => {
    liveRanger();
    served = { ...served, winterWalker: { level: 5, marks: [{ sourceId: "source" as PcSpellSourceId, spellId: "mark" as PcSpellId }] } };
    joinState.entityStates[0].tempHp = 3;
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => ({ success: true }));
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
    expect(asked().map(([request]) => request)).toMatchObject((["keep", "replace"] as const).map(choice =>
      ({ requestedEvents: [{ type: "useCast", values: { targetId: 0, command: { noQuarry: true, winter: { roll: 6, tempHp: { choice, over: 3 } } } } }] })));
  });

  test("a refused answer about temporary HP that a hit has since changed is asked again in the same dialog", async () => {
    liveRanger();
    served = { ...served, winterWalker: { level: 5, marks: [{ sourceId: "source" as PcSpellSourceId, spellId: "mark" as PcSpellId }] } };
    joinState.entityStates[0].tempHp = 23;
    const user = userEvent.setup();
    const message = "Your temporary HP changed. Choose again whether to keep or replace it.";
    socket().autoAck("encounter:request", () => asked().length > 1 ? { success: true } : { success: false, error: message });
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
    expect(asked()).toHaveLength(1);
    await user.selectOptions(dialog.getByRole("combobox", { name: /Temporary HP/ }), "Keep existing 3");
    await user.click(dialog.getByRole("button", { name: /Favored Enemy/ }));
    await waitFor(() => expect(asked().map(([request]) => request)).toMatchObject([23, 3].map(over =>
      ({ requestedEvents: [{ values: { command: { winter: { tempHp: { over } } } } }] }))));
  });

  test.each([390, 1440])("a bonus action spell says what the bonus action went on, asks nothing and is cast on the board at %i px", async width => {
    installMatchMedia(width, width < 500 ? { pointer: "coarse" } : {});
    liveRanger();
    const details = (castingTime: string) => ({ castingTime, range: "60 feet", components: "V", duration: "Instantaneous", paragraphs: [] });
    const spells = served.calculated.spells;
    for (const rows of [spells, served.build.spellSources[0].spells]) Object.assign(rows.find(row => row.name === "Bless")!, { name: "Healing Word", details: details("1 bonus action") });
    joinState.spends = spend(joinState, joinState.entityStates[0], "bonus", "Lay on Hands");
    // One slot a turn is a 2024 rule, counted on whoever's turn it is.
    joinState.spends = spend(joinState, inThisTurn(rosterState(joinState), joinState.entityStates[0]), "slot", "Shield");
    served.build.classes[0].origin.book = "XPHB";
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const dialog = await castDialog(user, "Healing Word");
    expect(dialog.getByText("Bonus action already used: Lay on Hands")).toBeVisible();
    expect(dialog.getByText("Spell slot of this turn already used: Shield")).toBeVisible();
    await user.click(dialog.getByRole("button", { name: /Level 1 slot/ }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0][0]).toMatchObject({ baseVersion: 4, requestedEvents: [{ type: "useCast", values: { targetId: 0, command: { spellId: "bless", payment: { kind: "slot" } } } }] });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Cast Healing Word" })).toBeNull());
    expect(commands).toEqual([]);
  });

  test("a spell that takes longer than a turn stays on the sheet", async () => {
    liveRanger();
    for (const rows of [served.calculated.spells, served.build.spellSources[0].spells]) {
      Object.assign(rows.find(row => row.name === "Bless")!, { name: "Vigil", details: { castingTime: "10 minutes", range: "Self", components: "V", duration: "Instantaneous", paragraphs: [] } });
    }
    const user = userEvent.setup();
    recordCommands();
    server.use(http.get("/api/dnd5e/pc-options/:id", () => HttpResponse.json({ error: "Not found" }, { status: 404 })));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    await user.click(await screen.findByRole("tab", { name: "Spells" }));
    const dialog = await castDialog(user, "Vigil");
    await user.click(dialog.getByRole("button", { name: /Level 1 slot/ }));
    await waitFor(() => expect(commands).toMatchObject([{ kind: "cast", spellId: "bless" }]));
    expect(asked()).toEqual([]);
  });

  test("a Twinned cast from the quick sheet goes to the board as useCast with the option (P6C-R2)", async () => {
    const cls = liveNeris.build.classes[0].id;
    const points = "sorcery-points" as PcManualPoolId;
    const holdId = "hold-person" as PcSpellId;
    const srcId = liveNeris.build.spellSources[0].id;
    const twinFeat = "twin-feat" as PcFeatureId;
    const withTwin = reprojectSheet(liveNeris, {
      build: {
        ...liveNeris.build,
        features: [
          ...liveNeris.build.features,
          { id: twinFeat, name: "Twinned Spell", category: "class", classId: cls, source: { name: "Twinned Spell", catalogId: 402 }, choices: [], paragraphs: [] },
        ],
        pools: [
          ...liveNeris.build.pools,
          { id: points, label: "Sorcery Points", resourceKey: "sorcery-points", capacity: 6, source: { name: "Sorcerer" }, recovery: [{ on: "long", kind: "all" }] },
        ],
        spellSources: [{
          ...liveNeris.build.spellSources[0],
          spells: [
            ...liveNeris.build.spellSources[0].spells,
            { id: holdId, name: "Hold Person", level: 2, spellId: 711, availability: "alwaysPrepared",
              details: { castingTime: "1 action", range: "60 feet", duration: "1 minute", concentration: true, components: "V, S, M", paragraphs: [] } },
          ],
        }],
      },
    });
    served = {
      ...withTwin,
      featureCatalog: {
        402: {
          kind: "optionalFeature", revision: 1, origin: "imported",
          uses: [{ key: "twin", name: "Twinned Spell", onCast: { group: "metamagic", change: "twin" }, cost: { pool: "sorcery-points", amount: 1 }, steps: [] }],
        },
      },
    };
    const holdSpell = {
      id: 711, name: "Hold Person", source: "XPHB", level: 2, school: "enchantment", ritual: false, concentration: true,
      castingTime: "1 action", castingUnit: "action", components: { v: true, s: true, m: true }, classes: ["Sorcerer"],
      damageTypes: [], saves: ["wis"], aliases: [], range: "60 feet", materialConsumed: false, duration: "1 minute",
      description: "Paralyze.", conditions: ["paralyzed"], revision: 1, locallyEdited: false,
      cast: { steps: [{ targets: { who: "creatures", count: { base: 1, perLevel: 1 }, creatureTypes: ["humanoid"] }, test: { kind: "save", ability: "wis" }, results: [{ on: "landed", kind: "effect" }] }], effect: { duration: { kind: "manual" } } },
    };
    const user = userEvent.setup();
    recordCommands();
    socket().autoAck("encounter:request", () => ({ success: true }));
    server.use(http.get("/api/dnd5e/spells/711", () => json({ spell: holdSpell })));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    await user.click(await screen.findByRole("tab", { name: "Spells" }));
    const dialog = await castDialog(user, "Hold Person");
    await user.click(await dialog.findByRole("checkbox", { name: /Twinned Spell/i }));
    await user.click(dialog.getByRole("button", { name: /Level 2 slot/i }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0][0]).toMatchObject({
      baseVersion: 4,
      requestedEvents: [{ type: "useCast", values: { targetId: 0, command: {
        kind: "cast", sourceId: srcId, spellId: holdId, payment: { kind: "slot", poolId: "slot:2" },
        options: [{ featureId: twinFeat, use: "twin", option: { id: 402, revision: 1 } }],
      } } }],
    });
    expect(commands).toEqual([]);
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

  test("a pick made before the creature was hidden is dropped, not kept in hiding", async () => {
    liveRanger();
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const dialog = await castDialog(user, "Hunter's Mark");
    const quarry = dialog.getByRole("combobox", { name: /Quarry/ });
    await user.selectOptions(quarry, "Goblin");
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
        { type: "moveMark", values: { targetId: 0, applicationId: 7, quarryId: 2, spends: { kind: "bonus" } } }] });
      expect(commands).toEqual([]);
      deliver(operation(5, [{ type: "effectChange", values: { kind: "moveMark", affectedIds: [2], references: [0, 1], nextId: 50,
        keys: { applications: [7], legacy: [], pending: [], manualConcentration: [], fallenProne: [], markDrops: [7] },
        resolved: { applications: [{ ...markedBy(7, 2), revision: 2 }], legacy: [], pending: [], manualConcentration: [], fallenProne: [], markDrops: [] } } }]));
      await waitFor(() => expect(anyStrip()).toBeNull());
    });

    test("moves Hex too, under its own name", async () => {
      fallen();
      joinState.effects!.applications[0] = { ...markedBy(7, 1, "Hex"), cast: { name: "hex", printing: "revised" } };
      const user = userEvent.setup();
      socket().autoAck("encounter:request", () => ({ success: true }));
      await openSheet(user);
      const hex = within(screen.getByRole("region", { name: "Move Hex" }));
      expect(hex.getByText("Goblin dropped to 0 HP. Hex can move.")).toBeVisible();
      await user.selectOptions(hex.getByRole("combobox", { name: "New quarry" }), "Ember");
      await user.click(hex.getByRole("button", { name: "Move · Bonus Action" }));
      await waitFor(() => expect(asked()).toHaveLength(1));
      expect(asked()[0][0]).toMatchObject({ requestedEvents: [{ type: "moveMark", values: { applicationId: 7, quarryId: 2 } }] });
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
    served.play.wizards = [{ classId: entry.id, form: { at: 8, beast: {
      name: "Wolf", size: "Medium", source: "XMM", cr: 0.25, ac: 12, hp: 11, speeds: { walk: 40 },
      abilityScores: { str: 14, dex: 15, con: 12, int: 3, wis: 12, cha: 6 },
    } } }];
    joinState.entityStates[0].tempHp = 6;
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard();
    await user.click(await page().findByRole("button", { name: /^My sheet/i }));
    await user.click(await screen.findByRole("button", { name: "Transmuter · Wolf" }));
    const dialog = within(screen.getByRole("dialog", { name: /Wizard · Level 10/ }));
    await user.click(dialog.getByRole("button", { name: "End form · lose 6 Temporary HP" }));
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
      http.get("/api/dnd5e/encounters/:id/numbers", () => json({ members: ac ? [{ instanceId: 0, ac }] : [] })),
    );
    await openPlayerBoard();
    const shown = (value: number) => waitFor(() => expect(within(row("Neris Voss")).getByText(String(value))).toBeInTheDocument());
    await shown(17);
    ac = 18;
    act(() => socket().serverEmit("encounter:numbersChanged"));
    await shown(18);
    ac = undefined;
    act(() => socket().serverEmit("encounter:numbersChanged"));
    await shown(17);
    act(() => socket().serverDisconnect());
    ac = 18;
    act(() => socket().serverConnect());
    await shown(18);
    expect(sheetReads).toHaveLength(0);
  });

  test.each([390, 1440])("a Paladin's aura ends with a board condition at %i px", async width => {
    installMatchMedia(width, width < 500 ? { pointer: "coarse" } : {});
    const user = userEvent.setup();
    const base = knight(15);
    const context = liveContext();
    context.capabilities.commands.push("paladin");
    const character = { ...neris, ac: 16 };
    served = reprojectSheet(base, { entity: character, context });
    server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [character, ...TEMPLATES.slice(1)] })));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const panel = within(await screen.findByRole("group", { name: "Paladin actions" }));
    expect(panel.getByRole("button", { name: "Aura · 10 ft." })).toBeVisible();
    deliver(operation(5, [{ type: "setConditions", values: { targetId: 0,
      conditions: [{ name: "Stunned", duration: 1, startedOnRound: 1 }] } }]));
    expect(await panel.findByRole("button", { name: "Aura off" })).toBeVisible();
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
    server.use(
      http.post("/api/dnd5e/entities/batch", () => json({ entities: [character, ...TEMPLATES.slice(1)] })),
      http.get("/api/dnd5e/encounters/:id/numbers", () => json({ members: [{ instanceId: 0, ac: 18, card: served.calculated.ac.card }] })),
    );
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    const hp = await screen.findByText("33 / 40", { selector: "header strong" });
    expect(within(hp.parentElement!).getByRole("button", { name: "Armor Class 18" })).toBeVisible();
  });

  test("a Guardian reacts only after the live turn and conditions allow a pull", async () => {
    const user = userEvent.setup();
    served = liveGuardian();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    await user.click(await screen.findByRole("button", { name: "Artificer workshop" }));
    await user.click(screen.getByRole("button", { name: "Armorer" }));
    const pull = () => screen.getByRole("button", { name: /^Use pull reaction/ });
    expect(pull()).toBeEnabled();
    expect(pull()).toHaveTextContent("Use anyway");
    expect(screen.getByText(/^Reaction already used/)).toBeVisible();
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
        kind: "artificer", expected: served.revisions, action: { type: "guardianPull" },
      } } }] },
    ]));
    expect(commands).toHaveLength(0);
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

  test("an open quick sheet follows Exhaustion in either direction without a class feature or a new sheet read", () => {
    const member = { ...neris, ...fight().entityStates[0] };
    const before = liveNeris.calculated;
    const tired = liveDruid(liveNeris, AMBUSH, { ...member, exhaustion: 2 });
    expect(tired.calculated.saves.dex.card.total).toBe(before.saves.dex.card.total - 4);
    expect(tired.calculated.skills.stealth.card.total).toBe(before.skills.stealth.card.total - 4);
    expect(tired.calculated.spells.map(row => row.dc)).toEqual(before.spells.map(row => row.dc));
    const rested = liveDruid(tired, AMBUSH, { ...member, exhaustion: 0 });
    expect(rested.calculated.saves.dex.card).toEqual(before.saves.dex.card);
    expect(rested.calculated.passivePerception).toEqual(before.passivePerception);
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
  test("Breath is a change of the sheet, and Reflexive Resistance asks about its Ranger's own reaction", async () => {
    served = drakeSheet(15);
    joinState.currentTurn = 0;
    recordCommands();
    const user = userEvent.setup();
    socket().autoAck("encounter:request", () => ({ success: true }));
    await openPlayerBoard(`/encounter-manager/${ashes.id}?sheet=0`, undefined, turnLabel("Your turn", "Neris Voss"));
    const sheet = await beastWindow(user, "Drake Companion");
    await user.selectOptions(await sheet.findByRole("combobox", { name: "Breath damage" }), "Acid");
    await waitFor(() => expect(sheet.getByRole("button", { name: "Use Breath · free" })).toBeEnabled());
    await user.click(sheet.getByRole("button", { name: "Use Breath · free" }));
    await waitFor(() => expect(commands).toMatchObject([{ kind: "primalBeast", action: { type: "breath", damage: "acid" } }]));
    expect(asked()).toEqual([]);
    const use = sheet.getByRole("button", { name: /^Use Reflexive Resistance · .*Reaction$/ });
    await waitFor(() => expect(use).not.toHaveAttribute("aria-disabled"));
    await user.click(use);
    // This Ranger's own reaction is spent already.
    await user.click(await sheet.findByRole("button", { name: "Use anyway" }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0][0]).toMatchObject({ requestedEvents: [
      { type: "useReaction", values: { targetId: 0, payment: { kind: "pool", poolId: "reflexive-resistance" }, override: true } },
    ] });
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

test("an open quick sheet follows the board's other speeds when grappled and freed", () => {
  const member = { ...neris, ...fight().entityStates[0] };
  const stopped = liveDruid(liveNeris, AMBUSH, { ...member, liveSpeeds: { walk: 0, fly: 0 },
    conditions: [{ name: "Grappled", duration: null, startedOnRound: null }] });
  expect(stopped.calculated.speeds).toEqual({ walk: 0, fly: 0 });
  const freed = liveDruid(stopped, AMBUSH, { ...member, liveSpeeds: { walk: 30, fly: 60 } });
  expect(freed.calculated.speeds).toEqual({ walk: 30, fly: 60 });
});

test("a second copy of a character shows its own speeds and nothing else of its own", () => {
  const member = { ...neris, ...fight().entityStates[0] };
  const copy = liveDruid(liveNeris, AMBUSH, { ...member, instanceId: member.instanceId + 50, currentHp: 1, liveSpeeds: { walk: 15, fly: 0 } });
  expect(copy.calculated.speeds).toEqual({ walk: 15, fly: 0 });
  expect(copy.vitals).toEqual(liveNeris.vitals);
});
