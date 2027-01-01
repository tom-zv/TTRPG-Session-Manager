import { grantSpeed, cover, rollBonus, ac, allBut, change, defend, enchanted, impose, manual, minutes, next, remind, toHit } from "../effectRules.js";
import type { EffectDuration } from "shared/DTO/effects/types.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { LastingRules, UseTargets } from "shared/domain/dnd5e/useRules.js";
import { effect, gives, saves, self, some } from "./martial.js";
import { channel, LEVEL, one, spend, type ClassUses } from "./shared.js";

type Effect = NonNullable<FeatureUse["effect"]>;

const undead: UseTargets = { who: "creatures", count: null, creatureTypes: ["undead"] };
const DAMAGE_ENDS = { context: "damage", text: "Any damage ends this." } as const;
/** What the older turnings make a creature do. */
const TURNED = "Flees and stays more than 30 feet away. No Reactions. Its action is Dash, breaking free, or Dodge where it cannot flee.";
const whileAble: Pick<Effect, "endsWhen"> = { endsWhen: ["sourceIncapacitated", "sourceDead"] };

/** A feature that keeps its own counter. */
const own = (pool: string, timing: "action" | "bonus action" | "reaction") => ({ timing, cost: { pool, amount: 1 } }) as const;
/** Something that only lies on its user. */
const onSelf = (key: string, name: string, price: Pick<FeatureUse, "timing" | "cost">, lasts: EffectDuration, text: string,
  more: { note?: string; effect?: Partial<Effect> } = {}): FeatureUse => ({
  key, name, ...price, ...(more.note && { note: more.note }), steps: [gives(self, effect)], effect: { duration: lasts, ...remind(text), ...more.effect },
});

/** Before the attack is known to hit or miss. The table rolls it again, so nothing stays on the board. */
const FLARE = "As a creature you see within 30 feet makes an attack roll: that roll has Disadvantage.";
const oldFlare = (who: string) => `As a creature you see within 30 feet attacks ${who}: that roll has Disadvantage. Not if the attacker can't be Blinded.`;
const flare = (note: string): FeatureUse => ({ key: "flare", name: "Warding Flare", ...own("warding-flare", "reaction"), note, steps: [] });

const intervention = (more: Pick<FeatureUse, "key" | "replaces" | "note">, casts: Pick<NonNullable<FeatureUse["casts"]>, "also"> = {}): FeatureUse => ({
  name: "Divine Intervention", ...own("divine-intervention", "action"), ...more, steps: [], casts: { upTo: 5, noReaction: true, ...casts, terms: { noMaterials: true } },
});

// ─── Channel Divinity ─────────────────────────────────────────────────────────

const duplicity = (key: string, text: string, more: Pick<FeatureUse, "replaces" | "steps">): FeatureUse => ({
  key, name: "Invoke Duplicity", ...channel, timing: "bonus action", note: "An illusion of you in a free space you see within 30 feet.", ...more,
  effect: { duration: minutes(1), endsWhen: ["sourceIncapacitated"],
    ...remind(`Can cast from the illusion's space. ${text} A Bonus Action moves it up to 30 feet, within 120 feet of the Cleric. Ends when dismissed.`) },
});

/** The older one is an action and is held by concentration. */
const oldDuplicity = (): FeatureUse[] => [{
  key: "duplicity", name: "Invoke Duplicity", ...channel, concentration: true, note: "An illusion of you in a free space you see within 30 feet.",
  steps: [gives(self, effect)],
  effect: { duration: minutes(1), ...remind("Can cast from the illusion's space. Advantage on attack rolls against a creature within 5 feet of both that sees it. A Bonus Action moves it up to 30 feet, within 120 feet of the Cleric.") },
}];
const fourDuplicates = (): FeatureUse[] => [{
  key: "duplicity-17", name: "Invoke Duplicity", ...channel, concentration: true, replaces: "duplicity", note: "Up to four illusions of you in free spaces you see within 30 feet.",
  steps: [gives(self, effect)],
  effect: { duration: minutes(1), ...remind("Can cast from an illusion's space. Advantage on attack rolls against a creature within 5 feet of the Cleric and an illusion it sees. A Bonus Action moves any of them up to 30 feet, within 120 feet of the Cleric.") },
}];

const shadows = (): FeatureUse[] => [{
  key: "cloak", name: "Cloak of Shadows", ...channel, steps: [gives(self, effect)],
  effect: { duration: next("source", "end"), ...impose("invisible"), ...remind("Ends early once you attack or cast a spell.") },
}];

const preserveLife = (note: string): FeatureUse[] => [{
  key: "preserve", name: "Preserve Life", ...channel, note,
  steps: [gives(some, { kind: "heal", shared: true, amount: { plus: [{ of: "classLevel", times: 5 }] } })],
}];
const OLD_PRESERVE = "Those you choose within 30 feet, you too. Nobody above half their Hit Point maximum. Not Undead or Constructs.";

const radiance = (note: string): FeatureUse[] => [{
  key: "radiance", name: "Radiance of the Dawn", ...channel, note,
  steps: [saves("con", some, { kind: "damage", damageTypes: ["radiant"], amount: { dice: { base: 2, sides: 10 }, plus: [{ of: "classLevel" }] }, half: true })],
}];
const OLD_RADIANCE = "Every hostile creature within 30 feet, unless behind total cover. Magical Darkness there is dispelled.";

const charm = (): FeatureUse[] => [{
  key: "charm", name: "Charm Animals and Plants", ...channel, note: "Every Beast and Plant within 30 feet that sees you.",
  steps: [saves("wis", { who: "creatures", count: null, creatureTypes: ["beast", "plant"] }, effect)],
  effect: { duration: minutes(1), ...impose("charmed"), reminders: [
    { context: "active", text: "Friendly to the Cleric and to those the Cleric names." }, DAMAGE_ENDS] },
}];

const demand = (): FeatureUse[] => [{
  key: "demand", name: "Order's Demand", ...channel, note: "Those you choose within 30 feet that see or hear you. You can also make those who fail drop what they hold.",
  steps: [saves("wis", some, effect)], effect: { duration: next("source", "end"), ...impose("charmed"), reminders: [DAMAGE_ENDS] },
}];

const abjuration = (): FeatureUse[] => [{
  key: "abjure", name: "Arcane Abjuration", ...channel,
  note: "A Celestial, Elemental, Fey or Fiend within 30 feet that sees or hears you. From level 5, one of low Challenge Rating away from its plane is banished for a minute instead: set that up by hand.",
  steps: [saves("wis", { who: "creatures", count: { base: 1 }, creatureTypes: ["celestial", "elemental", "fey", "fiend"] }, effect)],
  effect: { duration: minutes(1), reminders: [{ context: "active", text: TURNED }, DAMAGE_ENDS] },
}];

const touchOfDeath = (): FeatureUse[] => [{
  key: "touch", name: "Touch of Death", cost: channel.cost, note: "On a melee attack that hits.",
  steps: [gives(one, { kind: "damage", damageTypes: ["necrotic"], amount: { flat: { base: 5 }, plus: [{ of: "classLevel", times: 2 }] } })],
}];

const balm = (): FeatureUse[] => [{
  key: "balm", name: "Balm of Peace", ...channel, note: "You move up to your Speed. Each other creature you pass within 5 feet of, once.",
  steps: [gives(some, { kind: "heal", amount: { dice: { base: 2, sides: 6 }, plus: [{ of: "wis" }] } })],
}];

/** `more`: what Twilight Shroud adds to it. */
const sanctuary = (key: string, more = "", { changes, ...extra }: Pick<FeatureUse, "replaces"> & Pick<LastingRules, "changes"> = {}): FeatureUse => ({
  key, name: "Twilight Sanctuary", ...channel, ...extra, note: "A creature that ends its turn in the sphere gets one of the two later steps.",
  steps: [
    gives(self, effect),
    { ...gives(one, { kind: "tempHp", amount: { dice: { base: 1, sides: 6 }, plus: [{ of: "classLevel" }] } }), when: ["targetTurnEnd"] },
    { ...gives(one, { kind: "end", conditions: ["charmed", "frightened"], one: true }), when: ["trigger"] },
  ],
  effect: { duration: minutes(1), ...whileAble, ...(changes && { changes }), ...remind(`Dim light 30 feet around you.${more}`) },
});

const knowledge = (): FeatureUse[] => [onSelf("knowledge", "Knowledge of the Ages", channel, minutes(10), "Proficiency with the skill or tool you chose.")];

const thoughts = (): FeatureUse[] => [{
  key: "thoughts", name: "Read Thoughts", ...channel,
  note: "Somebody you see within 60 feet. One who saves cannot be read again until your Long Rest.",
  steps: [saves("wis", one, effect)],
  effect: { duration: minutes(1), ...remind("The Cleric reads its surface thoughts within 60 feet. An action ends this and casts Suggestion on it without a slot, and it fails the save.") },
}];

const oldPathToGrave = (): FeatureUse[] => [{
  key: "path", name: "Path to the Grave", ...channel, note: "A creature you see within 30 feet.", steps: [gives(one, effect)],
  effect: { duration: next("source", "end"), ...remind("The next hit of the Cleric or an ally: the damage of that attack is doubled (Vulnerability). Then end this.") },
}];

// ─── The rest ─────────────────────────────────────────────────────────────────

const bond = (key: string, range: number, more: Pick<FeatureUse, "replaces"> = {}): FeatureUse => ({
  key, name: "Emboldening Bond", ...own("emboldening-bond", "action"), ...more,
  note: "Willing creatures within 30 feet, you too, as many as your Proficiency Bonus. An earlier bond ends.",
  steps: [gives(some, effect)],
  effect: { duration: minutes(10), ...change(
    toHit("1d4", { when: `once a turn, with another of the bond within ${range} feet` }),
    rollBonus("check", "1d4", { when: `once a turn, with another of the bond within ${range} feet` }),
    rollBonus("save", "1d4", { when: `once a turn, with another of the bond within ${range} feet` })) },
});

const blessing = (note: string, duration: EffectDuration): FeatureUse[] => [{
  key: "blessing", name: "Blessing of the Trickster", timing: "action", note: `${note} An earlier blessing ends.`,
  steps: [gives(one, effect)], effect: { duration, ...remind("Advantage on Dexterity (Stealth) checks.") },
}];

export const cleric: ClassUses = {
  "subclassFeature:sentinel at death's door|cleric|xphb|grave|rhw|6|rhw": [
    spend("sentinel-at-death-s-door", "Sentinel at Death's Door", "sentinel-at-death-s-door", "reaction", "Halve attack damage, rounding down, and cancel critical effects for yourself or a Bloodied creature you see within 60 feet."),
  ],
  "subclassFeature:sentinel at death's door|cleric|phb|grave|xge|6|xge": [
    spend("sentinel-at-death-s-door", "Sentinel at Death's Door", "sentinel-at-death-s-door", "reaction", "Turn a critical hit on you or somebody you see within 30 feet into an ordinary hit."),
  ],
  "subclassFeature:channel divinity: war god's blessing|cleric|phb|war|phb|6|phb": [
    spend("war-god-s-blessing", "War God's Blessing", "channel-divinity", "reaction", "Add 10 to an attack within 30 feet before the outcome."),
  ],
  "subclassFeature:oketra's blessing|cleric|phb|solidarity (psa)|psa|6|psa": [
    spend("oketra-s-blessing", "Oketra's Blessing", "channel-divinity", "reaction", "Add 10 to an attack within 30 feet before the outcome."),
  ],
  "subclassFeature:rhonas's blessing|cleric|phb|strength (psa)|psa|6|psa": [
    spend("rhonas-s-blessing", "Rhonas's Blessing", "channel-divinity", "reaction", "Add 10 to a Strength attack, check or save within 30 feet before the outcome."),
  ],
  "subclassFeature:blaze of glory|cleric|phb|zeal (psa)|psa|17|psa": [
    spend("blaze-of-glory", "Blaze of Glory", "blaze-of-glory", "reaction", "At 0 HP move toward the visible attacker and make a final melee weapon attack if in reach."),
  ],
  "subclassFeature:guided strike|cleric|xphb|war|xphb|3|xphb": [
    spend("guided-strike-for-another", "Guided Strike for Another", "channel-divinity", "reaction", "Add 10 to a missed attack by somebody else within 30 feet."),
  ],
  "subclassFeature:war priest|cleric|xphb|war|xphb|3|xphb": [
    spend("war-priest", "War Priest", "war-priest", "bonus action", "Make a weapon attack or Unarmed Strike."),
  ],
  "subclassFeature:war priest|cleric|phb|war|phb|1|phb": [
    spend("war-priest", "War Priest", "war-priest", "bonus action", "Make a weapon attack with your Attack action’s follow-up."),
  ],

  "classFeature:divine spark|cleric|xphb|2|xphb": [
    { key: "spark-heal", name: "Divine Spark: heal", ...channel, note: "Somebody else within 30 feet whom you see.",
      steps: [gives(one, { kind: "heal", amount: { printed: true } })] },
    { key: "spark-harm", name: "Divine Spark: harm", ...channel, note: "Somebody else within 30 feet whom you see.",
      steps: [saves("con", one, { kind: "damage", damageTypes: ["necrotic", "radiant"], amount: { printed: true }, half: true })] },
  ],
  // XPHB p. 71. Any one spell of the list, so the Compendium is asked at the table and the sheet keeps no copy of it.
  "classFeature:divine intervention|cleric|xphb|10|xphb": [intervention({ key: "intervene" })],
  "classFeature:greater divine intervention|cleric|xphb|20|xphb": [intervention(
    { key: "intervene-20", replaces: "intervene", note: "After Wish, it is not back before 2d4 Long Rests: mark those on the sheet." }, { also: ["Wish"] })],
  "classFeature:turn undead|cleric|xphb|2|xphb": [{
    key: "turn", name: "Turn Undead", ...channel, note: "Those you choose within 30 feet.",
    steps: [saves("wis", undead, effect)],
    effect: { duration: minutes(1), ...impose("frightened", "incapacitated"), ...whileAble, reminders: [
      { context: "active", text: "Moves as far from the Cleric as it can on its turns." },
      { context: "damage", text: "Any later damage ends this on it. Sear Undead does not." }] },
  }],
  "classFeature:sear undead|cleric|xphb|5|xphb": [{
    key: "sear", name: "Sear Undead", with: "turn",
    steps: [gives({ who: "affected" }, { kind: "damage", damageTypes: ["radiant"], amount: { printed: true } })],
  }],
  "classFeature:improved blessed strikes|cleric|xphb|14|xphb": [{
    key: "vitality", name: "Improved Potent Spellcasting", requiresFeature: "Potent Spellcasting", note: "As a Cleric cantrip deals damage: you or somebody within 60 feet.",
    steps: [gives(one, { kind: "tempHp", amount: { plus: [{ of: "wis", times: 2 }] } })],
  }],
  // The older one imposes no condition. What Destroy Undead kills depends on the Challenge Rating, which stays with the table.
  "classFeature:channel divinity: turn undead|cleric|phb|2|phb": [{
    key: "turn", name: "Turn Undead", ...channel, note: "Every Undead within 30 feet that sees or hears you.",
    steps: [saves("wis", undead, effect)],
    effect: { duration: minutes(1), reminders: [{ context: "active", text: TURNED }, DAMAGE_ENDS] },
  }],

  // ─── Life ───
  "subclassFeature:preserve life|cleric|xphb|life|xphb|3|xphb": preserveLife("Bloodied creatures within 30 feet, you too. Nobody above half their Hit Point maximum."),
  "subclassFeature:channel divinity: preserve life|cleric|phb|life|phb|2|phb": preserveLife(OLD_PRESERVE),
  "subclassFeature:channel divinity: preserve life|cleric|xphb|life|phb|3|phb": preserveLife(OLD_PRESERVE),
  "subclassFeature:channel divinity: preserve life|cleric|phb|solidarity (psa)|psa|2|psa": preserveLife(OLD_PRESERVE),
  "subclassFeature:channel divinity: preserve life|cleric|xphb|solidarity (psa)|psa|3|psa": preserveLife(OLD_PRESERVE),

  // ─── Light ───
  "subclassFeature:radiance of the dawn|cleric|xphb|light|xphb|3|xphb": radiance("Those you choose within 30 feet. Magical Darkness there is dispelled."),
  "subclassFeature:channel divinity: radiance of the dawn|cleric|phb|light|phb|2|phb": radiance(OLD_RADIANCE),
  "subclassFeature:channel divinity: radiance of the dawn|cleric|xphb|light|phb|3|phb": radiance(OLD_RADIANCE),
  "subclassFeature:warding flare|cleric|xphb|light|xphb|3|xphb": [flare(FLARE)],
  "subclassFeature:warding flare|cleric|phb|light|phb|1|phb": [flare(oldFlare("you, or from Cleric level 6 somebody else"))],
  "subclassFeature:warding flare|cleric|phb|ambition (psa)|psa|1|psa": [flare(oldFlare("you"))],
  "subclassFeature:improved warding flare|cleric|xphb|light|xphb|6|xphb": [{
    key: "flare-improved", name: "Warding Flare", ...own("warding-flare", "reaction"), replaces: "flare",
    note: `${FLARE} Whoever it attacked gets the Temporary Hit Points.`,
    steps: [gives(one, { kind: "tempHp", if: "you grant it", amount: { dice: { base: 2, sides: 6 }, plus: [{ of: "wis" }] } })],
  }],
  "subclassFeature:corona of light|cleric|xphb|light|xphb|17|xphb": [onSelf("corona", "Corona of Light", own("corona-of-light", "action"), minutes(1),
    "Bright Light for 60 feet. Enemies in it have Disadvantage on saves against Radiance of the Dawn and spells that deal Fire or Radiant damage. Ends when dismissed.")],
  "subclassFeature:corona of light|cleric|phb|light|phb|17|phb": [onSelf("corona", "Corona of Light", { timing: "action" }, minutes(1),
    "Bright light for 60 feet. Enemies in it have Disadvantage on saves against spells that deal Fire or Radiant damage. Ends when dismissed.")],

  // ─── Nature, Tempest, War ───
  "subclassFeature:channel divinity: charm animals and plants|cleric|phb|nature|phb|2|phb": charm(),
  "subclassFeature:channel divinity: charm animals and plants|cleric|xphb|nature|phb|3|phb": charm(),
  "subclassFeature:wrath of the storm|cleric|phb|tempest|phb|1|phb": [{
    key: "wrath", name: "Wrath of the Storm", ...own("wrath-of-the-storm", "reaction"), note: "Somebody within 5 feet whom you see, as it hits you.",
    steps: [saves("dex", one, { kind: "damage", damageTypes: ["lightning", "thunder"], amount: { dice: { base: 2, sides: 8 } }, half: true })],
  }],

  // ─── Trickery and Ambition ───
  "subclassFeature:blessing of the trickster|cleric|xphb|trickery|xphb|3|xphb": blessing("You or somebody willing within 30 feet. It lasts until your Long Rest.", manual),
  "subclassFeature:blessing of the trickster|cleric|phb|trickery|phb|1|phb": blessing("Somebody else who is willing, by touch.", minutes(60)),
  "subclassFeature:invoke duplicity|cleric|xphb|trickery|xphb|3|xphb": [
    duplicity("duplicity", "Attack rolls have Advantage against a creature within 5 feet of both that sees it.", { steps: [gives(self, effect)] })],
  "subclassFeature:improved duplicity|cleric|xphb|trickery|xphb|17|xphb": [
    duplicity("duplicity-17", "The Cleric's and allies' attack rolls have Advantage against a creature within 5 feet of it.", { replaces: "duplicity", steps: [gives(self, effect),
      { when: ["ends"], targets: one, test: null, results: [{ on: "always", kind: "heal", amount: LEVEL }] }] })],
  "subclassFeature:channel divinity: invoke duplicity|cleric|phb|trickery|phb|2|phb": oldDuplicity(),
  "subclassFeature:channel divinity: invoke duplicity|cleric|xphb|trickery|phb|3|phb": oldDuplicity(),
  "subclassFeature:channel divinity: invoke duplicity|cleric|phb|ambition (psa)|psa|2|psa": oldDuplicity(),
  "subclassFeature:channel divinity: invoke duplicity|cleric|xphb|ambition (psa)|psa|3|psa": oldDuplicity(),
  "subclassFeature:channel divinity: cloak of shadows|cleric|phb|trickery|phb|6|phb": shadows(),
  "subclassFeature:channel divinity: cloak of shadows|cleric|phb|ambition (psa)|psa|6|psa": shadows(),
  "subclassFeature:improved duplicity|cleric|phb|trickery|phb|17|phb": fourDuplicates(),
  "subclassFeature:improved duplicity|cleric|phb|ambition (psa)|psa|17|psa": fourDuplicates(),

  // ─── Death, Arcana ───
  "subclassFeature:channel divinity: touch of death|cleric|phb|death|dmg|2|dmg": touchOfDeath(),
  "subclassFeature:channel divinity: touch of death|cleric|xphb|death|dmg|3|dmg": touchOfDeath(),
  "subclassFeature:channel divinity: arcane abjuration|cleric|phb|arcana|scag|2|scag": abjuration(),
  "subclassFeature:channel divinity: arcane abjuration|cleric|xphb|arcana|scag|3|scag": abjuration(),
  "subclassFeature:fortifying spell|cleric|xphb|arcana|au|3|au": [{
    key: "fortify", name: "Fortifying Spell", cost: channel.cost, note: "As you cast a spell: one of its targets.",
    steps: [gives(one, { kind: "tempHp", amount: { dice: { base: 2, sides: 8 }, plus: [{ of: "classLevel" }] } })],
  }],

  // ─── Forge ───
  "subclassFeature:blessing of the forge|cleric|phb|forge|xge|1|xge": [{
    key: "forge", name: "Blessing of the Forge", cost: { pool: "blessing-of-the-forge", amount: 1 },
    note: "As a Long Rest ends: a nonmagical suit of armor or a Simple or Martial weapon. It lasts until your next Long Rest or your death.",
    steps: [gives(one, effect)],
    effect: { duration: manual, endsWhen: ["sourceDead"], variants: [
      { key: "armor", name: "Armor", rules: change(ac(1, { when: "while wearing the blessed armor" })) },
      { key: "weapon", name: "Weapon", rules: change(...enchanted(1)) },
    ] },
  }],

  // ─── Grave ───
  "subclassFeature:eyes of the grave|cleric|phb|grave|xge|1|xge": [onSelf("eyes", "Eyes of the Grave", own("eyes-of-the-grave", "action"), next("source", "end"),
    "Knows where Undead are within 60 feet, unless behind total cover or warded from divination.")],
  "subclassFeature:channel divinity: path to the grave|cleric|phb|grave|xge|2|xge": oldPathToGrave(),
  "subclassFeature:channel divinity: path to the grave|cleric|xphb|grave|xge|3|xge": oldPathToGrave(),
  "subclassFeature:keeper of souls|cleric|phb|grave|xge|17|xge": [{
    key: "keeper", name: "Keeper of Souls", limit: "turn",
    note: "When an enemy you see dies within 60 feet: you or somebody within 60 feet, as many Hit Points as its Hit Dice. Once until the start of your next turn. Not while Incapacitated.",
    steps: [gives(one, { kind: "heal", amount: "byHand" })],
  }],
  "subclassFeature:path to the grave|cleric|xphb|grave|rhw|3|rhw": [{
    key: "path", name: "Path to the Grave", timing: "bonus action", cost: channel.cost, note: "A creature you see within 30 feet.",
    steps: [gives(one, effect), { when: ["trigger"], targets: { who: "affected" }, test: null, results: [
      { on: "always", kind: "damage", damageTypes: ["necrotic", "radiant"], amount: LEVEL }, { on: "always", kind: "end", own: true }] }],
    effect: { duration: next("source", "start"), ...remind("Disadvantage on attack rolls and saves. A hit of the Cleric or an ally can end it for extra damage: the later step.") },
  }],
  "subclassFeature:divine reaper|cleric|xphb|grave|rhw|17|rhw": [{
    key: "keeper", name: "Keeper of Souls", cost: { pool: "keeper-of-souls", amount: 1 },
    note: "When an enemy dies within 60 feet: you or somebody you see within 60 feet. Not while Incapacitated. A slot of level 6 or higher gives it back.",
    steps: [gives(one, { kind: "heal", amount: { plus: [{ of: "classLevel", times: 2 }] } })],
  }],

  // ─── Knowledge ───
  "subclassFeature:channel divinity: knowledge of the ages|cleric|phb|knowledge|phb|2|phb": knowledge(),
  "subclassFeature:channel divinity: knowledge of the ages|cleric|xphb|knowledge|phb|3|phb": knowledge(),
  "subclassFeature:channel divinity: read thoughts|cleric|phb|knowledge|phb|6|phb": thoughts(),
  "subclassFeature:divine foreknowledge|cleric|xphb|knowledge|frhof|17|frhof": [onSelf("foreknowledge", "Divine Foreknowledge",
    own("divine-foreknowledge", "bonus action"), minutes(60), "Advantage on D20 Tests.", { note: "A slot of level 6 or higher gives the use back: mark it on the sheet." })],

  // ─── Order, Peace, Twilight ───
  "subclassFeature:channel divinity: order's demand|cleric|phb|order|tce|2|tce": demand(),
  "subclassFeature:channel divinity: order's demand|cleric|xphb|order|tce|3|tce": demand(),
  "subclassFeature:order's wrath|cleric|phb|order|tce|17|tce": [{
    key: "wrath", name: "Order's Wrath", limit: "turn", note: "As your Divine Strike damages a creature on your turn.",
    steps: [gives(one, effect), { when: ["trigger"], targets: { who: "affected" }, test: null, results: [
      { on: "always", kind: "damage", damageTypes: ["psychic"], amount: { dice: { base: 2, sides: 8 } } }, { on: "always", kind: "end", own: true }] }],
    effect: { duration: next("source", "start"), ...remind("The next hit of an ally deals the later step's damage and ends this.") },
  }],
  "subclassFeature:emboldening bond|cleric|phb|peace|tce|1|tce": [bond("bond", 30)],
  "subclassFeature:expansive bond|cleric|phb|peace|tce|17|tce": [bond("bond-17", 60, { replaces: "bond" })],
  "subclassFeature:channel divinity: balm of peace|cleric|phb|peace|tce|2|tce": balm(),
  "subclassFeature:channel divinity: balm of peace|cleric|xphb|peace|tce|3|tce": balm(),
  "subclassFeature:eyes of night|cleric|phb|twilight|tce|1|tce": [{
    key: "night", name: "Eyes of Night", ...own("eyes-of-night", "action"),
    note: "Willing creatures you see within 10 feet, as many as your Wisdom modifier and at least one. A spell slot gives the use back: mark it on the sheet.",
    steps: [gives(some, effect)], effect: { duration: minutes(60), ...remind("Darkvision 300 feet, shared from the Cleric.") },
  }],
  "subclassFeature:channel divinity: twilight sanctuary|cleric|phb|twilight|tce|2|tce": [sanctuary("sanctuary")],
  "subclassFeature:channel divinity: twilight sanctuary|cleric|xphb|twilight|tce|3|tce": [sanctuary("sanctuary")],
  "subclassFeature:steps of night|cleric|phb|twilight|tce|6|tce": [onSelf("steps", "Steps of Night", own("steps-of-night", "bonus action"), minutes(1),
    "Ends when the minute is up.", { note: "In Dim Light or Darkness.", effect: change(grantSpeed("fly", "walk")) })],
  "subclassFeature:twilight shroud|cleric|phb|twilight|tce|17|tce": [
    sanctuary("sanctuary-17", " Allies in the sphere have Half Cover too.", { replaces: "sanctuary", ...change(...cover(2, 30)) })],

  // ─── Discipline ───
  "subclassFeature:atonement|cleric|xphb|discipline|wow|3|wow": [{
    key: "atonement", name: "Atonement", note: "As a level 1+ spell of yours restores Hit Points: everybody it healed.",
    steps: [gives(some, effect), { when: ["trigger"], targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "heal", amount: "byHand" }] }],
    effect: { duration: next("source", "end"), ...remind("Blessed. When the Cleric deals damage with a spell from a slot, it regains the slot's level in Hit Points.") },
  }],
  "subclassFeature:holy bolt|cleric|xphb|discipline|wow|3|wow": [{
    key: "bolt", name: "Holy Bolt", timing: "bonus action", cost: channel.cost, note: "A creature within 60 feet. On a hit you can heal somebody you see within 60 feet.",
    steps: [
      { targets: one, test: { kind: "attack", reach: "ranged" }, results: [{ on: "landed", kind: "damage", damageTypes: ["radiant"], amount: { dice: { base: 2, sides: 10 }, plus: [{ of: "wis" }] } }] },
      gives(one, { kind: "heal", if: "the bolt hit", amount: { dice: { base: 1, sides: 10 }, plus: [{ of: "wis" }] } }),
    ],
  }],
  "subclassFeature:luminous barrier|cleric|xphb|discipline|wow|6|wow": [{
    key: "barrier", name: "Luminous Barrier", timing: "bonus action", cost: channel.cost, note: "Every creature blessed by your Atonement.",
    steps: [gives(some, { kind: "tempHp", amount: { plus: [{ of: "classLevel" }, { of: "wis" }] } }, effect)],
    effect: { duration: manual, endsWithoutTempHp: true, ...defend({ resist: allBut() }) },
  }],

  // ─── Shadow ───
  "subclassFeature:devouring plague|cleric|xphb|shadow|wow|3|wow": [{
    key: "plague", name: "Devouring Plague", cost: { pool: "devouring-plague", amount: 1 }, note: "A creature you see within 30 feet that fails a save.",
    steps: [gives(one, { kind: "damage", damageTypes: ["necrotic"], amount: { dice: { base: 1, sides: 10 } } }), gives(self, { kind: "heal", amount: "byHand" })],
  }],
  "subclassFeature:shadowform|cleric|xphb|shadow|wow|3|wow": [onSelf("shadowform", "Shadowform", { timing: "bonus action", cost: channel.cost }, minutes(1),
    "Hide as a Bonus Action in Dim Light or Darkness. +1d6 on one damage roll of a spell from a slot that deals Psychic or Necrotic damage. Ends when you deal Radiant damage with a spell.",
    { effect: { endsWhen: ["sourceIncapacitated"] } })],
  "subclassFeature:dispersion|cleric|xphb|shadow|wow|6|wow": [{
    key: "disperse", name: "Dispersion", ...own("dispersion", "reaction"), note: "As an attack roll hits you. Apply it before the damage.", steps: [gives(self, effect)],
    effect: { duration: next("source", "end"), ...defend({ resist: allBut() }, grantSpeed("fly", 40)), ...remind("No action, Bonus Action or Reaction."),
      afterwards: "May spend up to half of all Hit Point Dice, as after a Short Rest." },
  }],
  "subclassFeature:vampiric embrace|cleric|xphb|shadow|wow|17|wow": [{
    key: "embrace", name: "Vampiric Embrace", note: "While in Shadowform, as you roll the extra d6: somebody within 30 feet regains that many.",
    steps: [gives(one, { kind: "heal", amount: "byHand" })],
  }],
};
