import { reactionSeen } from "shared/domain/encounters/dnd5e/testSupport.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { PcEligibilityPage } from "shared/DTO/pcCatalog/eligibility.js";
import type { PcCatalogPage } from "shared/DTO/pcCatalog/types.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import * as recall from "shared/domain/encounters/dnd5e/pcSpellRecall.js";
import { wardPool, wizardPool } from "shared/domain/encounters/dnd5e/pcWizard/pools.js";
import { asToken } from "../../support/http.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";
import { expected, hasWizard, held, sourceId, wizardWorld } from "../../support/wizard.js";
import { LIN, reactionTable } from "../../fixtures/reactionTable.js";

const boon = "Boon of Spell Recall";
const feats = () => (JSON.parse(readFileSync(join(pinnedData, "feats.json"), "utf8")) as { feat: { name: string; source: string }[] })
  .feat.filter(row => row.name === boon && row.source === "XPHB");
const answers = [picks("ability-1", ["wis", "Wisdom"])];

async function take(made: Awaited<ReturnType<typeof wizardWorld>>, sheet: PcSheet) {
  await made.load({ feats: feats() });
  const option = await made.option("feat", boon);
  const saved = await made.saved([made.asks(sheet, option, answers)]);
  expect(recall.pcSpellRecall(saved.build)).toBe("active");
  return saved;
}

/** Exercise the real slot decision through the locked command. Supply only its die. */
function dice(roll: number) {
  const d4 = vi.fn((_sides: number) => roll);
  const resolve = recall.pcResolveSpellRecall;
  vi.spyOn(recall, "pcResolveSpellRecall").mockImplementation((build, before, after, pool, revision, spell, draw) =>
    resolve(build, before, after, pool, revision, spell, draw && d4));
  return d4;
}

afterEach(() => vi.restoreAllMocks());

describe.skipIf(!hasWizard)("the imported Boon of Spell Recall", () => {
  test("the picker checks total level and actual Spellcasting, including a borrowed Mystic Arts progression", async () => {
    const made = await pinnedWorld({ feats: feats(), classFile: pinnedClasses(
      ["warlock", "XPHB"], ["monk", "XPHB", "Mystic Arts|AU"], ["monk", "WoW"],
      ["fighter", "XPHB", "Eldritch Knight|XPHB"], ["rogue", "XPHB", "Arcane Trickster|XPHB"], ["paladin", "XPHB"],
    ) });
    const option = await made.option("feat", boon);
    expect(option.metadata.spellRecall).toBe(true);
    expect(option.choices[0]).toMatchObject({ kind: "ability", values: [{ value: "int" }, { value: "wis" }, { value: "cha" }] });
    const scope = { campaignId: made.campaign.id };
    const url = "/api/dnd5e/pc-options";
    const classPage = (await asToken(made.http.get(url).query({ ...scope, kind: "class", limit: 100 }), made.owner.token).expect(200)).body as PcCatalogPage;
    const base = (name: string, source = "XPHB") => classPage.rows.find(row => row.name === name && row.source === source)!.id;
    const preview = async (catalogId: number, level: number, subclassId?: number, warlock = 0) => {
      const classes = [{ id: "a", catalogId, level, subclassId }, ...(warlock ? [{ id: "pact", catalogId: base("Warlock"), level: warlock }] : [])];
      const page = (await asToken(made.http.post(url + "/eligible").query(scope), made.owner.token)
        .send({ classes, ids: [option.id], includeUnmet: true }).expect(200)).body as PcEligibilityPage;
      expect(page.rows.map(row => row.id)).toEqual([option.id]);
      return page.unmetIds;
    };
    expect(await preview(base("Warlock"), 19)).toEqual([option.id]);
    expect(await preview(base("Paladin"), 18)).toEqual([option.id]);
    expect(await preview(base("Paladin"), 1, undefined, 18)).toEqual([]);
    for (const [name, subclass, book] of [
      ["Fighter", "Eldritch Knight"], ["Rogue", "Arcane Trickster"],
      ["Monk", "Warrior of the Mystic Arts"], ["Monk", "Warrior of the Mystic Arts", "WoW"],
    ]) {
      const id = base(name, book);
      const child = await made.option("subclass", subclass);
      expect(await preview(id, 19)).toEqual([option.id]);
      expect(await preview(id, 2, child.id, 17)).toEqual([option.id]);
      expect(await preview(id, 3, child.id, 16)).toEqual([]);
    }
    const monk = await made.detail(base("Monk", "WoW"));
    const mystic = await made.option("subclass", "Warrior of the Mystic Arts");
    const sheet = await made.read();
    sheet.build.startingClassId = ID;
    sheet.build.classes = [{ id: ID, hitDie: 8, level: 19,
      origin: { catalogId: monk.id, name: monk.name, choices: [] },
      subclass: { catalogId: mystic.id, name: mystic.name, choices: [] } }];
    sheet.build.levels = Array.from({ length: 19 }, (_, i) => ({ level: i + 1, classId: ID, spells: [] }));
    const saved = await made.saved([made.asks(sheet, monk), made.asks(sheet, mystic), made.asks(sheet, option, answers)], { build: sheet.build });
    expect(saved.build.classes[0].rules?.subclassSpellcasting?.progression).toBe("third");
    const heading = saved.build.features.find(row => row.name === mystic.name && row.category === "subclass")!;
    const features = await made.saved([made.asks(saved, await made.detail(heading.source.catalogId!), undefined, heading.id)]);
    expect(features.build.features.some(row => row.name === "Spellcasting" && row.classId === ID)).toBe(true);
    expect(recall.pcSpellRecall(features.build)).toBe("active");
  });

  test("matching Counterspell still triggers the ward but never a second refund, even on a later identical spend", async () => {
    const made = await wizardWorld(["Shield", "Counterspell", "Dispel Magic"], ["Abjurer", "XPHB"]);
    let sheet = await take(made, await made.prepare(await made.start(19, ["Shield"]), "Shield"));
    const d4 = dice(4);
    const command = { kind: "cast", sourceId, spellId: held(sheet, "Shield").id, payment: { kind: "slot", poolId: "slot:4" }, expected: expected(sheet) };
    await made.command({ ...command, payment: { kind: "slot", poolId: "pact:rune" } }).expect(409);
    const results = await Promise.all([made.command(command), made.command(command)]);
    expect(results.map(row => row.status).sort()).toEqual([200, 409]);
    sheet = await made.read();
    expect(sheet.play.spellRecall).toMatchObject({ retained: true, roll: 4, slotLevel: 4, revision: sheet.revisions.play });
    expect(sheet.play.spent["slot:4"]).toBeUndefined();
    expect(d4.mock.calls).toEqual([[4]]);
    sheet = await made.play(sheet, { kind: "resolveWard" });
    sheet = await made.run(sheet, { kind: "damage", amount: 11 });
    const ward = (state: PcSheet) => wardPool(state, state.build.classes[0])!.current;
    const before = ward(sheet);
    sheet = await made.cast(sheet, "Counterspell", 4);
    expect(ward(sheet)).toBe(before + 8);
    expect(sheet.play.spent["slot:4"]).toBeUndefined();
    await made.refuse(sheet, { kind: "resolveSpell", stopped: false });
    sheet = await made.run(sheet, { kind: "spendPool", poolId: "slot:4", amount: 1 });
    await made.refuse(sheet, { kind: "resolveSpell", stopped: false });
    d4.mockReturnValue(2);
    sheet = await made.cast(sheet, "Counterspell", 4);
    expect(sheet.play.spent["slot:4"]).toBe(2);
    expect(sheet.play.spellRecall).toMatchObject({ retained: false, roll: 2, slotLevel: 4 });
    sheet = await made.play(sheet, { kind: "resolveSpell", stopped: false });
    expect(sheet.play.spent["slot:4"]).toBe(1);
    expect(d4.mock.calls).toEqual([[4], [4], [4]]);
    const undone = await made.undo(19, [made.wizard, made.subclass!, await made.option("feat", boon)]);
    expect(undone.play.spellRecall).toBeUndefined();
  });

  test("Instinctive Charm recharges only when the Enchantment actually spends a slot", async () => {
    const made = await wizardWorld(["Charm Person"], ["Enchanter", "AU"]);
    let sheet = await take(made, await made.prepare(await made.start(19, ["Charm Person"]), "Charm Person"));
    const d4 = dice(1);
    const charm = (state: PcSheet) => wizardPool(state, state.build.classes[0], "charm")?.current;
    sheet = await made.play(sheet, { kind: "use", feature: "charm" });
    sheet = await made.cast(sheet, "Charm Person", 1);
    expect(charm(sheet)).toBe(0);
    sheet = await made.cast(sheet, "Charm Person", 2);
    expect(charm(sheet)).toBe(1);
    expect(d4.mock.calls).toEqual([[4], [4]]);
  });

  test.each([1, 4])("a named Shield reaction rolling %i commits once, notifies watchers and replays without another roll", async roll => {
    const made = await pinnedWorld({ feats: feats() });
    const option = await made.option("feat", boon);
    const t = await reactionTable();
    const start = await t.sheet();
    start.build.classes[0].level = 19;
    start.build.levels = Array.from({ length: 19 }, (_, i) => ({ level: i + 1, classId: start.build.classes[0].id, spells: [] }));
    await asToken(t.http.put(t.path("/build")), t.gm.token).send({
      build: start.build, expectedRevision: start.revisions.build, acquire: [made.asks(start, option, answers)],
    }).expect(200);
    const before = await t.sheet();
    expect(recall.pcSpellRecall(before.build)).toBe("active");
    const player = await t.join(t.mira);
    const signals: unknown[] = [];
    await new Promise(resolve => player.socket.emit("pc-sheet:watch", { watchId: "lin", campaignId: t.campaign.id, entityId: t.lin }, resolve));
    player.socket.on("pc-sheet:changed", change => signals.push(change));
    const d4 = dice(roll);
    const seen = { requestId: crypto.randomUUID(), baseVersion: (await t.stored()).version,
      override: false, expected: { ...expected(before), reaction: reactionSeen(await t.stored(), LIN) } };
    expect((await t.use(await t.join(t.sam), { ...seen, requestId: crypto.randomUUID() })).success).toBe(false);
    expect((await t.use(player, seen)).success).toBe(true);
    await vi.waitFor(() => expect(signals).toEqual([{ reason: "sheet" }]));
    const retained = roll === 1;
    const current = await t.sheet();
    expect(current.revisions.play).toBe(before.revisions.play + 1);
    expect(current.play.spellRecall).toEqual({ roll, retained, revision: current.revisions.play, slotLevel: 1, spell: "shield" });
    expect(await t.standing()).toMatchObject({ slots: retained ? 4 : 3, spent: true });
    const entry = async () => (await t.entries(t.mira, { mine: 0 })).find(row => row.summary.startsWith("Cast Shield"))!;
    expect((await entry()).use).toEqual({ name: "Shield", spell: true, spellRecall: { roll, retained, slotLevel: 1 },
      costs: retained ? [] : [{ kind: "slot", label: "level 1 slot", amount: 1 }] });
    expect(JSON.stringify(player.operations)).not.toMatch(/poolId|sheetUse|slot:1|spell":"shield/);
    await t.use(player, seen);
    expect((await t.use(player, { ...seen, requestId: crypto.randomUUID() })).success).toBe(false);
    expect((await t.sheet()).play).toEqual(current.play);
    const reverse = async () => {
      const { correction } = await entry();
      if (!correction?.ok) throw new Error(JSON.stringify(correction));
      expect(await t.correct(player, correction.preview)).toEqual({ success: true });
    };
    await reverse();
    expect(await t.standing()).toMatchObject({ slots: 4, spent: false });
    expect((await t.sheet()).play.spellRecall).toBeUndefined();
    await reverse();
    expect(await t.standing()).toMatchObject({ slots: retained ? 4 : 3, spent: true });
    expect((await t.sheet()).play.spellRecall).toEqual(current.play.spellRecall);
    expect(d4.mock.calls).toEqual([[4]]);
  });
});
