import { pace, grantSpeed, speedLimit, ANY_DAMAGE, change, defend, extra, impose, manual, minutes, next, remind, WEAPON_DAMAGE } from "../effectRules.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import { effect, gives, saves, self, some } from "./martial.js";
import { bond, HALF_LEVEL, LEVEL, one, pactSlot, spend, type ClassUses } from "./shared.js";

const STEP = "As you cast Misty Step. One Step of the Fey each time.";
const LEFT = `${STEP} Whoever is within 5 feet of the space you left`;

const resilience = (note: string): FeatureUse[] => [{
  key: "resilience", name: "Celestial Resilience", note,
  steps: [gives(self, { kind: "tempHp", amount: { plus: [{ of: "classLevel" }, { of: "cha" }] } }),
    gives({ who: "creatures", count: { base: 5 } }, { kind: "tempHp", amount: { plus: [...HALF_LEVEL.plus!, { of: "cha" }] } })],
}];

/** Both printings roll one die for each press. */
const HEALING_LIGHT: FeatureUse[] = [{
  key: "healing-light", name: "Healing Light", timing: "bonus action", cost: { pool: "healing-light", amount: 1 },
  note: "You or a creature you see within 60 feet. At least one die, up to your Charisma modifier: roll them together and mark those beyond the first on the sheet.",
  steps: [gives(one, { kind: "heal", amount: { dice: { base: 1, sides: 6 } } })],
}];

const blessing = (note: string): FeatureUse[] => [{
  key: "blessing", name: "Dark One's Blessing", note, steps: [gives(self, { kind: "tempHp", amount: { plus: [{ of: "classLevel" }, { of: "cha" }], atLeast: 1 } })],
}];

const vengeance = (note: string, riser: typeof self): FeatureUse[] => [{
  key: "vengeance", name: "Searing Vengeance", cost: { pool: "searing-vengeance", amount: 1 }, note,
  steps: [gives(riser, { kind: "heal", amount: "byHand" }),
    gives(some, { kind: "damage", damageTypes: ["radiant"], amount: { dice: { base: 2, sides: 8 }, plus: [{ of: "cha" }] } }, effect)],
  effect: { duration: manual, ...impose("blinded"), ...remind("Ends with this turn.") },
}];

const SMITE: FeatureUse[] = [{
  key: "smite", name: "Eldritch Smite", limit: "turn", ...pactSlot, note: "On a hit with your pact weapon. A Critical Hit doubles the dice.",
  steps: [gives(one, { kind: "damage", damageTypes: ["force"], amount: { dice: { base: 2, sides: 8, perLevel: 1 } } }, { kind: "effect", if: "you choose to and it is Huge or smaller" })], effect: { duration: manual, ...impose("prone") },
}];

/** Two conditions of the same effect, one of them chosen. */
const either = (text?: string): NonNullable<FeatureUse["effect"]>["variants"] => (["charmed", "frightened"] as const).map(condition => ({
  key: condition, name: condition === "charmed" ? "Charmed" : "Frightened", rules: { ...impose(condition), ...(text && { reminders: [{ context: "damage" as const, text }] }) },
}));

const DREAD_NOTE = "You can end the form at any time.";
const dreadFear = (note: string): FeatureUse => ({
  key: "dread-fear", name: "Form of Dread: fear", limit: "turn", note, steps: [saves("wis", one, effect)], effect: { duration: next("source", "end"), ...impose("frightened") },
});

/** The form of the newer patron. The later features only add to what it gives its holder. */
const dread = (key: string, resists: Parameters<typeof defend>[0], text: string, replaces?: string): FeatureUse => ({
  key, name: "Form of Dread", timing: "bonus action", cost: { pool: "form-of-dread", amount: 1 }, ...(replaces && { replaces }), note: DREAD_NOTE,
  steps: [gives(self, { kind: "tempHp", amount: { dice: { base: 1, sides: 10 }, plus: [{ of: "classLevel" }] } }, { kind: "end", conditions: ["frightened"] }, effect)],
  effect: { duration: minutes(1), endsWhen: ["sourceIncapacitated", "sourceDead"], ...defend({ ...resists, conditionImmune: ["frightened"] }, ...key === "dread-superior" ? [grantSpeed("fly", "walk", true)] : []), ...remind(text) },
});
/** The form of the older patron, which nothing but the holder's will or the minute ends. */
const olderDread = (key: string, more: Parameters<typeof defend>[0] = {}, replaces?: string): FeatureUse => ({
  key, name: "Form of Dread", timing: "bonus action", cost: { pool: "form-of-dread", amount: 1 }, ...(replaces && { replaces }),
  steps: [gives(self, { kind: "tempHp", amount: { dice: { base: 1, sides: 10 }, plus: [{ of: "classLevel" }] } }, effect)],
  effect: { duration: minutes(1), ...defend({ ...more, conditionImmune: ["frightened"] }), ...remind(DREAD_HIT) },
});
const DREAD_HIT = "Once per turn, when it hits with an attack roll, it can force a save against fear.";

export const warlock: ClassUses = {
  "subclassFeature:beguiling defenses|warlock|xphb|archfey|xphb|10|xphb": [
    spend("beguiling-defenses", "Beguiling Defenses", "beguiling-defenses", "reaction", "Halve damage from a hit you see. The attacker can be made to save on Wisdom or take that much Psychic damage."),
  ],
  "subclassFeature:entropic ward|warlock|phb|great old one|phb|6|phb": [
    spend("entropic-ward", "Entropic Ward", "entropic-ward", "reaction", "Give an attack against you Disadvantage. On a miss gain Advantage on your next attack against that attacker through your next turn."),
  ],

  "subclassFeature:steps of the fey|warlock|xphb|archfey|xphb|3|xphb": [
    { key: "refreshing-step", name: "Refreshing Step", note: `${STEP} You or somebody you see within 10 feet.`,
      steps: [gives(one, { kind: "tempHp", amount: { dice: { base: 1, sides: 10 } } })] },
    { key: "taunting-step", name: "Taunting Step", note: `${LEFT}.`, steps: [saves("wis", some, effect)],
      effect: { duration: next("source", "start"), ...remind("Disadvantage on attack rolls against anybody but the Warlock.") } },
  ],
  "subclassFeature:misty escape|warlock|xphb|archfey|xphb|6|xphb": [
    { key: "disappearing-step", name: "Disappearing Step", note: STEP, steps: [gives(self, effect)],
      effect: { duration: next("source", "start"), ...impose("invisible"), ...remind("Ends at once after an attack roll, damage dealt or a spell cast.") } },
    { key: "dreadful-step", name: "Dreadful Step", note: `${LEFT} or of the one you reach.`,
      steps: [saves("wis", some, { kind: "damage", damageTypes: ["psychic"], amount: { dice: { base: 2, sides: 10 } } })] },
  ],
  "subclassFeature:celestial resilience|warlock|xphb|celestial|xphb|10|xphb": resilience("After Magical Cunning or a rest. Up to five creatures you see beside you."),
  "subclassFeature:searing vengeance|warlock|xphb|celestial|xphb|14|xphb": vengeance(
    "As you or an ally within 60 feet is about to make a Death Save: it regains half its Hit Point maximum and can stand up. Then those you choose within 30 feet of it.", one),
  "subclassFeature:dark one's blessing|warlock|xphb|fiend|xphb|3|xphb": blessing("As you bring an enemy to 0 Hit Points, or anybody does within 10 feet of you."),
  "subclassFeature:hurl through hell|warlock|xphb|fiend|xphb|14|xphb": [{
    key: "hurl", name: "Hurl Through Hell", limit: "turn", cost: { pool: "hurl-through-hell", amount: 1 }, note: "The creature you hit with an attack roll.",
    steps: [saves("cha", one, { kind: "damage", if: "it is no Fiend", damageTypes: ["psychic"], amount: { dice: { base: 8, sides: 10 } } }, effect)],
    effect: { duration: next("source", "end"), ...impose("incapacitated"), ...remind("Gone from the fight. Comes back to its space, or the nearest free one.") },
  }],
  "subclassFeature:awakened mind|warlock|xphb|great old one|xphb|3|xphb": [bond("awakened-mind", "Awakened Mind", "Warlock")],
  "subclassFeature:clairvoyant combatant|warlock|xphb|great old one|xphb|6|xphb": [{
    key: "clairvoyant", name: "Clairvoyant Combatant", cost: { pool: "clairvoyant-combatant", amount: 1 }, note: "As you bond with it by Awakened Mind.",
    steps: [saves("wis", one, effect)],
    effect: { duration: manual, ...remind("Disadvantage on attack rolls against the Warlock, whose own against it have Advantage. Ends with the bond.") },
  }],
  "subclassFeature:eldritch hex|warlock|xphb|great old one|xphb|10|xphb": [{
    key: "eldritch-hex", name: "Eldritch Hex", note: "The effect says it, beside the Disadvantage on checks.", steps: [],
    onCast: { spells: ["Hex"], adds: "Eldritch Hex: Disadvantage on saving throws with that ability too." },
  }],
  "subclassFeature:create thrall|warlock|xphb|great old one|xphb|14|xphb": [
    { key: "thrall", name: "Create Thrall", steps: [], onCast: { spells: ["Summon Aberration"], brief: "minute", adds: "Once per turn, a hit on the target of the Warlock's Hex deals that spell's extra damage too, as Psychic." },
      note: "Give the aberration its Temporary Hit Points with Create Thrall: vigor once it is on the board." },
    { key: "thrall-vigor", name: "Create Thrall: vigor", note: "The aberration that you summoned without Concentration, as it appears.",
      steps: [gives(one, { kind: "tempHp", amount: { plus: [{ of: "classLevel" }, { of: "cha" }] } })] },
  ],
  "optionalFeature:eldritch smite|xphb": SMITE,
  "optionalFeature:gaze of two minds|xphb": [{
    key: "gaze", name: "Gaze of Two Minds", timing: "bonus action", note: "A willing creature you touch. On later turns another Bonus Action keeps it up on the same plane.",
    steps: [gives(one, effect)],
    effect: { duration: next("source", "end"), ...remind("The Warlock perceives through its senses, and can cast from its space while within 60 feet of it.") },
  }],

  "subclassFeature:fey presence|warlock|phb|archfey|phb|1|phb": [{
    key: "presence", name: "Fey Presence", timing: "action", cost: { pool: "fey-presence", amount: 1 }, note: "Every creature in a 10-foot Cube from you.",
    steps: [saves("wis", some, effect)], effect: { duration: next("source", "end"), variants: either() },
  }],
  "subclassFeature:misty escape|warlock|phb|archfey|phb|6|phb": [{
    key: "escape", name: "Misty Escape", timing: "reaction", cost: { pool: "misty-escape", amount: 1 }, note: "As you take damage. You teleport up to 60 feet.",
    steps: [gives(self, effect)], effect: { duration: next("source", "start"), ...impose("invisible"), ...remind("Ends at once after an attack or a spell cast.") },
  }],
  "subclassFeature:beguiling defenses|warlock|phb|archfey|phb|10|phb": [{
    key: "beguiling", name: "Beguiling Defenses", timing: "reaction", note: "As a creature tries to charm you: turn it back on that creature.",
    steps: [saves("wis", one, effect)], effect: { duration: minutes(1), ...impose("charmed"), reminders: [{ context: "damage", text: "Any damage ends this." }] },
  }],
  "subclassFeature:dark delirium|warlock|phb|archfey|phb|14|phb": [{
    key: "delirium", name: "Dark Delirium", timing: "action", concentration: true, cost: { pool: "dark-delirium", amount: 1 },
    note: "A creature you see within 60 feet. It thinks it is lost in a misty realm and perceives only itself, you and the illusion.",
    steps: [saves("wis", one, effect)], effect: { duration: minutes(1), variants: either("Any damage ends this.") },
  }],

  "subclassFeature:dark one's blessing|warlock|phb|fiend|phb|1|phb": blessing("As you bring an enemy to 0 Hit Points."),
  "subclassFeature:hurl through hell|warlock|phb|fiend|phb|14|phb": [{
    key: "hurl", name: "Hurl Through Hell", cost: { pool: "hurl-through-hell", amount: 1 }, note: "The creature you hit with an attack. The damage follows when it returns at the end of your next turn.",
    steps: [gives(one, effect), { ...gives(one, { kind: "damage", if: "it is no Fiend", damageTypes: ["psychic"], amount: { dice: { base: 10, sides: 10 } } }), when: ["ends"] }],
    effect: { duration: next("source", "end"), ...remind("Gone from the fight. Comes back to its space, or the nearest free one.") },
  }],

  "subclassFeature:create thrall|warlock|phb|great old one|phb|14|phb": [{
    key: "thrall", name: "Create Thrall", timing: "action", note: "An Incapacitated Humanoid you touch. An earlier thrall is freed.",
    steps: [gives(one, effect)], effect: { duration: manual, ...impose("charmed"), ...remind("Until Remove Curse or the condition is removed. The Warlock speaks telepathically with it on the same plane.") },
  }],

  "subclassFeature:healing light|warlock|xphb|celestial|xphb|3|xphb": HEALING_LIGHT,
  "subclassFeature:healing light|warlock|phb|celestial|xge|1|xge": HEALING_LIGHT,
  "subclassFeature:celestial resilience|warlock|phb|celestial|xge|10|xge": resilience("After a rest. Up to five creatures you see."),
  "subclassFeature:searing vengeance|warlock|phb|celestial|xge|14|xge": vengeance(
    "As you have to make a Death Save at the start of your turn: you regain half your Hit Point maximum and can stand up. Then those you choose within 30 feet.", self),

  "subclassFeature:hexblade's curse|warlock|phb|hexblade|xge|1|xge": [{
    key: "curse", name: "Hexblade's Curse", timing: "bonus action", cost: { pool: "hexblade-s-curse", amount: 1 }, note: "A creature you see within 30 feet. When it dies, regain Hit Points from the effect.",
    steps: [gives(one, effect), { when: ["trigger"], ...gives(self, { kind: "heal", amount: { plus: [{ of: "classLevel" }, { of: "cha" }], atLeast: 1 } }) }],
    effect: { duration: minutes(1), endsWhen: ["sourceIncapacitated", "sourceDead"],
      ...change(extra({ of: "proficiency" }, undefined, { of: "caster", with: ANY_DAMAGE })), ...remind("The Warlock's attacks against it crit on 19 or 20.") },
  }],

  "subclassFeature:tentacle of the deeps|warlock|phb|fathomless|tce|1|tce": [{
    key: "tentacle", name: "Tentacle of the Deeps", timing: "bonus action", cost: { pool: "tentacle-of-the-deeps", amount: 1 },
    note: "A point within 60 feet. It strikes a creature within 10 feet of it. Later Bonus Actions move it up to 30 feet and strike again. An earlier tentacle is gone.",
    steps: [gives(self, { kind: "effect", variant: "tentacle" }),
      { when: ["cast", "bonusAction"], targets: one, test: { kind: "attack", reach: "melee" },
        results: [{ on: "landed", kind: "damage", damageTypes: ["cold"], amount: { printed: true } }, { on: "landed", kind: "effect", variant: "slowed" }] }],
    effect: { duration: minutes(1), variants: [
      { key: "tentacle", name: "Tentacle", rules: remind("A spectral tentacle is out.") },
      { key: "slowed", name: "Slowed", rules: { duration: next("source", "start"), ...change(pace(-10)) } },
    ] },
  }],
  "subclassFeature:grasping tentacles|warlock|phb|fathomless|tce|10|tce": [{
    key: "grasping", name: "Grasping Tentacles", note: "As you cast Black Tentacles. Damage cannot break your Concentration on it.",
    steps: [gives(self, { kind: "tempHp", amount: LEVEL })],
  }],

  "subclassFeature:elemental gift|warlock|phb|genie|tce|6|tce": [{
    key: "gift", name: "Elemental Gift: flight", timing: "bonus action", cost: { pool: "elemental-gift", amount: 1 },
    steps: [gives(self, effect)], effect: { duration: minutes(10), ...change(grantSpeed("fly", 30, true)) },
  }],

  "subclassFeature:form of dread|warlock|phb|undead|vrgr|1|vrgr": [olderDread("dread"), dreadFear("While transformed, the creature you hit with an attack roll.")],
  "subclassFeature:necrotic husk|warlock|phb|undead|vrgr|10|vrgr": [olderDread("dread-husk", { immune: ["necrotic"] }, "dread"), {
    key: "husk", name: "Necrotic Husk", timing: "reaction", cost: { pool: "necrotic-husk", amount: 1 },
    note: "As you would drop to 0 HP: you drop to 1 instead. Those you choose within 30 feet take the damage, and you take 1 Exhaustion level. Comes back after 1d4 Long Rests.",
    steps: [gives(some, { kind: "damage", damageTypes: ["necrotic"], amount: { dice: { base: 2, sides: 10 }, plus: [{ of: "classLevel" }] } })],
  }],
  "subclassFeature:spirit projection|warlock|phb|undead|vrgr|14|vrgr": [{
    key: "projection", name: "Spirit Projection", timing: "action", concentration: true, cost: { pool: "spirit-projection", amount: 1 },
    note: "The body stays behind, Unconscious. Damage to either is damage to both.",
    steps: [gives(self, effect)],
    effect: { duration: minutes(60), ...defend({ resist: WEAPON_DAMAGE }, grantSpeed("fly", "walk", true)), ...remind("Spirit and body apart. Moves through creatures and objects. 1d10 Force damage if it ends its turn inside one. In the Form of Dread, once on each of its turns, necrotic damage it deals heals it for half as much.") },
  }],

  "subclassFeature:form of dread|warlock|xphb|undead|rhw|3|rhw": [
    dread("dread", {}, DREAD_HIT),
    dreadFear("While transformed, the creature you hit with an attack roll."),
  ],
  "subclassFeature:necrotic husk|warlock|xphb|undead|rhw|10|rhw": [
    dread("dread-husk", { immune: ["necrotic"] }, DREAD_HIT, "dread"),
    { key: "resuscitation", name: "Unholy Resuscitation", cost: { pool: "unholy-resuscitation", amount: 1 },
      note: "As you drop to 0 HP and do not die: those you choose within 30 feet save. Then your Hit Points become twice your Warlock level, and you gain 1 Exhaustion level.",
      steps: [saves("con", some, { kind: "damage", damageTypes: ["necrotic"], amount: { dice: { base: 2, sides: 10 }, plus: [{ of: "cha" }] }, half: true }),
        gives(self, { kind: "heal", amount: { plus: [{ of: "classLevel", times: 2 }] } })] },
  ],
  "subclassFeature:superior dread|warlock|xphb|undead|rhw|14|rhw": [
    dread("dread-superior", { resist: WEAPON_DAMAGE, immune: ["necrotic"] },
      `${DREAD_HIT} Moves through creatures and objects. 1d10 Force damage if it ends its turn inside one.`, "dread-husk"),
  ],

  "subclassFeature:defy death|warlock|phb|undying|scag|6|scag": [{
    key: "defy", name: "Defy Death", cost: { pool: "defy-death", amount: 1 }, note: "As you succeed on a Death Save, or stabilize a creature with Spare the Dying.",
    steps: [gives(self, { kind: "heal", amount: { dice: { base: 1, sides: 8 }, plus: [{ of: "con" }] } })],
  }],
  "subclassFeature:indestructible life|warlock|phb|undying|scag|14|scag": [{
    key: "indestructible", name: "Indestructible Life", timing: "bonus action", cost: { pool: "indestructible-life", amount: 1 },
    steps: [gives(self, { kind: "heal", amount: { dice: { base: 1, sides: 8 }, plus: [{ of: "classLevel" }] } })],
  }],

  "subclassFeature:vestige recovery|warlock|xphb|vestige|au|10|au": [{
    key: "vestige", name: "Vestige Recovery", timing: "reaction", cost: { pool: "vestige-recovery", amount: 1 }, ...pactSlot,
    note: "As your vestige would drop to 0 HP. It teleports up to 30 feet.",
    steps: [gives(one, { kind: "heal", amount: "full" })],
  }],

  "optionalFeature:eldritch smite|xge": SMITE,
  "optionalFeature:lifedrinker|xphb": [{
    key: "lifedrinker", name: "Lifedrinker", limit: "turn", note: "On a hit with your pact weapon: the 1d6 goes into the attack. To heal, spend a Hit Die and roll it, plus your Constitution modifier.",
    steps: [gives(self, { kind: "heal", amount: "byHand" })],
  }],
  "optionalFeature:gaze of two minds|phb": [{
    key: "gaze", name: "Gaze of Two Minds", timing: "action", note: "A willing Humanoid you touch. On later turns another action keeps it up on the same plane.",
    steps: [gives(one, effect)], effect: { duration: next("source", "end"), ...remind("The Warlock perceives through its senses, and is Blinded and Deafened to its own surroundings.") },
  }],
  "optionalFeature:one with shadows|phb": [{
    key: "shadows", name: "One with Shadows", timing: "action", note: "In dim light or darkness.",
    steps: [gives(self, effect)], effect: { duration: manual, ...impose("invisible"), ...remind("Ends once you move or take an action or a reaction.") },
  }],
  "optionalFeature:cloak of flies|xge": [{
    key: "flies", name: "Cloak of Flies", timing: "bonus action", cost: { pool: "cloak-of-flies", amount: 1 }, note: "A 5-foot aura. You can dismiss it with a Bonus Action.",
    steps: [gives(self, effect), { when: ["trigger"], ...gives(one, { kind: "damage", damageTypes: ["poison"], amount: { plus: [{ of: "cha" }] } }) }],
    effect: { duration: manual, endsWhen: ["sourceIncapacitated", "sourceDead"],
      ...remind("A creature that starts its turn in the aura takes the damage. Advantage on Intimidation, Disadvantage on other Charisma checks.") },
  }],
  "optionalFeature:ghostly gaze|xge": [{
    key: "ghostly", name: "Ghostly Gaze", timing: "action", concentration: true, cost: { pool: "ghostly-gaze", amount: 1 },
    steps: [gives(self, effect)], effect: { duration: minutes(1), ...remind("Sees through solid objects for 30 feet, with Darkvision in that range.") },
  }],
  "optionalFeature:maddening hex|xge": [{
    key: "maddening", name: "Maddening Hex", timing: "bonus action", note: "The one you cursed with Hex or a Warlock feature, within 30 feet, and those you choose within 5 feet of it.",
    steps: [gives(some, { kind: "damage", damageTypes: ["psychic"], amount: { plus: [{ of: "cha" }], atLeast: 1 } })],
  }],
  "optionalFeature:tomb of levistus|xge": [{
    key: "tomb", name: "Tomb of Levistus", timing: "reaction", cost: { pool: "tomb-of-levistus", amount: 1 }, note: "As you take damage: the Temporary Hit Points take it first.",
    steps: [gives(self, { kind: "tempHp", amount: { plus: [{ of: "classLevel", times: 10 }] } }, effect)],
    effect: { duration: next("source", "end"), losesTempHp: true, ...impose("incapacitated"), ...defend({ vulnerable: ["fire"] }, speedLimit(0)), ...remind("Encased in ice.") },
  }],
  "optionalFeature:rebuke of the talisman|tce": [{
    key: "rebuke", name: "Rebuke of the Talisman", timing: "reaction", note: "The attacker that hit the talisman's wearer, seen within 30 feet. It is also pushed up to 10 feet away.",
    steps: [gives(one, { kind: "damage", damageTypes: ["psychic"], amount: { plus: [{ of: "proficiency" }] } })],
  }],
  "optionalFeature:lance of lethargy|xge": [{
    key: "lance", name: "Lance of Lethargy", limit: "turn", note: "The creature you hit with Eldritch Blast.",
    steps: [gives(one, effect)], effect: { duration: next("source", "end"), ...change(pace(-10)) },
  }],
  "optionalFeature:curse of corruption|wow": [{
    key: "corruption", name: "Curse of Corruption", note: "An enemy that starts its turn cursed by your Warlock spell, such as Hex.",
    steps: [saves("cha", one, { kind: "damage", damageTypes: ["necrotic"], amount: { plus: [{ of: "cha" }] } })],
  }],
  "optionalFeature:expendable minions|wow": [{
    key: "minions", name: "Expendable Minions", note: "As your familiar or a creature you summoned dies. You or a creature within 60 feet.",
    steps: [gives(one, { kind: "heal", amount: { plus: [{ of: "classLevel" }, { of: "cha" }] } })],
  }],
  "optionalFeature:health funnel|wow": [{
    key: "funnel", name: "Health Funnel", timing: "bonus action", note: "Your familiar or a Fiend you command. Spend Hit Dice, roll them and add your Charisma modifier to each.",
    steps: [gives(one, { kind: "tempHp", amount: "byHand" })],
  }],
};
