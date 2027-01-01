import { PALADIN_ELEMENTS, type PaladinElement, type PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcBuild, PcCalculatedSheet, PcPlayState, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { PcGrantedEffects } from "../pcSheet.js";
import { DAMAGE_TYPES } from "../entityValidation.js";
import { currentPaladinState, incapacitated, paladinConditions, type PaladinConditions } from "./state.js";
import { paladinOf, type Paladin } from "./traits.js";

export function auraElement(paladin: Paladin, state: PaladinState): PaladinElement | undefined {
  const feature = paladin.traits.shielding;
  if (!feature) return;
  const picked = feature.choices.find(entry => entry.key === "branch.elemental-shielding")?.selections[0]?.key;
  return state.element ?? PALADIN_ELEMENTS.find(entry => entry === picked);
}

export const auraRadius = ({ traits }: Paladin) => traits.expansion ? 30 : 10;
export const auraActive = (paladin: Paladin, sheet: PcSheet) => !!paladin.traits.protection && !incapacitated(paladinConditions(sheet));

/** Applied to the in-memory sheet calculation. A sleeping PC's permanent stat block stays intact. */
export function applyPaladinAuras(build: PcBuild, conditions: PaladinConditions, effects: PcGrantedEffects) {
  const paladin = paladinOf(build);
  if (!paladin) return;
  const active = !incapacitated(conditions);
  for (const change of effects.changes ?? []) change.rows = change.rows.flatMap(row => {
    if (row.to !== "save" && row.to !== "initiative") return [row];
    const trait = row.rule === "aura-of-protection" ? "protection" : row.rule === "aura-of-the-sentinel" ? "sentinelAura" : undefined;
    if (!trait) return [row];
    return active && paladin.traits[trait] ? [{ ...row, reach: auraRadius(paladin) }] : [];
  });
}

// The importer labels granted defenses with this restriction. Leave identical damage types from items and other sources in place.
const PALADIN_AURA_NOTE = "In your Aura of Protection, inactive while Incapacitated";
const redemption = "Emissary of Redemption · From other creatures still under its protection";

/** Name a single all-damage effect once in Play. Keep individual types in the board's damage calculation. */
export function paladinDefenseSummary(entries: PcCalculatedSheet["defenses"]["resist"]) {
  const matches = (entry: typeof entries[number]) => !entry.rowId && entry.note === redemption;
  const values = new Set(entries.filter(matches).map(row => row.value));
  return DAMAGE_TYPES.every(value => values.has(value))
    ? [...entries.filter(entry => !matches(entry)), { value: "All damage", note: redemption }] : entries;
}

export function paladinDefenses(defenses: PcCalculatedSheet["defenses"], build: PcBuild, play: PcPlayState, conditions?: PaladinConditions) {
  if (!conditions) return defenses;
  const paladin = paladinOf(build);
  if (!paladin) return defenses;
  const active = paladin.traits.protection && !incapacitated(conditions);
  const element = auraElement(paladin, currentPaladinState(play, paladin));
  const inAura = (entry: { note?: string; rowId?: string }) => !entry.rowId && entry.note === PALADIN_AURA_NOTE;
  const resist = defenses.resist.flatMap(entry => {
    if (!inAura(entry) || !paladin.traits.shielding && !paladin.traits.warding && !paladin.traits.deathly) return [entry];
    if (!active || paladin.traits.shielding) return [];
    return [{ value: entry.value, sourceLabel: paladin.traits.deathly ? "Aura of Deathly Endurance" : "Aura of Warding" }];
  });
  if (active && element) resist.push({ value: element, sourceLabel: "Aura of Elemental Shielding" });
  if (paladin.traits.emissary) {
    // Damage resolution groups by exact type. "All" would never match a fire or radiant portion.
    for (const value of DAMAGE_TYPES) resist.push({ value, note: redemption });
  }
  return { ...defenses, resist, conditionImmune: defenses.conditionImmune.filter(entry => active || !inAura(entry)) };
}
