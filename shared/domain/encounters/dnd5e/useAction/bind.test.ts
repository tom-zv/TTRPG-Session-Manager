import { castOptionsOf, combinationNote, twoMetamagicAllowed, type CastChoice } from "./castOptions.js";
import { variantsOf } from "./resolve.js";
import { changedRules, effectiveLevel, extended, spellOptions } from "./spellOptions.js";
import type { ActionUse } from "../../../dnd5e/actionUse.js";
import { describe, expect, test } from "vitest";
import type { PcCatalogFeatureValue } from "../../../../DTO/pcCatalog/types.js";
import type { PcCastingPayment, PcClassId, PcFeatureId, PcInventoryRow, PcManualPoolId, PcPlayState, PcSheet } from "../../../../DTO/pcSheets/types.js";
import type { CastOption, FeatureUse } from "../../../dnd5e/featureUse.js";
import type { Spell } from "../../../dnd5e/spell.js";
import type { ChangeAmount, StatChange } from "../../../dnd5e/statChange.js";
import type { Amount, UseStep } from "../../../dnd5e/useRules.js";
import { castingFocus } from "../artificer/casting.js";
import { ARTIFICER_MARK } from "../artificer/rules.js";
import { actionEntries } from "../pcPlayEntries.js";
import { canQuicken } from "../pcCastingTime.js";
import { applyPcSheetCommand, calculatePcSheetPreview, previewPcSheetCommand } from "../pcResources.js";
import { pcCastingFixture } from "../pcCastingFixtures.testSupport.js";
import { pcFeatureValueMark } from "../pcFeatureValueMarks.js";
import { classId as monkId, feature, held as monkOf, marked, sheetOf } from "../pcMonk/monk.testSupport.js";
import { activeUse, bindCreature, creatureSource, bindLaterStep, bindUse, effectOf, heldUses, offeredUses, payerOf, payersOf, paymentOptions, type BoundUse, type UseRecords } from "./bind.js";
import { isUseAnswers } from "./intent.js";
import type { UseIntent } from "./types.js";

const actor = { instanceId: 1, templateId: 7 };
const intent = (sheet: PcSheet, payment: UseIntent["payment"], patch: Partial<UseIntent> = {}): UseIntent => {
  const [{ sourceId, id }] = sheet.calculated.spells;
  return { runId: "11111111-1111-4111-8111-111111111111", actor, source: { kind: "spell", sourceId, entryId: id, spell: null }, payment,
    rows: [], totals: [], effect: null, added: [], ...patch };
};
/** The same sheet with every counter used up. */
function emptied(sheet: PcSheet): PcSheet {
  const spent = Object.fromEntries(sheet.calculated.pools.map(pool => [pool.id, pool.capacity]));
  const next = { ...sheet, play: { ...sheet.play, spent } };
  return { ...next, calculated: calculatePcSheetPreview(next) };
}

test("official marks need the quarry dialog even when marked paid, while another copy still binds", () => {
  const sheet = pcCastingFixture("fates"), [spell] = sheet.calculated.spells;
  const casting = paymentOptions(sheet, spell)[0].casting;
  const mark = { sourceId: spell.sourceId, spellId: spell.id, printing: "revised" as const };
  const use = intent(sheet, { kind: "cast", casting, marked: true });
  expect(bindUse({ ...sheet, huntersMarks: [mark] }, use, {})).toMatchObject({ ok: false, message: expect.stringMatching(/quarry/i) });
  expect(bindUse({ ...sheet, huntersMarks: [{ ...mark, spellId: "other" as typeof spell.id }] }, use, {}).ok).toBe(true);
});

describe("a cast that was marked before", () => {
  // Three points at once, and a slot together with the grant's own use.
  test.each([["shadow", "resource"], ["fates", "slot"]] as const)("is rehearsed with its whole cost when nothing is left: %s", (key, kind) => {
    const sheet = emptied(pcCastingFixture(key));
    expect(sheet.calculated.pools.every(pool => pool.current === 0)).toBe(true);
    const option = paymentOptions(sheet, sheet.calculated.spells[0]).find(({ casting }) => casting.kind === kind);
    if (!option) throw new Error("Missing payment");
    expect(option.available).toBe(false);
    const payment = { kind: "cast", casting: option.casting } as const;
    expect(bindUse(sheet, intent(sheet, payment), {}).ok).toBe(false);
    const before = structuredClone(sheet);
    // It takes nothing, and the rehearsal leaves the sheet as it was.
    expect(bindUse(sheet, intent(sheet, { ...payment, marked: true }), {})).toMatchObject({ ok: true, use: { command: null, castLevel: 2 } });
    expect(sheet).toEqual(before);
  });

  test("says how much of its attack number something added, so that a later step can count what does so then", () => {
    const sheet = pcCastingFixture("fates"), [spell] = sheet.calculated.spells;
    const bound = (counts: { amount: number | { count: number; sides: number } }[]) => {
      const spells = [{ ...spell, attack: 8, attackCard: { counts: counts.map(count => ({ key: "k", source: "s", ...count })), calls: [], lost: [], dice: [], total: 8 } }];
      return bindUse({ ...sheet, calculated: { ...sheet.calculated, spells } }, intent(sheet, { kind: "cast", casting: paymentOptions(sheet, spell)[0].casting, marked: true }), {});
    };
    expect(bound([{ amount: 2 }, { amount: { count: 1, sides: 4 } }])).toMatchObject({ ok: true, use: { attack: 8, attackAdds: 2 } });
    expect(bound([])).toMatchObject({ ok: true, use: { attackAdds: 0 } });
  });

  test("still has to be a way to cast it", () => {
    const sheet = pcCastingFixture("shadow");
    expect(bindUse(sheet, intent(sheet, { kind: "cast", casting: { kind: "atWill" }, marked: true }), {}).ok).toBe(false);
  });
});

test("an Artificer casts with the preferred focus or another in hand, the sheet judges it, and one marked before needs none", () => {
  const sheet = pcCastingFixture("rote"), { build } = sheet, [klass] = build.classes, [row] = sheet.calculated.spells;
  const printed = { book: "EFA", applied: [ARTIFICER_MARK + "printed"] };
  klass.origin = { name: "Artificer", ...printed };
  build.spellSources.find(source => source.id === row.sourceId)!.classId = klass.id;
  build.training.tools = ["Alchemist's Supplies"];
  build.features.push({ id: "savant" as PcFeatureId, name: "Alchemical Savant", category: "subclass", classId: klass.id, choices: [], paragraphs: [], source: { name: "Alchemical Savant", ...printed } });
  expect(castingFocus(sheet, row)?.focus).toBe("held:alchemist's supplies");
  expect(castingFocus(sheet, row, "held:tinker's tools")?.focus).toBe("held:tinker's tools");

  const option = paymentOptions(sheet, row).find(({ casting }) => casting.kind === "slot")!;
  expect(option.available).toBe(true);
  const payment = { kind: "cast", casting: option.casting } as const;
  const artificer = { focus: "held:tinker's tools" };
  expect(bindUse(sheet, intent(sheet, { ...payment, artificer }), {})).toMatchObject({ ok: true, use: { command: { kind: "cast", artificer } } });
  expect(bindUse(sheet, intent(sheet, { ...payment, artificer: { focus: "no-longer-in-gear" } }), {})).toEqual({ ok: false, message: "Check the focus for this spell." });
  expect(bindUse(sheet, intent(sheet, { ...payment, marked: true }), {})).toMatchObject({ ok: true, use: { command: null } });
});

test("the spell and its slot say whether it takes concentration, not the part a target gets", () => {
  const sheet = pcCastingFixture("shadow");
  const [row] = sheet.calculated.spells;
  row.spellId = 9;
  const spell = { id: 9, revision: 1, name: row.name, source: "XPHB", level: 2, concentration: true, cast: { steps: [], effect: { duration: { kind: "manual" },
    variants: [{ key: "caught", name: "Caught", rules: { concentration: false } }] } } } as unknown as Spell;
  const concentrates = (payment: UseIntent["payment"]) => {
    const use = intent(sheet, payment, { effect: { kind: "own", variant: "caught" } });
    const bound = bindUse(sheet, { ...use, source: { ...use.source, spell: { id: 9, revision: 1 } } as UseIntent["source"] }, { spell });
    if (!bound.ok) throw new Error(bound.message);
    return bound.use.concentration;
  };
  expect(concentrates({ kind: "cast", casting: paymentOptions(sheet, row)[0].casting })).toBe(true);
});

test("what a cast takes follows its casting time, and a ritual, a longer one, an unknown one and one marked before take nothing", () => {
  const sheet = pcCastingFixture("shadow");
  const [row] = sheet.calculated.spells;
  const { casting } = paymentOptions(sheet, row)[0];
  const spends = (castingTime: string | undefined, marked?: true) => {
    row.details = castingTime === undefined ? undefined : { castingTime, range: "60 feet", components: "V", duration: "1 hour", paragraphs: [] };
    const bound = bindUse(sheet, intent(sheet, { kind: "cast", casting, marked }), {});
    if (!bound.ok) throw new Error(bound.message);
    return bound.use.spends;
  };
  expect(["1 action", "1 bonus action", "1 reaction, when you are hit", "10 minutes", undefined].map(time => spends(time))).toEqual(["action", "bonus", "reaction", null, null]);
  expect(spends("1 action", true)).toBeNull();
  const wild = pcCastingFixture("wild");
  wild.calculated.spells[0].details = { castingTime: "1 action", range: "Touch", components: "S", duration: "1 hour", paragraphs: [] };
  expect(bindUse(wild, intent(wild, { kind: "cast", casting: { kind: "ritual" } }), {})).toMatchObject({ ok: true, use: { spends: null } });
});

/** A spell that only lies on its caster. */
const printed = (name: string, level: number, castingTime: string, concentration: boolean, effect?: object) => ({ id: 9, revision: 1, name, source: "XPHB", level, castingTime, concentration,
  cast: { steps: [{ targets: { who: "self" }, test: null, results: effect ? [{ on: "always", kind: "effect" }] : [] }], ...(effect && { effect }), note: "Ours." } }) as unknown as Spell;

describe("a cast on other terms than the spell's own", () => {
  const shield = printed("Shield of Faith", 1, "1 bonus action", true, { duration: { kind: "minutes", count: 10, anchor: "source", boundary: "start" } });
  /** The form's answer, with the sheet's own beside it. */
  const both = (sheet: PcSheet, casting: PcCastingPayment, spell: Spell) => {
    const [row] = sheet.calculated.spells;
    const { castingTime, concentration } = spell;
    for (const copy of [row, sheet.build.spellSources[0].spells[0]]) Object.assign(copy, { spellId: 9,
      details: { castingTime, concentration, range: "60 feet", components: "V, S, M", duration: "10 minutes", paragraphs: [] } });
    const use = intent(sheet, { kind: "cast", casting });
    const bound = bindUse(sheet, { ...use, source: { ...use.source, spell: { id: 9, revision: 1 } } as UseIntent["source"] }, { spell });
    if (!bound.ok) throw new Error(bound.message);
    const own = previewPcSheetCommand(sheet, { kind: "cast", sourceId: row.sourceId, spellId: row.id, payment: casting, expected: sheet.revisions });
    if (!own.ok) throw new Error("The sheet refuses it.");
    expect([own.spends ?? null, !!own.takesConcentration]).toEqual([bound.use.spends, bound.use.concentration]);
    return bound.use;
  };

  test("War God's Blessing pays one Channel Divinity and lasts a minute for as long as its caster can act, without concentration", () => {
    const sheet = pcCastingFixture("warGod");
    const options = paymentOptions(sheet, sheet.calculated.spells[0]);
    expect(options.map(row => row.casting)).toEqual([{ kind: "resource", poolId: "points" }]);
    const use = both(sheet, options[0].casting, shield);
    expect(use).toMatchObject({ spends: "bonus", castLevel: 1, concentration: false, brief: true, owner: { concentration: false }, command: { payment: { kind: "resource", poolId: "points" } } });
    expect(use.rules.note).toMatch(/^Ours\. Lasts 1 minute without Concentration\./);
    expect(effectOf(use)).toMatchObject({ concentration: false, duration: { kind: "minutes", count: 1 }, endsWhen: ["sourceIncapacitated", "sourceDead"] });
    // The spell itself is as it was.
    expect(shield.cast.effect).toMatchObject({ duration: { count: 10 } });
    expect(shield.cast.effect).not.toHaveProperty("endsWhen");
  });

  test("Mind Magic takes an action for a spell of ten minutes, and keeps the concentration that a spell asks for", () => {
    const sheet = pcCastingFixture("mindMagic"), [row] = sheet.calculated.spells, { casting } = paymentOptions(sheet, row)[0];
    expect(both(sheet, casting, printed("Legend Lore", 5, "10 minutes", false))).toMatchObject({ spends: "action", concentration: false, castLevel: 5 });
    expect(both(sheet, casting, printed("Scrying", 5, "10 minutes", true))).toMatchObject({ spends: "action", concentration: true });
    expect(actionEntries(sheet, []).find(entry => entry.kind === "spell")?.timing).toBe("action");
  });

  test("Bewitching Magic takes nothing of the turn", () => {
    const sheet = pcCastingFixture("bewitching");
    const use = both(sheet, { kind: "atWill" }, printed("Misty Step", 2, "1 bonus action", false));
    expect(use).toMatchObject({ spends: null, command: { payment: { kind: "atWill" } } });
    expect(use.rules.note).toContain("Takes nothing of your turn. After an enchantment.");
  });

  test("Fiendish Vigor gives the highest number of every die in place of a roll", () => {
    const life = printed("False Life", 1, "1 action", false);
    life.cast = { steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "tempHp", amount: { dice: { base: 2, sides: 4 }, flat: { base: 4, perLevel: 5 } } }] }] };
    const use = both(pcCastingFixture("vigor"), { kind: "atWill" }, life);
    expect(use.rules.steps[0].results).toEqual([{ on: "always", kind: "tempHp", amount: { flat: { base: 12, perLevel: 5 } } }]);
    expect(life.cast.steps[0].results[0]).toHaveProperty("amount.dice");
  });

  test("Mantle of Majesty casts Command for a Bonus Action as often as its holder likes", () => {
    const sheet = pcCastingFixture("mantle"), [row] = sheet.calculated.spells;
    expect(paymentOptions(sheet, row).map(({ casting }) => casting)).toEqual([{ kind: "atWill" }]);
    expect(both(sheet, { kind: "atWill" }, printed("Command", 1, "1 action", false))).toMatchObject({ spends: "bonus", concentration: false, command: { payment: { kind: "atWill" } } });
    expect(actionEntries(sheet, []).find(entry => entry.kind === "spell")?.timing).toBe("bonus action");
  });
});

test("a feature casts a spell that is not on the sheet with the numbers of its class, for its own counter and an action", () => {
  const sheet = pcCastingFixture("warGod"), { build } = sheet, option = { id: 20, revision: 4 };
  const plea: FeatureUse = { key: "plea", name: "Plea", timing: "action", cost: { pool: "channel-divinity", amount: 1 }, note: "Once.", steps: [], casts: { upTo: 5, noReaction: true, terms: { noMaterials: true } } };
  build.features[0].poolIds = [build.pools[0].id];
  sheet.featureCatalog = { 20: { kind: "classFeature", origin: "imported", revision: 4, uses: [plea] } };
  const hold = { ...printed("Hold Person", 2, "1 action", true), id: 31 };
  const bind = (change: Partial<UseRecords> = {}, chosen: { id: number; revision: number } | undefined = { id: 31, revision: 1 }, on = sheet, marked?: true) => bindUse(on, { runId: "", actor, rows: [], totals: [], added: [], effect: null,
    source: { kind: "feature", featureId: build.features[0].id, use: "plea", option, ...(chosen && { spell: chosen }) }, payment: { kind: "pool", poolId: build.pools[0].id, marked } },
  { options: [{ ...option, uses: [plea] }], spell: hold, lists: [10], ...change });
  const own = sheet.calculated.spells[0];
  expect(own.dc).toBeDefined();
  expect(bind()).toMatchObject({ ok: true, use: { name: "Hold Person", owner: { kind: "spell", id: 31 }, level: 2, castLevel: 2, dc: own.dc, attack: own.attack, modifier: own.abilityModifier, concentration: true, spends: "action",
    command: { kind: "cast", payment: { kind: "freeUse", poolId: "points" } }, rules: { note: expect.stringMatching(/Takes an action\. Needs no Material components\. Once\.$/) as string } } });
  expect(bind({ lists: [11] })).toMatchObject({ ok: false, message: expect.stringMatching(/not on the spell list/) as string });
  expect(bind({ spell: null })).toMatchObject({ ok: false, message: expect.stringMatching(/changed in the Compendium/) as string });
  expect(bind({}, { id: 31, revision: 2 }).ok).toBe(false);
  // It is a cast like any other, except for what pays.
  const worn: PcInventoryRow = { rowId: "plate" as PcInventoryRow["rowId"], name: "Plate Armor", quantity: 1, equipped: true, category: "heavy armor", notes: "" };
  Object.assign(build.classes[0].origin, { book: "XPHB", catalogRevision: 1 });
  build.training.armor = ["Light armor"];
  const armored = { ...sheet, inventory: { ...sheet.inventory, items: [worn] } }, guardian = { ...sheet, play: { ...sheet.play, druid: { classes: {}, shape: { form: "guardian" } } as unknown as PcPlayState["druid"] } };
  for (const marked of [undefined, true] as const) {
    expect(bind({}, undefined, armored, marked)).toMatchObject({ ok: false, message: expect.stringMatching(/lack training with heavy armor/) as string });
    expect(bind({}, undefined, guardian, marked)).toMatchObject({ ok: false, message: expect.stringMatching(/End Polymorph before casting/) as string });
  }
  const open = { ...sheet, play: { ...sheet.play, wizards: [{ classId: build.classes[0].id, prepare: 2 }] as unknown as PcPlayState["wizards"] } }, bound = bind({}, undefined, open);
  if (!bound.ok || !bound.use.command) throw new Error("Not bound.");
  const before = structuredClone(open), cast = applyPcSheetCommand({ ...open, lent: bound.use.lent }, bound.use.command);
  expect(cast).toMatchObject({ ok: true, change: { play: { spent: { points: 1 } } } });
  expect(cast.ok && cast.change.play?.wizards?.some(row => row.prepare)).toBeFalsy();
  expect(open.play.wizards?.some(row => row.prepare)).toBe(true);
  expect(cast).not.toHaveProperty("change.build");
  expect(open).toEqual(before);
  // Only the spell says what happens, so without one there is nothing to send.
  expect(bindUse(sheet, { runId: "", actor, rows: [], totals: [], added: [], effect: null, source: { kind: "feature", featureId: build.features[0].id, use: "plea", option },
    payment: { kind: "pool", poolId: build.pools[0].id } }, { options: [{ ...option, uses: [plea] }] })).toMatchObject({ ok: false, message: "Choose the spell that Plea casts." });
});

test("a creature's action takes what its section says, and a later step what its moment says", () => {
  const creature = (section: "action" | "bonusAction" | "reaction" | "legendary") => {
    const brute = { role: "creature", actions: [{ name: "Blade", description: "Text.", actionType: section }] } as never;
    const bound = bindCreature(brute, creatureSource(brute, { section, name: "Blade" }));
    return bound.ok && bound.use.spends;
  };
  expect((["action", "bonusAction", "reaction", "legendary"] as const).map(creature)).toEqual(["action", "bonus", "reaction", null]);
  const later = (moment: string) => {
    const active = { owner: { kind: "spell", name: "Moonfire" }, rules: { steps: [{ when: [moment], targets: { who: "self" }, test: null, results: [] }] }, castLevel: 2, level: 2, characterLevel: 5, modifier: 3 };
    const bound = bindLaterStep({ source: 1, active } as never, { actor, payment: { kind: "none" }, source: { kind: "laterStep", moment } } as never);
    return bound.ok && bound.use.spends;
  };
  expect(["action", "bonusAction", "reaction", "enters"].map(later)).toEqual(["action", "bonus", "reaction", null]);
});

test("a counter without a limit pays any price, one with a limit no more than it has, and the use takes what its own timing says", () => {
  const priced = (unlimitedFrom?: number, timing?: "bonus action", marked?: true) => {
    const sheet = pcCastingFixture("shadow"), { build } = sheet, [{ id: classId }] = build.classes;
    sheet.context.capabilities.commands.push("spendPool");
    build.pools.push({ id: "runes" as PcManualPoolId, label: "Runes", resourceKey: "runes", capacity: 1, source: { name: "Rune Burst" }, recovery: [],
      scaling: { kind: "table", by: "classLevel", classId, table: [1], ...(unlimitedFrom && { unlimitedFrom }) } });
    build.features.push({ id: "burst" as PcFeatureId, name: "Rune Burst", category: "class", classId, source: { name: "Rune Burst", catalogId: 7 }, choices: [], paragraphs: [], poolIds: ["runes" as PcManualPoolId] });
    const next = { ...sheet, calculated: calculatePcSheetPreview(sheet) };
    return bindUse(next, intent(next, { kind: "pool", poolId: "runes" as PcManualPoolId, marked }, { source: { kind: "feature", featureId: "burst" as PcFeatureId, use: "burst", option: { id: 7, revision: 1 } } }),
      { options: [{ id: 7, revision: 1, uses: [{ key: "burst", name: "Burst", timing, steps: [], cost: { pool: "runes", amount: 2 } }] }] });
  };
  expect(priced(5)).toMatchObject({ ok: true, use: { command: { kind: "spendPool", amount: 2 }, spends: null } });
  expect(priced(5, "bonus action")).toMatchObject({ ok: true, use: { spends: "bonus" } });
  expect(priced(5, "bonus action", true)).toMatchObject({ ok: true, use: { command: null, spends: null } });
  expect(priced()).toMatchObject({ ok: false, message: expect.stringContaining("takes 2 of Runes") as string });
});

describe("a use that takes a spell slot", () => {
  const PACT = { kind: "pact" } as const, FROM_TWO = { kind: "slot", level: 2 } as const;
  const SMITE: UseStep[] = [{ targets: { who: "creatures", count: { base: 1 } }, test: null, results: [{ on: "always", kind: "damage", damageTypes: ["force"], amount: { dice: { base: 2, sides: 8, perLevel: 1, most: 4 } } }] }];
  /** Slots of level 1 to 3, one of each, and two of Pact Magic at level 2. `spent`: what is gone of each. */
  const table = (use: Partial<FeatureUse>, payment: UseIntent["payment"], spent: Record<string, number> = {}, breaths = 1) => {
    const sheet = pcCastingFixture("shadow"), { build } = sheet, [{ id: classId }] = build.classes;
    sheet.context.capabilities.commands.push("spendPool");
    build.classes.push({ ...build.classes[0], id: "lock" as PcClassId, origin: { name: "Warlock", choices: [] }, level: 3, spellcasting: "pact" });
    build.pools.push({ id: "breath" as PcManualPoolId, label: "Breath", resourceKey: "breath", capacity: breaths, source: { name: "Breath" }, recovery: [] });
    build.features.push({ id: "smite" as PcFeatureId, name: "Smite", category: "class", classId, source: { name: "Smite", catalogId: 7 }, choices: [], paragraphs: [], poolIds: ["breath" as PcManualPoolId] });
    const calculated = calculatePcSheetPreview(sheet);
    const pool = (id: string, kind: "slot" | "pact" | "manual", capacity: number, slotLevel?: number) => ({ id, kind, label: id, capacity, spent: spent[id] ?? 0, current: capacity - (spent[id] ?? 0), ...(slotLevel && { slotLevel }), recovery: [] }) as never;
    const next = { ...sheet, calculated: { ...calculated, pools: [pool("slot:3", "slot", 1, 3), pool("slot:1", "slot", 1, 1), pool("slot:2", "slot", 1, 2), pool("pact:lock", "pact", 2, 2), pool("breath", "manual", breaths)] } };
    const uses: FeatureUse[] = [{ key: "smite", name: "Smite", steps: SMITE, ...use }], option = { id: 7, revision: 1 };
    const held = { feature: build.features.at(-1)!, use: uses[0], option };
    return { payers: payersOf(next, held).map(({ id }) => id), first: payerOf(next, held)?.id,
      bound: bindUse(next, intent(next, payment, { source: { kind: "feature", featureId: "smite" as PcFeatureId, use: "smite", option } }), { options: [{ ...option, uses }] }) };
  };
  const by = (poolId: string, marked?: true) => ({ kind: "pool", poolId: poolId as PcManualPoolId, marked }) as const;
  const diceOfUse = (bound: ReturnType<typeof bindUse>) => bound.ok && bound.use.rules.steps[0].results.map(result => "amount" in result && typeof result.amount === "object" ? result.amount.dice : undefined);

  test("the lowest slot that fits stands first, and the damage follows the one that pays, up to its most", () => {
    const any = { slot: { kind: "slot", level: 1 } } as const;
    expect(table(any, by("slot:1"))).toMatchObject({ payers: ["slot:1", "slot:2", "pact:lock", "slot:3"], first: "slot:1" });
    expect(table(any, by("slot:1"), { "slot:1": 1 }).first).toBe("slot:2");
    expect(["slot:1", "slot:2", "pact:lock", "slot:3"].map(id => diceOfUse(table(any, by(id)).bound))).toEqual([2, 3, 3, 4].map(base => [{ base, sides: 8 }]));
    expect(table(any, by("slot:3")).bound).toMatchObject({ ok: true, use: { level: 0, castLevel: 3, command: { kind: "spendPool", poolId: "slot:3", amount: 1 } } });
    expect(table(any, by("slot:3")).bound).not.toHaveProperty("use.turnSlot");
  });

  test("only what its text names can pay", () => {
    expect([table({ slot: PACT }, by("pact:lock")).payers, table({ slot: FROM_TWO }, by("slot:2")).payers, table({ slot: { ...FROM_TWO, exact: true } }, by("slot:2")).payers])
      .toEqual([["pact:lock"], ["slot:2", "pact:lock", "slot:3"], ["slot:2", "pact:lock"]]);
    for (const payment of [by("slot:3"), by("breath"), { kind: "none" } as const]) expect(table({ slot: PACT }, payment).bound.ok).toBe(false);
    expect(table({ slot: FROM_TWO }, by("slot:1")).bound.ok).toBe(false);
  });

  test("without a slot left it is refused, and one marked before takes nothing", () => {
    expect(table({ slot: PACT }, by("pact:lock"), { "pact:lock": 2 }).bound).toMatchObject({ ok: false, message: expect.stringMatching(/no level 2 slot left/) as string });
    const marked = table({ slot: PACT }, by("pact:lock", true), { "pact:lock": 2 }).bound;
    expect(marked).toMatchObject({ ok: true, use: { command: null, castLevel: 2 } });
  });

  test("a counter goes with the slot for its whole amount, or pays before it", () => {
    const cost = { pool: "breath", amount: 1 }, both = { cost, slot: PACT }, either = { cost, slot: { ...FROM_TWO, either: true } } as const;
    expect(table(both, by("pact:lock"))).toMatchObject({ payers: ["pact:lock"], bound: { ok: true, use: { command: { poolId: "pact:lock", also: { poolId: "breath", amount: 1 } } } } });
    expect(table(both, by("breath")).bound.ok).toBe(false);
    expect(table(both, by("pact:lock"), { breath: 1 }).bound).toMatchObject({ ok: false, message: expect.stringMatching(/no use of breath left/) as string });
    const twice = { cost: { ...cost, amount: 2 }, slot: PACT };
    expect(table(twice, by("pact:lock"), {}, 2).bound).toMatchObject({ ok: true, use: { command: { poolId: "pact:lock", amount: 1, also: { poolId: "breath", amount: 2 } } } });
    expect(table(twice, by("pact:lock")).bound).toMatchObject({ ok: false, message: expect.stringMatching(/takes 2 of breath/) as string });
    expect(table(either, by("breath"))).toMatchObject({ payers: ["breath"], first: "breath", bound: { ok: true, use: { castLevel: 0, command: { poolId: "breath", amount: 1 } } } });
    for (const marked of [undefined, true] as const) expect(table(either, by("slot:2", marked)).bound.ok).toBe(false);
    expect(table(either, by("slot:2"), { breath: 1 })).toMatchObject({ payers: ["breath", "slot:2", "pact:lock", "slot:3"], first: "slot:2", bound: { ok: true, use: { castLevel: 2, command: { poolId: "slot:2", amount: 1 } } } });
  });
});

describe("an amount that follows its holder", () => {
  const DIE: PcCatalogFeatureValue = { kind: "dice", by: "characterLevel", steps: [{ level: 1, count: 1, faces: 8 }] };
  /** A level 7 character: 5 levels in the class of the fixture and 2 in another. */
  const held = (amount: Amount, by: 0 | 1 | null = 0, more: Partial<FeatureUse> = {}, shows: PcCatalogFeatureValue[] = [DIE], typed?: Record<string, number>) => {
    const sheet = pcCastingFixture("shadow"), { build } = sheet;
    build.classes = [{ ...build.classes[0], level: 5 }, { ...build.classes[0], id: "second" as never, level: 2 }];
    build.features.push({ id: "rally" as PcFeatureId, name: "Rally", category: "class", ...(by !== null && { classId: build.classes[by].id }), choices: [], paragraphs: [],
      source: { name: "Rally", catalogId: 7, applied: shows.map(pcFeatureValueMark) } });
    const calculated = calculatePcSheetPreview(sheet);
    const abilities = { ...calculated.abilities, wis: { score: 16, modifier: 3 }, cha: { score: 6, modifier: -2 }, int: { score: 10, modifier: 0 } };
    const uses: FeatureUse[] = [{ key: "rally", name: "Rally", steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount }] }], ...more }];
    const next = { ...sheet, calculated: { ...calculated, level: 7, proficiency: 3, abilities } };
    return bindUse(next, intent(next, { kind: "none" }, { source: { kind: "feature", featureId: "rally" as PcFeatureId, use: "rally", option: { id: 7, revision: 1 } }, ...(typed && { typed }) }), { options: [{ id: 7, revision: 1, uses }] });
  };
  const amountOf = (...args: Parameters<typeof held>) => {
    const bound = held(...args);
    if (!bound.ok) throw new Error(bound.message);
    const [result] = bound.use.rules.steps[0].results;
    return "amount" in result ? result.amount : undefined;
  };
  const flat = (base: number) => ({ flat: { base } });

  test("takes the level of the class that holds the feature, not the other one and not the character's", () => {
    expect([amountOf({ plus: [{ of: "classLevel" }] }), amountOf({ plus: [{ of: "classLevel" }] }, 1)]).toEqual([flat(5), flat(2)]);
    expect(held({ plus: [{ of: "classLevel" }] }, null)).toEqual({ ok: false, message: expect.stringContaining("Choose the class it follows") as string });
    expect(held({ plus: [{ of: "wis" }] }, null).ok).toBe(true);
  });

  test("counts it several times or half of it rounded down, beside a number, a modifier and dice", () => {
    expect(amountOf({ plus: [{ of: "classLevel", times: 4 }] })).toEqual(flat(20));
    expect(amountOf({ plus: [{ of: "classLevel", times: 0.5 }] })).toEqual(flat(2));
    expect(amountOf({ flat: { base: 5 }, plus: [{ of: "wis" }, { of: "proficiency" }] })).toEqual(flat(11));
    expect(amountOf({ dice: { base: 2, sides: 6 }, plus: [{ of: "classLevel" }] })).toEqual({ dice: { base: 2, sides: 6 }, ...flat(5) });
    expect(amountOf({ printed: true, plus: [{ of: "classLevel", times: 0.5 }] })).toEqual({ dice: { base: 1, sides: 8 }, ...flat(2) });
  });

  test("takes the one plain number of a card without dice, at the level of its class", () => {
    const grows: PcCatalogFeatureValue = { kind: "number", by: "classLevel", steps: [{ level: 1, value: 2 }, { level: 5, value: 3 }] };
    expect([amountOf({ printed: true }, 0, {}, [grows]), amountOf({ printed: true }, 1, {}, [grows])]).toEqual([flat(3), flat(2)]);
    expect(amountOf({ printed: true, plus: [{ of: "wis" }] }, 0, {}, [grows])).toEqual(flat(6));
    expect(amountOf({ printed: true }, 0, {}, [DIE, grows])).toEqual({ dice: { base: 1, sides: 8 } });
    expect(held({ printed: true }, 0, {}, [grows, grows])).toMatchObject({ ok: false, message: expect.stringContaining("shows no number") as string });
  });

  test("goes down to nothing, lowers dice by a low modifier, and is at least 1 where the text says so", () => {
    const dice = { base: 1, sides: 6 };
    expect(amountOf({ plus: [{ of: "cha" }] })).toEqual(flat(0));
    expect(amountOf({ flat: { base: 1 }, plus: [{ of: "cha" }] })).toEqual(flat(0));
    expect(amountOf({ dice, plus: [{ of: "cha" }] })).toEqual({ dice, ...flat(-2) });
    expect([amountOf({ plus: [{ of: "cha" }], atLeast: 1 }), amountOf({ plus: [{ of: "wis" }], atLeast: 1 })]).toEqual([flat(1), flat(3)]);
    expect(amountOf({ dice, plus: [{ of: "cha" }], atLeast: 1 })).toEqual({ dice, ...flat(1) });
  });

  test("never grows past what can be recorded", () => {
    expect(amountOf({ flat: { base: 9999 }, plus: [{ of: "classLevel" }] })).toEqual(flat(9999));
    expect(isUseAnswers({ rows: [], totals: [{ step: 0, result: 0, amount: 9999 }], effect: null, added: [] })).toBe(true);
  });

  test("is settled in what an effect changes, by the holder's numbers and by what somebody rolled", () => {
    const add = (amount: ChangeAmount): StatChange => ({ kind: "add", to: "ac", amount });
    const left = (amount: ChangeAmount, typed?: Record<string, number>) => {
      const bound = held(flat(1), 0, { effect: { duration: { kind: "manual" }, variants: [{ key: "other", name: "Other", rules: { changes: [add(amount)] } }], changes: [add(amount)] } }, [DIE], typed);
      if (!bound.ok) throw new Error(bound.message);
      expect(effectOf(bound.use, "other")?.changes).toEqual(effectOf(bound.use)?.changes);
      return { asks: bound.use.asksFor, changes: effectOf(bound.use)?.changes };
    };
    expect([left({ of: "wis" }), left({ of: "proficiency" }), left({ of: "cha", atLeast: 1 })].map(({ changes }) => changes)).toEqual([[add(3)], [add(3)], [add(1)]]);
    expect(left({ of: "int" }).changes).toEqual([]);
    const die = { ask: "the d6" };
    expect(left({ ...die, subtract: true }, { "the d6": 4 }).changes).toEqual([add(-4)]);
    expect(left(die)).toEqual({ asks: ["the d6"], changes: [add(die)] });
    expect(left(die, { "the d6": 5, "another die": 2 })).toEqual({ asks: ["the d6"], changes: [add(5)] });
  });

  test("stays the number of that moment in what the effect keeps for later", () => {
    const amount: Amount = { plus: [{ of: "classLevel" }] };
    const bound = held(amount, 0, { effect: { duration: { kind: "manual" } }, steps: [
      { targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] },
      { when: ["casterTurnStart"], targets: { who: "self" }, test: null, results: [{ on: "always", kind: "tempHp", amount }] }] });
    expect(bound.ok && activeUse(bound.use)?.rules.steps[1].results).toEqual([{ on: "always", kind: "tempHp", amount: flat(5) }]);
  });
});

test("a defense chosen on a feature is refused when the saved answer changes under an open use", () => {
  const sheet = pcCastingFixture("shadow");
  const featureId = "tactic" as PcFeatureId;
  const option = { id: 7, revision: 1 };
  const use = { key: "guard", name: "Guard", steps: [], branch: { groupId: "tactic", alternativeId: "guard" } };
  sheet.featureCatalog = { 7: { kind: "subclassFeature", origin: "imported", revision: 1, uses: [use] } };
  const request = intent(sheet, { kind: "none" }, { source: { kind: "feature", featureId, use: use.key, option } });
  const check = (answer?: string) => {
    sheet.build.features = [{ id: featureId, name: "Tactics", category: "subclass", source: { name: "Tactics", catalogId: 7 }, paragraphs: [],
      choices: answer ? [{ key: "branch.tactic", selections: [{ key: answer, label: "Renamed" }] }] : [] }];
    return [offeredUses(sheet).length, bindUse(sheet, request, { options: [{ ...option, uses: [use] }] }).ok];
  };
  expect(check("guard")).toEqual([1, true]);
  expect(check("escape")).toEqual([0, false]);
  expect(check()).toEqual([0, false]);
});

test("an exchanged discipline that stays on the sheet for Undo is neither offered nor made", () => {
  const picks = { "optionalfeatureProgression-1-3": 1, "optionalfeatureProgression-1-6": 2, "monk-ed-6-3": 3 };
  const taken = (exchanged: boolean) => {
    const answers = Object.entries(picks).filter(([key]) => exchanged || !key.startsWith("monk-ed"));
    const build = monkOf(6, "four", answers.map(([choice, id]) => feature((["whip", "air", "fangs"] as const)[id - 1],
      { from: { ref: `subclass:${monkId}`, choice }, source: { ...marked((["whip", "air", "fangs"] as const)[id - 1]), catalogId: id } })));
    build.classes[0].subclass = { ...marked("four"), choices: answers.map(([key, id]) => ({ key, selections: [{ key: String(id), label: String(id), catalogId: id }] })) };
    const uses = (id: number): FeatureUse[] => [{ key: `use-${id}`, name: `Use ${id}`, steps: [] }];
    const sheet = { ...sheetOf(build), featureCatalog: Object.fromEntries([1, 2, 3].map(id => [id, { revision: 1, uses: uses(id) }])) } as unknown as PcSheet;
    const whip = bindUse(sheet, { runId: "11111111-1111-4111-8111-111111111111", actor, payment: { kind: "none" }, rows: [], totals: [], effect: null, added: [],
      source: { kind: "feature", featureId: "whip" as PcFeatureId, use: "use-1", option: { id: 1, revision: 1 } } }, { options: [{ id: 1, revision: 1, uses: uses(1) }] });
    return { held: heldUses(sheet).map(({ use }) => use.key), offered: offeredUses(sheet).map(({ use }) => use.key), whip };
  };
  expect(taken(false)).toMatchObject({ held: ["use-1", "use-2"], offered: ["use-1", "use-2"], whip: { ok: true } });
  expect(taken(true)).toMatchObject({ held: ["use-2", "use-3"], offered: ["use-2", "use-3"], whip: { ok: false, message: "This feature is no longer on the sheet." } });
});

test("what an action leaves goes on the attack or the save that its text prints, after the damage and with its DC", () => {
  const bite = "Melee Attack Roll: +5, reach 5 ft. Hit: 7 (1d8 + 3) Piercing damage. Constitution Saving Throw: DC 13. Failure: 10 (3d6) Poison damage, and it is ill. Success: Half damage only.";
  const left = { on: "landed", kind: "effect" } as const, effect = { duration: { kind: "manual" } } as const;
  const some = { who: "creatures", count: { base: 1 } } as const, con = { kind: "save", ability: "con" } as const;
  const bound = (use?: ActionUse, description = bite) => {
    const viper = { templateId: 7, name: "Viper", role: "creature" as const, actions: [{ name: "Bite (Recharge 5–6)", description, actionType: "action", ...(use && { use }) }] };
    const result = bindCreature(viper, creatureSource(viper, { section: "action", name: "Bite (Recharge 5–6)" }));
    if (!result.ok) throw new Error(result.message);
    return result.use;
  };
  const shape = (use: BoundUse) => [use.attack, use.rules.steps.find(({ dc }) => dc)?.dc, use.rules.steps.map(({ test: asked, results }) => [asked?.kind, results.map(({ kind }) => kind)])];
  expect(shape(bound())).toEqual([5, 13, [["attack", ["damage"]], ["save", ["damage"]]]]);
  const onSave = bound({ steps: [{ targets: some, test: con, results: [left] }], effect, concentration: true });
  expect(shape(onSave)).toEqual([5, 13, [["attack", ["damage"]], ["save", ["damage", "effect"]]]]);
  expect(onSave).toMatchObject({ concentration: true, owner: { kind: "creature", id: 7, key: "action/Bite (Recharge 5–6)", name: "Bite" } });
  expect(effectOf(onSave)).toMatchObject({ name: "Bite", category: "Monster" });
  // Every player reads the effect. Only the use behind it keeps what follows its end.
  const ending = { ...onSave, byCreature: true as const, rules: { ...onSave.rules, effect: { ...effect, afterwards: "It wakes." } } };
  expect([JSON.stringify(effectOf(ending)), JSON.stringify(activeUse(ending))]).toEqual([expect.not.stringContaining("wakes"), expect.stringContaining("wakes")]);
  // A step without its test in the text stands alone, and one that says its own damage takes the place of the printed one.
  expect(shape(bound({ steps: [{ targets: some, test: { kind: "attack", reach: "melee" }, results: [{ on: "landed", kind: "damage", damageTypes: ["acid"], amount: { flat: { base: 2 } } }] },
    { targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }], effect }))).toEqual([5, 13, [["attack", ["damage"]], [undefined, ["effect"]], ["save", ["damage"]]]]);
  // A save that deals nothing gives its DC too.
  expect(shape(bound({ steps: [{ targets: some, test: con, results: [left] }], effect }, "Constitution Saving Throw: DC 15, one creature. Failure: It is ill."))).toEqual([undefined, 15, [["save", ["effect"]]]]);
});

test("a trait can be used once it leaves something, and takes nothing of the turn", () => {
  const viper = (use?: ActionUse) => ({ templateId: 7, name: "Viper", role: "creature" as const, traits: [{ name: "Stench", description: "Constitution Saving Throw: DC 11.", ...(use && { use }) }] });
  const bind = (creature: ReturnType<typeof viper>) => bindCreature(creature, creatureSource(creature, { section: "trait", name: "Stench" }));
  expect(bind(viper()).ok).toBe(false);
  expect(bind(viper({ steps: [{ targets: { who: "creatures", count: null }, test: { kind: "save", ability: "con" }, results: [{ on: "landed", kind: "effect" }] }], effect: { duration: { kind: "manual" } } })))
    .toMatchObject({ ok: true, use: { rules: { steps: [{ dc: 11 }] }, spends: null } });
});

test("each save has the DC that its own text prints, a repeated one that of the save it repeats, and one without a number none", () => {
  const save = (ability: "con" | "wis") => ({ kind: "save", ability } as const), some = { who: "creatures", count: null } as const;
  const leaves = (variant: string) => ({ on: "landed", kind: "effect", variant } as const);
  const retry = [{ ability: "con", dc: { kind: "sourceDC" }, anchor: "target", boundary: "end", onSuccess: "endRecipient", onFailure: "continue" }] as const;
  const dcs = (description: string, use: ActionUse) => {
    const viper = { templateId: 7, name: "Viper", role: "creature" as const, actions: [{ name: "Gaze", description, actionType: "action", use }] };
    const bound = bindCreature(viper, creatureSource(viper, { section: "action", name: "Gaze" }));
    return bound.ok && bound.use.rules.steps.map(({ dc }) => dc);
  };
  const effect = { duration: { kind: "manual" }, variants: [{ key: "ill", name: "Ill", rules: { saves: [...retry] } }, { key: "afraid", name: "Afraid", rules: {} }] } as const;
  const use = { steps: [{ targets: some, test: save("con"), results: [leaves("ill")] }, { targets: some, test: save("wis"), results: [leaves("afraid")] },
    { when: ["trigger"], targets: { who: "affected" }, test: save("con"), results: [leaves("afraid")] }], effect } as unknown as ActionUse;
  expect(dcs("Constitution Saving Throw: DC 13. Failure: It is ill. Wisdom Saving Throw: DC 17. Failure: It is afraid.", use)).toEqual([13, 17, 13]);
  expect(dcs("Constitution Saving Throw: DC 13. Failure: It is ill. Wisdom Saving Throw: DC equals your spell save DC. Failure: It is afraid.", use)).toEqual([13, undefined, 13]);
  // A hit without a save leaves its effect with the DC of the save it asks for later.
  expect(dcs("Melee Attack Roll: +5. Hit: It is ill. At the end of its turn it makes this save. Constitution Saving Throw: DC 14.",
    { ...use, steps: [{ targets: some, test: { kind: "attack", reach: "melee" }, results: [leaves("ill")] }] } as ActionUse)).toEqual([14]);
});

test("a form filled from an action that has changed since is refused, whatever the order of its stored keys", () => {
  const viper = (description: string, use?: ActionUse) => ({ templateId: 7, name: "Viper", role: "creature" as const, actions: [{ name: "Bite", description, actionType: "action", ...(use && { use }) }] });
  const use: ActionUse = { steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }], effect: { duration: { kind: "manual" } } };
  const from = creatureSource(viper("It bites.", use), { section: "action", name: "Bite" });
  expect(bindCreature(viper("It bites.", { effect: use.effect, steps: use.steps }), from).ok).toBe(true);
  for (const other of [viper("It bites twice.", use), viper("It bites."), viper("It bites.", { ...use, note: "Once." })]) expect(bindCreature(other, from)).toMatchObject({ ok: false });
});

test("Improved Potent Spellcasting needs the linked option in that class even when sent directly", () => {
  const sheet = pcCastingFixture("shadow");
  const featureId = "strikes" as PcFeatureId, classId = sheet.build.classes[0].id;
  const option = { id: 7, revision: 1 };
  const use = { key: "vitality", name: "Improved Potent Spellcasting", requiresFeature: "Potent Spellcasting", steps: [] };
  sheet.featureCatalog = { 7: { kind: "classFeature", origin: "imported", revision: 1, uses: [use] } };
  const request = intent(sheet, { kind: "none" }, { source: { kind: "feature", featureId, use: use.key, option } });
  const check = () => [offeredUses(sheet).length, bindUse(sheet, request, { options: [{ ...option, uses: [use] }] }).ok];
  sheet.build.features = [{ id: featureId, classId, name: "Improved Blessed Strikes", category: "class",
    source: { name: "Improved Blessed Strikes", catalogId: 7 }, paragraphs: [], choices: [] }];
  expect(check()).toEqual([0, false]);
  sheet.build.features.push({ ...sheet.build.features[0], id: "chosen" as PcFeatureId, name: "Renamed",
    source: { name: "Potent Spellcasting", catalogId: 8 }, classId: monkId });
  expect(check()).toEqual([0, false]);
  sheet.build.features[1].classId = classId;
  expect(check()).toEqual([1, true]);
});

test("a cast and its options pay together, including a spell paid from the same points", () => {
  const sheet = pcCastingFixture("shadow");
  const featureId = sheet.build.features[0].id, option = { id: 20, revision: 1 };
  sheet.featureCatalog = { 20: { kind: "optionalFeature", revision: 1, origin: "imported", uses: [
    { key: "quick", name: "Quickened Spell", onCast: { group: "metamagic", takes: "bonus action" }, cost: { pool: "sorcery-points", amount: 2 }, limit: "turn", steps: [] },
    { key: "twin", name: "Twinned Spell", onCast: { group: "metamagic" }, cost: { pool: "sorcery-points", per: { level: 1 } }, steps: [] },
  ] } };
  const adept = "adept" as PcManualPoolId;
  sheet.build.pools.push({ id: adept, resourceKey: "metamagic-adept-points", label: "Adept", capacity: 2, recovery: [], source: { name: "Adept" } });
  sheet.calculated = calculatePcSheetPreview(sheet);
  const [spell] = sheet.calculated.spells;
  const known = { id: 8, revision: 3 };
  spell.spellId = known.id;
  const quick = { use: "quick", featureId, option }, twin = { ...quick, use: "twin" };
  const cast = (picks: typeof quick[], marked?: true) => bindUse(sheet, intent(sheet, { kind: "cast", casting: { kind: "resource", poolId: sheet.build.pools[0].id }, marked }, {
    source: { kind: "spell", sourceId: spell.sourceId, entryId: spell.id, spell: known, with: picks },
  }), { spell: { ...known, name: spell.name, level: 2, castingTime: "1 action", cast: { steps: [] } } as unknown as Spell });
  expect(cast([quick, quick])).toMatchObject({ ok: false });
  expect(cast([{ ...quick, option: { ...option, revision: 2 } }])).toMatchObject({ ok: false });
  expect(cast([quick, twin])).toMatchObject({ ok: false, message: expect.stringContaining("has 1") });
  expect(sheet.play.spent).toEqual({});
  const split = [quick, { ...twin, poolId: adept }];
  const bound = cast(split);
  if (!bound.ok || !bound.use.command) throw new Error(JSON.stringify(bound));
  expect(bound.use).toMatchObject({ spends: "bonus", limit: "Quickened Spell", command: { kind: "cast", options: split } });
  expect(previewPcSheetCommand(sheet, bound.use.command)).toMatchObject({ ok: true, change: { play: { spent: { points: 5, adept: 2 } } } });
  expect(previewPcSheetCommand(sheet, bound.use.command, { takes: "bonus action" })).toMatchObject({ ok: true });
  expect(cast(split, true)).toMatchObject({ ok: true, use: { command: null, spends: null } });
  expect(cast(split, true)).not.toHaveProperty("use.limit");
});

test("a higher effect level, longer clock and one substituted type last for every later step at the original price", () => {
  const sheet = pcCastingFixture("shadow");
  const grant = sheet.build.spellSources[0].spells[0];
  delete grant.binding;
  grant.withSlot = true;
  sheet.calculated = calculatePcSheetPreview(sheet);
  const [copy] = sheet.calculated.spells;
  const featureId = sheet.build.features[0].id, option = { id: 20, revision: 1 };
  const changes = ["twin", "extend", "transmute"] as const;
  sheet.featureCatalog = { 20: { kind: "optionalFeature", revision: 1, origin: "imported", uses: changes.map(change => ({
    key: change, name: change, onCast: { group: "metamagic", change }, steps: [], cost: { pool: "sorcery-points", amount: 1 },
  })) } };
  const known = { id: 8, revision: 3 };
  copy.spellId = known.id;
  const printed = { ...known, name: copy.name, level: 2, duration: "8 hours", damageTypes: ["fire", "cold"], cast: {
    effect: { reminders: [{ context: "active", text: "More fire next turn." }], duration: { kind: "minutes", count: 480, anchor: "source", boundary: "start" } },
    steps: [{ targets: { who: "creatures", count: { base: 1, perLevel: 1 } }, test: null,
      when: ["cast", "enters"], results: [{ kind: "damage", on: "always", amount: { dice: { base: 2, sides: 6, perLevel: 1 } }, damageTypes: ["fire", "cold"] }] }],
  } } as unknown as Spell;
  const choices = castOptionsOf(sheet, copy, 2);
  expect(spellOptions(choices, printed, 2, { quick: true }).find(row => row.rule.change === "transmute")?.types).toEqual(["cold", "fire"]);
  const darts = structuredClone(printed);
  darts.cast.steps[0].targets = { who: "creatures", count: { base: 3, perLevel: 1 }, repeat: true };
  expect(spellOptions(choices, darts, 2, { quick: true }).some(row => row.rule.change === "twin")).toBe(false);
  const picks = changes.map(use => ({ featureId, option, use, ...(use === "transmute" && { swap: { from: "fire", to: "acid" } as const }) }));
  const cast = intent(sheet, { kind: "cast", casting: { kind: "slot", poolId: "slot:2" } }, {
    source: { kind: "spell", sourceId: copy.sourceId, entryId: copy.id, spell: known, with: picks },
  });
  const bound = bindUse(sheet, cast, { spell: printed });
  if (!bound.ok || !bound.use.command) throw new Error(JSON.stringify(bound));
  expect(previewPcSheetCommand(sheet, bound.use.command, { spell: printed })).toMatchObject({ ok: true, cast: { castLevel: 2 }, change: { play: { spent: { points: 3, "slot:2": 1 } } } });
  const active = activeUse(bound.use);
  expect(active).toMatchObject({ castLevel: 3, paidLevel: 2, rules: { effect: { duration: { count: 960 } } } });
  expect(active?.rules.effect?.reminders?.map(line => line.text)).toEqual(["More fire next turn.", "Transmuted: fire → acid"]);
  const variants = structuredClone(printed);
  delete variants.cast.effect!.reminders;
  variants.cast.effect!.variants = [{ key: "flame", name: "Flame", rules: {} }];
  const alternate = bindUse(sheet, cast, { spell: variants });
  if (!alternate.ok) throw new Error(alternate.message);
  expect(variantsOf(alternate.use.rules)?.itself).toBe(false);
  expect(effectOf(alternate.use, "flame")?.reminders?.map(line => line.text)).toEqual(["Transmuted: fire → acid"]);
  const next = bindLaterStep({ active, source: actor.instanceId }, { ...cast, payment: { kind: "none" }, source: { kind: "laterStep", applicationId: 1, moment: "enters" } });
  expect(next).toMatchObject({ ok: true, use: { castLevel: 3, paidLevel: 2, command: null, rules: { steps: [{ results: [{ damageTypes: ["acid", "cold"] }] }] } } });
  expect(printed.cast.steps[0].results[0]).toMatchObject({ damageTypes: ["fire", "cold"] });
  const duration = { kind: "minutes", count: 800, anchor: "source", boundary: "start" } as const;
  expect(extended(duration)).toMatchObject({ count: 1440 });
  expect(extended({ ...duration, kind: "rounds", count: 9 })).toMatchObject({ count: 9 });
});

test("Extended needs a printed duration, and Quickened a cast that takes an action", () => {
  const choice = (rule: CastOption) => ({ pick: {}, name: "", amount: 1, payers: [], rule }) as unknown as CastChoice;
  const extend = choice({ change: "extend" }), quick = choice({ takes: "bonus action" }), plain = choice({});
  const minute = { kind: "minutes", count: 1, anchor: "source", boundary: "start" };
  const offered = (duration: string, effect: object = {}) => spellOptions([extend, quick, plain], { level: 5, duration, cast: { steps: [], effect } } as unknown as Spell, 5, { quick: false });
  expect(offered("Instantaneous", { duration: minute })).toEqual([plain]);
  expect(offered("Concentration, up to 1 minute", { duration: minute })).toEqual([extend, plain]);
  expect(offered("8 hours")).toEqual([extend, plain]);
  expect(offered("24 hours", { duration: { ...minute, count: 1440 } })).toEqual([plain]);
  expect(spellOptions([quick, plain], null, 1, { quick: true })).toEqual([quick, plain]);
  expect(spellOptions([quick, plain], null, 1, { quick: false })).toEqual([plain]);

  const quickens = (castingTime?: string, kind: "slot" | "ritual" = "slot") => canQuicken({ name: "Spell", source: "XPHB", level: 1 },
    { payment: kind === "slot" ? { kind, poolId: "slot:1" } : { kind }, castLevel: 1 }, { printed: { castingTime } });
  expect([quickens("1 action"), quickens()]).toEqual([true, true]);
  expect([quickens("1 bonus action"), quickens("1 reaction, which you take when you are hit"), quickens("10 minutes"), quickens("1 action", "ritual")]).toEqual([false, false, false, false]);
});

test("target options distinguish initial, later, repeating and caster-only saves", () => {
  const choice = (change?: CastOption["change"]) => ({ pick: {}, name: "", amount: 1, payers: [], rule: { change } }) as unknown as CastChoice;
  const careful = choice("careful"), heightened = choice("heightened"), legacy = choice();
  const offered = (...steps: UseStep[]) => spellOptions([careful, heightened, legacy], { cast: { steps } } as Spell, 1, { quick: true });
  const save: UseStep = { targets: { who: "creatures", count: null }, test: { kind: "save", ability: "wis" }, results: [] };
  const casterOnly = { saves: ["wisdom"], cast: { steps: [{ ...save, targets: { who: "self" } }] } } as Spell;
  expect(spellOptions([careful, heightened, legacy], casterOnly, 1, { quick: true })).toEqual([legacy]);
  expect(offered({ ...save, when: ["enters"] })).toMatchObject([careful, heightened, legacy]);
  expect(offered({ ...save, when: ["cast", "enters"] })).toEqual([careful, heightened, legacy]);
  expect(offered({ ...save, test: null })).toEqual([legacy]);
  const recurring = { cast: { steps: [{ ...save, test: null, results: [{ kind: "effect", on: "always" }] }],
    effect: { duration: { kind: "manual" }, saves: [{ ability: "wis", anchor: "target", boundary: "end", dc: { kind: "sourceDC" }, onSuccess: "endRecipient", onFailure: "continue" }] } } } as Spell;
  expect(spellOptions([careful, heightened], recurring, 1, { quick: true })).toMatchObject([careful, heightened]);
});

test("Wizard cast options check school, slot, tests, level and class list in one place and resolve marks and effective level", () => {
  const sheet = pcCastingFixture("shadow");
  const grant = sheet.build.spellSources[0].spells[0];
  delete grant.binding;
  grant.withSlot = true;
  grant.freeUsePoolId = "free-cast" as never;
  const wizClass = { ...sheet.build.classes[0], id: "wiz" as never, origin: { name: "Wizard" } };
  sheet.build.classes.push(wizClass);
  sheet.build.pools.push(
    { id: "split-pool" as never, label: "Split Enchantment", resourceKey: "split-enchantment", capacity: 1, source: { name: "Tradition", catalogId: 21 }, recovery: [{ on: "long", kind: "all" }] },
    { id: "emp-pool" as never, label: "Empowered Transmutation", resourceKey: "empowered-transmutation", capacity: 1, source: { name: "Tradition", catalogId: 21 }, recovery: [{ on: "long", kind: "all" }] },
    { id: "free-cast" as never, label: "Free Cast", capacity: 1, source: { name: "Feat" }, recovery: [{ on: "long", kind: "all" }] },
  );
  sheet.build.features.push({ id: "wiz-feat" as never, name: "Tradition", category: "subclass", classId: wizClass.id, poolIds: ["split-pool" as never, "emp-pool" as never], source: { name: "Tradition", catalogId: 21 }, choices: [], paragraphs: [] });
  grant.spellId = 32;
  grant.level = 2;
  sheet.calculated = calculatePcSheetPreview(sheet);
  const [copy] = sheet.calculated.spells;
  const sorcFeat = sheet.build.features[0].id, wizFeat = "wiz-feat" as never;
  const sorcOpt = { id: 20, revision: 1 }, wizOpt = { id: 21, revision: 1 };
  sheet.featureCatalog = {
    20: { kind: "optionalFeature", revision: 1, origin: "imported", uses: [
      { key: "careful", name: "Careful Spell", onCast: { group: "metamagic", change: "careful" }, steps: [], cost: { pool: "sorcery-points", amount: 1 } },
      { key: "twin", name: "Twinned Spell", onCast: { group: "metamagic", change: "twin" }, steps: [], cost: { pool: "sorcery-points", amount: 1 } },
    ] },
    21: { kind: "subclassFeature", revision: 1, origin: "imported", uses: [
      { key: "sculpt", name: "Sculpt Spells", onCast: { school: "evocation", change: "sculpt" }, steps: [] },
      { key: "split", name: "Split Enchantment", onCast: { school: "enchantment", slot: true, change: "twin" }, steps: [], cost: { pool: "split-enchantment", amount: 1 } },
      { key: "split-phb", name: "Split Enchantment (2014)", onCast: { school: "enchantment", minLevel: 1, change: "secondTarget" }, steps: [] },
      { key: "empower", name: "Empowered Transmutation", onCast: { school: "transmutation", slot: true, noAttackOrSave: true, change: "level" }, steps: [], cost: { pool: "empowered-transmutation", amount: 1 } },
      { key: "thralls", name: "Undead Thralls", onCast: { spells: ["Animate Dead"], change: "level" }, steps: [] },
    ] },
  };
  const slot2 = { kind: "slot", poolId: "slot:2" as never } as const, free = { kind: "freeUse", poolId: "free-cast" as never } as const, ritual = { kind: "ritual" } as const;
  const fireball: Spell = { id: 30, revision: 1, name: "Fireball", source: "XPHB", level: 3, school: "evocation", ritual: false, concentration: false,
    castingTime: "1 action", castingUnit: "action", range: "150 feet", components: { v: true, s: true, m: true }, materialConsumed: false, duration: "Instantaneous",
    description: "", classes: [], damageTypes: ["fire"], saves: ["dex"], conditions: [], aliases: [], locallyEdited: false,
    cast: { steps: [{ targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" }, results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], half: true, amount: { dice: { base: 8, sides: 6, perLevel: 1 } } }] }] } };
  const cantrip: Spell = { ...fireball, id: 31, name: "Acid Splash", level: 0 };
  const hold: Spell = { ...fireball, id: 32, name: "Hold Person", level: 2, school: "enchantment", saves: ["wis"], damageTypes: [],
    cast: { steps: [{ targets: { who: "creatures", count: { base: 1, perLevel: 1 }, creatureTypes: ["humanoid"] }, test: { kind: "save", ability: "wis" }, results: [{ on: "landed", kind: "effect" }] }], effect: { duration: { kind: "manual" } } } };
  const friends: Spell = { ...hold, id: 33, name: "Friends", level: 0, cast: { steps: [{ targets: { who: "creatures", count: { base: 1 } }, test: { kind: "save", ability: "wis" }, results: [{ on: "landed", kind: "effect" }] }] } };
  const fly: Spell = { ...fireball, id: 34, name: "Fly", level: 3, school: "transmutation", saves: [], damageTypes: [],
    cast: { steps: [{ targets: { who: "creatures", count: { base: 1, perLevel: 1 } }, test: null, results: [{ on: "always", kind: "effect" }] }], effect: { duration: { kind: "manual" } } } };
  const disintegrate: Spell = { ...fireball, id: 35, name: "Disintegrate", level: 6, school: "transmutation", saves: ["dex"], damageTypes: ["force"] };
  const animate: Spell = { ...fireball, id: 36, name: "Animate Dead", level: 3, school: "necromancy", saves: [], damageTypes: [],
    cast: { steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }], effect: { duration: { kind: "manual" } } } };

  const offer = (spell: Spell, level: number, payment: typeof slot2 | typeof free | typeof ritual | { kind: "atWill" }) =>
    spellOptions(castOptionsOf(sheet, spell, level), spell, level, { quick: true, payment }).map(row => row.pick.use);

  // Sculpt Spells is offered on Evocation spells from another class's spell list, and on cantrips with a save.
  expect(offer(fireball, 3, slot2)).toEqual(["careful", "sculpt"]);
  expect(offer(cantrip, 0, { kind: "atWill" })).toEqual(["careful", "sculpt"]);
  // Split Enchantment (AU 6) needs a slot; ritual and free casts do not offer it. PHB 10 needs level 1+ and 1 target.
  expect(offer(hold, 2, slot2)).toEqual(["careful", "twin", "split", "split-phb"]);
  expect(offer(hold, 3, slot2)).toEqual(["careful", "twin", "split"]);
  expect(offer(hold, 2, free)).toEqual(["careful", "twin", "split-phb"]);
  expect(offer(hold, 2, ritual)).toEqual(["careful", "twin", "split-phb"]);
  expect(offer(friends, 0, { kind: "atWill" })).toEqual(["careful"]);
  // Empowered Transmutation needs a slot and no attack/save.
  expect(offer(fly, 3, slot2)).toEqual(["twin", "empower"]);
  expect(offer(fly, 3, free)).toEqual(["twin"]);
  expect(offer(disintegrate, 6, slot2)).toEqual(["careful"]);
  // Undead Thralls works on Animate Dead with both free cast and slot.
  expect(offer(animate, 3, free)).toEqual(["thralls"]);
  expect(offer(animate, 3, slot2)).toEqual(["thralls"]);

  // Sculpt limit is 1 + cast level (1 for a cantrip); Careful + Sculpt merge into one row mark with summed limit.
  const choices = castOptionsOf(sheet, fireball, 3);
  const pickOf = (use: string) => choices.find(row => row.pick.use === use)!;
  expect(changedRules(fireball.cast, [pickOf("sculpt")], 2, fireball, 3).marks).toEqual([{ mark: "careful", name: "Sculpt Spells", limit: 4 }]);
  expect(changedRules(cantrip.cast, [pickOf("sculpt")], 2, cantrip, 0).marks).toEqual([{ mark: "careful", name: "Sculpt Spells", limit: 1 }]);
  expect(changedRules(fireball.cast, [pickOf("careful"), pickOf("sculpt")], 2, fireball, 3).marks).toEqual([{ mark: "careful", name: "Protected", limit: 6 }]);

  // Twinned + Split Enchantment stack to +2 effective level while paidLevel stays 2.
  const both = [{ featureId: sorcFeat, option: sorcOpt, use: "twin" }, { featureId: wizFeat, option: wizOpt, use: "split" }];
  const castBoth = intent(sheet, { kind: "cast", casting: slot2 }, { source: { kind: "spell", sourceId: copy.sourceId, entryId: copy.id, spell: { id: hold.id, revision: 1 }, with: both } });
  const boundBoth = bindUse(sheet, castBoth, { spell: hold });
  expect(boundBoth).toMatchObject({ ok: true, use: { castLevel: 4, paidLevel: 2 } });
  expect(effectiveLevel(hold, 2, [pickOf("twin"), pickOf("split")])).toBe(4);

  // PHB Split Enchantment adds a second target on a single-target Enchantment.
  const boundPhb = bindUse(sheet, intent(sheet, { kind: "cast", casting: slot2 }, {
    source: { kind: "spell", sourceId: copy.sourceId, entryId: copy.id, spell: { id: hold.id, revision: 1 }, with: [{ featureId: wizFeat, option: wizOpt, use: "split-phb" }] },
  }), { spell: hold });
  expect(boundPhb).toMatchObject({ ok: true, use: { castLevel: 2, rules: { steps: [{ targets: { who: "creatures", count: { base: 2, perLevel: 1 } } }] } } });

  // Server/binder refuses an ineligible tick (free cast for Split AU, wrong school for Sculpt) and counter at 0 with nothing paid.
  expect(bindUse(sheet, intent(sheet, { kind: "cast", casting: free }, {
    source: { kind: "spell", sourceId: copy.sourceId, entryId: copy.id, spell: { id: hold.id, revision: 1 }, with: [{ featureId: wizFeat, option: wizOpt, use: "split" }] },
  }), { spell: hold })).toMatchObject({ ok: false, message: /Split Enchantment cannot be used/ });
  expect(bindUse(sheet, intent(sheet, { kind: "cast", casting: slot2 }, {
    source: { kind: "spell", sourceId: copy.sourceId, entryId: copy.id, spell: { id: hold.id, revision: 1 }, with: [{ featureId: wizFeat, option: wizOpt, use: "sculpt" }] },
  }), { spell: hold })).toMatchObject({ ok: false, message: /Sculpt Spells cannot be used/ });
  sheet.play.spent["split-pool" as never] = 1;
  sheet.calculated = calculatePcSheetPreview(sheet);
  expect(bindUse(sheet, intent(sheet, { kind: "cast", casting: slot2 }, {
    source: { kind: "spell", sourceId: copy.sourceId, entryId: copy.id, spell: { id: hold.id, revision: 1 }, with: [{ featureId: wizFeat, option: wizOpt, use: "split" }] },
  }), { spell: hold })).toMatchObject({ ok: false, message: /Split Enchantment takes 1/ });
});

test("Empowered, Seeking and Distant hide only where the spell is known to gain nothing", () => {
  const choice = (use: string, rule: CastOption) => ({ pick: { use }, name: use, amount: 1, payers: [], rule }) as unknown as CastChoice;
  const all = [
    choice("empowered", { group: "metamagic", beside: true, rollsDamage: true }),
    choice("seeking", { group: "metamagic", beside: true, spellAttack: true }),
    choice("distant", { group: "metamagic", notSelf: true }),
  ];
  const base: Spell = { id: 40, revision: 1, name: "Spell", source: "XPHB", origin: "imported", level: 1, school: "evocation", ritual: false, concentration: false,
    castingTime: "1 action", castingUnit: "action", range: "60 feet", components: { v: true, s: true, m: false }, materialConsumed: false, duration: "Instantaneous",
    description: "", classes: [], damageTypes: [], saves: [], conditions: [], aliases: [], locallyEdited: false, cast: { steps: [] } };
  const offered = (spell: Spell | null) => spellOptions(all, spell, spell?.level ?? 1, { quick: true }).map(row => row.pick.use);
  const mageArmor: Spell = { ...base, name: "Mage Armor", range: "Touch" };
  const mistyStep: Spell = { ...base, name: "Misty Step", range: "Self" };
  const cone: Spell = { ...base, name: "Burning Hands", range: "Self (15-foot cone)", damageTypes: ["fire"], saves: ["dex"],
    cast: { steps: [{ targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" }, results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], half: true, amount: { dice: { base: 3, sides: 6 } } }] }] } };
  const fireball: Spell = { ...cone, name: "Fireball", range: "150 feet" };
  const agathys: Spell = { ...base, name: "Armor of Agathys", range: "Self", damageTypes: ["cold"],
    cast: { steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "damage", damageTypes: ["cold"], amount: { flat: { base: 5 } } }] }] } };
  const fireBolt: Spell = { ...base, name: "Fire Bolt", range: "120 feet", attack: "ranged", damageTypes: ["fire"],
    cast: { steps: [{ targets: { who: "creatures", count: { base: 1 } }, test: { kind: "attack", reach: "ranged" }, results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 1, sides: 10 } } }] }] } };
  const bareHomebrew: Spell = { ...base, name: "Custom", source: "homebrew", origin: "homebrew", range: "" };
  const modeledHomebrew: Spell = { ...bareHomebrew, range: "Self", cast: { steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: { dice: { base: 1, sides: 8 } } }] }] } };

  expect(offered(mageArmor)).toEqual(["distant"]);
  expect(offered(mistyStep)).toEqual([]);
  expect(offered(cone)).toEqual(["empowered"]);
  expect(offered(fireball)).toEqual(["empowered", "distant"]);
  expect(offered(agathys)).toEqual([]);
  expect(offered(fireBolt)).toEqual(["empowered", "seeking", "distant"]);
  expect(offered(null)).toEqual(["empowered", "seeking", "distant"]);
  expect(offered(bareHomebrew)).toEqual(["empowered", "seeking", "distant"]);
  expect(offered(modeledHomebrew)).toEqual([]);
});

test("Sorcery Incarnate hides the one-Metamagic note only while Innate Sorcery runs, and still warns on three", () => {
  const choice = (use: string, beside?: true) => ({ pick: { use }, name: use, amount: 1, payers: [], rule: { group: "metamagic", ...(beside && { beside }) } }) as unknown as CastChoice;
  const two = [choice("subtle"), choice("distant")];
  const twoAndBeside = [...two, choice("empowered", true)];
  const three = [...two, choice("extended")];

  const base = pcCastingFixture("shadow");
  // Neither feature nor running effect: two options show the note.
  expect(twoMetamagicAllowed(base, false)).toBe(false);
  expect(twoMetamagicAllowed(base, true)).toBe(false);
  expect(combinationNote(two, twoMetamagicAllowed(base, true))).toMatch(/Normally one Metamagic option/);

  // Sorcery Incarnate present, but Innate Sorcery is not running: note stays.
  const withIncarnate: typeof base = {
    ...base,
    build: {
      ...base.build,
      features: [...base.build.features, {
        id: "incarnate" as PcFeatureId, name: "Sorcery Incarnate", category: "class", classId: base.build.classes[0].id,
        source: { name: "Sorcery Incarnate", catalogId: 25 }, choices: [], paragraphs: [],
      }],
    },
    featureCatalog: { ...base.featureCatalog, 25: { kind: "classFeature", revision: 1, origin: "imported", uses: [{ key: "innate-points", name: "Innate Sorcery", steps: [] }] } },
  };
  expect(twoMetamagicAllowed(withIncarnate, false)).toBe(false);
  expect(combinationNote(two, twoMetamagicAllowed(withIncarnate, false))).toMatch(/Normally one Metamagic option/);

  // Both present (board running flag or live calculated roll): two (and beside) show no note; three still warn.
  expect(twoMetamagicAllowed(withIncarnate, true)).toBe(true);
  expect(combinationNote(two, true)).toBeUndefined();
  expect(combinationNote(twoAndBeside, true)).toBeUndefined();
  expect(combinationNote(three, true)).toMatch(/up to two Metamagic options/i);

  const viaRoll: typeof withIncarnate = {
    ...withIncarnate,
    calculated: {
      ...withIncarnate.calculated,
      rolls: [...withIncarnate.calculated.rolls, { id: "effect:innate sorcery", source: "Innate Sorcery", to: "dc", amount: 1, running: true } as never],
    },
  };
  expect(twoMetamagicAllowed(viaRoll)).toBe(true);
});

test("secondTarget offers named-spell options on a record without steps while PHB Split Enchantment stays strict (P6C-R5)", () => {
  const choice = (use: string, rule: CastOption) => ({ pick: { use }, name: use, amount: 0, payers: [], rule }) as unknown as CastChoice;
  const words = choice("words", { spells: ["Power Word Heal", "Power Word Kill"], change: "secondTarget" });
  const splitPhb = choice("split-phb", { school: "enchantment", minLevel: 1, change: "secondTarget" });
  const pwk2014: Spell = {
    id: 90, revision: 1, name: "Power Word Kill", source: "PHB", origin: "imported", level: 9, school: "enchantment",
    ritual: false, concentration: false, castingTime: "1 action", castingUnit: "action", range: "60 feet",
    components: { v: true, s: false, m: false }, materialConsumed: false, duration: "Instantaneous",
    description: "", classes: ["Bard", "Wizard"], damageTypes: [], saves: [], conditions: [], aliases: [], locallyEdited: false,
    cast: { steps: [] },
  };
  expect(spellOptions([words, splitPhb], pwk2014, 9, { quick: true }).map(row => row.pick.use)).toEqual(["words"]);
});
