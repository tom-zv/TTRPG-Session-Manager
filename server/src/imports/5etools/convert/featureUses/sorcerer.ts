import { rollBonus, grantSpeed, speedLimit, ac, allBut, change, defend, impose, manual, minutes, next, remind } from "../effectRules.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { LastingRules } from "shared/domain/dnd5e/useRules.js";
import type { UseStep } from "shared/domain/dnd5e/useRules.js";
import { effect, gives, saves, self, some } from "./martial.js";
import { bond, one, payAgain, spend, type ClassUses } from "./shared.js";

/** Both ways to start it share one name: the board counts effects of one name once, so the DC never rises twice. */
const innate = (key: string, name: string, cost: FeatureUse["cost"], text: string, note?: string): FeatureUse => ({
  key, name, timing: "bonus action", cost, ...(note && { note }), steps: [gives(self, effect)],
  effect: { duration: minutes(1), ...change(rollBonus("dc", 1, { only: { purpose: "spell", spellClass: "holder" } })), ...remind(`Sorcerer spell attacks have Advantage.${text}`) },
});
const adaptation = (key: string, name: string, text: string) => ({ key, name, rules: remind(text) });
/** What a row of the table leaves on somebody. A row that only does something at once, or casts a spell, stands on the card. */
const surge = (key: string, name: string, rules: LastingRules) => ({ key, name: `${key.slice(0, 5)} ${name}`, rules });

/** The older one also ends with its Sorcerer's senses. */
const telepathy = (more: Partial<NonNullable<FeatureUse["effect"]>> = {}): FeatureUse[] => [bond("telepathy", "Telepathic Speech", "Sorcerer", more)];

/** Both printings give the same changes. */
const REVELATION: FeatureUse[] = [{
  key: "revelation", name: "Revelation in Flesh", timing: "bonus action", cost: { pool: "sorcery-points", amount: 1 },
  note: "One change for each Sorcery Point. Take this again for another in the same Bonus Action. They end together.",
  steps: [gives(self, effect)],
  effect: { duration: minutes(10), variants: [
    { key: "aquatic", name: "Aquatic Adaptation", rules: { ...change(grantSpeed("swim", "walk x2")), ...remind("Breathes underwater.") } },
    { key: "flight", name: "Glistening Flight", rules: change(grantSpeed("fly", "walk", true)) },
    adaptation("sight", "See the Invisible", "Sees Invisible creatures within 60 feet that have no Total Cover."),
    adaptation("worm", "Wormlike Movement", "Fits through gaps 1 inch wide. 5 feet of movement end a grapple or a nonmagical restraint."),
  ] },
}];

const BASTION: FeatureUse[] = [{
  key: "bastion", name: "Bastion of Law", timing: "action", single: "bastion", note: "You or somebody you see within 30 feet. Take 1 to 5 Sorcery Points off by hand: one d8 for each.",
  steps: [gives(one, effect)],
  effect: { duration: manual, ...remind("As it takes damage it can roll any of the ward's d8s and lower the damage by the total. Ends without dice or after the Sorcerer's Long Rest.") },
}];

const trance = (price: string): FeatureUse[] => [{
  key: "trance", name: "Trance of Order", timing: "bonus action", cost: { pool: "trance-of-order", amount: 1 }, note: price,
  steps: [gives(self, effect)],
  effect: { duration: minutes(1), ...remind("Attack rolls against the Sorcerer never have Advantage. A 9 or lower on the d20 of a D20 Test can count as a 10.") },
}];

const implosion = (price: string): FeatureUse[] => [{
  key: "implosion", name: "Warping Implosion", timing: "action", cost: { pool: "warping-implosion", amount: 1 },
  note: `You teleport up to 120 feet. Those within 30 feet of the space you left save. On a failure they are pulled toward it. ${price}`,
  steps: [saves("str", some, { kind: "damage", damageTypes: ["force"], amount: { dice: { base: 3, sides: 10 } }, half: true })],
}];

const cavalcade = (price: string): FeatureUse[] => [{
  key: "cavalcade", name: "Clockwork Cavalcade", timing: "action", cost: { pool: "clockwork-cavalcade", amount: 1 },
  note: `A 30-foot Cube from you. Divide the Hit Points among those in it, and end each spell of level 6 or lower that you choose. ${price}`,
  steps: [gives(some, { kind: "heal", amount: { flat: { base: 100 } }, shared: true }), gives(some, { kind: "end" })],
}];

/** The half of a presence: the aura on the Sorcerer, and what it puts on an enemy that starts its turn there. */
const presence = (key: string, name: string, condition: "charmed" | "frightened"): FeatureUse => ({
  key, name: `Draconic Presence: ${name}`, timing: "action", concentration: true, cost: { pool: "sorcery-points", amount: 5 },
  note: "Each hostile creature that starts its turn within 60 feet saves. One that succeeds is immune to your aura for 24 hours.",
  steps: [gives(self, { kind: "effect", variant: "aura" }), { when: ["trigger"], ...saves("wis", one, { kind: "effect", variant: "held" }) }],
  effect: { duration: minutes(1), variants: [
    { key: "aura", name: "Aura", rules: remind(`Aura of ${name.toLowerCase()} within 60 feet.`) },
    { key: "held", name: name === "Awe" ? "Charmed" : "Frightened", rules: { ...impose(condition), ...remind("Until the aura ends.") } },
  ] },
});

/** What both printings of the spellfire burst give. From level 14 the numbers grow. */
const spellfire = (honed: boolean): FeatureUse[] => [
  { key: honed ? "flames-honed" : "flames", name: "Bolstering Flames", limit: "turn", ...(honed && { replaces: "flames" }),
    note: "As you spend Sorcery Points on your turn as part of a Magic action or a Bonus Action. You or a creature you see within 30 feet.",
    steps: [gives(one, { kind: "tempHp", amount: { dice: { base: 1, sides: 4 }, plus: honed ? [{ of: "cha" }, { of: "classLevel" }] : [{ of: "cha" }] } })] },
  { key: honed ? "fire-honed" : "fire", name: "Radiant Fire", limit: "turn", ...(honed && { replaces: "fire" }),
    note: "As you spend Sorcery Points on your turn as part of a Magic action or a Bonus Action. A creature you see within 30 feet.",
    steps: [gives(one, { kind: "damage", damageTypes: ["fire", "radiant"], amount: { dice: { base: 1, sides: honed ? 8 : 4 } } })] },
];

/** A rider on a spell of the given damage, as much as half the level. */
const eruption = (key: string, name: string, note: string, damageTypes: string[], atLeast?: 1): FeatureUse => ({
  key, name, note, steps: [gives(some, { kind: "damage", damageTypes, amount: { plus: [{ of: "classLevel", times: 0.5 }], ...(atLeast && { atLeast }) } })],
});

/** A reaction to a melee hit that answers with the level as damage. */
const fury = (key: string, name: string, damageType: string, note: string, ...more: UseStep[]): FeatureUse => ({
  key, name, timing: "reaction", note, steps: [gives(one, { kind: "damage", damageTypes: [damageType], amount: { plus: [{ of: "classLevel" }] } }), ...more],
});

const lunar = (phase: "full-moon" | "new-moon" | "crescent-moon", name: string, use: Omit<FeatureUse, "key" | "name" | "cost" | "timing">): FeatureUse => ({
  key: phase, name: `Lunar Phenomenon: ${name}`, timing: "bonus action", cost: { pool: `lunar-phenomenon-${phase}`, amount: 1 }, ...use,
});

const unearthly: FeatureUse[] = [{
  key: "recovery", name: "Unearthly Recovery", timing: "bonus action", cost: { pool: "unearthly-recovery", amount: 1 },
  note: "Below half your Hit Points. You regain half your Hit Point maximum.", steps: [gives(self, { kind: "heal", amount: "byHand" })],
}];

/** The older table has a row for each two numbers. What a row does at once, or a spell, stands on the card. */
const OLD_SURGE: FeatureUse[] = [
  { key: "surge", name: "Wild Magic Surge", note: "What the row you rolled leaves on you. What it leaves on others is a use of its own. Rows that are not here are done at once or by hand. A spell from the table takes no concentration: put its effect on by hand, without concentration.",
    steps: [gives(self, effect)],
    effect: { duration: minutes(1), variants: [
      surge("01-02", "More surges", { reminders: [{ context: "start", text: "Roll on the table again. 01 to 02 does nothing then." }] }),
      surge("03-04", "Sight", remind("Sees any invisible creature in its line of sight.")),
      surge("05-06", "Visitors", remind("Creatures run by the GM appear: on 05 to 06 a modron within 5 feet, on 37 to 38 1d6 frightened flumphs within 60, on 47 to 48 a unicorn within 5. They are gone when this ends.")),
      surge("15-16", "Healing", { reminders: [{ context: "start", text: "Regains 5 Hit Points." }] }),
      surge("17-18", "Oddity", { duration: manual, ...remind("17 to 18 feather beard until a sneeze. 23 to 24 blue skin until Remove Curse. For 1 minute: 25 to 26 third eye, Advantage on Perception by sight. 49 to 50 cannot speak. 57 to 58 a flammable object it touches burns, unless somebody else wears or carries it. 61 to 62 must shout. 79 to 80 butterflies. 93 to 94 one size larger. 97 to 98 music.") }),
      surge("21-22", "Weak saves", remind("Disadvantage on saves against the next spell the Sorcerer casts that asks for one. Ends with it.")),
      surge("27-28", "Quick casting", remind("Spells that take an action take a Bonus Action.")),
      surge("31-32", "Astral Plane", { duration: next("source", "end"), ...remind("Away on the Astral Plane. Comes back to its space, or the nearest free one.") }),
      surge("33-34", "Highest damage", remind("The next spell that deals damage deals the most its dice can. Ends with it.")),
      surge("41-42", "Potted plant", { duration: next("source", "start"), ...impose("incapacitated"), ...defend({ vulnerable: allBut() }), ...remind("Ends at 0 Hit Points.") }),
      surge("43-44", "Teleport", remind("Can teleport up to 20 feet as a Bonus Action.")),
      surge("51-52", "Shield", { ...change(ac(2)), ...remind("Magic Missile does nothing.") }),
      surge("67-68", "Frightened", { duration: next("source", "end"), ...impose("frightened"), ...remind("Of the nearest creature.") }),
      surge("71-72", "Resistance", defend({ resist: allBut() })),
      surge("75-76", "Light", remind("Bright Light for 30 feet. Whoever ends its turn within 5 feet is Blinded.")),
      surge("89-90", "Invisibility", { ...impose("invisible"), ...remind("Nobody hears the Sorcerer. Ends once it attacks or casts a spell.") }),
      surge("91-92", "Second life", { ...remind("If the Sorcerer dies, it revives at once as if by Reincarnate.") }),
    ] } },
  { key: "surge-others", name: "Wild Magic Surge: others", note: "The rows that leave something on other creatures too. Choose the Sorcerer as well where the row says every creature.",
    steps: [gives(some, effect)],
    effect: { duration: minutes(1), variants: [
      surge("69-70", "Invisibility", { ...impose("invisible"), ...remind("Every creature within 30 feet. Ends on each once it attacks or casts a spell.") }),
      surge("73-74", "Poison", { duration: manual, ...impose("poisoned"), ...remind("A random creature within 60 feet, for 1d4 hours.") }),
      surge("75-76-blinded", "Blinded by it", { duration: next("target", "end"), ...impose("blinded") }),
      surge("95-96", "Piercing", { ...defend({ vulnerable: ["piercing"] }), ...remind("The same for every creature within 30 feet.") }),
    ] } },
  { key: "surge-action", name: "Wild Magic Surge: 81-82", note: "One more action on this turn.", steps: [gives(self, { kind: "extraAction" })] },
];

/** Only the revised printings change a cast. A legacy option keeps its own instructions and price. */
const metamagic = (name: string, price: number | "level", note: string, action?: "bonus action" | "twin" | "extend" | "transmute" | "heightened" | "careful"): FeatureUse[] => [{
  key: name.toLowerCase(), name: name + " Spell", steps: [], note,
  onCast: {
    group: "metamagic",
    ...((name === "Empowered" || name === "Seeking") && { beside: true }),
    ...(name === "Empowered" && { rollsDamage: true }),
    ...(name === "Seeking" && { spellAttack: true }),
    ...(name === "Distant" && { notSelf: true }),
    ...(action === "bonus action" ? { takes: action } : action && { change: action }),
  },
  cost: { pool: "sorcery-points", ...price === "level" ? { per: { level: 1 } } : { amount: price } },
  ...(action === "bonus action" && { limit: "turn" }),
}];

const distant = "Double a range of at least 5 feet. Touch reaches 30 feet. Self stays Self.";
const empowered = "Reroll up to your Charisma modifier in damage dice (minimum one). Keep the new rolls.";
const seeking = "On a missed spell attack, reroll the d20 and keep the new roll.";
const transmuted = "Swap one damage type throughout the spell. Choose from acid, cold, fire, lightning, poison and thunder.";
const careful = "Choose other creatures up to your Charisma modifier (minimum one). They succeed on the save.";

export const sorcerer: ClassUses = {
  "optionalFeature:careful spell|xphb": metamagic("Careful", 1, careful + " Where a save halves damage, they take none.", "careful"),
  "optionalFeature:careful spell|phb": metamagic("Careful", 1, careful + " Apply any damage for a success."),
  "optionalFeature:distant spell|xphb": metamagic("Distant", 1, distant),
  "optionalFeature:distant spell|phb": metamagic("Distant", 1, distant),
  "optionalFeature:empowered spell|xphb": metamagic("Empowered", 1, empowered),
  "optionalFeature:empowered spell|phb": metamagic("Empowered", 1, empowered),
  "optionalFeature:extended spell|xphb": metamagic("Extended", 1, "Double a duration of at least a minute, up to 24 hours. Advantage on saves to maintain this spell’s Concentration.", "extend"),
  "optionalFeature:extended spell|phb": metamagic("Extended", 1, "Double a duration of at least a minute, up to 24 hours."),
  "optionalFeature:heightened spell|xphb": metamagic("Heightened", 2, "Choose one target now. It has Disadvantage on every save against this casting.", "heightened"),
  "optionalFeature:heightened spell|phb": metamagic("Heightened", 3, "One target has Disadvantage on its first save against this casting."),
  "optionalFeature:quickened spell|xphb": metamagic("Quickened", 2, "An action becomes a Bonus Action. No other spell of level 1 or higher this turn, even without a slot.", "bonus action"),
  "optionalFeature:quickened spell|phb": metamagic("Quickened", 2, "Use a Bonus Action instead of an action. The only other spell this turn is a cantrip taking an action."),
  "optionalFeature:seeking spell|xphb": metamagic("Seeking", 1, seeking),
  "optionalFeature:seeking spell|tce": metamagic("Seeking", 2, seeking),
  "optionalFeature:subtle spell|xphb": metamagic("Subtle", 1, "Only costly or consumed materials are needed. No words or gestures."),
  "optionalFeature:subtle spell|phb": metamagic("Subtle", 1, "No words or gestures. Materials still apply."),
  "optionalFeature:transmuted spell|xphb": metamagic("Transmuted", 1, transmuted, "transmute"),
  "optionalFeature:transmuted spell|tce": metamagic("Transmuted", 1, transmuted),
  "optionalFeature:twinned spell|xphb": metamagic("Twinned", 1, "For a spell that gains a creature at a higher level. Resolve one level higher for the same slot.", "twin"),
  "optionalFeature:twinned spell|phb": metamagic("Twinned", "level", "Choose a second creature in range for a single-target spell. Self does not qualify."),
  "subclassFeature:bend luck|sorcerer|phb|wild|phb|6|phb": [
    spend("bend-luck", "Bend Luck", "sorcery-points", "reaction", "Just after another creature you see rolls a check, save or attack, add or subtract 1d4.", 2),
  ],
  "subclassFeature:bend luck|sorcerer|xphb|wild magic|xphb|6|xphb": [
    spend("bend-luck", "Bend Luck", "sorcery-points", "reaction", "Just after another creature you see rolls a check, save or attack, add or subtract 1d4."),
  ],
  "subclassFeature:restore balance|sorcerer|phb|clockwork soul|tce|1|tce": [
    spend("restore-balance", "Restore Balance", "restore-balance", "reaction", "Cancel Advantage and Disadvantage before a d20 roll you see within 60 feet."),
  ],
  "subclassFeature:restore balance|sorcerer|xphb|clockwork|xphb|3|xphb": [
    spend("restore-balance", "Restore Balance", "restore-balance", "reaction", "Cancel Advantage and Disadvantage before a d20 roll you see within 60 feet."),
  ],
  "subclassFeature:favored by the gods|sorcerer|phb|divine soul|xge|1|xge": [
    spend("favored-by-the-gods", "Favored by the Gods", "favored-by-the-gods", undefined, "Add 2d4 after missing an attack or failing a save."),
  ],
  "subclassFeature:strength of the grave|sorcerer|phb|shadow|xge|1|xge": [
    spend("strength-of-the-grave", "Strength of the Grave", "strength-of-the-grave", undefined, "At 0 HP from a noncritical hit or other damage except Radiant. Spend only on a successful Charisma save against 5 plus damage and stay at 1 HP."),
  ],
  "subclassFeature:waxing and waning|sorcerer|phb|lunar|dsotdq|6|dsotdq": [
    spend("waxing-and-waning", "Waxing and Waning", "sorcery-points", "bonus action", "Switch lunar phases. Change the phase in Features › Lunar Embodiment."),
  ],

  "subclassFeature:telepathic speech|sorcerer|xphb|aberrant|xphb|3|xphb": telepathy(),
  "subclassFeature:telepathic speech|sorcerer|phb|aberrant mind|tce|1|tce": telepathy({ endsWhen: ["sourceIncapacitated", "sourceDead"] }),
  "classFeature:innate sorcery|sorcerer|xphb|1|xphb": [innate("innate", "Innate Sorcery", { pool: "innate-sorcery", amount: 1 }, "")],
  "classFeature:sorcery incarnate|sorcerer|xphb|7|xphb": [innate("innate-points", "Innate Sorcery", { pool: "sorcery-points", amount: 2 },
    " Up to two Metamagic options on each spell.", "Only with no use of Innate Sorcery left.")],
  "subclassFeature:revelation in flesh|sorcerer|xphb|aberrant|xphb|14|xphb": REVELATION,
  "subclassFeature:revelation in flesh|sorcerer|phb|aberrant mind|tce|14|tce": REVELATION,
  "subclassFeature:bastion of law|sorcerer|xphb|clockwork|xphb|6|xphb": BASTION,
  "subclassFeature:bastion of law|sorcerer|phb|clockwork soul|tce|6|tce": BASTION,
  "subclassFeature:trance of order|sorcerer|xphb|clockwork|xphb|14|xphb": trance("5 Sorcery Points give the use back."),
  "subclassFeature:trance of order|sorcerer|phb|clockwork soul|tce|14|tce": trance(payAgain("5 Sorcery Points")),
  "subclassFeature:dragon wings|sorcerer|xphb|draconic|xphb|14|xphb": [{
    key: "wings", name: "Dragon Wings", timing: "bonus action", cost: { pool: "dragon-wings", amount: 1 }, note: "3 Sorcery Points give the use back.",
    steps: [gives(self, effect)], effect: { duration: minutes(60), ...change(grantSpeed("fly", 60)), ...remind("Until dismissed.") },
  }],
  "subclassFeature:wild magic surge|sorcerer|xphb|wild magic|xphb|3|xphb": [
    { key: "surge", name: "Wild Magic Surge", note: "What the row you rolled leaves on you. What it leaves on others is a use of its own. Rows that are not here are done at once or by hand. 57 to 60: the spell takes no concentration, so put its effect on by hand: Effect, \"No source\", \"Apply without concentration\".",
      steps: [gives(self, effect)],
      effect: { duration: minutes(1), variants: [
        surge("01-04", "More surges", { reminders: [{ context: "start", text: "Roll on the table again. 01 to 04 does nothing then." }] }),
        surge("05-08", "Visitor", remind("A friendly creature within 60 feet, run by the GM. By 1d4: Modron Duodrone, Flumph, Modron Monodrone or Unicorn. It is gone when this ends.")),
        surge("09-12", "Healing", { reminders: [{ context: "start", text: "Regains 5 Hit Points." }] }),
        surge("13-16", "Weak saves", remind("Disadvantage on saves against the next spell the Sorcerer casts that asks for one. Ends with it.")),
        surge("17-20", "Oddity", { duration: manual, ...remind("For 1 minute unless it says otherwise. By 1d8: 1 faint music within 5 feet, 2 one size larger, 3 a beard of feathers until the next sneeze, 4 can only shout, 5 illusory butterflies within 10 feet, 6 an eye on the forehead that gives Advantage on Wisdom (Perception) checks, 7 pink bubbles with every word, 8 blue skin for 24 hours or until Remove Curse.") }),
        surge("21-24", "Quick casting", remind("Spells that take an action take a Bonus Action.")),
        surge("25-28", "Astral Plane", { duration: next("source", "end"), ...remind("Away on the Astral Plane. Comes back to its space, or the nearest free one.") }),
        surge("29-32", "Highest damage", remind("The next spell that deals damage deals the most its dice can. Ends with it.")),
        surge("33-36", "Resistance", defend({ resist: allBut() })),
        surge("37-40", "Potted plant", { duration: next("source", "start"), ...impose("incapacitated"), ...defend({ vulnerable: allBut() }), ...remind("Ends at 0 Hit Points.") }),
        surge("41-44", "Teleport", remind("Can teleport up to 20 feet as a Bonus Action.")),
        surge("49-52", "Shield", { ...change(ac(2)), ...remind("Magic Missile does nothing.") }),
        surge("61-64", "Fiery touch", remind("A flammable nonmagical object it touches takes 1d4 Fire damage and burns, unless somebody else wears or carries it.")),
        surge("65-68", "Second life", { duration: minutes(60), ...remind("If the Sorcerer dies, it revives at once as if by Reincarnate.") }),
        surge("69-72", "Fear", { duration: next("source", "end"), ...impose("frightened"), ...remind("The GM says of what.") }),
        surge("81-84", "Light", remind("Bright Light for 30 feet. Whoever ends its turn within 5 feet is Blinded.")),
      ] } },
    { key: "surge-others", name: "Wild Magic Surge: others", note: "The rows that leave something on other creatures too. Choose the Sorcerer as well where the row says every creature.",
      steps: [gives(some, effect)],
      effect: { duration: minutes(1), variants: [
        surge("45-48", "Invisibility", { ...impose("invisible"), ...remind("The Sorcerer and up to three others within 30 feet. Ends on each once it attacks, deals damage or casts.") }),
        surge("77-80", "Poison", { duration: manual, ...impose("poisoned"), ...remind("A random creature within 60 feet, for 1d4 hours.") }),
        surge("81-84-blinded", "Blinded by it", { duration: next("target", "end"), ...impose("blinded") }),
        surge("93-96", "Piercing", { ...defend({ vulnerable: ["piercing"] }), ...remind("The same for every creature within 30 feet.") }),
      ] } },
    { key: "surge-action", name: "Wild Magic Surge: 53-56", note: "One more action on this turn.", steps: [gives(self, { kind: "extraAction" })] },
  ],

  "subclassFeature:elemental affinity|sorcerer|phb|draconic|phb|6|phb": [{
    key: "affinity", name: "Elemental Affinity", cost: { pool: "sorcery-points", amount: 1 }, note: "As you add your Charisma modifier to a damage roll of your ancestry's type: resistance to that type.",
    steps: [gives(self, effect)],
    effect: { duration: minutes(60), variants: ["acid", "cold", "fire", "lightning", "poison"].map(type => ({ key: type, name: `${type[0].toUpperCase()}${type.slice(1)} resistance`, rules: defend({ resist: [type] }) })) },
  }],
  "subclassFeature:draconic presence|sorcerer|phb|draconic|phb|18|phb": [presence("awe", "Awe", "charmed"), presence("fear", "Fear", "frightened")],
  "subclassFeature:wild magic surge|sorcerer|phb|wild|phb|1|phb": OLD_SURGE,

  "subclassFeature:heart of fire|sorcerer|phb|pyromancer (psk)|psk|1|psk": [eruption("heart", "Heart of Fire",
    "As you start to cast a spell of level 1 or higher that deals Fire damage. Those you choose and see within 10 feet.", ["fire"], 1)],
  "subclassFeature:pyromancer's fury|sorcerer|phb|pyromancer (psk)|psk|14|psk": [fury("fury", "Pyromancer's Fury", "fire",
    "As a creature hits you with a melee attack. The damage ignores Resistance to Fire.")],

  "subclassFeature:warping implosion|sorcerer|xphb|aberrant|xphb|18|xphb": implosion("5 Sorcery Points give the use back."),
  "subclassFeature:warping implosion|sorcerer|phb|aberrant mind|tce|18|tce": implosion(payAgain("5 Sorcery Points")),
  "subclassFeature:unearthly recovery|sorcerer|phb|divine soul|xge|18|xge": unearthly,
  "subclassFeature:umbral form|sorcerer|phb|shadow|xge|18|xge": [{
    key: "umbral", name: "Umbral Form", timing: "bonus action", cost: { pool: "sorcery-points", amount: 6 },
    steps: [gives(self, effect)],
    effect: { duration: minutes(1), endsWhen: ["sourceIncapacitated", "sourceDead"], ...defend({ resist: allBut("force", "radiant") }),
      ...remind("Moves through creatures and objects as difficult terrain. 5 Force damage if it ends its turn inside an object.") },
  }],
  "subclassFeature:umbral form|sorcerer|xphb|shadow|rhw|18|rhw": [{
    key: "umbral", name: "Umbral Form", cost: { pool: "umbral-form", amount: 1 }, note: "As you use Innate Sorcery. 6 Sorcery Points give the use back.",
    steps: [gives(self, effect)],
    effect: { duration: minutes(1), ...defend({ resist: allBut("force", "radiant") }),
      ...remind("Moves through creatures and objects as difficult terrain. 1d10 Force damage if it ends its turn inside one. Ends with Innate Sorcery.") },
  }],

  "subclassFeature:heart of the storm|sorcerer|phb|storm|xge|6|xge": [eruption("heart", "Heart of the Storm",
    "As you start to cast a spell of level 1 or higher that deals Lightning or Thunder damage. Those you choose and see within 10 feet.", ["lightning", "thunder"])],
  "subclassFeature:storm's fury|sorcerer|phb|storm|xge|14|xge": [fury("fury", "Storm's Fury", "lightning",
    "As a creature hits you with a melee attack. On a failed save it is also pushed up to 20 feet away.", saves("str", one))],
  "subclassFeature:wind soul|sorcerer|phb|storm|xge|18|xge": [{
    key: "wind", name: "Wind Soul: share flight", timing: "action", cost: { pool: "wind-soul", amount: 1 },
    note: "Up to 3 plus your Charisma modifier creatures within 30 feet. Your own flying speed drops to 30 feet meanwhile.",
    steps: [gives(some, effect)], effect: { duration: minutes(60), ...change(grantSpeed("fly", 30)) },
  }],

  "subclassFeature:spellfire burst|sorcerer|xphb|spellfire|frhof|3|frhof": spellfire(false),
  "subclassFeature:honed spellfire|sorcerer|xphb|spellfire|frhof|14|frhof": spellfire(true),
  "subclassFeature:crown of spellfire|sorcerer|xphb|spellfire|frhof|18|frhof": [{
    key: "crown", name: "Crown of Spellfire", cost: { pool: "crown-of-spellfire", amount: 1 }, note: "As you use Innate Sorcery. 5 Sorcery Points give the use back.",
    steps: [gives(self, effect)],
    effect: { duration: minutes(1), ...change(grantSpeed("fly", 60, true)), ...remind("A save for half damage: none on a success, half on a failure. Once per turn when hit, roll up to your Charisma modifier of Hit Point Dice and take that much less.") },
  }],

  "subclassFeature:clockwork cavalcade|sorcerer|xphb|clockwork|xphb|18|xphb": cavalcade("7 Sorcery Points give the use back."),
  "subclassFeature:clockwork cavalcade|sorcerer|phb|clockwork soul|tce|18|tce": cavalcade(payAgain("7 Sorcery Points")),

  "subclassFeature:lunar phenomenon|sorcerer|phb|lunar|dsotdq|18|dsotdq": [
    lunar("full-moon", "Full Moon", { note: `Those you choose within 30 feet, and one creature among them heals. ${payAgain("5 Sorcery Points")}`,
      steps: [saves("con", some, effect), gives(one, { kind: "heal", amount: { dice: { base: 3, sides: 8 } } })],
      effect: { duration: next("target", "end"), ...impose("blinded") } }),
    lunar("new-moon", "New Moon", { note: `Those you choose within 30 feet. ${payAgain("5 Sorcery Points")}`,
      steps: [saves("dex", some, { kind: "damage", damageTypes: ["necrotic"], amount: { dice: { base: 3, sides: 10 } } }, { kind: "effect", variant: "slowed" }),
        gives(self, { kind: "effect", variant: "hidden" })],
      effect: { duration: next("source", "end"), variants: [
        { key: "slowed", name: "Speed 0", rules: { duration: next("target", "end"), ...change(speedLimit(0)) } },
        { key: "hidden", name: "Invisible", rules: { duration: next("source", "end"), ...impose("invisible"), ...remind("Ends at once after an attack roll or a spell cast.") } },
      ] } }),
    lunar("crescent-moon", "Crescent Moon", { note: `You and a willing creature within 5 feet, which you can bring as you teleport up to 60 feet. ${payAgain("5 Sorcery Points")}`,
      steps: [gives({ who: "creatures", count: { base: 2 } }, effect)],
      effect: { duration: next("source", "start"), ...defend({ resist: allBut() }) } }),
  ],
};
