import type { PcDruidCall, PcDruidCallKind } from "shared/DTO/pcSheets/druid.js";
import type { PcPlayState, PcSheet, PcSpell } from "shared/DTO/pcSheets/types.js";
import type { PcCastOutcome } from "../pcResources.js";
import { druidState, druidUnableToAct, pcDruid } from "./rules.js";
import { druidSpellSource } from "./spells.js";
import { druidStrikeKind, recordDruidStrike } from "./warcraft.js";

type Profile = { name: string; source: string; level: number; minutes: number; choices: readonly string[] };
const elements = ["Air", "Earth", "Fire", "Water"];
export const druidCalls: Record<PcDruidCallKind, Profile> = {
  beast: { name: "Summon Beast", source: "XPHB", level: 2, minutes: 60, choices: ["Air", "Land", "Water"] },
  fey: { name: "Summon Fey", source: "XPHB", level: 3, minutes: 60, choices: ["Fuming", "Mirthful", "Tricksy"] },
  insect: { name: "Giant Insect", source: "XPHB", level: 4, minutes: 10, choices: ["Centipede", "Spider", "Wasp"] },
  elemental: { name: "Summon Elemental", source: "XPHB", level: 4, minutes: 60, choices: elements },
  plant: { name: "Summon Plant", source: "AU", level: 5, minutes: 60, choices: ["Fungus", "Tree", "Vine"] },
  dinosaur: { name: "Summon Dinosaur", source: "AU", level: 6, minutes: 60, choices: ["Ankylosaur", "Triceratops", "Tyrannosaur"] },
  animals: { name: "Conjure Animals", source: "XPHB", level: 3, minutes: 10, choices: [] },
  minor: { name: "Conjure Minor Elementals", source: "XPHB", level: 4, minutes: 10, choices: [] },
  woodland: { name: "Conjure Woodland Beings", source: "XPHB", level: 4, minutes: 10, choices: [] },
  element: { name: "Conjure Elemental", source: "XPHB", level: 5, minutes: 10, choices: elements },
  feySpirit: { name: "Conjure Fey", source: "XPHB", level: 6, minutes: 10, choices: [] },
  regrowth: { name: "Regrowth", source: "WoW", level: 3, minutes: 1, choices: ["Another creature", "Myself"] },
  tranquility: { name: "Tranquility", source: "WoW", level: 6, minutes: 1, choices: ["Other creatures", "Include myself"] },
};

const keys = Object.keys(druidCalls) as PcDruidCallKind[];
export function druidCallKind(spell: PcSpell) {
  if (!spell.spellId) return;
  return keys.find(key => {
    const row = druidCalls[key];
    return row.source === spell.source && row.name === spell.name && row.level === spell.level;
  });
}

/** These profiles have no printed Hit Dice for Mighty Summoner. Giant Insect uses the corrected p. 279 base. */
export function calledHp({ kind, choice, rank }: Pick<PcDruidCall, "kind" | "choice" | "rank">) {
  switch (kind) {
    case "beast": return (choice === 0 ? 20 : 30) + 5 * (rank - 2);
    case "fey": return 30 + 10 * (rank - 3);
    case "insect": return 30 + 10 * (rank - 4);
    case "elemental": return 50 + 10 * (rank - 4);
    case "plant": return 50 + 10 * (rank - 5);
    case "dinosaur": return 60 + 10 * (rank - 6);
    default: return undefined;
  }
}

/** Concentration can be required during casting even for an instantaneous spell (PHB pp. 236, 363, 373). */
export function druidCastingConcentration(
  spell: PcSpell, { payment, castLevel }: Pick<PcCastOutcome, "payment" | "castLevel">, longCast = false,
) {
  if (longCast || payment.kind === "ritual") return true;
  // Pact of the Chain's free Magic action replaces the usual one-hour casting time.
  if (payment.kind === "atWill" && spell.binding?.kind === "chain") return false;
  // Take the first time unless the player chose the longer alternative, e.g. Plant Growth.
  const first = spell.details?.castingTime.split(/\s+or\s+/i, 1)[0];
  if (first && /^\s*(?:[1-9]\d*\s+)?(?:minutes?|hours?)\b/i.test(first)) return true;
  if (!spell.details?.concentration) return false;
  if (payment.kind === "slot" && spell.spellId && (spell.source === "XPHB" || spell.source === "PHB")) {
    if (spell.name === "Bestow Curse" && spell.level === 3 && castLevel >= 5) return false;
    if (spell.name === "Major Image" && spell.level === 3 && castLevel >= (spell.source === "XPHB" ? 4 : 6)) return false;
  }
  return true;
}

/** Run after the ordinary cast has established the source, rights, payment and effective level. */
export function afterDruidCast(
  sheet: PcSheet, cast: PcCastOutcome, choice: number | undefined, change: { play?: PcPlayState }, longCast = false,
) {
  const druid = pcDruid(sheet.build);
  const spell = sheet.calculated.spells.find(row => row.sourceId === cast.sourceId && row.id === cast.spellId);
  const printed = druid && spell && (spell.source !== "WoW" || druid.warcraft)
    && sheet.druidCalls?.includes(spell.id) && druidSpellSource(sheet.build, druid, spell);
  const kind = printed ? druidCallKind(spell) : undefined;
  if (choice !== undefined && (!kind || !Number.isInteger(choice) || !druidCalls[kind].choices[choice])) {
    return "Choose an option offered by the current Druid spell.";
  }
  if (!druid || !spell) return;
  const strike = printed ? druidStrikeKind(spell) : undefined;
  const ends = kind || sheet.play.druid?.call && druidCastingConcentration(spell, cast, longCast);
  if (!strike && !ends) return;
  const play = change.play ?? sheet.play;
  const state = { ...druidState(druid, play) };
  if (strike) {
    if (druidUnableToAct(sheet)) return "Casting requires a conscious, capable character.";
    recordDruidStrike(state, strike, cast, druid, sheet, spell.potentSpellcasting);
    change.play = { ...play, druid: state };
    if (!ends) return;
  }
  delete state.call;
  const clocks = state.clocks?.filter(clock => clock.effect !== "call") ?? [];
  if (kind) {
    if (druidUnableToAct(sheet)) return "Concentration requires a conscious, capable caster.";
    const { attack, dc, castLevel: rank } = cast;
    const { proficiency, abilityModifier } = spell;
    if (attack === undefined || dc === undefined || abilityModifier === undefined || rank < spell.level || rank > 9) {
      return "Review the caster and spell level.";
    }
    const call: PcDruidCall = { at: sheet.revisions.play + 1, kind, choice: choice ?? 0, rank, attack, dc, modifier: abilityModifier, proficiency };
    if (kind === "regrowth" || kind === "tranquility") {
      if (state.tree && cast.payment.kind === "slot") call.treeHealing = true;
      if (sheet.calculated.itemModifiers.some(row => row.castingItem === "sickle")) call.sickleHealing = true;
      if (druid.circle === "wildfire" && druid.level >= 6 && state.spiritHp) call.bondHealing = true;
    }
    const hp = calledHp(call);
    state.call = hp ? { ...call, hp } : call;
    const { authority } = sheet.context;
    clocks.push({ effect: "call", rounds: 10 * druidCalls[kind].minutes,
      ...(authority.kind === "live" && authority.currentRound !== undefined && { countedRound: authority.currentRound }) });
  }
  if (clocks.length) state.clocks = clocks;
  else delete state.clocks;
  change.play = { ...play, druid: state };
}

/** WoW pp. 25–26. Count the cast-turn dice separately from a single Enhanced Bond bonus. */
export function druidHealing(call: PcDruidCall, bond = false) {
  const base = call.kind === "tranquility" ? call.rank - 4 : call.restored === undefined ? 3 : 1;
  const dice = base + Number(!!call.treeHealing) + Number(bond && !!call.bondHealing);
  return { dice, max: 8 * dice + (call.sickleHealing ? 4 : 0) };
}

/** XPHB pp. 254–255, including the four higher-slot corrections. */
export function conjuredDamage({ kind, rank, modifier, choice }: PcDruidCall) {
  switch (kind) {
    case "animals": return { damage: `${rank}d10`, type: "Slashing" };
    case "minor": return { damage: `${rank - 2}d8` };
    case "woodland": return { damage: `${rank + 1}d8`, type: "Force" };
    case "element": return { damage: `${rank + 3}d8`, repeat: `${rank - 1}d8`, type: ["Lightning", "Thunder", "Fire", "Cold"][choice] };
    case "feySpirit": return { damage: `${rank - 3}d12${modifier > 0 ? "+" : ""}${modifier || ""}`, type: "Psychic" };
  }
}
