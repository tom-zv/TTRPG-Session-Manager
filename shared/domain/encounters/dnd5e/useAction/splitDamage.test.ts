import { expect, test } from "vitest";
import type { PcFeature } from "../../../../DTO/pcSheets/types.js";
import { projectPcSheet } from "../pcSheet.js";
import { pcSpellMark } from "../pcSpellGrants.js";
import { spellDefinition } from "./definitions.js";
import { board, CLERIC, feature, mira, participant, sheetIntent, sheetSpell, spellRecord } from "./fixtures.testSupport.js";
import { damageFeatures } from "./modifiers.js";
import { reviewUse } from "./review.js";
import type { UseIntent, UseRolls } from "./types.js";

const enemy = participant(3);
const other = participant(4);

/** Mira at Cleric 11 with Flame Strike as an ordinary level choice. */
function flameStrike(rolls: Partial<Extract<UseRolls, { kind: "save" }>>, level = 5, changes: Partial<UseIntent> = {}, saved = other, features: PcFeature[] = []) {
  const spell = sheetSpell("flameStrike", "flameStrike", { availability: "preparable" });
  const components = { verbal: true, somatic: true, material: "a pinch of sulfur" };
  spell.details = { ...spell.details!, components: `V, S, M (${components.material})` };
  const { entity, build, revisions, context, play } = mira({ build: draft => {
    const [cleric] = draft.classes;
    cleric.level = 11;
    cleric.origin.applied = [pcSpellMark(spell.id, "level", 9, "classLevel")];
    draft.spellSources[0].origin = { name: "Cleric", book: "XPHB", catalogId: cleric.origin.catalogId };
    draft.spellSources[0].spells = [spell];
    draft.features.push(...features);
  } });
  const sheet = projectPcSheet({ entity, build, revisions, context, play: { ...play, preparedSpellIds: [spell.id] } });
  const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: CLERIC, spellId: spell.id }, { kind: "slot", poolId: `slot:${level}`, marked: false },
    { kind: "save", marks: [{ instanceId: 3, mark: "fail" }, { instanceId: 4, mark: "pass" }], ...rolls }, [enemy, saved]);
  const record = spellRecord("flameStrike", { components: { v: true, s: true, m: true }, material: components.material, materialConsumed: false });
  return reviewUse({ ...intent, ...changes }, { kind: "pc", sheet, evidence: { from: "record", spell: record,
    slotClass: { id: 12, kind: "class", name: "Cleric", source: "XPHB", origin: "imported" } } }, board("gm", [enemy, saved]));
}

test("two damage types keep a total each, and both are shared by the pass and the failure", () => {
  const portions = [{ amount: 21, damageType: "fire" }, { amount: 19, damageType: "radiant" }];
  expect(flameStrike({ damage: 21, others: [19] })).toMatchObject({ ok: true, preview: { status: "ready",
    outcomes: [{ effect: { portions, share: "full" } }, { effect: { portions, share: "half" } }] } });
});

test("a level 6 slot adds a die to both rolls, so a five on the second no longer fits", () => {
  expect(flameStrike({ damage: 6, others: [5] }, 5)).toMatchObject({ preview: { status: "ready" } });
  expect(flameStrike({ damage: 6, others: [5] }, 6)).toMatchObject({ preview: { issues: [{ code: "range", part: 1, message: "Enter 6 to 36 for the radiant damage (6d6)." }], outcomes: [] } });
});

test.each([[undefined], [[null]]])("a second total that is still missing (%j) is asked for before anyone is damaged", others => {
  expect(flameStrike({ damage: 21, ...(others && { others }) })).toMatchObject({ ok: true, preview: { status: "incomplete", outcomes: [] } });
});

test("an extra total or a damage type the spell never offers cannot be applied", () => {
  expect(flameStrike({ damage: 21, others: [19, 4] })).toMatchObject({ ok: true, preview: { status: "blocked", issues: [{ code: "answer" }] } });
  expect(flameStrike({ damage: 21, others: [19] }, 5, { damageType: "necrotic" })).toMatchObject({ ok: false, refusal: { code: "changed" } });
});

test("a Petrified target is left for the GM to settle", () => {
  expect(flameStrike({ damage: 21, others: [19] }, 5, {}, participant(4, { petrified: true })))
    .toMatchObject({ ok: true, preview: { status: "blocked", issues: [{ code: "answer", instanceId: 4 }] } });
});

test("a feature for Artificer spells leaves a Cleric's cast alone", () => {
  const firearm = feature("firearm", "Arcane Firearm", "When you cast an Artificer spell through the firearm, roll a d8 and add it to one of the spell's damage rolls.");
  expect(flameStrike({ damage: 21, others: [19] }, 5, {}, other, [firearm])).toMatchObject({ ok: true, preview: { status: "ready" } });
});

test("Mind Spike checks Divination and Synaptic Static checks its own school", () => {
  const { build } = mira();
  build.features.push(
    feature("divine", "Diviner", "Add extra damage to your Divination spells."),
    feature("charm", "Charmer", "Add extra damage to your Enchantment spells."),
    feature("evoke", "Evoker", "Add extra damage to your Evocation spells."),
  );
  expect(damageFeatures(build, "psychic", spellDefinition("xphb/mind-spike")!)).toEqual(["Diviner"]);
  expect(damageFeatures(build, "psychic", spellDefinition("xphb/synaptic-static")!)).toEqual(["Charmer"]);
  expect(damageFeatures(build, "necrotic", spellDefinition("xphb/destructive-wave")!)).toEqual(["Evoker"]);
});
