import { manual, minutes, next, remind } from "./spellVariants.js";
import type { EffectCondition, EffectDuration, EffectRules } from "shared/DTO/effects/types.js";

export interface Track {
  name: string;
  rules: EffectRules;
}

export interface MonsterDecision {
  id: string;
  label: string;
  tracks?: Track[];
  excluded?: string;
  spells?: string[];
  dc?: number;
  guidance?: string;
}

const owner = "Stat block or form. Use the individual abilities below it.";
const passive = "Passive rule, automatic trigger or resource without a separate applied effect.";
const instant = "Resolve damage, movement, recovery or the immediate roll now.";
const linked = "Use the referenced action or individual named result for ongoing effects.";
const sourceStart = next("source", "start");
const sourceEnd = next("source", "end");
const targetStart = next("target", "start");
const targetEnd = next("target", "end");

function track(name: string, duration: EffectDuration, text: string, ...names: EffectCondition["name"][]): Track {
  return { name, rules: { duration, ...remind(text), conditions: names.map(name => ({ name })) } };
}

export const monsterDecisions: MonsterDecision[] = [
  // XDMG
  { id: "2024|xdmg|monster|avatar%20of%20death", label: "Avatar of Death", excluded: owner },
  { id: "2024|xdmg|monster|avatar%20of%20death/action/multiattack", label: "Avatar of Death — Multiattack", excluded: linked },
  { id: "2024|xdmg|monster|avatar%20of%20death/action/reaping%20scythe", label: "Avatar of Death — Reaping Scythe", excluded: instant },
  { id: "2024|xdmg|monster|avatar%20of%20death/trait/incorporeal%20movement", label: "Avatar of Death — Incorporeal Movement", excluded: passive },
  { id: "2024|xdmg|monster|giant%20fly", label: "Giant Fly", excluded: owner },
  // XPHB
  { id: "2024|xphb|monster|aberrant%20spirit", label: "Aberrant Spirit", excluded: owner },
  { id: "2024|xphb|monster|aberrant%20spirit/action/claw%20(slaad%20only)", label: "Aberrant Spirit — Claw (Slaad Only)", tracks: [
    track("Wound", sourceStart, "Block healing on the hit creature."),
  ] },
  { id: "2024|xphb|monster|aberrant%20spirit/action/eye%20ray%20(beholderkin%20only)", label: "Aberrant Spirit — Eye Ray (Beholderkin Only)", excluded: instant },
  { id: "2024|xphb|monster|aberrant%20spirit/action/multiattack", label: "Aberrant Spirit — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|aberrant%20spirit/action/psychic%20slam%20(mind%20flayer%20only)", label: "Aberrant Spirit — Psychic Slam (Mind Flayer Only)", excluded: instant },
  { id: "2024|xphb|monster|aberrant%20spirit/trait/regeneration%20(slaad%20only)", label: "Aberrant Spirit — Regeneration (Slaad Only)", excluded: passive },
  { id: "2024|xphb|monster|aberrant%20spirit/trait/whispering%20aura%20(mind%20flayer%20only)", label: "Aberrant Spirit — Whispering Aura (Mind Flayer Only)", excluded: passive },
  { id: "2024|xphb|monster|aberrant%20spirit/version/xphb%7Caberrant%20spirit%20(beholderkin)", label: "Aberrant Spirit — Aberrant Spirit (Beholderkin)", excluded: owner },
  { id: "2024|xphb|monster|aberrant%20spirit/version/xphb%7Caberrant%20spirit%20(beholderkin)/action/eye%20ray", label: "Aberrant Spirit (Beholderkin) — Eye Ray", excluded: instant },
  { id: "2024|xphb|monster|aberrant%20spirit/version/xphb%7Caberrant%20spirit%20(beholderkin)/action/multiattack", label: "Aberrant Spirit (Beholderkin) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|aberrant%20spirit/version/xphb%7Caberrant%20spirit%20(mind%20flayer)", label: "Aberrant Spirit — Aberrant Spirit (Mind Flayer)", excluded: owner },
  { id: "2024|xphb|monster|aberrant%20spirit/version/xphb%7Caberrant%20spirit%20(mind%20flayer)/action/multiattack", label: "Aberrant Spirit (Mind Flayer) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|aberrant%20spirit/version/xphb%7Caberrant%20spirit%20(mind%20flayer)/action/psychic%20slam", label: "Aberrant Spirit (Mind Flayer) — Psychic Slam", excluded: instant },
  { id: "2024|xphb|monster|aberrant%20spirit/version/xphb%7Caberrant%20spirit%20(mind%20flayer)/trait/whispering%20aura", label: "Aberrant Spirit (Mind Flayer) — Whispering Aura", excluded: passive },
  { id: "2024|xphb|monster|aberrant%20spirit/version/xphb%7Caberrant%20spirit%20(slaad)", label: "Aberrant Spirit — Aberrant Spirit (Slaad)", excluded: owner },
  { id: "2024|xphb|monster|aberrant%20spirit/version/xphb%7Caberrant%20spirit%20(slaad)/action/claw", label: "Aberrant Spirit (Slaad) — Claw", tracks: [
    track("Wound", sourceStart, "Block healing on the hit creature."),
  ] },
  { id: "2024|xphb|monster|aberrant%20spirit/version/xphb%7Caberrant%20spirit%20(slaad)/action/multiattack", label: "Aberrant Spirit (Slaad) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|aberrant%20spirit/version/xphb%7Caberrant%20spirit%20(slaad)/trait/regeneration", label: "Aberrant Spirit (Slaad) — Regeneration", excluded: passive },
  { id: "2024|xphb|monster|animated%20object", label: "Animated Object", excluded: owner },
  { id: "2024|xphb|monster|animated%20object/action/slam", label: "Animated Object — Slam", excluded: instant },
  { id: "2024|xphb|monster|animated%20object/version/xphb%7Canimated%20object%20(huge)", label: "Animated Object — Animated Object (Huge)", excluded: owner },
  { id: "2024|xphb|monster|animated%20object/version/xphb%7Canimated%20object%20(huge)/action/slam", label: "Animated Object (Huge) — Slam", excluded: instant },
  { id: "2024|xphb|monster|animated%20object/version/xphb%7Canimated%20object%20(large)", label: "Animated Object — Animated Object (Large)", excluded: owner },
  { id: "2024|xphb|monster|animated%20object/version/xphb%7Canimated%20object%20(large)/action/slam", label: "Animated Object (Large) — Slam", excluded: instant },
  { id: "2024|xphb|monster|animated%20object/version/xphb%7Canimated%20object%20(medium%20or%20smaller)", label: "Animated Object — Animated Object (Medium or Smaller)", excluded: owner },
  { id: "2024|xphb|monster|animated%20object/version/xphb%7Canimated%20object%20(medium%20or%20smaller)/action/slam", label: "Animated Object (Medium or Smaller) — Slam", excluded: instant },
  { id: "2024|xphb|monster|beast%20of%20the%20land", label: "Beast of the Land", excluded: owner },
  { id: "2024|xphb|monster|beast%20of%20the%20land/action/beast's%20strike", label: "Beast of the Land — Beast's Strike", tracks: [
    track("Charge", manual, "After a qualifying charge, clear when the victim stands.", "prone"),
  ] },
  { id: "2024|xphb|monster|beast%20of%20the%20land/trait/primal%20bond", label: "Beast of the Land — Primal Bond", excluded: passive },
  { id: "2024|xphb|monster|beast%20of%20the%20sea", label: "Beast of the Sea", excluded: owner },
  { id: "2024|xphb|monster|beast%20of%20the%20sea/action/beast's%20strike", label: "Beast of the Sea — Beast's Strike", tracks: [
    track("Charge", manual, "After a qualifying charge, clear when the victim stands.", "prone"),
  ] },
  { id: "2024|xphb|monster|beast%20of%20the%20sea/trait/amphibious", label: "Beast of the Sea — Amphibious", excluded: passive },
  { id: "2024|xphb|monster|beast%20of%20the%20sea/trait/primal%20bond", label: "Beast of the Sea — Primal Bond", excluded: passive },
  { id: "2024|xphb|monster|beast%20of%20the%20sky", label: "Beast of the Sky", excluded: owner },
  { id: "2024|xphb|monster|beast%20of%20the%20sky/action/beast's%20strike", label: "Beast of the Sky — Beast's Strike", excluded: instant },
  { id: "2024|xphb|monster|beast%20of%20the%20sky/trait/flyby", label: "Beast of the Sky — Flyby", excluded: passive },
  { id: "2024|xphb|monster|beast%20of%20the%20sky/trait/primal%20bond", label: "Beast of the Sky — Primal Bond", excluded: passive },
  { id: "2024|xphb|monster|bestial%20spirit", label: "Bestial Spirit", excluded: owner },
  { id: "2024|xphb|monster|bestial%20spirit/action/multiattack", label: "Bestial Spirit — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|bestial%20spirit/action/rend", label: "Bestial Spirit — Rend", excluded: instant },
  { id: "2024|xphb|monster|bestial%20spirit/trait/flyby%20(air%20only)", label: "Bestial Spirit — Flyby (Air Only)", excluded: passive },
  { id: "2024|xphb|monster|bestial%20spirit/trait/pack%20tactics%20(land%20and%20water%20only)", label: "Bestial Spirit — Pack Tactics (Land and Water Only)", excluded: passive },
  { id: "2024|xphb|monster|bestial%20spirit/trait/water%20breathing%20(water%20only)", label: "Bestial Spirit — Water Breathing (Water Only)", excluded: passive },
  { id: "2024|xphb|monster|bestial%20spirit/version/xphb%7Cbestial%20spirit%20(air)", label: "Bestial Spirit — Bestial Spirit (Air)", excluded: owner },
  { id: "2024|xphb|monster|bestial%20spirit/version/xphb%7Cbestial%20spirit%20(air)/action/multiattack", label: "Bestial Spirit (Air) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|bestial%20spirit/version/xphb%7Cbestial%20spirit%20(air)/action/rend", label: "Bestial Spirit (Air) — Rend", excluded: instant },
  { id: "2024|xphb|monster|bestial%20spirit/version/xphb%7Cbestial%20spirit%20(air)/trait/flyby", label: "Bestial Spirit (Air) — Flyby", excluded: passive },
  { id: "2024|xphb|monster|bestial%20spirit/version/xphb%7Cbestial%20spirit%20(land)", label: "Bestial Spirit — Bestial Spirit (Land)", excluded: owner },
  { id: "2024|xphb|monster|bestial%20spirit/version/xphb%7Cbestial%20spirit%20(land)/action/multiattack", label: "Bestial Spirit (Land) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|bestial%20spirit/version/xphb%7Cbestial%20spirit%20(land)/action/rend", label: "Bestial Spirit (Land) — Rend", excluded: instant },
  { id: "2024|xphb|monster|bestial%20spirit/version/xphb%7Cbestial%20spirit%20(land)/trait/pack%20tactics", label: "Bestial Spirit (Land) — Pack Tactics", excluded: passive },
  { id: "2024|xphb|monster|bestial%20spirit/version/xphb%7Cbestial%20spirit%20(water)", label: "Bestial Spirit — Bestial Spirit (Water)", excluded: owner },
  { id: "2024|xphb|monster|bestial%20spirit/version/xphb%7Cbestial%20spirit%20(water)/action/multiattack", label: "Bestial Spirit (Water) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|bestial%20spirit/version/xphb%7Cbestial%20spirit%20(water)/action/rend", label: "Bestial Spirit (Water) — Rend", excluded: instant },
  { id: "2024|xphb|monster|bestial%20spirit/version/xphb%7Cbestial%20spirit%20(water)/trait/pack%20tactics", label: "Bestial Spirit (Water) — Pack Tactics", excluded: passive },
  { id: "2024|xphb|monster|bestial%20spirit/version/xphb%7Cbestial%20spirit%20(water)/trait/water%20breathing%20(water%20only)", label: "Bestial Spirit (Water) — Water Breathing (Water Only)", excluded: passive },
  { id: "2024|xphb|monster|celestial%20spirit", label: "Celestial Spirit", excluded: owner },
  { id: "2024|xphb|monster|celestial%20spirit/action/healing%20touch%20(1%2Fday)", label: "Celestial Spirit — Healing Touch (1/Day)", excluded: instant },
  { id: "2024|xphb|monster|celestial%20spirit/action/multiattack", label: "Celestial Spirit — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|celestial%20spirit/action/radiant%20bow%20(avenger%20only)", label: "Celestial Spirit — Radiant Bow (Avenger Only)", excluded: instant },
  { id: "2024|xphb|monster|celestial%20spirit/action/radiant%20mace%20(defender%20only)", label: "Celestial Spirit — Radiant Mace (Defender Only)", tracks: [
    track("Protection", manual, "Record temporary HP on the chosen defender or nearby ally until spent, replaced or rested."),
  ] },
  { id: "2024|xphb|monster|celestial%20spirit/version/xphb%7Ccelestial%20spirit%20(avenger)", label: "Celestial Spirit — Celestial Spirit (Avenger)", excluded: owner },
  { id: "2024|xphb|monster|celestial%20spirit/version/xphb%7Ccelestial%20spirit%20(avenger)/action/healing%20touch%20(1%2Fday)", label: "Celestial Spirit (Avenger) — Healing Touch (1/Day)", excluded: instant },
  { id: "2024|xphb|monster|celestial%20spirit/version/xphb%7Ccelestial%20spirit%20(avenger)/action/multiattack", label: "Celestial Spirit (Avenger) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|celestial%20spirit/version/xphb%7Ccelestial%20spirit%20(avenger)/action/radiant%20bow", label: "Celestial Spirit (Avenger) — Radiant Bow", excluded: instant },
  { id: "2024|xphb|monster|celestial%20spirit/version/xphb%7Ccelestial%20spirit%20(defender)", label: "Celestial Spirit — Celestial Spirit (Defender)", excluded: owner },
  { id: "2024|xphb|monster|celestial%20spirit/version/xphb%7Ccelestial%20spirit%20(defender)/action/healing%20touch%20(1%2Fday)", label: "Celestial Spirit (Defender) — Healing Touch (1/Day)", excluded: instant },
  { id: "2024|xphb|monster|celestial%20spirit/version/xphb%7Ccelestial%20spirit%20(defender)/action/multiattack", label: "Celestial Spirit (Defender) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|celestial%20spirit/version/xphb%7Ccelestial%20spirit%20(defender)/action/radiant%20mace", label: "Celestial Spirit (Defender) — Radiant Mace", tracks: [
    track("Protection", manual, "Record temporary HP on the chosen defender or nearby ally until spent, replaced or rested."),
  ] },
  { id: "2024|xphb|monster|construct%20spirit", label: "Construct Spirit", excluded: owner },
  { id: "2024|xphb|monster|construct%20spirit/action/multiattack", label: "Construct Spirit — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|construct%20spirit/action/slam", label: "Construct Spirit — Slam", excluded: instant },
  { id: "2024|xphb|monster|construct%20spirit/reaction/berserk%20lashing%20(clay%20only)", label: "Construct Spirit — Berserk Lashing (Clay Only)", excluded: instant },
  { id: "2024|xphb|monster|construct%20spirit/trait/heated%20body%20(metal%20only)", label: "Construct Spirit — Heated Body (Metal Only)", excluded: passive },
  { id: "2024|xphb|monster|construct%20spirit/trait/stony%20lethargy%20(stone%20only)", label: "Construct Spirit — Stony Lethargy (Stone Only)", tracks: [
    track("Lethargy", targetStart, "Halve speed and prevent opportunity attacks."),
  ] },
  { id: "2024|xphb|monster|construct%20spirit/version/xphb%7Cconstruct%20spirit%20(clay)", label: "Construct Spirit — Construct Spirit (Clay)", excluded: owner },
  { id: "2024|xphb|monster|construct%20spirit/version/xphb%7Cconstruct%20spirit%20(clay)/action/multiattack", label: "Construct Spirit (Clay) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|construct%20spirit/version/xphb%7Cconstruct%20spirit%20(clay)/action/slam", label: "Construct Spirit (Clay) — Slam", excluded: instant },
  { id: "2024|xphb|monster|construct%20spirit/version/xphb%7Cconstruct%20spirit%20(clay)/reaction/berserk%20lashing", label: "Construct Spirit (Clay) — Berserk Lashing", excluded: instant },
  { id: "2024|xphb|monster|construct%20spirit/version/xphb%7Cconstruct%20spirit%20(metal)", label: "Construct Spirit — Construct Spirit (Metal)", excluded: owner },
  { id: "2024|xphb|monster|construct%20spirit/version/xphb%7Cconstruct%20spirit%20(metal)/action/multiattack", label: "Construct Spirit (Metal) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|construct%20spirit/version/xphb%7Cconstruct%20spirit%20(metal)/action/slam", label: "Construct Spirit (Metal) — Slam", excluded: instant },
  { id: "2024|xphb|monster|construct%20spirit/version/xphb%7Cconstruct%20spirit%20(metal)/trait/heated%20body", label: "Construct Spirit (Metal) — Heated Body", excluded: passive },
  { id: "2024|xphb|monster|construct%20spirit/version/xphb%7Cconstruct%20spirit%20(stone)", label: "Construct Spirit — Construct Spirit (Stone)", excluded: owner },
  { id: "2024|xphb|monster|construct%20spirit/version/xphb%7Cconstruct%20spirit%20(stone)/action/multiattack", label: "Construct Spirit (Stone) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|construct%20spirit/version/xphb%7Cconstruct%20spirit%20(stone)/action/slam", label: "Construct Spirit (Stone) — Slam", excluded: instant },
  { id: "2024|xphb|monster|construct%20spirit/version/xphb%7Cconstruct%20spirit%20(stone)/trait/stony%20lethargy", label: "Construct Spirit (Stone) — Stony Lethargy", tracks: [
    track("Lethargy", targetStart, "Halve speed and prevent opportunity attacks."),
  ] },
  { id: "2024|xphb|monster|draconic%20spirit", label: "Draconic Spirit", excluded: owner },
  { id: "2024|xphb|monster|draconic%20spirit/action/breath%20weapon", label: "Draconic Spirit — Breath Weapon", excluded: instant },
  { id: "2024|xphb|monster|draconic%20spirit/action/multiattack", label: "Draconic Spirit — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|draconic%20spirit/action/rend", label: "Draconic Spirit — Rend", excluded: instant },
  { id: "2024|xphb|monster|draconic%20spirit/trait/shared%20resistances", label: "Draconic Spirit — Shared Resistances", tracks: [
    track("Resistance", manual, "Give the summoner resistance to the selected type until the summon ends."),
  ] },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(acid)", label: "Draconic Spirit — Draconic Spirit (Acid)", excluded: owner },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(acid)/action/breath%20weapon", label: "Draconic Spirit (Acid) — Breath Weapon", excluded: instant },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(acid)/action/multiattack", label: "Draconic Spirit (Acid) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(acid)/action/rend", label: "Draconic Spirit (Acid) — Rend", excluded: instant },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(acid)/trait/shared%20resistances", label: "Draconic Spirit (Acid) — Shared Resistances", tracks: [
    track("Resistance", manual, "Give the summoner resistance to acid until the summon ends."),
  ] },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(cold)", label: "Draconic Spirit — Draconic Spirit (Cold)", excluded: owner },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(cold)/action/breath%20weapon", label: "Draconic Spirit (Cold) — Breath Weapon", excluded: instant },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(cold)/action/multiattack", label: "Draconic Spirit (Cold) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(cold)/action/rend", label: "Draconic Spirit (Cold) — Rend", excluded: instant },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(cold)/trait/shared%20resistances", label: "Draconic Spirit (Cold) — Shared Resistances", tracks: [
    track("Resistance", manual, "Give the summoner resistance to cold until the summon ends."),
  ] },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(fire)", label: "Draconic Spirit — Draconic Spirit (Fire)", excluded: owner },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(fire)/action/breath%20weapon", label: "Draconic Spirit (Fire) — Breath Weapon", excluded: instant },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(fire)/action/multiattack", label: "Draconic Spirit (Fire) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(fire)/action/rend", label: "Draconic Spirit (Fire) — Rend", excluded: instant },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(fire)/trait/shared%20resistances", label: "Draconic Spirit (Fire) — Shared Resistances", tracks: [
    track("Resistance", manual, "Give the summoner resistance to fire until the summon ends."),
  ] },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(lightning)", label: "Draconic Spirit — Draconic Spirit (Lightning)", excluded: owner },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(lightning)/action/breath%20weapon", label: "Draconic Spirit (Lightning) — Breath Weapon", excluded: instant },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(lightning)/action/multiattack", label: "Draconic Spirit (Lightning) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(lightning)/action/rend", label: "Draconic Spirit (Lightning) — Rend", excluded: instant },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(lightning)/trait/shared%20resistances", label: "Draconic Spirit (Lightning) — Shared Resistances", tracks: [
    track("Resistance", manual, "Give the summoner resistance to lightning until the summon ends."),
  ] },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(poison)", label: "Draconic Spirit — Draconic Spirit (Poison)", excluded: owner },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(poison)/action/breath%20weapon", label: "Draconic Spirit (Poison) — Breath Weapon", excluded: instant },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(poison)/action/multiattack", label: "Draconic Spirit (Poison) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(poison)/action/rend", label: "Draconic Spirit (Poison) — Rend", excluded: instant },
  { id: "2024|xphb|monster|draconic%20spirit/version/xphb%7Cdraconic%20spirit%20(poison)/trait/shared%20resistances", label: "Draconic Spirit (Poison) — Shared Resistances", tracks: [
    track("Resistance", manual, "Give the summoner resistance to poison until the summon ends."),
  ] },
  { id: "2024|xphb|monster|elemental%20spirit", label: "Elemental Spirit", excluded: owner },
  { id: "2024|xphb|monster|elemental%20spirit/action/multiattack", label: "Elemental Spirit — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|elemental%20spirit/action/slam", label: "Elemental Spirit — Slam", excluded: instant },
  { id: "2024|xphb|monster|elemental%20spirit/trait/amorphous%20form%20(air%2C%20fire%2C%20and%20water%20only)", label: "Elemental Spirit — Amorphous Form (Air, Fire, and Water Only)", excluded: passive },
  { id: "2024|xphb|monster|elemental%20spirit/version/xphb%7Celemental%20spirit%20(air)", label: "Elemental Spirit — Elemental Spirit (Air)", excluded: owner },
  { id: "2024|xphb|monster|elemental%20spirit/version/xphb%7Celemental%20spirit%20(air)/action/multiattack", label: "Elemental Spirit (Air) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|elemental%20spirit/version/xphb%7Celemental%20spirit%20(air)/action/slam", label: "Elemental Spirit (Air) — Slam", excluded: instant },
  { id: "2024|xphb|monster|elemental%20spirit/version/xphb%7Celemental%20spirit%20(air)/trait/amorphous%20form", label: "Elemental Spirit (Air) — Amorphous Form", excluded: passive },
  { id: "2024|xphb|monster|elemental%20spirit/version/xphb%7Celemental%20spirit%20(earth)", label: "Elemental Spirit — Elemental Spirit (Earth)", excluded: owner },
  { id: "2024|xphb|monster|elemental%20spirit/version/xphb%7Celemental%20spirit%20(earth)/action/multiattack", label: "Elemental Spirit (Earth) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|elemental%20spirit/version/xphb%7Celemental%20spirit%20(earth)/action/slam", label: "Elemental Spirit (Earth) — Slam", excluded: instant },
  { id: "2024|xphb|monster|elemental%20spirit/version/xphb%7Celemental%20spirit%20(fire)", label: "Elemental Spirit — Elemental Spirit (Fire)", excluded: owner },
  { id: "2024|xphb|monster|elemental%20spirit/version/xphb%7Celemental%20spirit%20(fire)/action/multiattack", label: "Elemental Spirit (Fire) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|elemental%20spirit/version/xphb%7Celemental%20spirit%20(fire)/action/slam", label: "Elemental Spirit (Fire) — Slam", excluded: instant },
  { id: "2024|xphb|monster|elemental%20spirit/version/xphb%7Celemental%20spirit%20(fire)/trait/amorphous%20form", label: "Elemental Spirit (Fire) — Amorphous Form", excluded: passive },
  { id: "2024|xphb|monster|elemental%20spirit/version/xphb%7Celemental%20spirit%20(water)", label: "Elemental Spirit — Elemental Spirit (Water)", excluded: owner },
  { id: "2024|xphb|monster|elemental%20spirit/version/xphb%7Celemental%20spirit%20(water)/action/multiattack", label: "Elemental Spirit (Water) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|elemental%20spirit/version/xphb%7Celemental%20spirit%20(water)/action/slam", label: "Elemental Spirit (Water) — Slam", excluded: instant },
  { id: "2024|xphb|monster|elemental%20spirit/version/xphb%7Celemental%20spirit%20(water)/trait/amorphous%20form", label: "Elemental Spirit (Water) — Amorphous Form", excluded: passive },
  { id: "2024|xphb|monster|fey%20spirit", label: "Fey Spirit", excluded: owner },
  { id: "2024|xphb|monster|fey%20spirit/action/fey%20blade", label: "Fey Spirit — Fey Blade", excluded: instant },
  { id: "2024|xphb|monster|fey%20spirit/action/multiattack", label: "Fey Spirit — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|fey%20spirit/bonus/fey%20step", label: "Fey Spirit — Fey Step", excluded: linked },
  { id: "2024|xphb|monster|fey%20spirit/bonus/fey%20step/entries/fuming", label: "Fey Step — Fuming", tracks: [
    track("Fuming", manual, "Advantage on the spirit’s next attack this turn. Clear on use or turn end."),
  ] },
  { id: "2024|xphb|monster|fey%20spirit/bonus/fey%20step/entries/mirthful", label: "Fey Step — Mirthful", tracks: [
    track("Mirthful", minutes(1), "On a failed Wisdom save, charm for both summoner and spirit. Clear on damage.", "charmed"),
  ] },
  { id: "2024|xphb|monster|fey%20spirit/bonus/fey%20step/entries/tricksy", label: "Fey Step — Tricksy", tracks: [
    track("Tricksy", sourceEnd, "Mark the darkness cube separately from creatures."),
  ] },
  { id: "2024|xphb|monster|fey%20spirit/version/xphb%7Cfey%20spirit%20(fuming)", label: "Fey Spirit — Fey Spirit (Fuming)", excluded: owner },
  { id: "2024|xphb|monster|fey%20spirit/version/xphb%7Cfey%20spirit%20(fuming)/action/fey%20blade", label: "Fey Spirit (Fuming) — Fey Blade", excluded: instant },
  { id: "2024|xphb|monster|fey%20spirit/version/xphb%7Cfey%20spirit%20(fuming)/action/multiattack", label: "Fey Spirit (Fuming) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|fey%20spirit/version/xphb%7Cfey%20spirit%20(fuming)/bonus/fey%20step", label: "Fey Spirit (Fuming) — Fey Step", tracks: [
    track("Fuming", manual, "Advantage on the spirit’s next attack this turn. Clear on use or turn end."),
  ] },
  { id: "2024|xphb|monster|fey%20spirit/version/xphb%7Cfey%20spirit%20(mirthful)", label: "Fey Spirit — Fey Spirit (Mirthful)", excluded: owner },
  { id: "2024|xphb|monster|fey%20spirit/version/xphb%7Cfey%20spirit%20(mirthful)/action/fey%20blade", label: "Fey Spirit (Mirthful) — Fey Blade", excluded: instant },
  { id: "2024|xphb|monster|fey%20spirit/version/xphb%7Cfey%20spirit%20(mirthful)/action/multiattack", label: "Fey Spirit (Mirthful) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|fey%20spirit/version/xphb%7Cfey%20spirit%20(mirthful)/bonus/fey%20step", label: "Fey Spirit (Mirthful) — Fey Step", tracks: [
    track("Mirthful", minutes(1), "On a failed Wisdom save, charm for both summoner and spirit. Clear on damage.", "charmed"),
  ] },
  { id: "2024|xphb|monster|fey%20spirit/version/xphb%7Cfey%20spirit%20(tricksy)", label: "Fey Spirit — Fey Spirit (Tricksy)", excluded: owner },
  { id: "2024|xphb|monster|fey%20spirit/version/xphb%7Cfey%20spirit%20(tricksy)/action/fey%20blade", label: "Fey Spirit (Tricksy) — Fey Blade", excluded: instant },
  { id: "2024|xphb|monster|fey%20spirit/version/xphb%7Cfey%20spirit%20(tricksy)/action/multiattack", label: "Fey Spirit (Tricksy) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|fey%20spirit/version/xphb%7Cfey%20spirit%20(tricksy)/bonus/fey%20step", label: "Fey Spirit (Tricksy) — Fey Step", tracks: [
    track("Tricksy", sourceEnd, "Mark the darkness cube separately from creatures."),
  ] },
  { id: "2024|xphb|monster|fiendish%20spirit", label: "Fiendish Spirit", excluded: owner },
  { id: "2024|xphb|monster|fiendish%20spirit/action/bite%20(demon%20only)", label: "Fiendish Spirit — Bite (Demon Only)", excluded: instant },
  { id: "2024|xphb|monster|fiendish%20spirit/action/claws%20(yugoloth%20only)", label: "Fiendish Spirit — Claws (Yugoloth Only)", excluded: instant },
  { id: "2024|xphb|monster|fiendish%20spirit/action/fiery%20strike%20(devil%20only)", label: "Fiendish Spirit — Fiery Strike (Devil Only)", excluded: instant },
  { id: "2024|xphb|monster|fiendish%20spirit/action/multiattack", label: "Fiendish Spirit — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|fiendish%20spirit/trait/death%20throes%20(demon%20only)", label: "Fiendish Spirit — Death Throes (Demon Only)", excluded: passive },
  { id: "2024|xphb|monster|fiendish%20spirit/trait/devil's%20sight%20(devil%20only)", label: "Fiendish Spirit — Devil's Sight (Devil Only)", excluded: passive },
  { id: "2024|xphb|monster|fiendish%20spirit/trait/magic%20resistance", label: "Fiendish Spirit — Magic Resistance", excluded: passive },
  { id: "2024|xphb|monster|fiendish%20spirit/version/xphb%7Cfiendish%20spirit%20(demon)", label: "Fiendish Spirit — Fiendish Spirit (Demon)", excluded: owner },
  { id: "2024|xphb|monster|fiendish%20spirit/version/xphb%7Cfiendish%20spirit%20(demon)/action/bite", label: "Fiendish Spirit (Demon) — Bite", excluded: instant },
  { id: "2024|xphb|monster|fiendish%20spirit/version/xphb%7Cfiendish%20spirit%20(demon)/action/multiattack", label: "Fiendish Spirit (Demon) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|fiendish%20spirit/version/xphb%7Cfiendish%20spirit%20(demon)/trait/death%20throes", label: "Fiendish Spirit (Demon) — Death Throes", excluded: passive },
  { id: "2024|xphb|monster|fiendish%20spirit/version/xphb%7Cfiendish%20spirit%20(demon)/trait/magic%20resistance", label: "Fiendish Spirit (Demon) — Magic Resistance", excluded: passive },
  { id: "2024|xphb|monster|fiendish%20spirit/version/xphb%7Cfiendish%20spirit%20(devil)", label: "Fiendish Spirit — Fiendish Spirit (Devil)", excluded: owner },
  { id: "2024|xphb|monster|fiendish%20spirit/version/xphb%7Cfiendish%20spirit%20(devil)/action/fiery%20strike", label: "Fiendish Spirit (Devil) — Fiery Strike", excluded: instant },
  { id: "2024|xphb|monster|fiendish%20spirit/version/xphb%7Cfiendish%20spirit%20(devil)/action/multiattack", label: "Fiendish Spirit (Devil) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|fiendish%20spirit/version/xphb%7Cfiendish%20spirit%20(devil)/trait/devil's%20sight", label: "Fiendish Spirit (Devil) — Devil's Sight", excluded: passive },
  { id: "2024|xphb|monster|fiendish%20spirit/version/xphb%7Cfiendish%20spirit%20(devil)/trait/magic%20resistance", label: "Fiendish Spirit (Devil) — Magic Resistance", excluded: passive },
  { id: "2024|xphb|monster|fiendish%20spirit/version/xphb%7Cfiendish%20spirit%20(yugoloth)", label: "Fiendish Spirit — Fiendish Spirit (Yugoloth)", excluded: owner },
  { id: "2024|xphb|monster|fiendish%20spirit/version/xphb%7Cfiendish%20spirit%20(yugoloth)/action/claws", label: "Fiendish Spirit (Yugoloth) — Claws", excluded: instant },
  { id: "2024|xphb|monster|fiendish%20spirit/version/xphb%7Cfiendish%20spirit%20(yugoloth)/action/multiattack", label: "Fiendish Spirit (Yugoloth) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|fiendish%20spirit/version/xphb%7Cfiendish%20spirit%20(yugoloth)/trait/magic%20resistance", label: "Fiendish Spirit (Yugoloth) — Magic Resistance", excluded: passive },
  { id: "2024|xphb|monster|giant%20insect", label: "Giant Insect", excluded: owner },
  { id: "2024|xphb|monster|giant%20insect/action/multiattack", label: "Giant Insect — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|giant%20insect/action/poison%20jab", label: "Giant Insect — Poison Jab", excluded: instant },
  { id: "2024|xphb|monster|giant%20insect/action/web%20bolt%20(spider%20only)", label: "Giant Insect — Web Bolt (Spider Only)", tracks: [
    track("Web", sourceStart, "Set speed to zero."),
  ] },
  { id: "2024|xphb|monster|giant%20insect/bonus/venomous%20spew%20(centipede%20only)", label: "Giant Insect — Venomous Spew (Centipede Only)", tracks: [
    track("Venom", sourceStart, "Apply on a failed Constitution save against the summoner’s DC.", "poisoned"),
  ] },
  { id: "2024|xphb|monster|giant%20insect/trait/spider%20climb", label: "Giant Insect — Spider Climb", excluded: passive },
  { id: "2024|xphb|monster|giant%20insect/version/xphb%7Cgiant%20insect%20(centipede)", label: "Giant Insect — Giant Insect (Centipede)", excluded: owner },
  { id: "2024|xphb|monster|giant%20insect/version/xphb%7Cgiant%20insect%20(centipede)/action/multiattack", label: "Giant Insect (Centipede) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|giant%20insect/version/xphb%7Cgiant%20insect%20(centipede)/action/poison%20jab", label: "Giant Insect (Centipede) — Poison Jab", excluded: instant },
  { id: "2024|xphb|monster|giant%20insect/version/xphb%7Cgiant%20insect%20(centipede)/bonus/venomous%20spew%20(centipede%20only)", label: "Giant Insect (Centipede) — Venomous Spew (Centipede Only)", tracks: [
    track("Venom", sourceStart, "Apply on a failed Constitution save against the summoner’s DC.", "poisoned"),
  ] },
  { id: "2024|xphb|monster|giant%20insect/version/xphb%7Cgiant%20insect%20(centipede)/trait/spider%20climb", label: "Giant Insect (Centipede) — Spider Climb", excluded: passive },
  { id: "2024|xphb|monster|giant%20insect/version/xphb%7Cgiant%20insect%20(spider)", label: "Giant Insect — Giant Insect (Spider)", excluded: owner },
  { id: "2024|xphb|monster|giant%20insect/version/xphb%7Cgiant%20insect%20(spider)/action/multiattack", label: "Giant Insect (Spider) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|giant%20insect/version/xphb%7Cgiant%20insect%20(spider)/action/poison%20jab", label: "Giant Insect (Spider) — Poison Jab", excluded: instant },
  { id: "2024|xphb|monster|giant%20insect/version/xphb%7Cgiant%20insect%20(spider)/action/web%20bolt", label: "Giant Insect (Spider) — Web Bolt", tracks: [
    track("Web", sourceStart, "Set speed to zero."),
  ] },
  { id: "2024|xphb|monster|giant%20insect/version/xphb%7Cgiant%20insect%20(spider)/trait/spider%20climb", label: "Giant Insect (Spider) — Spider Climb", excluded: passive },
  { id: "2024|xphb|monster|giant%20insect/version/xphb%7Cgiant%20insect%20(wasp)", label: "Giant Insect — Giant Insect (Wasp)", excluded: owner },
  { id: "2024|xphb|monster|giant%20insect/version/xphb%7Cgiant%20insect%20(wasp)/action/multiattack", label: "Giant Insect (Wasp) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|giant%20insect/version/xphb%7Cgiant%20insect%20(wasp)/action/poison%20jab", label: "Giant Insect (Wasp) — Poison Jab", excluded: instant },
  { id: "2024|xphb|monster|giant%20insect/version/xphb%7Cgiant%20insect%20(wasp)/trait/spider%20climb", label: "Giant Insect (Wasp) — Spider Climb", excluded: passive },
  { id: "2024|xphb|monster|otherworldly%20steed", label: "Otherworldly Steed", excluded: owner },
  { id: "2024|xphb|monster|otherworldly%20steed/action/otherworldly%20slam", label: "Otherworldly Steed — Otherworldly Slam", excluded: instant },
  { id: "2024|xphb|monster|otherworldly%20steed/bonus/fell%20glare%20(fiend%20only%3B%20recharges%20after%20a%20long%20rest)", label: "Otherworldly Steed — Fell Glare (Fiend Only; Recharges after a Long Rest)", tracks: [
    track("Glare", sourceEnd, "Use the summoner as source for timing and Wisdom save DC.", "frightened"),
  ] },
  { id: "2024|xphb|monster|otherworldly%20steed/bonus/fey%20step%20(fey%20only%3B%20recharges%20after%20a%20long%20rest)", label: "Otherworldly Steed — Fey Step (Fey Only; Recharges after a Long Rest)", excluded: instant },
  { id: "2024|xphb|monster|otherworldly%20steed/bonus/healing%20touch%20(celestial%20only%3B%20recharges%20after%20a%20long%20rest)", label: "Otherworldly Steed — Healing Touch (Celestial Only; Recharges after a Long Rest)", excluded: instant },
  { id: "2024|xphb|monster|otherworldly%20steed/trait/life%20bond", label: "Otherworldly Steed — Life Bond", excluded: passive },
  { id: "2024|xphb|monster|otherworldly%20steed/version/xphb%7Cotherworldly%20steed%20(celestial)", label: "Otherworldly Steed — Otherworldly Steed (Celestial)", excluded: owner },
  { id: "2024|xphb|monster|otherworldly%20steed/version/xphb%7Cotherworldly%20steed%20(celestial)/action/otherworldly%20slam", label: "Otherworldly Steed (Celestial) — Otherworldly Slam", excluded: instant },
  { id: "2024|xphb|monster|otherworldly%20steed/version/xphb%7Cotherworldly%20steed%20(celestial)/bonus/healing%20touch%20(recharges%20after%20a%20long%20rest)", label: "Otherworldly Steed (Celestial) — Healing Touch (Recharges after a Long Rest)", excluded: instant },
  { id: "2024|xphb|monster|otherworldly%20steed/version/xphb%7Cotherworldly%20steed%20(celestial)/trait/life%20bond", label: "Otherworldly Steed (Celestial) — Life Bond", excluded: passive },
  { id: "2024|xphb|monster|otherworldly%20steed/version/xphb%7Cotherworldly%20steed%20(fey)", label: "Otherworldly Steed — Otherworldly Steed (Fey)", excluded: owner },
  { id: "2024|xphb|monster|otherworldly%20steed/version/xphb%7Cotherworldly%20steed%20(fey)/action/otherworldly%20slam", label: "Otherworldly Steed (Fey) — Otherworldly Slam", excluded: instant },
  { id: "2024|xphb|monster|otherworldly%20steed/version/xphb%7Cotherworldly%20steed%20(fey)/bonus/fey%20step%20(recharges%20after%20a%20long%20rest)", label: "Otherworldly Steed (Fey) — Fey Step (Recharges after a Long Rest)", excluded: instant },
  { id: "2024|xphb|monster|otherworldly%20steed/version/xphb%7Cotherworldly%20steed%20(fey)/trait/life%20bond", label: "Otherworldly Steed (Fey) — Life Bond", excluded: passive },
  { id: "2024|xphb|monster|otherworldly%20steed/version/xphb%7Cotherworldly%20steed%20(fiend)", label: "Otherworldly Steed — Otherworldly Steed (Fiend)", excluded: owner },
  { id: "2024|xphb|monster|otherworldly%20steed/version/xphb%7Cotherworldly%20steed%20(fiend)/action/otherworldly%20slam", label: "Otherworldly Steed (Fiend) — Otherworldly Slam", excluded: instant },
  { id: "2024|xphb|monster|otherworldly%20steed/version/xphb%7Cotherworldly%20steed%20(fiend)/bonus/fell%20glare%20(recharges%20after%20a%20long%20rest)", label: "Otherworldly Steed (Fiend) — Fell Glare (Recharges after a Long Rest)", tracks: [
    track("Glare", sourceEnd, "Use the summoner as source for timing and Wisdom save DC.", "frightened"),
  ] },
  { id: "2024|xphb|monster|otherworldly%20steed/version/xphb%7Cotherworldly%20steed%20(fiend)/trait/life%20bond", label: "Otherworldly Steed (Fiend) — Life Bond", excluded: passive },
  { id: "2024|xphb|monster|undead%20spirit", label: "Undead Spirit", excluded: owner },
  { id: "2024|xphb|monster|undead%20spirit/action/deathly%20touch%20(ghostly%20only)", label: "Undead Spirit — Deathly Touch (Ghostly Only)", tracks: [
    track("Terror", targetEnd, "Apply to the hit creature.", "frightened"),
  ] },
  { id: "2024|xphb|monster|undead%20spirit/action/grave%20bolt%20(skeletal%20only)", label: "Undead Spirit — Grave Bolt (Skeletal Only)", excluded: instant },
  { id: "2024|xphb|monster|undead%20spirit/action/multiattack", label: "Undead Spirit — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|undead%20spirit/action/rotting%20claw%20(putrid%20only)", label: "Undead Spirit — Rotting Claw (Putrid Only)", tracks: [
    track("Rot", targetEnd, "Apply only if already poisoned on hit.", "paralyzed"),
  ] },
  { id: "2024|xphb|monster|undead%20spirit/trait/festering%20aura%20(putrid%20only)", label: "Undead Spirit — Festering Aura (Putrid Only)", tracks: [
    track("Festering", targetStart, "Apply independently to each failed Constitution save at turn start.", "poisoned"),
  ] },
  { id: "2024|xphb|monster|undead%20spirit/trait/incorporeal%20passage%20(ghostly%20only)", label: "Undead Spirit — Incorporeal Passage (Ghostly Only)", excluded: passive },
  { id: "2024|xphb|monster|undead%20spirit/version/xphb%7Cundead%20spirit%20(ghostly)", label: "Undead Spirit — Undead Spirit (Ghostly)", excluded: owner },
  { id: "2024|xphb|monster|undead%20spirit/version/xphb%7Cundead%20spirit%20(ghostly)/action/deathly%20touch", label: "Undead Spirit (Ghostly) — Deathly Touch", tracks: [
    track("Terror", targetEnd, "Apply to the hit creature.", "frightened"),
  ] },
  { id: "2024|xphb|monster|undead%20spirit/version/xphb%7Cundead%20spirit%20(ghostly)/action/multiattack", label: "Undead Spirit (Ghostly) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|undead%20spirit/version/xphb%7Cundead%20spirit%20(ghostly)/trait/incorporeal%20passage", label: "Undead Spirit (Ghostly) — Incorporeal Passage", excluded: passive },
  { id: "2024|xphb|monster|undead%20spirit/version/xphb%7Cundead%20spirit%20(putrid)", label: "Undead Spirit — Undead Spirit (Putrid)", excluded: owner },
  { id: "2024|xphb|monster|undead%20spirit/version/xphb%7Cundead%20spirit%20(putrid)/action/multiattack", label: "Undead Spirit (Putrid) — Multiattack", excluded: linked },
  { id: "2024|xphb|monster|undead%20spirit/version/xphb%7Cundead%20spirit%20(putrid)/action/rotting%20claw", label: "Undead Spirit (Putrid) — Rotting Claw", tracks: [
    track("Rot", targetEnd, "Apply only if already poisoned on hit.", "paralyzed"),
  ] },
  { id: "2024|xphb|monster|undead%20spirit/version/xphb%7Cundead%20spirit%20(putrid)/trait/festering%20aura", label: "Undead Spirit (Putrid) — Festering Aura", tracks: [
    track("Festering", targetStart, "Apply independently to each failed Constitution save at turn start.", "poisoned"),
  ] },
  { id: "2024|xphb|monster|undead%20spirit/version/xphb%7Cundead%20spirit%20(skeletal)", label: "Undead Spirit — Undead Spirit (Skeletal)", excluded: owner },
  { id: "2024|xphb|monster|undead%20spirit/version/xphb%7Cundead%20spirit%20(skeletal)/action/grave%20bolt", label: "Undead Spirit (Skeletal) — Grave Bolt", excluded: instant },
  { id: "2024|xphb|monster|undead%20spirit/version/xphb%7Cundead%20spirit%20(skeletal)/action/multiattack", label: "Undead Spirit (Skeletal) — Multiattack", excluded: linked },
];
