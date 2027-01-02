import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { spendChoice } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { heldUses, payersOf } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { dnd5ePool } from "src/db.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { addEntity, damage } from "../../fixtures/encounters.js";
import { castFight, castWorld } from "../../support/castTable.js";
import { asToken } from "../../support/http.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { useEvent } from "../../support/useIntent.js";

vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

// Uses of which their user has one at a time, as the import gives them. Reads the pinned records. Skipped without them.

const SUCCESS = { success: true };

interface Hero { id: number; sheet?: PcSheet }

async function fight(given: Parameters<typeof castWorld>[0], level: number) {
  const app = await castWorld(given);
  await app.levelUp(level);
  const t = await castFight(app);
  /** Sends a use of a feature on these members. `by`: another character. */
  const act = async (name: string, on: number[], { by = { id: 0 }, gm = false, variant }: { by?: Hero; gm?: boolean; variant?: string } = {}) => {
    const sheet = by.sheet ?? await app.read(), held = heldUses(sheet).filter(row => row.use.name === name), found = held.find(({ use }) => use.replaces !== undefined) ?? held[0];
    const state = await t.stored(), member = (id: number) => { const row = state.entityStates.find(entity => entity.instanceId === id)!; return { instanceId: id, templateId: row.templateId }; };
    const payer = found.use.cost ? payersOf(sheet, found)[0] : undefined, kind = found.use.timing === "action" ? "action" : found.use.timing === "bonus action" ? "bonus" : undefined;
    return t.send([await useEvent(t.encounterId, member(by.id), {
      source: { kind: "feature", featureId: found.feature.id, use: found.use.key, option: found.option }, payment: payer ? { kind: "pool", poolId: payer.id } : { kind: "none" },
      rows: on.map(id => ({ step: 0, target: member(id) })), effect: { kind: "own", ...(variant && { variant }) },
      ...(kind && { spends: spendChoice(state, state.entityStates.find(row => row.instanceId === by.id)!, kind) }),
    })], undefined, gm) as Promise<{ success: boolean; error?: string }>;
  };
  const correctionOf = async (operationId: string) => (await t.standing()).find(row => row.operationId === operationId)!.correction;
  return { ...t, app, act, correctionOf, latest: async () => (await t.standing())[0].operationId };
}

const trickster = () => fight({ file: "cleric", subclass: "Trickery|XPHB", spells: ["Bless"] }, 3);
const BLESSING = "Blessing of the Trickster";

describe.skipIf(!existsSync(pinnedData))("one at a time", () => {
  test("a second blessing ends the first on a hidden target, tells the player nothing of it, and goes back and forth as one", async () => {
    const t = await trickster();
    expect(await t.act(BLESSING, [1])).toEqual(SUCCESS);
    await t.board.send({ type: "setHidden", values: { targetId: 1, hidden: true } });
    const first = [`${BLESSING}@1`], second = [`${BLESSING}@2`];
    expect(await t.act(BLESSING, [2])).toEqual(SUCCESS);
    expect(await t.lying()).toEqual(second);
    const [own] = await t.standing();
    expect(own.affected.map(row => row.instanceId)).toContain(1);
    const mine = await t.journal(t.app.owner.token);
    expect(mine.entries.flatMap(row => row.affected.map(({ instanceId }) => instanceId))).not.toContain(1);
    for (const [undone, now] of [[false, first], [true, second], [false, first]] as const) {
      await t.turnBack(undone);
      expect(await t.lying()).toEqual(now);
    }
  });

  test("what happens to the first target afterwards stays apart from the second blessing, in both orders, and a rewind takes both", async () => {
    const t = await trickster();
    expect(await t.act(BLESSING, [1])).toEqual(SUCCESS);
    const start = await t.latest();
    expect(await t.act(BLESSING, [2])).toEqual(SUCCESS);
    const swap = await t.latest();
    // The first one alone cannot go: the second looked for it.
    expect(await t.correctionOf(start)).toMatchObject({ ok: false });
    await t.board.send(damage(1, 5));
    const hit = await t.latest(), hp = async () => (await t.stored()).entityStates.find(row => row.instanceId === 1)!.currentHp;
    const undo = async (id: string) => {
      const correction = await t.correctionOf(id);
      if (!correction?.ok) throw new Error(JSON.stringify(correction));
      expect(await t.send([{ type: "history", values: correction.preview }], correction.preview.version, true)).toEqual(SUCCESS);
    };
    const now = async () => [await t.lying(), await hp()];
    await undo(swap);
    expect(await now()).toEqual([[`${BLESSING}@1`], 15]);
    await t.turnBack(true);
    expect(await now()).toEqual([[`${BLESSING}@2`], 15]);
    await undo(swap);
    await undo(hit);
    expect(await now()).toEqual([[`${BLESSING}@1`], 20]);
    await t.turnBack(true);
    await t.turnBack(true);
    expect(await now()).toEqual([[`${BLESSING}@2`], 15]);
    await undo(hit);
    await undo(swap);
    expect(await now()).toEqual([[`${BLESSING}@1`], 20]);
    await t.turnBack(true);
    await t.turnBack(true);
    await t.rewind(start, "rewind");
    expect(await now()).toEqual([[], 20]);
    await t.rewind(start, "redo");
    expect(await now()).toEqual([[`${BLESSING}@2`], 15]);
  });

  test("a blessing that the GM ended stays ended while the next one stands", async () => {
    const t = await trickster();
    expect(await t.act(BLESSING, [1])).toEqual(SUCCESS);
    expect(await t.end(BLESSING)).toEqual(SUCCESS);
    const byHand = await t.latest();
    expect(await t.act(BLESSING, [2])).toEqual(SUCCESS);
    // It alone would put both on the board.
    expect(await t.correctionOf(byHand)).toMatchObject({ ok: false });
    await t.turnBack();
    expect(await t.correctionOf(byHand)).toMatchObject({ ok: true });
  });

  test("two Clerics have one each, and a refused blessing ends nothing", async () => {
    const t = await trickster();
    const { app: { http, gm, owner, campaign } } = t;
    const { templateId } = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), owner.token).send({
      name: "Sela", size: "medium", ac: 12, hp: 20, speed: 30, imageUrl: null, abilityScores: { str: 8, dex: 14, con: 12, int: 10, wis: 16, cha: 10 },
    }).expect(201)).body as { entity: { templateId: number } }).entity;
    const sheetUrl = (path = "") => `/api/dnd5e/entities/${templateId}/pc-sheet${path}?campaignId=${campaign.id}`;
    const readOther = async () => (await asToken(http.get(sheetUrl()), gm.token).expect(200)).body as PcSheet, empty = await readOther();
    await asToken(http.put(sheetUrl("/build")), gm.token).send({ expectedRevision: empty.revisions.build, build: empty.build }).expect(200);
    await dnd5ePool.execute("UPDATE dnd5e.pc_sheets other JOIN dnd5e.pc_sheets own ON own.entity_id = ? SET other.build = own.build WHERE other.entity_id = ?", [t.app.id, templateId]);
    await t.board.send(addEntity(templateId));
    const other = (await t.stored()).entityStates.at(-1)!.instanceId;
    const sheet = await readOther();
    expect(await t.act(BLESSING, [1])).toEqual(SUCCESS);
    expect(await t.act(BLESSING, [1], { by: { id: other, sheet }, gm: true })).toEqual(SUCCESS);
    expect(await t.lying()).toEqual([`${BLESSING}@1`, `${BLESSING}@1`]);
    expect(await t.act(BLESSING, [2])).toEqual(SUCCESS);
    expect((await t.effects()).applications.map(({ source, recipients }) => [source, recipients[0].instanceId])).toEqual([[other, 1], [0, 2]]);
    await t.board.send({ type: "moveToGrave", values: { targetId: 1 } });
    expect((await t.act(BLESSING, [1])).success).toBe(false);
    expect((await t.effects()).applications.some(({ source }) => source === 0)).toBe(true);
  });

  // Nobody whose effects run can be removed, or go back to the reserve while the fight runs.
  test("the second blessing is taken back after its Cleric went to the grave, and the first one is there again", async () => {
    const t = await trickster();
    expect(await t.act(BLESSING, [1])).toEqual(SUCCESS);
    expect(await t.act(BLESSING, [2])).toEqual(SUCCESS);
    const swap = await t.latest();
    await t.board.send({ type: "moveToGrave", values: { targetId: 0 } });
    expect(await t.lying()).toEqual([`${BLESSING}@2`]);
    const correction = await t.correctionOf(swap);
    if (!correction?.ok) throw new Error(JSON.stringify(correction));
    expect(await t.send([{ type: "history", values: correction.preview }], correction.preview.version, true)).toEqual(SUCCESS);
    expect(await t.lying()).toEqual([`${BLESSING}@1`]);
  });

  test("a blessing put on the board before this was known stays", async () => {
    const t = await trickster();
    expect(await t.act(BLESSING, [1])).toEqual(SUCCESS);
    const state = await t.stored();
    for (const app of state.effects!.applications) delete (app as { single?: string }).single;
    await snapshots.saveSnapshot(t.encounterId, state);
    encounterEngineManager.discardEngine(t.encounterId);
    expect(await t.act(BLESSING, [2])).toEqual(SUCCESS);
    expect(await t.lying()).toEqual([`${BLESSING}@1`, `${BLESSING}@2`]);
  });

  test("a new bond ends the whole earlier one, also as the better version of it", async () => {
    const t = await fight({ file: "cleric", subclass: "Peace|TCE", book: "PHB", spells: ["Bless"] }, 16), bond = "Emboldening Bond";
    expect(await t.act(bond, [0, 1])).toEqual(SUCCESS);
    await t.app.levelUp(17);
    expect(await t.act(bond, [1, 2])).toEqual(SUCCESS);
    expect(await t.lying()).toEqual([`${bond}@1,2`]);
    await t.turnBack();
    expect(await t.lying()).toEqual([`${bond}@0,1`]);
    await t.turnBack(true);
    expect(await t.lying()).toEqual([`${bond}@1,2`]);
  });

  test("a thrall stays while the next one is immune", async () => {
    const t = await fight({ file: "warlock", subclass: "Great Old One|PHB", book: "PHB", spells: ["Bless"] }, 14), name = "Create Thrall";
    const { templateId } = ((await asToken(t.app.http.post("/api/dnd5e/entities"), t.app.gm.token).send({
      data: { name: "Construct", role: "creature", hp: 20, conditionImmunities: [{ conditionName: "Charmed" }] }, placement: { campaignIds: null, hidden: false } }).expect(201)).body as { entity: { templateId: number } }).entity;
    await t.board.send(addEntity(templateId));
    const immune = (await t.stored()).entityStates.at(-1)!.instanceId;
    expect(await t.act(name, [1], { gm: true })).toEqual(SUCCESS);
    expect(await t.act(name, [immune], { gm: true })).toEqual(SUCCESS);
    expect(await t.lying()).toEqual([`${name}@1`]);
    expect(await t.act(name, [2], { gm: true })).toEqual(SUCCESS);
    expect(await t.lying()).toEqual([`${name}@2`]);
  });

  test("a Paladin's new vow ends the one on the creature before, and its Undo gives that one back", async () => {
    const t = await fight({ file: "paladin", subclass: "Vengeance|XPHB", spells: ["Bless"] }, 3), vow = "Vow of Enmity";
    expect(await t.act(vow, [1])).toEqual(SUCCESS);
    expect(await t.act(vow, [2])).toEqual(SUCCESS);
    expect(await t.lying()).toEqual([`${vow}@2`]);
    await t.turnBack();
    expect(await t.lying()).toEqual([`${vow}@1`]);
  });

  test("a Monk's weapon has one bonus from ki, whichever was paid", async () => {
    const t = await fight({ file: "monk", subclass: "Kensei|XGE", book: "PHB", spells: ["Bless"] }, 11);
    expect(await t.act("Sharpen the Blade +3", [0])).toEqual(SUCCESS);
    expect(await t.act("Sharpen the Blade +1", [0])).toEqual(SUCCESS);
    expect((await t.effects()).applications.map(({ snapshot }) => snapshot.name)).toEqual(["Sharpen the Blade +1"]);
  });

  test("one starry form runs at a time, the changed one included", async () => {
    const t = await fight({ file: "druid", subclass: "Stars|XPHB", spells: ["Guidance", "Guiding Bolt"] }, 10);
    const forms = async () => (await t.effects()).applications.map(({ snapshot }) => snapshot.name);
    expect(await t.act("Starry Form: Chalice", [0])).toEqual(SUCCESS);
    expect(await t.act("Starry Form: Dragon", [0])).toEqual(SUCCESS);
    expect(await forms()).toEqual(["Starry Form: Dragon"]);
    expect(await t.act("Twinkling Constellations", [0], { variant: "chalice" })).toEqual(SUCCESS);
    expect(await forms()).toEqual(["Twinkling Constellations: Chalice"]);
    await t.turnBack();
    expect(await forms()).toEqual(["Starry Form: Dragon"]);
    await t.turnBack(true);
    await t.app.levelUp(11);
    expect(await t.act("Starry Form: Dragon", [0])).toEqual(SUCCESS);
    expect(await forms()).toEqual(["Starry Form: Dragon"]);
  });
});
