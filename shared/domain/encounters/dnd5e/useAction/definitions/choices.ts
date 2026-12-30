import { PC_SKILL_ABILITIES } from "../../pcSheet.js";
import type { UseChoice } from "../types.js";

const options = (keys: readonly string[]) =>
  keys.map(key => ({ key, label: key.replace(/\b(?!of\b)\w/g, letter => letter.toUpperCase()) }));

export const ENERGY_CHOICE: UseChoice = { label: "Damage type", options: options(["acid", "cold", "fire", "lightning", "thunder"]) };

export const ORB_CHOICE: UseChoice = { label: "Damage type", options: options(["acid", "cold", "fire", "lightning", "poison", "thunder"]) };

export const BURST_CHOICE: UseChoice = { label: "Damage type", options: options(["acid", "cold", "fire", "lightning", "poison", "psychic", "thunder"]) };

export const FIRE_SHIELD_CHOICE: UseChoice = { label: "Shield", options: options(["warm", "chill"]) };

export const ALTER_SELF_CHOICE: UseChoice = { label: "Form", options: [
  { key: "aquatic-adaptation", label: "Aquatic Adaptation" }, { key: "change-appearance", label: "Change Appearance" },
  { key: "natural-weapons", label: "Natural Weapons" },
] };

export const ABILITY_CHOICE: UseChoice = { label: "Ability", options: options(["strength", "dexterity", "intelligence", "wisdom", "charisma"]) };

export const HEX_CHOICE: UseChoice = {
  label: "Ability", options: options(["strength", "dexterity", "constitution", "intelligence", "wisdom", "charisma"]),
  reminder: ability => `Your attack hits on it add 1d6 Necrotic. It has Disadvantage on ${ability} checks. If it drops to 0 HP, a Bonus Action on a later turn can move the curse.`,
};

export const SKILL_CHOICE: UseChoice = {
  label: "Skill", options: options(Object.keys(PC_SKILL_ABILITIES)), reminder: skill => `Add 1d4 to ${skill} checks.`,
};

export const COMMAND_CHOICE: UseChoice = { label: "Command word", options: options(["approach", "drop", "flee", "grovel", "halt"]) };

export const CALM_CHOICE: UseChoice = { label: "Outcome", options: [
  { key: "suppress-charm-and-fear", label: "Suppress charm and fear" }, { key: "indifference", label: "Indifference" },
] };

export const RESISTANCE_CHOICE: UseChoice = {
  label: "Damage type",
  options: options(["acid", "bludgeoning", "cold", "fire", "lightning", "necrotic", "piercing", "poison", "radiant", "slashing", "thunder"]),
  reminder: type => `Reduce ${type} damage taken by 1d4, once per turn.`,
};
