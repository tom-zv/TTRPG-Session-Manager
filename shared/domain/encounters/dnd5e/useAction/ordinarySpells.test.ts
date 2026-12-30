import { expect, test } from "vitest";
import { spellDefinition } from "./definitions.js";
import { CLERIC, feature, mira, spellRecord, WIZARD } from "./fixtures.testSupport.js";
import { damageFeatures } from "./modifiers.js";
import { bindPcUse, pcUseOffer } from "./sheet.js";

test("Spells that deal the same damage type check modifiers from their own school", () => {
  const { build } = mira();
  build.features.push(
    feature("conjure", "Conjurer", "Add extra damage to your Conjuration spells."),
    feature("evoke", "Evoker", "Add extra damage to your Evocation spells."),
    feature("necromancy", "Necromancer", "Add extra damage to your Necromancy spells."),
    feature("force", "Force bonus", "Your spells deal extra Force damage."),
  );
  expect(damageFeatures(build, "necrotic", spellDefinition("xphb/arms-of-hadar")!)).toEqual(["Conjurer"]);
  expect(damageFeatures(build, "necrotic", spellDefinition("xphb/inflict-wounds")!)).toEqual(["Necromancer"]);
  expect(damageFeatures(build, "force", spellDefinition("xphb/conjure-barrage")!)).toEqual(["Conjurer", "Force bonus"]);
  expect(damageFeatures(build, "force", spellDefinition("xphb/eldritch-blast")!)).toEqual(["Evoker", "Force bonus"]);
});

test.each([0, 4])("an Artificer must cast on the sheet first, even with %i slots spent", spent => {
  const sheet = mira({ spent: { "slot:1": spent }, build: build => {
    build.classes[0].origin = { name: "Artificer", book: "EFA", catalogId: 1, choices: [] };
  } });
  const source = { kind: "pcSpell", sourceId: CLERIC, spellId: sheet.build.spellSources[0].spells[0].id } as const;
  const evidence = { from: "record", spell: spellRecord("cure") } as const;
  const offer = pcUseOffer(sheet, source, { from: "sheet" });
  if ("code" in offer) throw new Error(offer.message);
  expect(offer.coverage).toMatchObject({ status: "assisted", byHand: [expect.stringMatching(/focus/)] });
  expect(offer.payments.find(option => option.payment.poolId === "slot:1")).toMatchObject({ available: false, current: 4 - spent });
  const payment = { kind: "slot", poolId: "slot:1", marked: false } as const;
  expect(bindPcUse(sheet, source, payment, evidence)).toMatchObject({ ok: false, refusal: { code: "modified" } });
  expect(bindPcUse(sheet, source, { ...payment, marked: true }, evidence)).toMatchObject({
    ok: true, use: { sheet: { kind: "alreadyMarked", poolId: "slot:1" } },
  });
  const other = { ...source, sourceId: WIZARD, spellId: sheet.build.spellSources[1].spells[0].id };
  expect(bindPcUse(sheet, other, { ...payment, poolId: "slot:2" }, evidence)).toMatchObject({ ok: true, use: { sheet: { kind: "command" } } });
});

test("an earlier mark cannot turn a grant without slot rights into a slot cast", () => {
  const sheet = mira({ build: build => { build.spellSources[0].spells[0].withSlot = false; } });
  const source = { kind: "pcSpell", sourceId: CLERIC, spellId: sheet.build.spellSources[0].spells[0].id } as const;
  expect(pcUseOffer(sheet, source, { from: "sheet" })).toMatchObject({ code: "resource" });
  expect(bindPcUse(sheet, source, { kind: "slot", poolId: "slot:1", marked: true },
    { from: "record", spell: spellRecord("cure") })).toMatchObject({ ok: false, refusal: { code: "resource" } });
});

test("Thorn Whip and Vicious Mockery check their own schools and Ray of Frost checks Cold", () => {
  const { build } = mira();
  build.features.push(
    feature("thorn", "Thorns", "Add extra damage to your Transmutation spells."),
    feature("mock", "Mockery", "Add extra damage to your Enchantment spells."),
    feature("cold", "Cold bonus", "Your spells deal extra Cold damage."),
    feature("evoke", "Evoker", "Add extra damage to your Evocation spells."),
  );
  expect(damageFeatures(build, "piercing", spellDefinition("xphb/thorn-whip")!)).toEqual(["Thorns"]);
  expect(damageFeatures(build, "psychic", spellDefinition("xphb/vicious-mockery")!)).toEqual(["Mockery"]);
  expect(damageFeatures(build, "cold", spellDefinition("xphb/ray-of-frost")!)).toEqual(["Cold bonus", "Evoker"]);
});

test("a melee hit rider matters to Thorn Whip and Chill Touch, without ruling out ranged cantrips", () => {
  const { build } = mira();
  build.features.push(feature("melee", "Heavy hit", "When you hit with a melee attack, deal extra damage."));
  expect(damageFeatures(build, "piercing", spellDefinition("xphb/thorn-whip")!)).toEqual(["Heavy hit"]);
  expect(damageFeatures(build, "necrotic", spellDefinition("xphb/chill-touch")!)).toEqual(["Heavy hit"]);
  expect(damageFeatures(build, "cold", spellDefinition("xphb/ray-of-frost")!)).toEqual([]);
});
