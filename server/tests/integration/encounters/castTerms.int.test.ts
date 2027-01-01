import { inThisTurn, quickenedWarning, spellTurn } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { paymentOptions } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { asToken } from "../../support/http.js";
import { castFight, castWorld } from "../../support/castTable.js";
import { holdSpells, rebuild } from "../../support/markedHunt.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";

vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

// Features that cast a spell on other terms than its own, as the import gives them, from the sheet and from the form of a fight.
// Reads the pinned records (CATALOG_CACHE, or server/.cache/5etools). Skipped without them.

const SUCCESS = { success: true };

async function beforeQuickened(t: Awaited<ReturnType<typeof castFight>>) {
  const state = await t.stored();
  return quickenedWarning(spellTurn(state, inThisTurn(rosterState(state), state.entityStates[0])), 0, true);
}

describe.skipIf(!existsSync(pinnedData))("a cast on a feature's own terms", () => {
  test("War God's Blessing leaves a held Bless alone, lasts while its Cleric can act, and makes way for its next cast", async () => {
    const app = await castWorld({ file: "cleric", subclass: "War|XPHB", spells: ["Bless", "Shield of Faith", "Spiritual Weapon", "Guiding Bolt", "Magic Weapon", "Crusader's Mantle", "Spirit Guardians"] });
    const sheet = await app.levelUp(6);
    expect(app.copies(sheet, "Shield of Faith")).toHaveLength(2);
    expect(app.copies(sheet, "Spiritual Weapon")).toHaveLength(2);
    const channel = async () => app.pool(await app.read(), "Channel Divinity").current;
    await rebuild(app.id, build => { holdSpells(build, { id: "bless", name: "Bless", source: "XPHB", spellId: app.printing("Bless") }); });
    const t = await castFight(app);
    expect(await t.cast("Bless", { free: false, on: [1] })).toEqual(SUCCESS);
    const [bless] = (await t.held()).applications;
    expect(bless).toBeDefined();
    const full = await channel();
    const before = [await t.lying(), await t.marks()];

    await t.advance();
    const quiet = await t.marks();
    expect(await t.cast("Shield of Faith", { on: [2] })).toEqual(SUCCESS);
    expect(await channel()).toBe(full - 1);
    expect((await t.held()).applications.map(({ id }) => id)).toEqual([bless.id]);
    expect(await t.lying()).toEqual(["Bless@1", "Shield of Faith@2"]);
    const own = (await t.effects()).applications.find(({ id }) => id !== bless.id)!;
    expect(own.snapshot).toMatchObject({ concentration: false, duration: { kind: "rounds", count: 10 }, endsWhen: ["sourceIncapacitated", "sourceDead"] });
    await t.turnBack();
    expect([await t.lying(), await channel(), await t.marks()]).toEqual([before[0], full, quiet]);
    await t.turnBack(true);
    expect([await t.lying(), await channel()]).toEqual([["Bless@1", "Shield of Faith@2"], full - 1]);

    // Cast this way again it moves.
    expect(await t.cast("Shield of Faith", { on: [0], gm: true })).toEqual(SUCCESS);
    expect(await t.lying()).toEqual(["Bless@1", "Shield of Faith@0"]);
    await t.turnBack();
    expect(await t.lying()).toEqual(["Bless@1", "Shield of Faith@2"]);
    await t.turnBack(true);
    await t.board.send({ type: "effect", values: { type: "apply", source: "manual", targets: [{ instanceId: 0 }], preset: { name: "Hit", conditions: [{ name: "stunned" }] } } });
    expect((await t.lying()).filter(name => !name.startsWith("Hit"))).toEqual([]);
  });

  test("the sheet's own Cast of War God's Blessing ends no concentration, and its spells come with Update", async () => {
    const key = "subclassFeature:war god's blessing|cleric|xphb|war|xphb|6|xphb";
    const app = await castWorld({ file: "cleric", subclass: "War|XPHB", spells: ["Shield of Faith", "Spiritual Weapon"], earlier: { [key]: { metadata: {} } } });
    const old = await app.levelUp(6);
    expect(app.copies(old, "Shield of Faith")).toHaveLength(1);
    await app.reimport();
    const feature = app.featureOf(old, "War God's Blessing"), option = app.options.get(feature.source.catalogId!)!;
    const asked = app.asks(await app.read(), option, feature.choices, feature.id);
    await app.command({ kind: "refreshOrigin", originRef: `feature:${feature.id}`, keys: asked.keys, expected: { build: old.revisions.build } }).expect(200);
    expect(app.copies(await app.read(), "Shield of Faith")).toHaveLength(2);

    const t = await castFight(app);
    expect(await t.cast("Shield of Faith", { free: false, on: [1] })).toEqual(SUCCESS);
    await t.turnBack();
    await t.turnBack(true);
    const held = await t.held();
    await t.advance();
    expect(await t.sheetCast("Spiritual Weapon", "bonus")).toEqual(SUCCESS);
    expect(await t.held()).toEqual(held);
    expect(await t.marks()).toContain("bonus: Spiritual Weapon");
  });

  test("a redacted grant still replaces its earlier brief cast and depends on the end of that cast", async () => {
    const name = "Shield of Faith";
    const app = await castWorld({ file: "cleric", subclass: "War|XPHB", spells: [name, "Spiritual Weapon"] });
    await app.levelUp(6);
    const t = await castFight(app);
    expect(await t.cast(name, { gm: true, on: [1], nothing: true })).toEqual(SUCCESS);
    await asToken(app.http.put(`/api/dnd5e/spells/${app.printing(name)}/visibility?campaignId=${app.campaign.id}`), app.gm.token)
      .send({ scope: "campaign", hidden: true }).expect(200);
    const recast = async () => {
      const sheet = await app.read(), row = app.copy(sheet, name);
      expect(row.spellId).toBeUndefined();
      expect(await t.use({ kind: "spell", sourceId: row.sourceId, entryId: row.id, spell: null },
        { kind: "cast", casting: paymentOptions(sheet, row)[0].casting }, {}, { nothing: true })).toEqual(SUCCESS);
      expect(await t.lying()).toEqual([]);
      expect(app.copy(await app.read(), name).spellId).toBeUndefined();
    };
    await recast();
    await t.turnBack();
    expect(await t.lying()).toEqual(["Shield of Faith@1"]);
    expect(await t.end(name)).toEqual(SUCCESS);
    const [ended] = await t.standing();
    await recast();
    expect((await t.standing()).find(row => row.operationId === ended.operationId)!.correction).toMatchObject({ ok: false });
  });

  test("a cast of War God's Blessing rests on the one before it having ended, and takes its place from the sheet too", async () => {
    const app = await castWorld({ file: "cleric", subclass: "War|XPHB", spells: ["Shield of Faith", "Spiritual Weapon"] });
    await app.levelUp(6);
    const channel = async () => app.pool(await app.read(), "Channel Divinity").current, full = await channel();
    const t = await castFight(app);
    // All in one turn, so that nothing but the spell itself ties these together. The one held by concentration is another.
    expect(await t.cast("Shield of Faith", { free: false, on: [1], nothing: true })).toEqual(SUCCESS);
    expect(await t.end("Shield of Faith")).toEqual(SUCCESS);
    const [heldEnd] = await t.standing();
    expect(await t.cast("Shield of Faith", { on: [1], nothing: true })).toEqual(SUCCESS);
    const [first] = await t.standing();
    expect((await t.standing()).find(row => row.operationId === heldEnd.operationId)!.correction).toMatchObject({ ok: true });
    expect(await t.end("Shield of Faith")).toEqual(SUCCESS);
    const [byHand] = await t.standing(), correction = async () => (await t.standing()).find(row => row.operationId === byHand.operationId)!.correction;
    expect(await correction()).toMatchObject({ ok: true });
    expect(await t.cast("Shield of Faith", { on: [2], nothing: true })).toEqual(SUCCESS);
    const after = [await t.lying(), await channel()];
    expect(after).toEqual([["Shield of Faith@2"], full - 2]);
    // The end alone would put both on the board.
    expect(await correction()).toMatchObject({ ok: false });
    await t.turnBack();
    expect(await t.lying()).toEqual([]);
    expect(await correction()).toMatchObject({ ok: true });
    await t.turnBack(true);
    expect([await t.lying(), await channel()]).toEqual(after);
    await t.rewind(first.operationId, "rewind");
    expect([await t.lying(), await channel()]).toEqual([[], full]);
    await t.rewind(first.operationId, "redo");
    expect([await t.lying(), await channel()]).toEqual(after);

    // From the sheet: only the board's own Cast ends the earlier one, and in the same step.
    const sheet = await app.read(), { sourceId, id: spellId } = app.copy(sheet, "Shield of Faith");
    const refused = await app.command({ kind: "cast", sourceId, spellId, payment: paymentOptions(sheet, app.copy(sheet, "Shield of Faith"))[0].casting, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(409);
    expect((refused.body as { message: string }).message).toMatch(/Cast it from My Sheet/);
    expect([await t.lying(), await channel()]).toEqual(after);
    expect(await t.sheetCast("Shield of Faith", "bonus")).toEqual(SUCCESS);
    const fromSheet = [await t.lying(), await channel(), (await t.marks()).filter(mark => mark.startsWith("bonus"))];
    expect(fromSheet).toEqual([[], full - 3, ["bonus: Shield of Faith"]]);
    await t.turnBack(false, false);
    expect([await t.lying(), await channel()]).toEqual(after);
    await t.turnBack(true, false);
    expect([await t.lying(), await channel(), (await t.marks()).filter(mark => mark.startsWith("bonus"))]).toEqual(fromSheet);
    await t.turnBack();
    // It looked as well, so an end before it stays ended.
    expect(await t.end("Shield of Faith")).toEqual(SUCCESS);
    const [last] = await t.standing();
    expect(await t.sheetCast("Shield of Faith", "bonus")).toEqual(SUCCESS);
    expect((await t.standing()).find(row => row.operationId === last.operationId)!.correction).toMatchObject({ ok: false });
  });

  test("Mind Magic casts Legend Lore with an action, from the form and from the sheet", async () => {
    const app = await castWorld({ file: "cleric", subclass: "Knowledge|FRHoF", spells: ["Legend Lore", "Scrying", "Mind Spike", "Banishment"] });
    const sheet = await app.levelUp(9);
    expect(app.copies(sheet, "Legend Lore")).toHaveLength(2);
    expect(app.copies(sheet, "Banishment")).toHaveLength(1);
    const channel = async () => app.pool(await app.read(), "Channel Divinity").current;
    const full = await channel(), t = await castFight(app);
    expect(await t.cast("Legend Lore")).toEqual(SUCCESS);
    expect(await beforeQuickened(t)).toContain("level 1 or higher");
    expect([await t.marks(), await channel()]).toEqual([["action: Legend Lore"], full - 1]);
    await t.turnBack();
    expect([await t.marks(), await channel()]).toEqual([[], full]);
    expect(await beforeQuickened(t)).toBeUndefined();
    expect(await t.sheetCast("Legend Lore", "action")).toEqual(SUCCESS);
    expect(await beforeQuickened(t)).toContain("level 1 or higher");
    expect([await t.marks(), await channel()]).toEqual([["action: Legend Lore"], full - 1]);
    await t.turnBack();
    await t.turnBack(true);
    expect([await t.marks(), await channel()]).toEqual([["action: Legend Lore"], full - 1]);
  });
  test("Mantle of Majesty is paid once, and Command then costs a Bonus Action and nothing else", async () => {
    const app = await castWorld({ file: "bard", subclass: "Glamour|XPHB", spells: ["Command", "Charm Person", "Mirror Image"] });
    await app.levelUp(6);
    const left = async () => (await app.read()).calculated.pools.map(({ id, current }) => [id, current]), full = await left();
    const t = await castFight(app);
    expect(await t.feature("Mantle of Majesty", { on: [0] })).toEqual(SUCCESS);
    const paid = await left(), mantle = (await t.held()).applications.map(({ id }) => id);
    expect(mantle).toHaveLength(1);
    expect(paid.filter((row, at) => row[1] !== full[at][1])).toHaveLength(1);
    expect(await t.cast("Command", { on: [1], gm: true, nothing: true })).toEqual(SUCCESS);
    expect(await t.marks()).toEqual(["bonus: Mantle of Majesty", "met:spell: undefined"]);
    await t.advance();
    for (let turn = 0; turn < 2; turn++) await t.advance();
    expect(await t.marks()).toEqual([]);
    expect(await t.cast("Command", { on: [1], gm: true })).toEqual(SUCCESS);
    expect([await t.marks(), await left(), (await t.held()).applications.map(({ id }) => id)]).toEqual([["bonus: Command"], paid, mantle]);
    await t.turnBack();
    expect(await t.marks()).toEqual([]);
    expect(await t.sheetCast("Command", "bonus")).toEqual(SUCCESS);
    expect([await t.marks(), await left()]).toEqual([["bonus: Command"], paid]);
    // The prepared one is still cast as the spell says.
    expect(await t.cast("Command", { on: [2], gm: true, free: false })).toEqual(SUCCESS);
    expect(await t.marks()).toEqual(["action: Command", "bonus: Command", "slot: Command"]);
  });

  test("Divine Intervention casts any spell of the Cleric's list within its limits, for the player and the GM", async () => {
    const onList = ["Bless", "Hold Person", "Raise Dead", "Legend Lore", "Heal", "Shield"];
    const app = await castWorld({ file: "cleric", subclass: "Life|XPHB", spells: [...onList, "Fireball", "Wish"] });
    for (const name of onList) await asToken(app.http.put(`/api/dnd5e/spells/${app.printing(name)}/lists`), app.gm.token).send({ optionIds: [app.classOption.id] }).expect(200);
    const sheet = await app.levelUp(10), left = async () => app.pool(await app.read(), "Divine Intervention").current;
    expect(["Hold Person", "Raise Dead"].flatMap(name => app.copies(sheet, name))).toEqual([]);
    const t = await castFight(app), by = (name: string, options?: Parameters<typeof t.castBy>[2]) => t.castBy("Divine Intervention", name, options);
    const refused = async (name: string, error: RegExp, gm = false) => {
      expect(await by(name, { blind: true, gm })).toEqual({ success: false, error: expect.stringMatching(error) as string });
      expect([await left(), await t.marks()]).toEqual([1, []]);
    };
    for (const gm of [false, true]) {
      await refused("Shield", /cast as a Reaction/, gm);
      await refused("Heal", /level 6 spell/, gm);
      await refused("Fireball", /not on the spell list/, gm);
      await refused("Wish", /not on the spell list/, gm);
    }

    // What keeps its Cleric from casting keeps it from this.
    await app.replaceInventory([{ name: "Plate Armor", quantity: 1, equipped: true, category: "heavy armor" }]);
    for (const gm of [false, true]) await refused("Bless", /lack training with heavy armor/, gm);
    await app.replaceInventory([]);

    expect(await by("Bless", { on: [1] })).toEqual(SUCCESS);
    expect((await app.read()).build.spellSources.some(row => row.id === "lent")).toBe(false);
    const cast = [await t.lying(), await t.marks(), await left()];
    expect(cast).toEqual([["Bless@1"], ["action: Bless"], 0]);
    expect((await t.held()).applications).toHaveLength(1);
    await t.turnBack();
    expect([await t.lying(), await t.marks(), await left()]).toEqual([[], [], 1]);
    await t.turnBack(true);
    expect([await t.lying(), await t.marks(), await left()]).toEqual(cast);
    expect(await by("Raise Dead", { blind: true })).toEqual({ success: false, error: expect.stringMatching(/no use of Divine Intervention left/) as string });
    await t.turnBack();

    // Ten minutes by itself. The save is against the DC of the Cleric's own spells.
    expect(await by("Legend Lore")).toEqual(SUCCESS);
    expect(await beforeQuickened(t)).toContain("level 1 or higher");
    expect([await t.marks(), await left()]).toEqual([["action: Legend Lore"], 0]);
    await t.turnBack();
    expect(await by("Hold Person", { on: [2], gm: true })).toEqual(SUCCESS);
    expect([await t.lying(), await t.marks(), await left()]).toEqual([["Hold Person@2"], ["action: Hold Person"], 0]);
    await t.turnBack();

    await asToken(app.http.put(`/api/dnd5e/spells/${app.printing("Bless")}/visibility`), app.gm.token).send({ scope: "library", hidden: true }).expect(200);
    await refused("Bless", /changed in the Compendium/);
  });

  test("Greater Divine Intervention adds Wish to the same use", async () => {
    const app = await castWorld({ file: "cleric", subclass: "Life|XPHB", spells: ["Raise Dead", "Wish", "Meteor Swarm"] });
    const sheet = await app.levelUp(20), t = await castFight(app);
    expect(sheet.calculated.pools.filter(({ label }) => /Divine Intervention/.test(label))).toHaveLength(1);
    expect(await t.castBy("Divine Intervention", "Meteor Swarm", { blind: true })).toEqual({ success: false, error: expect.stringMatching(/not on the spell list/) as string });
    expect(await t.castBy("Divine Intervention", "Wish")).toEqual(SUCCESS);
    expect([await t.marks(), app.pool(await app.read(), "Divine Intervention").current]).toEqual([["action: Wish"], 0]);
  });
});
