import type { EntityTraitDB } from "src/api/compendium/entities/dnd5e/types.js";
import type { FiveEToolsMonster } from "./types.js";
import { asNumber, asString, isRecord, unique } from "./primitives.js";
import { render5eToolsText } from "./text-renderer.js";

// Lines a stat block prints outside its traits that no stored field holds.

/** The trait that holds what a shapeshifter's form says in place of numbers. */
export const FORM_RULES = "Form Rules";

type RuleTrait = Pick<EntityTraitDB, "name" | "description">;

/** Printed defenses that name no damage type, by the upstream list they stand in. */
export interface UntypedDefenses {
  resist: string[];
  immune: string[];
  vulnerable: string[];
}

export function normalizeRuleTraits(monster: FiveEToolsMonster, untyped: UntypedDefenses): RuleTrait[] {
  return [
    ...sidekickLevel(monster),
    ...formRules(monster),
    ...defenses("Damage Vulnerabilities", untyped.vulnerable),
    ...defenses("Damage Resistances", untyped.resist),
    ...defenses("Damage Immunities", untyped.immune),
  ];
}

const defenses = (name: string, phrases: string[]): RuleTrait[] =>
  phrases.length > 0 ? [{ name, description: sentence(unique(phrases).join("; ")) }] : [];

// A sidekick prints its level where other creatures have a challenge rating. Its class is printed too,
// unless its name already says it ("Warrior").
function sidekickLevel(monster: FiveEToolsMonster): RuleTrait[] {
  const level = asNumber(monster.level);
  if (level === undefined) return [];
  const type = isRecord(monster.type) ? monster.type : {};
  const kind = type.sidekickHidden ? undefined : asString(type.sidekickType);
  const tags = Array.isArray(type.sidekickTags) ? type.sidekickTags.map(String).join(", ") : "";
  return [{ name: `Level ${level}`, description: sentence(["Sidekick", kind && `(${[kind, tags].filter(Boolean).join(", ")})`].filter(Boolean).join(" ")) }];
}

// A shapeshifter's form states rules in place of numbers: temporary hit points, scores that stay
// as they are, a type that doesn't change.
function formRules(monster: FiveEToolsMonster): RuleTrait[] {
  const special = (value: unknown) => isRecord(value) ? asString(value.special) : undefined;
  const scores = unique(["str", "dex", "con", "int", "wis", "cha"].flatMap(ability => special(monster[ability]) ?? []));
  const hp = isRecord(monster.hp) && monster.hp.isTemporary === true ? special(monster.hp) : undefined;
  const type = asString(monster.typeNote)?.replace(/^\((.*)\)$/, "$1");
  const lines = [type, hp && `Temporary Hit Points: ${hp}`, ...scores].filter((line): line is string => Boolean(line));
  return lines.length > 0 ? [{ name: FORM_RULES, description: lines.map(line => sentence(render5eToolsText(line))).join(" ") }] : [];
}

const sentence = (text: string) => {
  const capitalized = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?]$/.test(capitalized) ? capitalized : `${capitalized}.`;
};
