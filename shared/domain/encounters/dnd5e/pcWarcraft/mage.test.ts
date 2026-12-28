import { describe, expect, test } from "vitest";
import type { PcFeatureId, PcSheet, PcSheetCommand, PcSpellId } from "shared/DTO/pcSheets/types.js";
import type { MageAction } from "shared/DTO/pcSheets/warcraft.js";
import { pcCastingFixture } from "../pcCastingFixtures.testSupport.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { projectPcSheet, reconcilePcPlayState } from "../pcSheet.js";
import { WARCRAFT_MARK } from "./identity.js";
import { clearcastingTrigger, lastMageSpell } from "./mage.js";
import { mageElements } from "./mageDamage.js";

function sorcerer() {
  const { build, entity, context, play } = pcCastingFixture("shadow");
  const source = build.spellSources[0];
  for (const id of ["clearcasting", "frost", "streak"]) build.features.push({
    id: id as PcFeatureId, name: id, category: "feat", choices: [], paragraphs: [],
    source: { name: id, applied: [WARCRAFT_MARK + id] },
  });
  for (const [name, damage] of [["Fire Bolt", "fire"], ["Ray of Frost", "cold"], ["Eldritch Blast", "force"]] as const) {
    source.spells.push({ id: name as PcSpellId, source: "XPHB", availability: "learned", level: 0, name,
      magic: { school: "evocation", castingUnit: "action", damage: [damage], attack: true } });
  }
  context.capabilities.commands.push("warcraft");
  return projectPcSheet({ build, entity, context, play });
}

function command(sheet: PcSheet, request: PcSheetCommand) {
  const result = applyPcSheetCommand(sheet, request, { rollDie: sides => sides - 1 });
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  return projectPcSheet({ entity: sheet.entity, context: sheet.context, build: sheet.build,
    revisions: result.revisions, play: result.change.play ?? sheet.play });
}
const cast = (sheet: PcSheet, spell: string) => command(sheet, {
  kind: "cast", sourceId: sheet.build.spellSources[0].id, spellId: spell as PcSpellId,
  expected: sheet.revisions, payment: { kind: "atWill" },
});
const resolve = (sheet: PcSheet, action: MageAction) => command(sheet, {
  kind: "warcraft", expected: sheet.revisions, action: { kind: "mage", action },
});

describe("WoW General feats on a caster without a Wizard class", () => {
  test("Force Adept is elective, before Resistance and Vulnerability, and cannot be reused on a different spell", () => {
    const sheet = cast(sorcerer(), "Eldritch Blast");
    const attack = { kind: "damage", element: "force", amount: 9, at: sheet.play.mageCast!.at, resistant: true, vulnerable: true } as const;
    expect(clearcastingTrigger(sheet)?.name).toBe("Eldritch Blast");
    expect(resolve(sheet, attack).play.mage?.damage?.total).toBe(8);
    expect(resolve(sheet, { ...attack, ones: 3 }).play.mage?.damage?.total).toBe(12);
    expect(() => resolve(sheet, { ...attack, ones: 10 })).toThrow();
    expect(() => resolve(cast(sheet, "Fire Bolt"), attack)).toThrow();
    const replaced = { ...sheet, play: { ...sheet.play, mageCast: { ...sheet.play.mageCast!, replaced: "cold" } } };
    expect(mageElements(replaced)).toEqual(["cold"]);
    expect(() => resolve(replaced, attack)).toThrow();
  });

  test("Frostbite adds proficiency d4s only on actual Cold damage against a Restrained target", () => {
    const sheet = cast(sorcerer(), "Ray of Frost");
    const cold = { kind: "damage", element: "cold", amount: 11, resistant: true } as const;
    const direct = { ...cold, at: sheet.play.mageCast!.at };
    expect(resolve(sheet, direct).play.mage?.damage).toMatchObject({ total: 11, ignored: true });
    expect(resolve(sheet, { ...direct, restrained: true }).play.mage?.damage).toMatchObject({ total: 20, frostbite: [3, 3, 3] });
    const immune = resolve(sheet, { ...direct, restrained: true, immune: true }).play.mage?.damage;
    expect(immune?.total).toBe(0);
    expect(immune?.frostbite).toBeUndefined();
    expect(resolve(sheet, { ...cold, restrained: true }).play.mage?.damage?.total).toBe(10);
    expect(resolve(sheet, { ...cold, restrained: true, amount: 1 }).play.mage?.damage?.total).toBe(0);
    expect(() => resolve(sheet, cold)).toThrow();
  });

  test("Hot Streak tracks each creature and the hazard itself neither bypasses Resistance nor stokes itself", () => {
    const sheet = cast(sorcerer(), "Fire Bolt");
    const hit = { kind: "damage", element: "fire", amount: 5, resistant: true, target: "Wolf" } as const;
    expect(() => resolve(sheet, hit)).toThrow();
    const ignite = { ...hit, at: sheet.play.mageCast!.at };
    expect(resolve(sheet, { ...ignite, immune: true }).play.mage?.burning).toBeUndefined();
    const one = resolve(sheet, ignite);
    expect(one.play.mage?.damage).toMatchObject({ total: 5, ignored: true });
    const two = resolve(one, { ...hit, target: "  WOLF " });
    expect(two.play.mage?.damage?.total).toBe(2);
    const both = resolve(two, { ...hit, target: "Ogre", burning: 3 });
    const tick = resolve(both, { kind: "tick", target: "Wolf", resistant: true });
    expect(tick.play.mage).toMatchObject({ damage: { total: 3, burning: [3, 3] },
      burning: [{ target: "Wolf", dice: 2 }, { target: "Ogre", dice: 4 }] });
    expect(resolve(tick, { kind: "extinguish", target: "Wolf" }).play.mage?.burning).toEqual([{ target: "Ogre", dice: 4 }]);
  });

  test("losing a feat or its printing retires the exact trigger and never grants it to a namesake", () => {
    const castAt = cast(sorcerer(), "Fire Bolt");
    const sheet = resolve(castAt, { kind: "damage", at: castAt.play.mageCast!.at, amount: 7, element: "fire", target: "Boar" });
    const { build, play } = sheet;
    const printing = structuredClone(build);
    printing.spellSources[0].spells.find(row => row.name === "Fire Bolt")!.spellId = 51;
    expect(reconcilePcPlayState(printing, play).mageCast).toBeUndefined();
    const level = structuredClone(build);
    level.classes[0].level = 3;
    expect(reconcilePcPlayState(level, play).mageCast).toBeUndefined();
    build.features.filter(row => row.category === "feat").forEach(row => { row.source = { name: "Clearcasting" }; });
    const lost = reconcilePcPlayState(build, play);
    expect(lastMageSpell({ ...sheet, play: lost })).toBeUndefined();
    expect(lost.mage).toBeUndefined();
    expect(() => resolve(sheet, { kind: "tick", target: "Boar" })).toThrow();
  });
});
