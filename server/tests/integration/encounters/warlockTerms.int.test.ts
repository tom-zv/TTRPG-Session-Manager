import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { spendChoice } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { heldUses, paymentOptions } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { castFight, castWorld } from "../../support/castTable.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";

vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

// Casts that a Warlock's features change. Reads the pinned records (CATALOG_CACHE, or server/.cache/5etools). Skipped without them.

const SUCCESS = { success: true };

const chosen = (sheet: PcSheet, name: string) => {
  const { feature, use, option } = heldUses(sheet).find(row => row.use.name === name)!;
  return [{ featureId: feature.id, use: use.key, option }];
};

describe.skipIf(!existsSync(pinnedData))("a Warlock's own terms", () => {
  test("Create Thrall summons beside a held Hex for a minute, from the form and from the sheet", async () => {
    const app = await castWorld({ file: "warlock", subclass: "Great Old One|XPHB", spells: ["Hex", "Summon Aberration"] });
    await app.levelUp(14);
    const t = await castFight(app), pact = async () => (await app.read()).calculated.pools.find(({ kind }) => kind === "pact")!.current;
    const full = await pact();
    /** A prepared spell, with one of the options that the features give it. */
    const from = async (name: string, option?: string) => {
      const sheet = await app.read(), row = app.copy(sheet, name, false), known = await t.spell(row.spellId!);
      const source = { kind: "spell", sourceId: row.sourceId, entryId: row.id, spell: { id: known.id, revision: known.revision }, ...(option && { with: chosen(sheet, option) }) } as const;
      return { sheet, row, known, source, payment: { kind: "cast", casting: paymentOptions(sheet, row)[0].casting } as const };
    };
    const hex = await from("Hex", "Eldritch Hex");
    expect(await t.use(hex.source, hex.payment, { spell: hex.known }, { on: [1] })).toEqual(SUCCESS);
    expect((await t.effects()).applications[0].snapshot.reminders?.map(({ text }) => text)).toContainEqual(expect.stringContaining("Disadvantage on saving throws"));
    const held = (await t.held()).applications.map(({ id }) => id);
    expect(held).toHaveLength(1);

    await t.advance();
    const before = [await t.lying(), await pact()];
    const summon = await from("Summon Aberration", "Create Thrall");
    expect(await t.use(summon.source, summon.payment, { spell: summon.known }, { on: [0] })).toEqual(SUCCESS);
    const after = [await t.lying(), await pact()];
    expect(after[1]).toBe(full - 2);
    expect((await t.held()).applications.map(({ id }) => id)).toEqual(held);
    const own = (await t.effects()).applications.find(({ id }) => !held.includes(id))!;
    expect(own.snapshot).toMatchObject({ concentration: false, duration: { kind: "rounds", count: 10 } });
    expect(own.snapshot.endsWhen ?? []).not.toContain("sourceIncapacitated");
    await t.turnBack();
    expect([await t.lying(), await pact()]).toEqual(before);
    expect((await t.held()).applications.map(({ id }) => id)).toEqual(held);
    await t.turnBack(true);
    expect([await t.lying(), await pact()]).toEqual(after);
    expect((await t.held()).applications.map(({ id }) => id)).toEqual(held);

    // The sheet's own Cast leaves the concentration alone too.
    await t.turnBack();
    const { sheet, row, payment } = summon, state = await t.stored();
    const command: PcSheetCommand = { kind: "cast", sourceId: row.sourceId, spellId: row.id, payment: payment.casting, options: chosen(sheet, "Create Thrall"),
      expected: { build: (await app.read()).revisions.build, play: (await app.read()).revisions.play } };
    expect(await t.send([{ type: "useCast", values: { targetId: 0, command, spends: spendChoice(state, state.entityStates[0], "action") } }])).toEqual(SUCCESS);
    expect((await t.held()).applications.map(({ id }) => id)).toEqual(held);

    // Without the option it takes the concentration.
    await t.turnBack();
    const plain = await from("Summon Aberration");
    expect(await t.use(plain.source, plain.payment, { spell: plain.known }, { on: [0] })).toEqual(SUCCESS);
    expect((await t.held()).applications.map(({ id }) => id)).not.toEqual(held);
  });

  test("Bewitching Magic teleports for nothing of the turn and no use of Steps of the Fey, as often as it follows", async () => {
    const app = await castWorld({ file: "warlock", subclass: "Archfey|XPHB", spells: ["Misty Step"] });
    await app.levelUp(14);
    const pools = async () => (await app.read()).calculated.pools.map(({ id, current }) => [id, current]);
    const t = await castFight(app), full = await pools(), quiet = await t.marks();
    for (let time = 0; time < 2; time++) expect(await t.cast("Misty Step")).toEqual(SUCCESS);
    expect(await pools()).toEqual(full);
    expect((await t.marks()).filter(mark => /^(action|bonus|reaction|levelled)/.test(mark))).toEqual(quiet.filter(mark => /^(action|bonus|reaction|levelled)/.test(mark)));
  });
});
