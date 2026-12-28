import { PALADIN_ELEMENTS, type PaladinElement, type PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcBuild, PcCalculatedSheet, PcPlayState, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { PcGrantedEffects } from "../pcSheet.js";
import { DAMAGE_TYPES } from "../entityValidation.js";
import { currentPaladinState, incapacitated, paladinConditions, type PaladinConditions } from "./state.js";
import { paladinOf, type Paladin } from "./traits.js";
import { paladinMagic } from "./casting.js";
import { activeSpellAura } from "./spellAuras.js";

export function auraElement(paladin: Paladin, state: PaladinState): PaladinElement | undefined {
  const feature = paladin.traits.shielding;
  if (!feature) return;
  const picked = feature.choices.find(entry => entry.key === "branch.elemental-shielding")?.selections[0]?.key;
  return state.element ?? PALADIN_ELEMENTS.find(entry => entry === picked);
}

export const auraRadius = ({ traits }: Paladin) => traits.expansion ? 30 : 10;
export const auraActive = (paladin: Paladin, sheet: PcSheet) => !!paladin.traits.protection && !incapacitated(paladinConditions(sheet));

export function paladinAttackCount<T extends Pick<PcCalculatedSheet, "attacksPerAction">>(
  attacks: T, build: PcBuild, play: PcPlayState, conditions?: PaladinConditions,
) {
  if (!conditions || !play.paladin?.effects?.invincible) return attacks;
  const paladin = paladinOf(build);
  return paladin?.traits.invincible && paladin.entry.id === play.paladin.owner
    ? { ...attacks, attacksPerAction: attacks.attacksPerAction + 1 } : attacks;
}

export function paladinSpeeds(speeds: PcCalculatedSheet["speeds"], build: PcBuild, play: PcPlayState, conditions?: PaladinConditions) {
  if (!conditions || !(play.paladin?.effects?.scion || play.paladin?.effects?.angel)) return speeds;
  const paladin = paladinOf(build);
  if (!paladin) return speeds;
  const { effects } = currentPaladinState(play, paladin);
  return effects?.scion && paladin.traits.scion || effects?.angel && paladin.traits.angel
    ? { ...speeds, fly: Math.max(speeds.fly ?? 0, 60) } : speeds;
}

/** Applied to the in-memory sheet calculation. A sleeping PC's permanent stat block stays intact. */
export function applyPaladinAuras(build: PcBuild, play: PcPlayState, conditions: PaladinConditions, effects: PcGrantedEffects) {
  const paladin = paladinOf(build);
  if (!paladin) return 0;
  const state = currentPaladinState(play, paladin);
  const inactive = incapacitated(conditions);
  if (effects.bonuses) {
    effects.bonuses = effects.bonuses.filter(bonus => {
      if (bonus.id === "aura-of-protection") return !!paladin.traits.protection && !inactive && !state.protection;
      if (bonus.id === "aura-of-the-sentinel") return !!paladin.traits.sentinelAura && !inactive;
      return true;
    });
    if (state.protection && paladin.traits.protection) effects.bonuses.push({
      id: "aura-of-protection", source: state.protection.name, value: "flat", amount: state.protection.bonus, to: ["saves"],
    });
  }
  if (state.effects?.peace && paladin.traits.peace) {
    (effects.bonuses ??= []).push({ id: "emissary-of-peace", source: "Emissary of Peace", value: "flat", amount: 5, to: ["skill.persuasion"] });
  }
  if (state.effects?.smiteProtection && paladin.traits.smiteProtection && paladin.traits.protection && !inactive) {
    (effects.bonuses ??= []).push({ id: "half-cover", source: "Smite of Protection", value: "flat", amount: 2, to: ["save.dex"] });
    return 2;
  }
  return 0;
}

// The importer labels granted defenses with this restriction. Leave identical damage types from items and other sources in place.
export const PALADIN_AURA_NOTE = "In your Aura of Protection, inactive while Incapacitated";
const redemption = "Emissary of Redemption · From other creatures still under its protection";

/** Name a single all-damage effect once in Play. Keep individual types in the board's damage calculation. */
export function paladinDefenseSummary(entries: PcCalculatedSheet["defenses"]["resist"]) {
  for (const label of [redemption, "Divine Shield", "Invincible Conqueror"]) {
    const matches = (entry: typeof entries[number]) => !entry.rowId && (entry.note ?? entry.sourceLabel) === label;
    const values = new Set(entries.filter(matches).map(row => row.value));
    if (DAMAGE_TYPES.every(value => values.has(value))) {
      const detail = label === redemption ? { note: label } : { sourceLabel: label };
      entries = [...entries.filter(entry => !matches(entry)), { value: "All damage", ...detail }];
    }
  }
  return entries;
}

export function divineShieldActive(build: PcBuild, play: PcPlayState) {
  if (!play.paladin?.spells?.some(row => row.name === "Divine Shield")) return false;
  const paladin = paladinOf(build);
  return !!paladin?.traits.casting && paladin.entry.id === play.paladin.owner;
}

export function paladinDefenses(defenses: PcCalculatedSheet["defenses"], build: PcBuild, play: PcPlayState, conditions?: PaladinConditions) {
  if (!conditions) return defenses;
  const paladin = paladinOf(build);
  if (!paladin) return defenses;
  const active = paladin.traits.protection && !incapacitated(conditions);
  const state = currentPaladinState(play, paladin);
  const element = auraElement(paladin, state);
  const inAura = (entry: { note?: string; rowId?: string }) => !entry.rowId && entry.note === PALADIN_AURA_NOTE;
  const resist = defenses.resist.flatMap(entry => {
    if (!inAura(entry) || !paladin.traits.shielding && !paladin.traits.warding && !paladin.traits.deathly) return [entry];
    if (!active || paladin.traits.shielding) return [];
    return [{ value: entry.value, sourceLabel: paladin.traits.deathly ? "Aura of Deathly Endurance" : "Aura of Warding" }];
  });
  if (active && element) resist.push({ value: element, sourceLabel: "Aura of Elemental Shielding" });
  const spell = !incapacitated(conditions) && activeSpellAura(state);
  if (spell && (spell.name === "Aura of Life" || spell.name === "Aura of Purity")) {
    const value = spell.name === "Aura of Life" ? "necrotic" : "poison";
    if (!resist.some(entry => entry.value === value && !entry.note)) resist.push({ value, sourceLabel: spell.name });
  }
  const conditionImmune = defenses.conditionImmune.filter(entry => active || !inAura(entry));
  // Damage resolution groups by exact type. "All" would never match a fire or radiant portion.
  if (state.effects?.invincible && paladin.traits.invincible) {
    for (const value of DAMAGE_TYPES) resist.push({ value, sourceLabel: "Invincible Conqueror" });
  }
  if (paladin.traits.emissary) {
    for (const value of DAMAGE_TYPES) resist.push({ value, note: redemption });
  }
  if (state.effects?.exalted && paladin.traits.exalted && !incapacitated(conditions)) {
    for (const value of ["bludgeoning", "piercing", "slashing"]) resist.push({ value, note: "Exalted Champion · nonmagical weapons" });
  }
  if (state.effects?.djinni && paladin.traits.djinni) {
    const sourceLabel = "Djinni's Escape";
    for (const value of ["bludgeoning", "piercing", "slashing"]) resist.push({ value, sourceLabel });
    for (const value of ["grappled", "prone", "restrained"]) conditionImmune.push({ value, sourceLabel });
  }
  const immune = divineShieldActive(build, play)
    ? [...defenses.immune, ...DAMAGE_TYPES.map(value => ({ value, sourceLabel: "Divine Shield" }))] : defenses.immune;
  return { ...defenses, resist, immune, conditionImmune };
}

export interface AuraRecipient {
  role: "self" | "ally" | "enemy" | "other";
  feet: number;
  totalCover?: boolean;
  frightenedOfYou?: boolean;
  fiendOrUndead?: boolean;
  chosen?: boolean;
  bloodied?: boolean;
  otherAura?: boolean;
  startsAtZero?: boolean;
  savedForHalf?: boolean;
  sameSpell?: boolean;
}

/** The player supplies the facts on the map. Report what actually applies to that creature at this distance. */
export function auraFor(sheet: PcSheet, paladin: Paladin, target: AuraRecipient): string[] {
  const state = currentPaladinState(sheet.play, paladin);
  const { traits } = paladin;
  const effects = state.effects;
  const self = target.role === "self";
  const ally = target.role === "ally";
  const enemy = target.role === "enemy";
  const cha = sheet.calculated.abilities.cha.modifier;
  const pb = sheet.calculated.proficiency;
  const bonus = Math.max(1, cha);
  const inside = self || target.feet <= auraRadius(paladin);
  const able = !incapacitated(paladinConditions(sheet));
  const results: string[] = [];
  const spell = activeSpellAura(state);
  if (spell && able && (self || ally && !target.totalCover && target.feet <= 30)) {
    if (target.sameSpell) results.push(`${spell.name} · Use one casting only`);
    else if (spell.name === "Aura of Life") {
      const resisted = inside && traits.protection && (traits.warding || traits.deathly);
      results.push(`Aura of Life · ${resisted ? "" : "Resist necrotic damage. "}Maximum HP cannot be reduced.`);
      if (ally && target.startsAtZero) results.push("Ally regains 1 HP at turn start");
    } else if (spell.name === "Circle of Power") {
      results.push("Circle of Power · Advantage on saves against spells and magical effects");
      if (target.savedForHalf) results.push("Take no damage on this successful save for half");
    } else results.push(`${spell.name} · ${spell.detail}`);
  }
  if (effects?.exalted && able && (self || ally && target.feet <= 30)) {
    results.push(ally ? "Advantage on Wisdom and death saves" : "Advantage on Wisdom saves");
  }
  if (effects?.dread && (self || target.feet <= 30)) {
    results.push("Bright light becomes dim");
    if (self || target.chosen) results.push("Attackers relying on sight have disadvantage against this creature");
    if (enemy && target.frightenedOfYou) results.push("4d10 psychic damage at turn start");
  }
  if (inside && traits.hate && (self || target.fiendOrUndead)) results.push(`+${bonus} melee weapon damage (one Aura of Hate only)`);
  if (inside && able && traits.sentinelAura && (self || target.chosen)) results.push(`+${pb} initiative unless already adding proficiency`);
  if (self && traits.alacrity) results.push("+10 ft. Speed");
  if (inside && able && !target.totalCover && target.frightenedOfYou && traits.conquestAura) {
    results.push(`Speed 0, ${Math.floor(paladin.entry.level / 2)} psychic damage at turn start`);
  }
  if (!inside || !able || !traits.protection || (!self && target.totalCover)) return results;
  if (ally || self) {
    if (effects?.deliverance || effects?.nimbus) results.push("Bright light · Sunlight");
    if (self && effects?.nimbus) results.push("Advantage on saves against Fiends and Undead");
    if (self && state.protection) results.push(`+${state.protection.bonus} saves from ${state.protection.name}`);
    else if (!target.otherAura) results.push(`+${bonus} saving throws`);
    if (traits.courage) results.push("Immune to Frightened, suppress existing fear");
    if (traits.devotionAura) results.push("Immune to Charmed, suppress existing charm");
    if (traits.deathly) results.push("Resist cold, necrotic and psychic");
    if (traits.warding) results.push("Resist necrotic, psychic and radiant");
    const element = auraElement(paladin, state);
    if (element) results.push(`Resist ${element}`);
    if (traits.alacrity && ally) results.push("+10 ft. Speed on first entry each turn or turn start, through end of next turn");
    if (traits.lightbringer && target.bloodied) results.push("+1d6 HP from your spell healing or Lay on Hands");
    if (effects?.smiteProtection) results.push("Half cover (+2 AC and Dexterity saves)");
    if (effects?.scion) results.push("Minor Wish can turn a failed D20 Test into a success");
    if (effects?.deliverance && ally && target.bloodied) results.push(`Regain ${cha + pb} HP at turn start`);
  } else if (traits.lightbringer && target.bloodied) {
    results.push("+1d6 HP from your spell healing or Lay on Hands");
  }
  if (enemy) {
    if (effects?.nimbus) results.push(`${cha + pb} radiant damage at turn start`);
    if (effects?.elder) results.push("Disadvantage on saves against your spells and Channel Divinity");
    if (effects?.angel) results.push(`Turn start · Wisdom DC ${paladinMagic(sheet, paladin).dc} or Frightened for 1 minute or until damaged. Advantage to hit the frightened enemy.`);
  }
  return results;
}
