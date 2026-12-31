import type { PcCatalogFeatureValue, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import { disciplines, monkPrintings, type PcMonkRule } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";
import { disciplineLevels, disciplineSlot, disciplineSwap } from "shared/domain/encounters/dnd5e/pcMonk/disciplineChanges.js";
import { pcTrainingKey } from "shared/domain/encounters/dnd5e/pcTraining.js";
import type { PcCatalogImportRow } from "./pc-catalog-converter.js";
import type { WeaponPools } from "./trainingGrants.js";

const printings = monkPrintings();

// XGE p. 34. The 2024 printing decides the properties of a reprinted weapon.
// Older, still-listed types retain their own. Longbow is the express exception to Heavy.
function kenseiWeapons(pools: WeaponPools, range?: "melee" | "ranged"): PcCatalogValue[] {
  const weapons = new Map<string, PcCatalogValue>();
  for (const weapon of [...pools["2014"], ...pools["2024"]]) {
    const key = pcTrainingKey(weapon.name);
    if (!weapon.range || (range && weapon.range !== range) || (!weapon.linked && weapon.source !== "PHB")) continue;
    if (key !== "longbow" && (weapon.properties.includes("H") || weapon.properties.includes("S"))) {
      weapons.delete(key);
      continue;
    }
    weapons.set(key, { value: `weapon:${key}`, label: weapon.name, category: "weapon",
      ...(weapon.linked ? { item: { name: weapon.name, source: weapon.source } } : {}) });
  }
  const firearms = new Set([...pools["2014"], ...pools["2024"]].filter(weapon => weapon.firearm).map(weapon => weapon.name));
  return [...weapons.values()].sort((a, b) => Number(firearms.has(a.label)) - Number(firearms.has(b.label)) || a.label.localeCompare(b.label));
}

const dice = (level: number, count: number, plus?: "wis" | "dex" | "proficiency"): PcCatalogFeatureValue =>
  ({ kind: "dice", by: "classLevel", facesFrom: "martialArts", steps: [{ level, count }], ...(plus ? { plus } : {}) });
const dc: PcCatalogFeatureValue = { kind: "dc", abilities: ["wis"] };
const revival: PcCatalogFeatureValue = { kind: "dice", by: "classLevel", steps: [{ level: 17, count: 4, faces: 10 }], plus: "wis" };
const values: Partial<Record<PcMonkRule, PcCatalogFeatureValue[]>> = {
  deflect: [{ ...dice(3, 2, "dex"), label: "Redirect" }, dc], stun: [dc], attune: [dc], burst: [dice(6, 3), dc],
  technique: [dc], whole: [dice(6, 1, "wis")], palm: [dc],
  healing: [dice(3, 1, "wis")], harm: [dice(3, 1, "wis")], revive: [revival],
  oldHealing: [dice(3, 1, "wis")], oldHarm: [dice(3, 1, "wis")], oldRevive: [revival],
  arms: [dice(3, 2), dc], blade: [{ ...dice(6, 1), label: "Deft Strike" }], reaping: [dc], longDeath: [dc],
  bolt: [dice(3, 1, "dex")], arc: [dc], sunburst: [dc], quickened: [dice(4, 1, "proficiency")],
  oldTechnique: [dc], oldPalm: [dc], wyrm: [dc], ascendant: [dc], focused: [dc], frenzy: [dc],
  heightened: [{ ...dice(10, 2), label: "Patient Defense" }], healingFlurry: [dice(11, 1, "wis")], epitome: [dice(17, 1)],
};

export function applyMonkRules(row: PcCatalogImportRow, weapons: WeaponPools): void {
  const rule = printings.get(row.key);
  if (!rule) return;
  const { metadata, choices } = row.content;
  metadata.monkRule = rule;
  if (Object.hasOwn(disciplines, rule)) {
    const { level } = disciplines[rule as keyof typeof disciplines];
    for (const spell of metadata.spellSuggestions ?? []) if (spell.spellGrant?.levelBasis === "classLevel") spell.level = level;
  }
  if (rule === "four") {
    // Keep earlier answers for Undo. Each new discipline can optionally replace one prior pick.
    for (const level of disciplineLevels) {
      const id = disciplineSwap(level);
      const slots = [0, ...disciplineLevels.filter(value => value < level)];
      (metadata.groups ??= []).push({
        id, label: "Exchange an earlier discipline", level, alternatives: [
          { id: "keep", label: "Keep my disciplines", textOnly: true },
          ...slots.map(slot => ({ id: String(slot), label: "Replace " + disciplineSlot(slot) })),
        ],
      });
      for (const slot of slots) choices.push({
        kind: "optionalFeature", key: id + "-" + slot, label: "Replacement discipline", count: 1, level,
        filter: { families: ["ED"] }, branch: { groupId: id, alternativeId: String(slot) },
      });
    }
  }
  const given = values[rule];
  if (given && !metadata.featureValues) metadata.featureValues = given;

  // Keep each new choice with its own award so level undo releases just its training.
  const weapon = (key: string, label: string, range?: "melee" | "ranged") => {
    const offers = kenseiWeapons(weapons, range);
    if (offers.length) choices.push({ key: `kensei-${key}`, label, kind: "proficiency", count: 1, values: offers,
      ...(range === "melee" ? {} : { allowances: [{ text: "Choose firearms only if your GM allows them." }] }) });
  };
  if (rule === "kenseiWeapons") {
    weapon("melee", "Melee Kensei weapon", "melee");
    weapon("ranged", "Ranged Kensei weapon", "ranged");
    choices.push({ key: "way-of-the-brush", label: "Way of the Brush", kind: "proficiency", count: 1,
      values: ["Calligrapher's Supplies", "Painter's Supplies"].map(label => ({
        category: "tool", value: `tool:${pcTrainingKey(label)}`, label, item: { name: label, source: "XPHB" },
      })) });
  } else if (rule === "blade" || rule === "sharpen" || rule === "accuracy") {
    weapon(String(row.level), "Additional Kensei weapon");
  }
}

// These older grants pay on the Monk taking them. The common pool resolver already maps Ki to Focus.
// Long Death, Sharpen, Searing Arc and Focused Aim ask how much at use, never a fixed one-click charge.
const ki: Partial<Record<PcMonkRule, number>> = {
  masteryDeath: 1, arms: 1, visage: 1, awakened: 5, oldHarm: 1, oldHealing: 1, oldRevive: 5,
  oldRedirect: 1, luck: 2, quickened: 2,
};
export function applyMonkCost(row: PcCatalogImportRow): boolean {
  const { metadata } = row.content;
  const rule = metadata.monkRule;
  if (!rule) return false;
  const amount = ki[rule];
  if (amount) metadata.consumes = [{ resourceKey: "ki-points", amount }];
  return !!amount || ["longDeath", "sharpen", "arc", "aim", "deflect"].includes(rule);
}
