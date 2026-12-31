import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import { allBut, defend, WEAPON_DAMAGE } from "../../encounterEffects/spellVariants.js";
import type { ClassUses } from "./shared.js";

type RageEffect = NonNullable<FeatureUse["effect"]>;
/** The damage it adds stands on the sheet. Whether it goes on at the end of a turn is the table's to say. */
const rage = (key: string, minutes: number, reminders: RageEffect["reminders"], more: Pick<FeatureUse, "replaces" | "note"> & Pick<RageEffect, "endsWhen"> = {}): FeatureUse => {
  const { replaces, note = "Not in Heavy armor.", ...ends } = more;
  return {
    key, name: "Rage", timing: "bonus action", cost: { pool: "rages", amount: 1 }, endsConcentration: true, ...(replaces && { replaces }), note,
    steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }],
    effect: { duration: { kind: "minutes", count: minutes, anchor: "source", boundary: "end" }, ...defend({ resist: WEAPON_DAMAGE }), ...ends, reminders },
  };
};
const RAGE = "Strength attacks add the Rage Damage. Advantage on Strength checks and saves. No spells and no Concentration.";
const OLD_RAGE = "Outside Heavy armor: melee weapon attacks with Strength add the Rage Damage, Advantage on Strength checks and saves, and the Resistance. In any armor: no spells and no Concentration.";
const OLD_NOTE = "In Heavy armor its benefits, the Resistance too, do not count.";

export const barbarian: ClassUses = {
  "classFeature:rage|barbarian|xphb|1|xphb": [rage("rage", 10, [
    { context: "active", text: `${RAGE} Ends in Heavy armor.` },
    { context: "end", text: "Rage ends now unless this turn you made an attack roll against an enemy, made an enemy roll a save or used a Bonus Action to keep it up. The turn it began does not count." },
  ], { endsWhen: ["sourceIncapacitated"] })],
  // It asks for nothing any more, and only losing consciousness ends it.
  "classFeature:persistent rage|barbarian|xphb|15|xphb": [rage("rage-15", 10, [
    { context: "active", text: `${RAGE} Ends in Heavy armor or when Unconscious.` }], { replaces: "rage" })],
  "classFeature:rage|barbarian|phb|1|phb": [rage("rage", 1, [
    { context: "active", text: `${OLD_RAGE} Ends when Unconscious.` },
    { context: "end", text: "Rage ends now unless you attacked a hostile creature or took damage since your last turn." },
  ], { note: OLD_NOTE })],
  "classFeature:persistent rage|barbarian|phb|15|phb": [rage("rage-15", 1, [
    { context: "active", text: `${OLD_RAGE} Ends when Unconscious.` }], { replaces: "rage", note: OLD_NOTE })],
  "subclassFeature:rage of the wilds|barbarian|xphb|wild heart|xphb|3|xphb": [{
    key: "wilds", name: "Rage of the Wilds", with: "rage",
    steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }],
    effect: { duration: { kind: "manual" }, variants: [
      { key: "bear", name: "Bear", rules: defend({ resist: allBut("force", "necrotic", "psychic", "radiant") }) },
      { key: "eagle", name: "Eagle", rules: { reminders: [{ context: "active", text: "Disengage and Dash with the Bonus Action that starts the Rage, and again with any later one." }] } },
      { key: "wolf", name: "Wolf", rules: { reminders: [{ context: "active", text: "Allies have Advantage on attack rolls against your enemies within 5 feet of you." }] } },
    ] },
  }],
};
