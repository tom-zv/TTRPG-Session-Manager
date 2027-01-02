import { pace, grantSpeed, speedLimit, ac, ANY_DAMAGE, change, extra, grappleEndings, impose, manual, minutes, next, remind } from "../effectRules.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import { effect, gives, saves, self, some } from "./martial.js";
import { anySlot, one, type ClassUses } from "./shared.js";

// Feats and species. A trait that comes at a later character level says so in its note: the species is one card for all of them.

const YOUR_TURN = next("source", "start");
const PROFICIENCY = { plus: [{ of: "proficiency" as const }] };
const onHit = (key: string, name: string, note: string, text: string | number, limit?: "turn"): FeatureUse => ({
  key, name, note, ...(limit && { limit }), steps: [gives(one, effect)], effect: { duration: YOUR_TURN, ...(typeof text === "number" ? change(pace(text)) : remind(text)) },
});

const revelation = (key: string, name: string, type: string, text: string): FeatureUse => ({
  key, name: `Celestial Revelation: ${name}`, timing: "bonus action", cost: { pool: "celestial-revelation", amount: 1 }, note: "From character level 3.",
  steps: [gives(self, effect)],
  effect: { duration: minutes(1), ...change(...key === "wings" ? [grantSpeed("fly", "walk")] : [], extra({ of: "proficiency" }, type.toLowerCase(), { with: ANY_DAMAGE, when: "once on each of your turns" })), ...remind(`${text}Ends when dismissed.`) },
});
const shroud = revelation("shroud", "Necrotic Shroud", "Necrotic", "");
const radiance = revelation("radiance", "Inner Radiance", "Radiant", "Bright Light for 10 feet. ");

const largeForm: FeatureUse = {
  key: "large-form", name: "Large Form", timing: "bonus action", cost: { pool: "large-form", amount: 1 }, note: "From character level 5, with room for it.",
  steps: [gives(self, effect)], effect: { duration: minutes(10), ...change(pace(10)), ...remind("Large. Advantage on Strength checks. Ends when dismissed.") },
};

export const origins: ClassUses = {
  "feat:adept of the white robes|dsotdq": [{
    key: "protective-ward", name: "Protective Ward", timing: "reaction", ...anySlot(), steps: [],
    note: "As you or a creature you see within 30 feet takes damage: it is lower by one d6 for each level of the slot, plus the modifier of the feat's spellcasting ability.",
  }],
  "feat:boon of the night spirit|xphb": [{
    key: "merge", name: "Merge with Shadows", timing: "bonus action", note: "In Dim Light or Darkness.",
    steps: [gives(self, effect)], effect: { duration: manual, ...impose("invisible"), ...remind("Ends right after an action, a Bonus Action or a Reaction.") },
  }],
  "feat:chef|xphb": [{ key: "treat", name: "Bolstering Treat", note: "Whoever eats one of your treats, as its own Bonus Action.", steps: [gives(one, { kind: "tempHp", amount: PROFICIENCY })] }],
  "feat:crusher|xphb": [onHit("critical", "Crusher: Critical Hit", "On a Critical Hit with Bludgeoning damage.", "Attack rolls against it have Advantage.")],
  "feat:defensive duelist|xphb": [{
    key: "parry", name: "Parry", timing: "reaction", note: "With a Finesse weapon in hand, as a melee attack hits you.",
    steps: [gives(self, effect)], effect: { duration: YOUR_TURN, ...change(ac({ of: "proficiency" }, { when: "against melee attacks" })), ...remind("The attack that set this off counts too.") },
  }],
  "feat:grappler|xphb": [{
    key: "punch-and-grab", name: "Punch and Grab", limit: "turn", note: "Once the creature you hit with an Unarmed Strike has failed its save against the grapple.",
    steps: [gives(one, effect)], effect: { duration: manual, ...impose("grappled"), endsWhen: [...grappleEndings] },
  }],
  "feat:inspiring leader|xphb": [{
    key: "performance", name: "Bolstering Performance", note: "After a rest, up to six allies within 30 feet, you among them if you like. Your level and the modifier of the ability this feat raised.",
    steps: [gives({ who: "creatures", count: { base: 6 } }, { kind: "tempHp", amount: "byHand" })],
  }],
  "feat:poisoner|xphb": [{
    key: "poison", name: "Brew Poison", note: "A creature that took damage from the poisoned item. The dose is used up then, or after 1 minute. The poison ignores Resistance.",
    steps: [saves("con", one, { kind: "damage", damageTypes: ["poison"], amount: { dice: { base: 2, sides: 8 } } }, effect)],
    effect: { duration: next("source", "end"), ...impose("poisoned") },
  }],
  "feat:protection|xphb": [{
    key: "protection", name: "Protection", timing: "reaction", note: "With a Shield in hand, as somebody within 5 feet of you is attacked.",
    steps: [gives(one, effect)], effect: { duration: YOUR_TURN, ...remind("Attack rolls against it have Disadvantage while its protector is within 5 feet.") },
  }],
  "feat:sentinel|xphb": [{
    key: "halt", name: "Halt", note: "The creature you hit with an Opportunity Attack.",
    steps: [gives(one, effect)], effect: { duration: manual, ...change(speedLimit(0)), ...remind("Ends with this turn.") },
  }],
  "feat:shield master|xphb": [{
    key: "bash", name: "Shield Bash", limit: "turn", note: "The creature within 5 feet that you hit with a Melee weapon. In place of falling you can push it 5 feet away.",
    steps: [saves("str", one, { ...effect, if: "you make it fall" })], effect: { duration: manual, ...impose("prone") },
  }],
  "feat:slasher|xphb": [
    onHit("hamstring", "Hamstring", "On a hit with Slashing damage.", -10, "turn"),
    onHit("critical", "Slasher: Critical Hit", "On a Critical Hit with Slashing damage.", "Disadvantage on attack rolls."),
  ],

  "species:aasimar|xphb": [
    revelation("wings", "Heavenly Wings", "Radiant", ""),
    { ...radiance, steps: [...radiance.steps, { when: ["casterTurnEnd"], targets: some, test: null, results: [{ on: "always", kind: "damage", damageTypes: ["radiant"], amount: PROFICIENCY }] }],
      note: `${radiance.note} At the end of your turns it burns every creature within 10 feet of you.` },
    { ...shroud, steps: [gives(self, effect), saves("cha", some, { ...effect, variant: "fear" })], note: `${shroud.note} The save is for creatures within 10 feet that are no allies.`,
      effect: { ...shroud.effect!, variants: [{ key: "fear", name: "Fear", rules: { duration: next("source", "end"), ...impose("frightened"), reminders: [], changes: [] } }] } },
  ],
  "species:dragonborn|xphb": [{
    key: "flight", name: "Draconic Flight", timing: "bonus action", cost: { pool: "draconic-flight", amount: 1 }, note: "From character level 5.",
    steps: [gives(self, effect)], effect: { duration: minutes(10), endsWhen: ["sourceIncapacitated"], ...change(grantSpeed("fly", "walk")), ...remind("Ends when dismissed.") },
  }],
  "species:dwarf|xphb": [{
    key: "stonecunning", name: "Stonecunning", timing: "bonus action", cost: { pool: "stonecunning", amount: 1 },
    steps: [gives(self, effect)], effect: { duration: minutes(10), ...remind("Tremorsense 60 feet while touching stone.") },
  }],
  "species:goliath|xphb": [largeForm],
  "lineage:goliath; frost giant ancestry|goliath|xphb|xphb": [largeForm, {
    key: "chill", name: "Frost's Chill", cost: { pool: "giant-ancestry", amount: 1 }, note: "The creature you hit and damaged.",
    steps: [gives(one, { kind: "damage", damageTypes: ["cold"], amount: { dice: { base: 1, sides: 6 } } }, effect)], effect: { duration: YOUR_TURN, ...change(pace(-10)) },
  }],
  "lineage:goliath; hill giant ancestry|goliath|xphb|xphb": [largeForm, {
    key: "tumble", name: "Hill's Tumble", cost: { pool: "giant-ancestry", amount: 1 }, note: "The Large or smaller creature you hit and damaged.",
    steps: [gives(one, effect)], effect: { duration: manual, ...impose("prone") },
  }],
  "species:orc|xphb": [{
    key: "rush", name: "Adrenaline Rush", timing: "bonus action", cost: { pool: "adrenaline-rush", amount: 1 }, note: "You Dash as well.",
    steps: [gives(self, { kind: "tempHp", amount: PROFICIENCY })],
  }],
};
