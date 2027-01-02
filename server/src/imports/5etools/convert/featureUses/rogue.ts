import { rollBonus, ac, change, impose, manual, minutes, next, remind, repeat, toHit, grantSpeed } from "../effectRules.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { UseAbility, UseResult } from "shared/domain/dnd5e/useRules.js";
import { effect, gives, saves, self, some } from "./martial.js";
import { one, spend, type ClassUses } from "./shared.js";

type Lasting = NonNullable<FeatureUse["effect"]>;
/** An effect of a Cunning Strike on whoever took the Sneak Attack. `dice`: what it takes off that damage, which goes into the attack. */
const strike = (key: string, name: string, dice: number, ability: UseAbility, lasting: Lasting, note?: string): FeatureUse => ({
  key, name: `Cunning Strike: ${name}`, limit: "turn", note: [`${dice}d6 less Sneak Attack damage.`, note].filter(Boolean).join(" "),
  steps: [saves(ability, one, effect)], effect: lasting,
});
const KIT = "You need a Poisoner's Kit.";
const VENOM = { on: "landed", kind: "damage", damageTypes: ["poison"], amount: { dice: { base: 2, sides: 6 } } } satisfies UseResult;

const psychicVeil: FeatureUse = {
  key: "psychic-veil", name: "Psychic Veil", timing: "action", cost: { pool: "psychic-veil", amount: 1 },
  steps: [gives(self, effect)],
  effect: { duration: minutes(60), ...impose("invisible"), ...remind("Ends right after you damage a creature or make one roll a save, or when you wish.") },
};
const rendMind: FeatureUse = {
  key: "rend-mind", name: "Rend Mind", cost: { pool: "rend-mind", amount: 1 }, note: "Whoever took Sneak Attack damage from your Psychic Blades.",
  steps: [saves("wis", one, effect)], effect: { duration: minutes(1), ...impose("stunned"), ...repeat("wis") },
};
const ghostWalk = (ends: string): FeatureUse => ({
  key: "ghost-walk", name: "Ghost Walk", timing: "bonus action", cost: { pool: "ghost-walk", amount: 1 },
  note: "Once it is spent, a destroyed soul trinket pays: choose that it is already marked.",
  steps: [gives(self, effect)],
  effect: { duration: minutes(10), ...change(grantSpeed("fly", 10, true)), reminders: [
    { context: "active", text: `Attack rolls against you have Disadvantage. Creatures and objects are Difficult Terrain to you. ${ends}` },
    { context: "end", text: "Inside a creature or an object now: 1d10 Force damage." }] },
});
const wails = (key: string, count: number, note: string, more: Pick<FeatureUse, "replaces"> = {}): FeatureUse => ({
  key, name: "Wails from the Grave", ...more, cost: { pool: "wails-from-the-grave", amount: 1 }, note,
  steps: [gives({ who: "creatures", count: { base: count } }, { kind: "damage", damageTypes: ["necrotic"], amount: { printed: true } })],
});
const WAILS = "Right after your Sneak Attack on your turn: a second creature that you see within 30 feet of the first.";
const BOTH_WAIL = "Right after your Sneak Attack on your turn: its target, and a second creature that you see within 30 feet of it.";
const CAST_ON_YOU = "Right after a creature casts a spell on you or with you in its area.";
/** What a stolen spell leaves on whoever cast it. */
const theft = { name: "Spell Thief: Steal", steps: [gives(one, effect)],
  effect: { duration: minutes(480), ...remind("Cannot cast the stolen spell. The Rogue has it instead.") } } satisfies Partial<FeatureUse>;

export const rogue: ClassUses = {
  "subclassFeature:bloodthirst|rogue|xphb|scion of the three|frhof|3|frhof": [
    spend("bloodthirst", "Bloodthirst", "bloodthirst", "reaction", "When damage leaves a visible enemy within 30 feet Bloodied and alive, teleport beside it and make a melee attack."),
  ],
  "subclassFeature:psychic teleportation|rogue|phb|soulknife|tce|9|tce": [
    spend("psychic-teleportation", "Psychic Teleportation", "psionic-energy-dice", "bonus action", "Throw a Psychic Blade to a visible empty space within ten times the die roll in feet and teleport there."),
  ],
  "subclassFeature:psychic teleportation|rogue|xphb|soulknife|xphb|9|xphb": [
    spend("psychic-teleportation", "Psychic Teleportation", "psionic-energy-dice", "bonus action", "Throw a Psychic Blade to a visible empty space within ten times the die roll in feet and teleport there."),
  ],

  "classFeature:poison (cost: 1d6)|rogue|xphb|5|xphb": [strike("poison", "Poison", 1, "con", { duration: minutes(1), ...impose("poisoned"), ...repeat("con") }, KIT)],
  "classFeature:trip (cost: 1d6)|rogue|xphb|5|xphb": [strike("trip", "Trip", 1, "dex", { duration: manual, ...impose("prone") }, "Large or smaller.")],
  "classFeature:daze (cost: 2d6)|rogue|xphb|14|xphb": [strike("daze", "Daze", 2, "con",
    { duration: next("target", "end"), ...remind("On its turn only one of these: move, an action or a Bonus Action.") })],
  "classFeature:knock out (cost: 6d6)|rogue|xphb|14|xphb": [strike("knock-out", "Knock Out", 6, "con",
    { duration: minutes(1), ...impose("unconscious"), ...repeat("con"), ...remind("Any damage ends this on it.", "damage") })],
  "classFeature:obscure (cost: 3d6)|rogue|xphb|14|xphb": [strike("obscure", "Obscure", 3, "dex", { duration: next("target", "end"), ...impose("blinded") })],

  // Each failed save brings the venom, so the repeated one is a step of its own.
  "subclassFeature:envenom weapons|rogue|xphb|assassin|xphb|13|xphb": [{
    ...strike("envenom", "Poison", 1, "con", { duration: minutes(1), ...impose("poisoned") }, `${KIT} The poison ignores Resistance.`), replaces: "poison",
    steps: [saves("con", one, VENOM, effect), { when: ["targetTurnEnd"], targets: { who: "affected" }, test: { kind: "save", ability: "con" },
      results: [VENOM, { on: "resisted", kind: "end" }] }],
  }],
  // Only a theft costs the use, and a failed save against a cantrip is none.
  "subclassFeature:spell thief|rogue|xphb|arcane trickster|xphb|17|xphb": [
    { key: "spell-thief", name: "Spell Thief", timing: "reaction", steps: [saves("int", one)],
      note: `${CAST_ON_YOU} On a failed save the spell does nothing to you. Not again after a theft until you finish a Long Rest.` },
    { ...theft, key: "steal", cost: { pool: "spell-thief", amount: 1 }, note: "After that failed save, if the spell is of level 1 or higher and of a level you can cast." },
  ],
  // Every attempt costs the use. It saves with whatever ability it casts with, which only the table knows.
  "subclassFeature:spell thief|rogue|phb|arcane trickster|phb|17|phb": [
    { key: "spell-thief", name: "Spell Thief", timing: "reaction", cost: { pool: "spell-thief", amount: 1 }, steps: [],
      note: `${CAST_ON_YOU} It rolls a save with its own casting ability against your spell save DC. If it fails, the spell does nothing to you.` },
    { ...theft, key: "steal", with: "spell-thief", note: "Only on a failed save, if the spell is of level 1 or higher and of a level you can cast." },
  ],
  "subclassFeature:psychic veil|rogue|xphb|soulknife|xphb|13|xphb": [psychicVeil],
  "subclassFeature:psychic veil|rogue|phb|soulknife|tce|13|tce": [psychicVeil],
  "subclassFeature:rend mind|rogue|xphb|soulknife|xphb|17|xphb": [rendMind],
  "subclassFeature:rend mind|rogue|phb|soulknife|tce|17|tce": [rendMind],

  "subclassFeature:insightful fighting|rogue|phb|inquisitive|xge|3|xge": [{
    key: "insightful", name: "Insightful Fighting", timing: "bonus action", single: "insightful-fighting", note: "Once your Insight has beaten the Deception of somebody you see who is not Incapacitated.",
    steps: [gives(one, effect)],
    effect: { duration: minutes(1), ...remind("The Rogue's Sneak Attack needs no Advantage against it, but still no Disadvantage.") },
  }],
  "subclassFeature:ambush master|rogue|phb|scout|xge|13|xge": [{
    key: "ambush", name: "Ambush Master", note: "The first creature you hit in the first round of a fight.",
    steps: [gives(one, effect)], effect: { duration: next("source", "start"), ...remind("Attack rolls against it have Advantage.") },
  }],
  "subclassFeature:panache|rogue|phb|swashbuckler|xge|9|xge": [{
    key: "panache", name: "Panache", timing: "action", note: "Once your Persuasion has beaten the Insight of somebody who hears you and shares a language with you.",
    steps: [gives(one, effect)],
    effect: { duration: minutes(1), variants: [
      { key: "hostile", name: "Hostile to you", rules: { reminders: [
        { context: "active", text: "Disadvantage on attack rolls against anybody but the Rogue, and no Opportunity Attacks on others." },
        { context: "active", text: "Ends when a companion of the Rogue attacks it or affects it with a spell, or once it and the Rogue are more than 60 feet apart." }] } },
      { key: "other", name: "Not hostile", rules: { ...impose("charmed"), ...remind("Takes the Rogue for a friendly acquaintance. Ends as soon as the Rogue or a companion harms it.") } },
    ] },
  }],

  "subclassFeature:wails from the grave|rogue|xphb|phantom|rhw|3|rhw": [wails("wails", 1, WAILS)],
  "subclassFeature:wails from the grave|rogue|phb|phantom|tce|3|tce": [wails("wails", 1, WAILS)],
  "subclassFeature:death's friend|rogue|xphb|phantom|rhw|17|rhw": [wails("wails-17", 2, BOTH_WAIL, { replaces: "wails" })],
  "subclassFeature:death's friend|rogue|phb|phantom|tce|17|tce": [wails("wails-17", 2, BOTH_WAIL, { replaces: "wails" })],
  "subclassFeature:ghost walk|rogue|xphb|phantom|rhw|13|rhw": [ghostWalk("You can end it at any time.")],
  "subclassFeature:ghost walk|rogue|phb|phantom|tce|13|tce": [ghostWalk("Your Bonus Action ends it.")],

  "subclassFeature:strike fear|rogue|xphb|scion of the three|frhof|9|frhof": [strike("terrify", "Terrify", 1, "wis",
    { duration: minutes(1), ...impose("frightened"), ...repeat("wis"), ...remind("The Rogue has Advantage on attack rolls against it.") })],

  "subclassFeature:aura of malevolence|rogue|xphb|scion of the three|frhof|13|frhof": [{
    key: "malevolence", name: "Aura of Malevolence", steps: [gives(some, { kind: "damage", damageTypes: ["necrotic", "poison", "psychic"], amount: { plus: [{ of: "int" }] } })],
    note: "As you teleport with Bloodthirst. Those you choose within 10 feet of the space you left or of the one you reach. The type your Dread Allegiance resists. Ignores Resistance.",
  }],

  "subclassFeature:panache|rogue|xphb|swashbuckler|wow|9|wow": [
    strike("goad", "Goad", 1, "wis", { duration: next("target", "end"), ...remind("Disadvantage on attack rolls against anybody but the Rogue, and no Opportunity Attacks on others.") }),
    { ...strike("awe", "Awe", 3, "wis", { duration: next("source", "end"), ...impose("charmed") }, "Those you choose within 30 feet."), steps: [saves("wis", some, effect)] },
  ],
  "subclassFeature:dashing strikes|rogue|xphb|swashbuckler|wow|13|wow": [
    { key: "invigorate", name: "Cunning Strike: Invigorate", limit: "turn", note: "2d6 less Sneak Attack damage. Somebody you see within 30 feet.",
      steps: [gives(one, effect)], effect: { duration: next("target", "end"), ...change(toHit("1d6"), rollBonus("save", "1d6")) } },
    { key: "parry", name: "Cunning Strike: Parrying Stance", limit: "turn", note: "2d6 less Sneak Attack damage. Roll 1d6 for the Armor Class.",
      steps: [gives(self, effect)], effect: { duration: next("source", "start"), ...change(ac({ ask: "the d6" })) } },
  ],
};
