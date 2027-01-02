import { speedLimit, rollBonus, cover, ac, allBut, change, defend, extra, growing, HANDS, impose, manual, MELEE, minutes, next, remind, repeat, WEAPON_DAMAGE, pace } from "../effectRules.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { UseResult, UseStep } from "shared/domain/dnd5e/useRules.js";
import { effect, gives, saves, self, some } from "./martial.js";
import { HALF_LEVEL, LEVEL, one, spend, type ClassUses } from "./shared.js";

const secondWind: FeatureUse = {
  key: "second-wind", name: "Second Wind", timing: "bonus action", cost: { pool: "second-wind", amount: 1 },
  steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: { printed: true } }] }],
};

const actionSurge = (note: string): FeatureUse => ({
  key: "action-surge", name: "Action Surge", cost: { pool: "action-surge", amount: 1 }, note,
  steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "extraAction" }] }],
});

type Effect = NonNullable<FeatureUse["effect"]>;
const YOUR_TURN = next("source", "start");
const YOUR_NEXT = next("source", "end");
const printed = { printed: true } as const;
const once = (text: string, duration = YOUR_TURN): Effect => ({ duration, ...remind(`${text} End this once it is rolled.`) });

const rally: FeatureUse = {
  key: "heroic-rally", name: "Heroic Rally", limit: "turn", note: "At the start of your turn, with 1 Hit Point or more and at most half of them.",
  steps: [gives(self, { kind: "heal", amount: { flat: { base: 5 }, plus: [{ of: "con" }] } })],
};
const eldritchStrike: FeatureUse = {
  key: "eldritch-strike", name: "Eldritch Strike", note: "On a hit with a weapon.",
  steps: [gives(one, effect)], effect: once("Disadvantage on its next save against a spell that the Fighter casts.", YOUR_NEXT),
};

const psiDie = { pool: "psionic-energy-dice", amount: 1 };
const psionicStrike: FeatureUse = {
  key: "psionic-strike", name: "Psionic Strike", cost: psiDie, limit: "turn", note: "On your turn, right after a weapon attack of yours damages a creature within 30 feet.",
  steps: [gives(one, { kind: "damage", damageTypes: ["force"], amount: printed })],
};
const thrust: FeatureUse = {
  key: "thrust", name: "Telekinetic Thrust", with: "psionic-strike", note: "Or move it up to 10 feet along the ground instead: then end the effect.",
  steps: [saves("str", { who: "affected" }, effect)], effect: { duration: manual, ...impose("prone") },
};
const guardedMind: FeatureUse = {
  key: "guarded-mind", name: "Guarded Mind", cost: psiDie, note: "At the start of your turn. Choose every effect that charms or frightens you, and no other.",
  steps: [gives(self, { kind: "end" })],
};
const bulwark: FeatureUse = {
  key: "bulwark", name: "Bulwark of Force", timing: "bonus action", cost: { pool: "bulwark-of-force", amount: 1 },
  note: "As many within 30 feet as your Intelligence modifier, at least one. You can be one of them.",
  steps: [gives(some, effect)], effect: { duration: minutes(1), endsWhen: ["sourceIncapacitated"], ...change(...cover(2)) },
};

/** A maneuver costs one die. That of a hit goes into the attack's damage. */
const maneuver = (key: string, name: string, steps: UseStep[], more: Pick<FeatureUse, "timing" | "note" | "effect">): FeatureUse =>
  ({ key, name, cost: { pool: "superiority-dice", amount: 1 }, ...more, steps });
const ADD = "Add the die to the attack's damage.";
const HIT = `On a hit. ${ADD}`;
const WEAPON_HIT = `On a hit with a weapon attack. ${ADD}`;
const STRIKE_HIT = `On a hit with a weapon or an Unarmed Strike. ${ADD}`;
const trip = (hit: string) => maneuver("trip", "Trip Attack", [saves("str", one, effect)], { note: `${hit} Large or smaller.`, effect: { duration: manual, ...impose("prone") } });
const menacing = (hit: string) => maneuver("menacing", "Menacing Attack", [saves("wis", one, effect)], { note: hit, effect: { duration: YOUR_NEXT, ...impose("frightened") } });
const goading = (hit: string) => maneuver("goading", "Goading Attack", [saves("wis", one, effect)],
  { note: hit, effect: { duration: YOUR_NEXT, ...remind("Disadvantage on attack rolls against anybody but the Fighter.") } });
const distracting = (hit: string) => maneuver("distracting", "Distracting Strike", [gives(one, effect)],
  { note: hit, effect: once("Advantage on the next attack roll against it by anybody but the Fighter.") });
/** The first attack's roll counts for the second creature too, so nobody rolls. */
const sweeping = (hit: string) => maneuver("sweeping", "Sweeping Attack",
  [gives(one, { kind: "damage", damageTypes: [...WEAPON_DAMAGE, ...allBut(...WEAPON_DAMAGE)], amount: printed })],
  { note: `On a hit with ${hit}. Another creature within 5 feet of the first and within your reach, if that attack roll hits it too. The attack's damage type.` });
const baitAndSwitch = maneuver("bait", "Bait and Switch", [gives(one, effect)], {
  note: "On your turn, for 5 feet of movement: swap places with a willing creature within 5 feet that is not Incapacitated. Choose which of you two gets the AC.",
  effect: { duration: YOUR_TURN, ...change(ac({ ask: "the Superiority Die" })) } });

/** One Arcane Shot a turn, whichever it is. */
const arcane = (hit: string) => (key: string, name: string, steps: UseStep[], more: Pick<FeatureUse, "note" | "effect" | "single"> = {}): FeatureUse =>
  ({ key, name, cost: { pool: "arcane-shot", amount: 1 }, limit: "turn", limitName: "Arcane Shot", ...more, note: `${hit} One Arcane Shot a turn.${more.note ? ` ${more.note}` : ""}`, steps });
const arrow = arcane("On a hit with an arrow from a shortbow or longbow in your Attack action.");
const shot = arcane("When a ranged attack with an Ammunition weapon hits and deals damage.");
const hurts = (type: string) => ({ on: "always", kind: "damage", damageTypes: [type], amount: printed } satisfies UseResult);
/** The hit's own extra damage, which no save lessens, and what a failed save adds. */
const pierced = (type: string, ability: "str" | "con" | "wis" | "cha"): UseStep =>
  ({ targets: one, test: { kind: "save", ability }, results: [hurts(type), { on: "landed", ...effect }] });
const banished: Effect = { duration: next("target", "end"), ...impose("incapacitated"), ...change(speedLimit(0)), ...remind("Banished. Comes back to its space or the nearest free one when this ends.") };
const beguiled: Effect = { duration: YOUR_TURN, ...impose("charmed"), ...remind("Ends if the one who charms it attacks it, damages it or makes it roll a save.") };
const CHARMER = "Choose who charms it:";

const rune = (key: string, name: string, more: Pick<FeatureUse, "timing" | "note" | "effect">, steps: UseStep[] = [gives(self, effect)]): FeatureUse =>
  ({ key, name, cost: { pool: key, amount: 1 }, ...more, steps });

export const fighter: ClassUses = {
  "optionalFeature:parry|xphb": [
    maneuver("parry", "Parry", [], { timing: "reaction", note: "Reduce incoming melee damage by the die plus your Strength or Dexterity modifier." }),
  ],
  "optionalFeature:parry|phb": [
    maneuver("parry", "Parry", [], { timing: "reaction", note: "Reduce incoming melee damage by the die plus your Dexterity modifier." }),
  ],
  "optionalFeature:riposte|xphb": [
    maneuver("riposte", "Riposte", [], { timing: "reaction", note: "After a melee miss against you, strike back with a melee weapon or Unarmed Strike. Add the die to damage on a hit." }),
  ],
  "optionalFeature:riposte|phb": [
    maneuver("riposte", "Riposte", [], { timing: "reaction", note: "After a melee miss against you, strike back with a melee weapon. Add the die to damage on a hit." }),
  ],
  "optionalFeature:brace|tce": [
    maneuver("brace", "Brace", [], { timing: "reaction", note: "Attack a creature you see entering your melee weapon’s reach. Add the die to damage on a hit." }),
  ],
  "optionalFeature:warding maneuver|wow": [
    maneuver("warding-maneuver", "Warding Maneuver", [], { timing: "reaction", note: "With a melee weapon or shield, add the die to AC against a hit on you or someone you see within 5 feet. Resist damage if still hit." }),
  ],
  "subclassFeature:protective field|fighter|phb|psi warrior|tce|3|tce": [
    spend("protective-field", "Protective Field", "psionic-energy-dice", "reaction", "Reduce damage to you or somebody you see within 30 feet by the die plus your Intelligence modifier, at least 1."),
  ],
  "subclassFeature:protective field|fighter|xphb|psi warrior|xphb|3|xphb": [
    spend("protective-field", "Protective Field", "psionic-energy-dice", "reaction", "Reduce damage to you or somebody you see within 30 feet by the die plus your Intelligence modifier, at least 1."),
  ],
  "subclassFeature:shadow martyr|fighter|phb|echo knight|egw|10|egw": [
    spend("shadow-martyr", "Shadow Martyr", "shadow-martyr", "reaction", "Before the roll against another creature you see, teleport your echo beside it to take the attack."),
  ],
  "subclassFeature:runic shield|fighter|phb|rune knight|tce|7|tce": [
    spend("runic-shield", "Runic Shield", "runic-shield", "reaction", "When another creature you see within 60 feet is hit, have the attacker reroll and keep the new roll."),
  ],
  "subclassFeature:warding maneuver|fighter|phb|cavalier|xge|7|xge": [
    spend("warding-maneuver", "Warding Maneuver", "warding-maneuver", "reaction", "With a melee weapon or shield, add 1d8 to AC against a hit on you or someone you see within 5 feet. Resist damage if still hit."),
  ],
  "subclassFeature:strength before death|fighter|phb|samurai|xge|18|xge": [
    spend("strength-before-death", "Strength before Death", "strength-before-death", "reaction", "At 0 HP unless killed outright. Take an extra turn before falling unconscious."),
  ],
  "optionalFeature:cloud rune|tce": [
    rune("cloud-rune", "Cloud Rune", { timing: "reaction", note: "Redirect a hit on you or somebody you see within 30 feet to a different creature within 30 feet other than the attacker. Keep the roll." }, []),
  ],
  "subclassFeature:know your enemy|fighter|xphb|battle master|xphb|7|xphb": [
    spend("know-your-enemy", "Know Your Enemy", "know-your-enemy", "bonus action", "Learn the Immunities, Resistances and Vulnerabilities of a creature you see within 30 feet."),
  ],
  "subclassFeature:telekinetic movement|fighter|phb|psi warrior|tce|3|tce": [
    spend("telekinetic-movement", "Telekinetic Movement", "telekinetic-movement", "action", "Shift another willing creature, or a loose object up to Large, that you see within 30 feet. It goes up to 30 feet to an empty space you see. A Tiny object can also go to or from your hand. With no use left, pay a Psionic Energy die at the counter on the sheet. In a fight that takes the action too."),
  ],
  "subclassFeature:telekinetic movement|fighter|xphb|psi warrior|xphb|3|xphb": [
    spend("telekinetic-movement", "Telekinetic Movement", "telekinetic-movement", "action", "Move a willing creature other than you, or a loose object up to Large, that you see within 30 feet. It goes up to 30 feet to an empty space you see. A Tiny object can also go to or from your hand. A Psionic Energy die can restore the use."),
  ],
  "subclassFeature:psi-powered leap|fighter|phb|psi warrior|tce|7|tce": [
    spend("psi-powered-leap", "Psi-Powered Leap", "psi-powered-leap", "bonus action", "Fly at twice your walking speed this turn. With no use left, pay a Psionic Energy die at the counter on the sheet. In a fight that takes the Bonus Action too."),
  ],
  "subclassFeature:psi-powered leap|fighter|xphb|psi warrior|xphb|7|xphb": [
    spend("psi-powered-leap", "Psi-Powered Leap", "psi-powered-leap", "bonus action", "Fly at twice your Speed this turn. A Psionic Energy die can restore the use."),
  ],
  "optionalFeature:feinting attack|phb": [
    maneuver("feinting-attack", "Feinting Attack", [], { timing: "bonus action", note: "Gain Advantage on your next attack this turn against a target within 5 feet. Add the die to damage on a hit." }),
  ],
  "optionalFeature:feinting attack|xphb": [
    maneuver("feinting-attack", "Feinting Attack", [], { timing: "bonus action", note: "Gain Advantage on your next attack this turn against a target within 5 feet. Add the die to damage on a hit." }),
  ],
  "optionalFeature:lunging attack|xphb": [
    maneuver("lunging-attack", "Lunging Attack", [], { timing: "bonus action", note: "Dash. Add the die to a melee hit in your Attack action this turn immediately after moving at least 5 feet straight." }),
  ],
  "optionalFeature:grappling strike|tce": [
    maneuver("grappling-strike", "Grappling Strike", [], { timing: "bonus action", note: "After a melee hit on your turn, add the die to the Athletics check to grapple that target." }),
  ],
  "optionalFeature:quick toss|tce": [
    maneuver("quick-toss", "Quick Toss", [], { timing: "bonus action", note: "Draw and throw a weapon with the Thrown property. Add the die to damage on a hit." }),
  ],

  "classFeature:second wind|fighter|xphb|1|xphb": [secondWind],
  "classFeature:second wind|fighter|phb|1|phb": [secondWind],
  "classFeature:second wind|warrior sidekick|tce|2|tce": [secondWind],
  "classFeature:action surge|fighter|xphb|2|xphb": [actionSurge("Take one more action, once on your turn. Not for the Magic action.")],
  "classFeature:action surge|fighter|phb|2|phb": [actionSurge("Take one more action, once on your turn.")],

  "subclassFeature:survivor|fighter|xphb|champion|xphb|18|xphb": [rally],
  "subclassFeature:survivor|fighter|phb|champion|phb|18|phb": [rally],
  "subclassFeature:eldritch strike|fighter|xphb|eldritch knight|xphb|10|xphb": [eldritchStrike],
  "subclassFeature:eldritch strike|fighter|phb|eldritch knight|phb|10|phb": [eldritchStrike],

  "subclassFeature:psionic strike|fighter|xphb|psi warrior|xphb|3|xphb": [psionicStrike],
  "subclassFeature:psionic strike|fighter|phb|psi warrior|tce|3|tce": [psionicStrike],
  "subclassFeature:telekinetic thrust|fighter|xphb|psi warrior|xphb|7|xphb": [thrust],
  "subclassFeature:telekinetic thrust|fighter|phb|psi warrior|tce|7|tce": [thrust],
  "subclassFeature:guarded mind|fighter|xphb|psi warrior|xphb|10|xphb": [guardedMind],
  "subclassFeature:guarded mind|fighter|phb|psi warrior|tce|10|tce": [guardedMind],
  "subclassFeature:bulwark of force|fighter|xphb|psi warrior|xphb|15|xphb": [bulwark],
  "subclassFeature:bulwark of force|fighter|phb|psi warrior|tce|15|tce": [{ ...bulwark, note: `${bulwark.note} You must see the others.` }],

  "subclassFeature:group recovery|fighter|xphb|banneret|frhof|3|frhof": [{
    key: "group-recovery", name: "Group Recovery", cost: { pool: "group-recovery", amount: 1 },
    note: "As Second Wind heals you. As many allies within 30 feet, from Fighter level 18 within 60, as your Charisma modifier, at least one.",
    steps: [gives(some, { kind: "heal", amount: printed })],
  }],
  "subclassFeature:team tactics|fighter|xphb|banneret|frhof|7|frhof": [{
    key: "team-tactics", name: "Team Tactics", with: "group-recovery", always: true, steps: [gives({ who: "affected" }, effect)],
    effect: { duration: YOUR_TURN, ...remind("Advantage on attack rolls, ability checks and saves.") },
  }],
  "subclassFeature:rallying cry|fighter|phb|purple dragon knight (banneret)|scag|3|scag": [{
    key: "rallying-cry", name: "Rallying Cry", with: "second-wind", note: "Up to three allies within 60 feet who see or hear you.",
    steps: [gives({ who: "creatures", count: { base: 3 } }, { kind: "heal", amount: LEVEL })],
  }],
  "subclassFeature:reclaim potential|fighter|phb|echo knight|egw|15|egw": [{
    key: "reclaim", name: "Reclaim Potential", cost: { pool: "reclaim-potential", amount: 1 }, note: "When damage destroys your echo and you have no temporary Hit Points.",
    steps: [gives(self, { kind: "tempHp", amount: printed })],
  }],
  "subclassFeature:fighting spirit|fighter|phb|samurai|xge|3|xge": [{
    key: "fighting-spirit", name: "Fighting Spirit", timing: "bonus action", cost: { pool: "fighting-spirit", amount: 1 },
    note: "Advantage on your weapon attack rolls this turn.",
    steps: [gives(self, { kind: "tempHp", amount: printed })],
  }],
  "subclassFeature:unwavering mark|fighter|phb|cavalier|xge|3|xge": [{
    key: "mark", name: "Unwavering Mark", note: "On a hit with a melee weapon.", steps: [gives(one, effect)],
    effect: { duration: YOUR_NEXT, endsWhen: ["sourceDead", "sourceIncapacitated"], reminders: [
      { context: "active", text: "Within 5 feet of the Cavalier: Disadvantage on attack rolls against anybody else. Ends when somebody else marks it." },
      { context: "active", text: "If it damages anybody but the Cavalier, they can make their special attack with a Bonus Action on their next turn." }] },
  }],
  "subclassFeature:ferocious charger|fighter|phb|cavalier|xge|15|xge": [{
    key: "charge", name: "Ferocious Charger", limit: "turn", note: "On your turn, on a hit right after 10 feet or more in a straight line.",
    steps: [saves("str", one, effect)], effect: { duration: manual, ...impose("prone") },
  }],

  "subclassFeature:giant's might|fighter|phb|rune knight|tce|3|tce": [{
    key: "giants-might", name: "Giant's Might", timing: "bonus action", cost: { pool: "giant-s-might", amount: 1 }, steps: [gives(self, effect)],
    effect: { duration: minutes(1), ...change(extra(growing("classLevel", [3, "1d6"], [10, "1d8"], [18, "1d10"]), undefined, { with: HANDS, when: "once on each of your turns" })), reminders: [
      { context: "active", text: "Large if there is room. From Fighter level 18 it can be Huge, with 5 feet more reach." },
      { context: "active", text: "Advantage on Strength checks and saves." }] },
  }],
  "optionalFeature:fire rune|tce": [rune("fire-rune", "Fire Rune", { note: "On a hit with a weapon.",
    effect: { duration: minutes(1), ...impose("restrained"), ...repeat("str"), ...remind("2d6 Fire damage at the start of its turn.", "start") } }, [
    { targets: one, test: { kind: "save", ability: "str" }, results: [{ on: "always", kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 2, sides: 6 } } }, { on: "landed", ...effect }] },
    { when: ["targetTurnStart"], ...gives({ who: "affected" }, { kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 2, sides: 6 } } }) },
  ])],
  "optionalFeature:frost rune|tce": [rune("frost-rune", "Frost Rune", { timing: "bonus action",
    effect: { duration: minutes(10), ...change(rollBonus("check", 2, { only: { abilities: ["str", "con"] } }), rollBonus("save", 2, { only: { abilities: ["str", "con"] } })) } })],
  "optionalFeature:hill rune|tce": [rune("hill-rune", "Hill Rune", { timing: "bonus action", effect: { duration: minutes(1), ...defend({ resist: WEAPON_DAMAGE }) } })],
  "optionalFeature:stone rune|tce": [rune("stone-rune", "Stone Rune", { timing: "reaction", note: "When a creature you see ends its turn within 30 feet.",
    effect: { duration: minutes(1), conditions: [{ name: "charmed" }, { name: "incapacitated", dependsOn: "charmed" }], ...repeat("wis"), ...change(speedLimit(0, "charmed")) } }, [saves("wis", one, effect)])],
  "optionalFeature:storm rune|tce": [rune("storm-rune", "Storm Rune", { timing: "bonus action", effect: { duration: minutes(1), endsWhen: ["sourceIncapacitated"],
    ...remind("Reaction: an attack roll, save or ability check of yours, or of somebody you see within 60 feet, gets Advantage or Disadvantage.") } })],

  "optionalFeature:trip attack|xphb": [trip(STRIKE_HIT)],
  "optionalFeature:trip attack|phb": [trip(WEAPON_HIT)],
  "optionalFeature:menacing attack|xphb": [menacing(HIT)],
  "optionalFeature:menacing attack|phb": [menacing(WEAPON_HIT)],
  "optionalFeature:goading attack|xphb": [goading(HIT)],
  "optionalFeature:goading attack|phb": [goading(WEAPON_HIT)],
  "optionalFeature:distracting strike|xphb": [distracting(HIT)],
  "optionalFeature:distracting strike|phb": [distracting(WEAPON_HIT)],
  "optionalFeature:sweeping attack|xphb": [sweeping("a melee weapon or an Unarmed Strike")],
  "optionalFeature:sweeping attack|phb": [sweeping("a melee weapon attack")],
  "optionalFeature:bait and switch|xphb": [baitAndSwitch],
  "optionalFeature:bait and switch|tce": [baitAndSwitch],
  "optionalFeature:evasive footwork|xphb": [maneuver("footwork", "Evasive Footwork", [gives(self, effect)], { timing: "bonus action", note: "Disengage is part of it.",
    effect: { duration: YOUR_TURN, ...change(ac({ ask: "the Superiority Die" })) } })],
  "optionalFeature:rally|xphb": [maneuver("rally", "Rally", [gives(one, { kind: "tempHp", amount: { ...printed, ...HALF_LEVEL } })], { timing: "bonus action", note: "An ally within 30 feet who sees or hears you." })],
  "optionalFeature:rally|phb": [maneuver("rally", "Rally", [gives(one, { kind: "tempHp", amount: printed })], { timing: "bonus action", note: "A friendly creature that sees or hears you." })],
  "optionalFeature:battle shout|wow": [maneuver("battle-shout", "Battle Shout", [gives(some, effect)], { timing: "bonus action", note: "Allies within 30 feet who hear you.",
    effect: { duration: YOUR_TURN, ...change(extra(growing("classLevel", [3, "1d8"], [10, "1d10"], [18, "1d12"]), undefined, { with: MELEE, reach: "melee", when: "on the next melee hit" })), ...remind("End this once the die is rolled.") } })],
  "optionalFeature:demoralizing shout|wow": [maneuver("demoralizing-shout", "Demoralizing Shout", [gives(some, effect)], { timing: "bonus action", note: "Enemies within 30 feet who hear you.",
    effect: { duration: YOUR_NEXT, ...change(extra(growing("classLevel", [3, "-1d8"], [10, "-1d10"], [18, "-1d12"]), undefined, { with: MELEE, reach: "melee", when: "on the next melee hit on anybody but the one who shouted" })), ...remind("End this once the die is rolled.") } })],
  "optionalFeature:mortal strike|wow": [maneuver("mortal-strike", "Mortal Strike", [gives(one, effect)], { note: HIT, effect: { duration: YOUR_NEXT, ...remind("Regains no Hit Points.") } })],
  "optionalFeature:heroic leap|wow": [maneuver("heroic-leap", "Heroic Leap", [saves("str", some, { kind: "damage", damageTypes: ["bludgeoning"], amount: printed, half: true })],
    { timing: "bonus action", note: "Jump as many feet as your Strength score. Everybody within 5 feet of where you land." })],

  "optionalFeature:banishing arrow|xge": [arrow("banishing", "Banishing Arrow", [saves("cha", one, effect)], { note: "From Fighter level 18 the hit deals 2d6 Force damage more.", effect: banished })],
  "optionalFeature:beguiling arrow|xge": [arrow("beguiling", "Beguiling Arrow", [pierced("psychic", "wis")], { note: `${CHARMER} an ally within 30 feet of it.`, effect: beguiled })],
  "optionalFeature:bursting arrow|xge": [arrow("bursting", "Bursting Arrow", [gives(some, hurts("force"))], { note: "The target and everybody else within 10 feet of it." })],
  "optionalFeature:enfeebling arrow|xge": [arrow("enfeebling", "Enfeebling Arrow", [pierced("necrotic", "con")], { effect: { duration: YOUR_TURN, ...remind("Its weapon attacks deal half damage.") } })],
  "optionalFeature:grasping arrow|xge": [arrow("grasping", "Grasping Arrow", [
    { targets: one, test: null, results: [hurts("poison"), { on: "always", ...effect }] },
    { when: ["trigger"], ...gives({ who: "affected" }, { kind: "damage", damageTypes: ["slashing"], amount: printed }) },
  ], { single: "grasping-arrow", effect: { duration: minutes(1), ...change(pace(-10)), reminders: [
    { context: "active", text: "The first time on each turn that it moves without teleporting it takes the Slashing damage." },
    { context: "active", text: "An action of it or of anybody who reaches it: Strength (Athletics) against the Arcane Shot DC to end this." }] } })],
  "optionalFeature:shadow arrow|xge": [arrow("shadow", "Shadow Arrow", [pierced("psychic", "wis")], { effect: { duration: YOUR_TURN, ...remind("Sees nothing farther than 5 feet away.") } })],
  "optionalFeature:banishing shot|au": [shot("banishing", "Banishing Shot", [pierced("psychic", "cha")], { effect: banished })],
  "optionalFeature:beguiling shot|au": [shot("beguiling", "Beguiling Shot", [pierced("psychic", "wis")], { note: `${CHARMER} you or an ally within 30 feet of it.`, effect: beguiled })],
  "optionalFeature:bursting shot|au": [shot("bursting", "Bursting Shot", [gives(some, hurts("force"))], { note: "The target and everybody within 10 feet of it." })],
  "optionalFeature:enfeebling shot|au": [shot("enfeebling", "Enfeebling Shot", [pierced("necrotic", "con")], {
    effect: { duration: next("target", "end"), ...impose("poisoned"), ...remind("Its hits deal less damage, by one roll of the Arcane Shot Die each.") } })],
  "optionalFeature:grasping shot|au": [shot("grasping", "Grasping Shot", [pierced("slashing", "str")], { single: "grasping-shot", effect: { duration: minutes(1), ...impose("restrained"), reminders: [
    { context: "active", text: "An action of it or of anybody who reaches it: Strength (Athletics) against the Arcane Shot DC to end this." }] } })],
  "optionalFeature:shadow shot|au": [shot("shadow", "Shadow Shot", [pierced("psychic", "wis")], { effect: { duration: next("target", "end"), ...impose("blinded") } })],
};
