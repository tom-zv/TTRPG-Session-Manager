import { speedLimit, ac, allBut, change, defend, impose, manual, minutes, next, remind, pace } from "../effectRules.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import type { Amount, UseStep } from "shared/domain/dnd5e/useRules.js";
import { anySlot, HALF_LEVEL, LEVEL, one, payAgain, spend, type ClassUses } from "./shared.js";

const onSelf: UseStep = { targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] };
const gains = (kind: "heal" | "tempHp", amount: Amount | "byHand") => ({ on: "always", kind, amount }) as const;

const bladesong = (walk: boolean, text: string, note: string): FeatureUse => ({
  key: "bladesong", name: "Bladesong", timing: "bonus action", cost: { pool: "bladesong", amount: 1 }, note, steps: [onSelf],
  effect: { duration: minutes(1), endsWhen: ["sourceIncapacitated"], ...change(ac({ of: "int", atLeast: 1 }), pace(10, walk ? "walk" : undefined)), ...remind(text) },
});
const thirdEye = (timing: "action" | "bonus action", until: string, sights: [key: string, name: string, text: string][], ends: Pick<NonNullable<FeatureUse["effect"]>, "endsWhen"> = {}): FeatureUse => ({
  key: "third-eye", name: "The Third Eye", timing, cost: { pool: "the-third-eye", amount: 1 }, steps: [onSelf],
  effect: { duration: manual, ...ends, variants: sights.map(([key, name, text]) => ({ key, name, rules: remind(`${text} ${until}`) })) },
});
/** Whoever cannot be charmed keeps its wits too. */
const ENTHRALLED: Pick<NonNullable<FeatureUse["effect"]>, "conditions"> = { conditions: [{ name: "charmed" }, { name: "incapacitated", dependsOn: "charmed" }] };
/** A stone's single burst. The sheet holds the stone itself. */
const panacea = (amount: "full" | "byHand", conditions: StandardCondition[], note: string): FeatureUse => ({
  key: "panacea", name: "Panacea", timing: "action", note,
  steps: [{ targets: one, test: null, results: [{ on: "always", kind: "heal", amount }, { on: "always", kind: "end", conditions }] }],
});

/** The damage is the table's to lower, before it goes on. */
const SONG_OF_DEFENSE: FeatureUse[] = [{
  key: "song-of-defense", name: "Song of Defense", timing: "reaction", ...anySlot(), steps: [], note: "As you take damage in your Bladesong: it is lower by 5 for each level of the slot.",
}];

const SCULPT: FeatureUse[] = [{
  key: "sculpt", name: "Sculpt Spells", steps: [],
  onCast: { school: "evocation", change: "sculpt" },
  note: "Protect up to 1 plus the spell’s level of other visible creatures. They succeed on the save and take no damage where a success halves.",
}];

export const wizard: ClassUses = {
  "subclassFeature:sculpt spells|wizard|xphb|evoker|xphb|6|xphb": SCULPT,
  "subclassFeature:sculpt spells|wizard|phb|evocation|phb|2|phb": SCULPT,
  "subclassFeature:split enchantment|wizard|xphb|enchanter|au|6|au": [{
    key: "split", name: "Split Enchantment", steps: [],
    onCast: { school: "enchantment", slot: true, change: "twin" },
    cost: { pool: "split-enchantment", amount: 1 },
    note: "For a slotted Enchantment that gains a creature from a higher slot. Resolve one level higher for the same slot.",
  }],
  "subclassFeature:split enchantment|wizard|phb|enchantment|phb|10|phb": [{
    key: "split", name: "Split Enchantment", steps: [],
    onCast: { school: "enchantment", minLevel: 1, change: "secondTarget" },
    note: "Choose a second creature in range for a single-target Enchantment of level 1 or higher.",
  }],
  "subclassFeature:empowered transmutation|wizard|xphb|transmuter|au|6|au": [{
    key: "empower", name: "Empowered Transmutation", steps: [],
    onCast: { school: "transmutation", slot: true, noAttackOrSave: true, change: "level" },
    cost: { pool: "empowered-transmutation", amount: 1 },
    note: "For a slotted Transmutation with no attack roll or saving throw. Resolve one level higher for the same slot.",
  }],
  "subclassFeature:undead thralls|wizard|xphb|necromancer|au|6|au": [{
    key: "thralls", name: "Undead Thralls", steps: [],
    onCast: { spells: ["Animate Dead"], change: "level" },
    note: "Resolve Animate Dead one level higher for the same slot or free cast.",
  }],
  "subclassFeature:song of defense|wizard|phb|bladesinging|tce|10|tce": SONG_OF_DEFENSE,
  "subclassFeature:song of defense|wizard|xphb|bladesinger|frhof|10|frhof": SONG_OF_DEFENSE,
  "subclassFeature:chronal shift|wizard|phb|chronurgy|egw|2|egw": [
    spend("chronal-shift", "Chronal Shift", "chronal-shift", "reaction", "After seeing the outcome of a check, attack or save by you or someone you see within 30 feet, require a reroll and keep it."),
  ],
  "subclassFeature:instinctive charm|wizard|xphb|enchanter|au|10|au": [
    spend("instinctive-charm", "Instinctive Charm", "instinctive-charm", "reaction", "An attacker you see within 30 feet that hits you must save on Wisdom. On failure it misses and redirects the roll if possible."),
  ],
  "subclassFeature:illusory self|wizard|xphb|illusionist|xphb|10|xphb": [
    spend("illusory-self", "Illusory Self", "illusory-self", "reaction", "Turn a hit against you into a miss. A slot of level 2 or higher can restore the use."),
  ],
  "subclassFeature:illusory self|wizard|phb|illusion|phb|10|phb": [
    spend("illusory-self", "Illusory Self", "illusory-self", "reaction", "Interpose a duplicate when attacked to make that attack miss."),
  ],
  "subclassFeature:benign transposition|wizard|xphb|conjurer|au|3|au": [
    spend("benign-transposition", "Benign Transposition", "benign-transposition", "bonus action", "Teleport up to 30 feet to a visible space or swap with a willing Medium or smaller creature there."),
  ],

  "subclassFeature:the third eye|wizard|xphb|diviner|xphb|10|xphb": [thirdEye("bonus action", "Ends when you start a Short or Long Rest.", [
    ["darkvision", "Darkvision", "Darkvision to 120 feet."],
    ["comprehension", "Greater Comprehension", "You read every language."],
    ["invisible", "See Invisibility", "You cast See Invisibility without a slot."],
  ])],
  "subclassFeature:the third eye|wizard|phb|divination|phb|10|phb": [thirdEye("action", "Ends when you take a Short or Long Rest.", [
    ["darkvision", "Darkvision", "Darkvision to 60 feet."],
    ["ethereal", "Ethereal Sight", "You see into the Ethereal Plane within 60 feet."],
    ["comprehension", "Greater Comprehension", "You read every language."],
    ["invisible", "See Invisibility", "You see what is invisible within 10 feet and in line of sight."],
  ], { endsWhen: ["sourceIncapacitated"] })],

  "subclassFeature:bladesong|wizard|xphb|bladesinger|frhof|3|frhof": [bladesong(false,
    "Advantage on Acrobatics checks. Attack and damage rolls with weapons you are proficient with can use Intelligence. Constitution saves for Concentration add your Intelligence modifier. Ends in armor, with a Shield or on a two-handed weapon attack.",
    "Without armor and Shield.")],
  "subclassFeature:bladesong|wizard|phb|bladesinging|tce|2|tce": [bladesong(true,
    "Your Intelligence modifier, at least 1, adds to Constitution saves for Concentration. Advantage on Acrobatics checks. Ends in medium or heavy armor, with a shield or on a two-handed weapon attack.",
    "Without medium or heavy armor and without a shield.")],

  "subclassFeature:durable summons|wizard|xphb|conjurer|au|6|au": [{
    key: "durable", name: "Durable Summons", note: "When a creature that you summon or create by a Conjuration spell with a slot appears.",
    steps: [{ targets: one, test: null, results: [gains("tempHp", { plus: [{ of: "classLevel", times: 2 }] }), { on: "always", kind: "effect" }] }],
    effect: { duration: manual, endsWithoutTempHp: true, ...defend({ resist: allBut("force", "necrotic", "psychic", "radiant") }) },
  }],

  "subclassFeature:hypnotic presence|wizard|xphb|enchanter|au|3|au": [{
    key: "hypnotic", name: "Hypnotic Presence", timing: "action", cost: { pool: "hypnotic-presence", amount: 1 }, note: "One creature you see within 10 feet that sees or hears you.",
    steps: [{ targets: one, test: { kind: "save", ability: "wis" }, results: [{ on: "landed", kind: "effect" }] }],
    effect: { duration: minutes(1), ...ENTHRALLED, ...change(speedLimit(0, "charmed")), ...remind("Ends on any damage, beyond 10 feet from the Wizard, or when it neither sees nor hears the Wizard.") },
  }],
  "subclassFeature:hypnotic gaze|wizard|phb|enchantment|phb|2|phb": [{
    key: "hypnotic", name: "Hypnotic Gaze", timing: "action", note: "One creature you see within 5 feet that sees or hears you, once until your next Long Rest. To keep it up on a later turn, use this again on it and mark the save as failed.",
    steps: [{ targets: one, test: { kind: "save", ability: "wis" }, results: [{ on: "landed", kind: "effect" }] }],
    effect: { duration: next("source", "end"), ...ENTHRALLED, ...change(speedLimit(0, "charmed")), ...remind("Ends on any damage, when the Wizard moves more than 5 feet away, or when it neither sees nor hears the Wizard.") },
  }],

  "subclassFeature:harvest undead|wizard|xphb|necromancer|au|10|au": [{
    key: "harvest", name: "Harvest Undead", timing: "reaction", note: "Right after damage leaves you Bloodied, but not at 0. An Undead you control and see drops to 0 Hit Points: set that by hand.",
    steps: [{ targets: { who: "self" }, test: null, results: [gains("heal", LEVEL)] }],
  }],
  "subclassFeature:death's master|wizard|xphb|necromancer|au|14|au": [{
    key: "bolster", name: "Bolster Undead", timing: "bonus action", cost: { pool: "bolster-undead", amount: 1 }, note: "While you hold your spellbook. Undead that your Necromancy spells made or summoned, within 60 feet.",
    steps: [{ targets: { who: "creatures", count: null, creatureTypes: ["undead"] }, test: null, results: [gains("tempHp", LEVEL)] }],
  }, {
    key: "extinguish", name: "Extinguish Undead", timing: "reaction", ...anySlot(5), steps: [],
    note: "Spellbook in hand, as an Undead you see but do not control drops to 0. Within 10 feet: a d6 Necrotic for every two unspent Hit Dice, rounded up, at least one. Dexterity save: half, or all and no Reactions until its next turn starts. One you control takes no slot and no Reaction: not this use.",
  }],
  "subclassFeature:grim harvest|wizard|phb|necromancy|phb|2|phb": [{
    key: "grim-harvest", name: "Grim Harvest", limit: "turn", note: "When your spell of level 1 or higher kills, but not for a Construct or an Undead. You regain twice the spell's level, or three times for a Necromancy spell.",
    steps: [{ targets: { who: "self" }, test: null, results: [gains("heal", "byHand")] }],
  }],
  "subclassFeature:command undead|wizard|phb|necromancy|phb|14|phb": [{
    key: "command-undead", name: "Command Undead", timing: "action", note: "One Undead you see within 60 feet. Intelligence 8 or higher: Advantage on the save. One that succeeds is safe from this for good. End your earlier one.",
    steps: [{ targets: { who: "creatures", count: { base: 1 }, creatureTypes: ["undead"] }, test: { kind: "save", ability: "cha" }, results: [{ on: "landed", kind: "effect" }] }],
    effect: { duration: manual, ...remind("Friendly to the Wizard and obeys. With Intelligence 12 or higher it saves again after every hour, and a success ends this.") },
  }],

  "subclassFeature:master transmuter|wizard|xphb|transmuter|au|14|au": [panacea("byHand", ["poisoned", "petrified"],
    "A creature you touch regains half its Hit Point maximum, rounded down. Its curses and magical contagions end too, by hand. The stone crumbles unless you spend a slot of level 7 or higher: record either on the sheet.")],
  "subclassFeature:master transmuter|wizard|phb|transmutation|phb|14|phb": [panacea("full", ["poisoned"],
    "A creature you touch with the stone. Its curses, diseases and poisons end too, by hand. The stone is destroyed: record that on the sheet.")],

  // Its bonus changes a roll already made. What lasts is the price.
  "subclassFeature:arcane deflection|wizard|phb|war|xge|2|xge": [{
    key: "deflect", name: "Arcane Deflection", timing: "reaction", note: "When an attack hits you: +2 AC against it. When you fail a save: +4 to it.", steps: [onSelf],
    effect: { duration: next("source", "end"), ...remind("You cast no spells but cantrips.") },
  }],
  "subclassFeature:deflecting shroud|wizard|phb|war|xge|14|xge": [{
    key: "shroud", name: "Deflecting Shroud", with: "deflect", note: "Those you choose and see within 60 feet.",
    steps: [{ targets: { who: "creatures", count: { base: 3 } }, test: null, results: [{ on: "always", kind: "damage", damageTypes: ["force"], amount: HALF_LEVEL }] }],
  }],
  // The sheet's own screen counts the surges, so the use has no counter to spend from.
  "subclassFeature:power surge|wizard|phb|war|xge|6|xge": [{
    key: "surge", name: "Power Surge", limit: "turn", note: "When your Wizard spell damages somebody. Spend the surge on the sheet.",
    steps: [{ targets: one, test: null, results: [{ on: "always", kind: "damage", damageTypes: ["force"], amount: HALF_LEVEL }] }],
  }],
  // What it costs is the summoning. The spells cast through it have a counter of their own.
  "subclassFeature:manifest mind|wizard|phb|scribes|tce|6|tce": [{
    key: "mind", name: "Manifest Mind", timing: "bonus action", cost: { pool: "manifest-mind", amount: 1 }, note: `While you carry the book. It appears in a free space within 60 feet. ${payAgain("a spell slot")}`, steps: [onSelf],
    effect: { duration: manual, endsWhen: ["sourceDead"], ...remind("The mind sheds Dim Light for 10 feet and has Darkvision to 60 feet. You know what it sees and hears, and on your turn Wizard spells can come from its space. A Bonus Action moves it up to 30 feet or dismisses it. Ends beyond 300 feet from you, by Dispel Magic on it or when the book is destroyed.") },
  }],
  "subclassFeature:momentary stasis|wizard|phb|chronurgy|egw|6|egw": [{
    key: "stasis", name: "Momentary Stasis", timing: "action", cost: { pool: "momentary-stasis", amount: 1 }, note: "One creature you see within 60 feet, Large or smaller.",
    steps: [{ targets: one, test: { kind: "save", ability: "con" }, results: [{ on: "landed", kind: "effect" }] }],
    effect: { duration: next("source", "end"), ...impose("incapacitated"), ...change(speedLimit(0)), ...remind("Ends on any damage.") },
  }],
  "subclassFeature:violent attraction|wizard|phb|graviturgy|egw|10|egw": [
    { key: "attraction-hit", name: "Violent Attraction: weapon", timing: "reaction", cost: { pool: "violent-attraction", amount: 1 }, note: "Another creature you see within 60 feet hits with a weapon. Its target takes more damage of the weapon's type.",
      steps: [{ targets: one, test: null, results: [{ on: "always", kind: "damage", damageTypes: allBut(), amount: { dice: { base: 1, sides: 10 } } }] }] },
    { key: "attraction-fall", name: "Violent Attraction: fall", timing: "reaction", cost: { pool: "violent-attraction", amount: 1 }, note: "A creature within 60 feet takes damage from a fall.",
      steps: [{ targets: one, test: null, results: [{ on: "always", kind: "damage", damageTypes: ["bludgeoning"], amount: { dice: { base: 2, sides: 10 } } }] }] },
  ],
};
