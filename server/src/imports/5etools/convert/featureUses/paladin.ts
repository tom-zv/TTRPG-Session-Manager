import { rollBonus, allBut, change, defend, grappleEndings, impose, manual, minutes, next, remind, repeat, toHit, WEAPON_DAMAGE, grantSpeed, speedLimit, scaleSpeed } from "../effectRules.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { Amount, UseAbility, UseResult, UseStep, UseTargets } from "shared/domain/dnd5e/useRules.js";
import { anySlot, channel, HALF_LEVEL, one, payAgain, type ClassUses } from "./shared.js";

type Effect = NonNullable<FeatureUse["effect"]>;

/** One point for each Hit Point and five for each condition, in one use. */
const layOnHands = (key: string, timing: "action" | "bonus action", conditions: StandardCondition[], more: Pick<FeatureUse, "note" | "replaces"> = {}): FeatureUse => ({
  key, name: "Lay on Hands", timing, cost: { pool: "lay-on-hands", per: { hp: 1, condition: 5 } }, ...more,
  steps: [{ targets: one, test: null, results: [{ on: "always", kind: "heal", amount: "byHand" }, { on: "always", kind: "end", conditions }] }],
});

const area: UseTargets = { who: "creatures", count: null };
const printed = { printed: true } as const;
const leaves: UseResult = { on: "always", kind: "effect" };
const falls: UseResult = { on: "landed", kind: "effect" };
const onSelf: UseStep = { targets: { who: "self" }, test: null, results: [leaves] };
const always = (targets: UseTargets, ...results: UseResult[]): UseStep => ({ targets, test: null, results });
const save = (targets: UseTargets, ability: UseAbility, ...results: UseResult[]): UseStep => ({ targets, test: { kind: "save", ability }, results });

/** Channel Divinity where the feature takes no action of its own, and where it takes a Bonus Action. */
const { cost } = channel;
const swiftly = { timing: "bonus action", cost } as const;
/** What the 2024 forms of level 20 deal or heal. */
const GLORY: Amount = { plus: [{ of: "cha" }, { of: "proficiency" }] };
const own = (pool: string, timing: "action" | "bonus action") => ({ timing, cost: { pool, amount: 1 } }) as const;

const whileAble: Pick<Effect, "endsWhen"> = { endsWhen: ["sourceIncapacitated"] };
const DAMAGE_ENDS = { context: "damage", text: "Any damage ends this." } as const;
const prone: Effect = { duration: manual, ...impose("prone"), ...remind("Clear when standing.") };
const mendsTen: UseStep = { ...always({ who: "self" }, { on: "always", kind: "heal", amount: { flat: { base: 10 } } }), when: ["casterTurnStart"] };

/** The last feature of most oaths: a form with its own counter. The older ones take an action. */
const transform = (timing: "action" | "bonus action") =>
  (key: string, name: string, count: number, text: string, more: { steps?: UseStep[]; effect?: Partial<Effect>; note?: string } = {}): FeatureUse => ({
    key, name, ...own(key, timing), ...(more.note && { note: more.note }), steps: [onSelf, ...more.steps ?? []],
    effect: { duration: minutes(count), ...remind(text), ...more.effect,
      ...((key === "avenging-angel" || key === "noble-scion") && change(grantSpeed("fly", 60, timing === "bonus action" ? true : undefined))) },
  });
const form = transform("bonus action");
const AGAIN = { note: payAgain("a level 5 spell slot") };
const olderForm = transform("action");

/** An enemy that starts its turn near the angel. The 2014 one counts coming in, too. */
const angel = (when: NonNullable<UseStep["when"]>): Pick<FeatureUse, "steps"> & { effect: Pick<Effect, "variants"> } => ({
  steps: [{ ...save(area, "wis", { on: "landed", kind: "effect", variant: "frightened" }), when }],
  effect: { variants: [{ key: "frightened", name: "Frightened", rules: { duration: minutes(1), ...impose("frightened"), ...change(),
    reminders: [{ context: "active", text: "Attack rolls against it have Advantage." }, DAMAGE_ENDS] } }] },
});

const turn = (key: string, name: string, creatureTypes: string[], note: string, text: string): FeatureUse => ({
  key, name, ...channel, note, steps: [save({ ...area, creatureTypes }, "wis", falls)],
  effect: { duration: minutes(1), reminders: [{ context: "active", text }, DAMAGE_ENDS] },
});
const TURNED = "Flees and stays more than 30 feet away. No reactions. Its action is Dash, breaking free, or Dodge where it cannot flee.";

/** What the sacred weapon adds to its attack rolls. */
const sacred = toHit({ of: "cha", atLeast: 1 }, { with: ["this"] });

const afterSmite = "After Divine Smite.";
const athlete = (count: number, extra = ""): FeatureUse => ({ key: "athlete", name: "Peerless Athlete", ...swiftly, steps: [onSelf],
  effect: { duration: minutes(count), ...remind(`Advantage on Athletics and Acrobatics checks. Long and High Jumps go 10 feet farther, which costs movement.${extra}`) } });
const inspiring = (price: Pick<FeatureUse, "timing" | "cost">, note: string): FeatureUse => ({ key: "inspire", name: "Inspiring Smite", ...price, note,
  steps: [always(area, { on: "always", kind: "tempHp", amount: printed, shared: true })] });
const LEGEND = "Advantage on Charisma checks. A Reaction rerolls a save you failed. Once on each of your turns a missed weapon attack hits.";

export const paladin: ClassUses = {
  "classFeature:divine smite|paladin|phb|2|phb": [{
    key: "smite", name: "Divine Smite", ...anySlot(), note: "On a hit with a melee weapon attack. A Critical Hit doubles the dice.",
    steps: [always(one, { on: "always", kind: "damage", damageTypes: ["radiant"], amount: { dice: { base: 2, sides: 8, perLevel: 1, most: 5 } } },
      { on: "always", if: "it is a Fiend or an Undead", kind: "damage", damageTypes: ["radiant"], amount: { dice: { base: 1, sides: 8 } } })],
  }],
  "classFeature:lay on hands|paladin|xphb|1|xphb": [layOnHands("touch", "bonus action", ["poisoned"])],
  "classFeature:restoring touch|paladin|xphb|14|xphb": [layOnHands("touch-14", "bonus action",
    ["poisoned", "blinded", "charmed", "deafened", "frightened", "paralyzed", "stunned"], { replaces: "touch" })],
  "classFeature:lay on hands|paladin|phb|1|phb": [layOnHands("touch", "action", ["poisoned"],
    { note: "Hit Points or cures, not both. Nothing for Undead and Constructs. Each poison costs 5: for a second one, a disease, or a poison without the condition, take 5 more on the sheet." })],
  "classFeature:divine sense|paladin|xphb|3|xphb": [{ key: "sense", name: "Divine Sense", ...swiftly, steps: [onSelf],
    effect: { duration: minutes(10), ...whileAble, ...remind("You know where Celestials, Fiends and Undead are within 60 feet, and which of them they are. Consecrated and desecrated places and objects there, too.") } }],
  "classFeature:divine sense|paladin|phb|1|phb": [{ key: "sense", name: "Divine Sense", ...own("divine-sense", "action"), steps: [onSelf],
    effect: { duration: next("source", "end"), ...remind("You know where celestials, fiends and undead are within 60 feet, and which of them they are, unless behind total cover. Consecrated and desecrated places and objects there, too.") } }],
  "classFeature:abjure foes|paladin|xphb|9|xphb": [{ key: "abjure", name: "Abjure Foes", ...channel,
    note: "As many as your Charisma modifier, at least one, that you see within 60 feet.", steps: [save(area, "wis", falls)],
    effect: { duration: minutes(1), ...impose("frightened"), reminders: [{ context: "active", text: "On its turns it moves, takes an action or takes a Bonus Action: only one of them." }, DAMAGE_ENDS] } }],
  "classFeature:cleansing touch|paladin|phb|14|phb": [{ key: "cleanse", name: "Cleansing Touch", ...own("cleansing-touch", "action"),
    note: "Only one effect, and only a spell, on yourself or on somebody willing.", steps: [always(one, { on: "always", kind: "end" })] }],

  "subclassFeature:sacred weapon|paladin|xphb|devotion|xphb|3|xphb": [{ key: "weapon", name: "Sacred Weapon", single: "sacred-weapon", cost, note: "As you take the Attack action, on a Melee weapon you hold.", steps: [onSelf],
    effect: { duration: minutes(10), ...change(sacred), ...remind("Its hits can deal Radiant damage. Bright Light for 20 feet and Dim Light for 20 more. Ends when you no longer carry it.") } }],
  "subclassFeature:sacred weapon|paladin|phb|devotion|phb|3|phb": [{ key: "weapon", name: "Sacred Weapon", ...channel, note: "On a weapon you hold.", steps: [onSelf],
    effect: { duration: minutes(1), ...change(sacred), ...remind("The weapon is magical. Bright light for 20 feet and dim light for 20 more. Ends when you no longer hold or carry it, or fall unconscious.") } }],
  "subclassFeature:turn the unholy|paladin|phb|devotion|phb|3|phb": [turn("turn-unholy", "Turn the Unholy", ["fiend", "undead"], "Every fiend and undead within 30 feet that sees or hears you.", TURNED)],
  "subclassFeature:smite of protection|paladin|xphb|devotion|xphb|15|xphb": [{ key: "shelter", name: "Smite of Protection", note: afterSmite, steps: [onSelf],
    effect: { duration: next("source", "start"), ...remind("You and your allies have Half Cover in your Aura of Protection.") } }],
  "subclassFeature:holy nimbus|paladin|xphb|devotion|xphb|20|xphb": [form("holy-nimbus", "Holy Nimbus", 10,
    "Your aura is sunlight. An enemy that starts its turn there takes the damage. Advantage on saves that a Fiend or an Undead forces on you.",
    { steps: [{ ...always(area, { on: "always", kind: "damage", damageTypes: ["radiant"], amount: GLORY }), when: ["targetTurnStart"] }] })],
  "subclassFeature:holy nimbus|paladin|phb|devotion|phb|20|phb": [olderForm("holy-nimbus", "Holy Nimbus", 1,
    "Bright light for 30 feet and dim light for 30 more. Advantage on saves against spells of fiends and undead.",
    { note: "The damage: only enemies that start their turn within 30 feet, in the bright light.", steps: [{ ...always(area, { on: "always", kind: "damage", damageTypes: ["radiant"], amount: { flat: { base: 10 } } }), when: ["targetTurnStart"] }] })],

  "subclassFeature:inspiring smite|paladin|xphb|glory|xphb|3|xphb": [inspiring({ cost }, `${afterSmite} Within 30 feet, you too.`)],
  "subclassFeature:inspiring smite|paladin|phb|glory|tce|3|tce": [inspiring(swiftly, "Right after you dealt damage with Divine Smite. Within 30 feet, you too.")],
  "subclassFeature:peerless athlete|paladin|xphb|glory|xphb|3|xphb": [athlete(60)],
  "subclassFeature:peerless athlete|paladin|phb|glory|tce|3|tce": [athlete(10, " You carry, push, drag and lift twice as much.")],
  "subclassFeature:living legend|paladin|xphb|glory|xphb|20|xphb": [form("living-legend", "Living Legend", 10, LEGEND)],
  "subclassFeature:living legend|paladin|phb|glory|tce|20|tce": [form("living-legend", "Living Legend", 1, LEGEND, AGAIN)],

  "subclassFeature:nature's wrath|paladin|xphb|ancients|xphb|3|xphb": [{ key: "vines", name: "Nature's Wrath", ...channel, note: "Those you choose and see within 15 feet.",
    steps: [save(area, "str", falls)], effect: { duration: minutes(1), ...impose("restrained"), ...repeat("str") } }],
  "subclassFeature:nature's wrath|paladin|phb|ancients|phb|3|phb": [{ key: "vines", name: "Nature's Wrath", ...channel,
    note: "Somebody you see within 10 feet. It can save with Dexterity instead, now and later.",
    steps: [save(one, "str", falls)], effect: { duration: manual, ...impose("restrained"), ...repeat("str") } }],
  "subclassFeature:turn the faithless|paladin|phb|ancients|phb|3|phb": [turn("turn-faithless", "Turn the Faithless", ["fey", "fiend"], "Every fey and fiend within 30 feet that hears you.", `${TURNED} Its true form shows.`)],
  "subclassFeature:elder champion|paladin|xphb|ancients|xphb|20|xphb": [form("elder-champion", "Elder Champion", 1,
    "Enemies in your Aura of Protection have Disadvantage on saves against your spells and Channel Divinity. You can cast spells of an action as a Bonus Action.", { steps: [mendsTen] })],
  "subclassFeature:elder champion|paladin|phb|ancients|phb|20|phb": [olderForm("elder-champion", "Elder Champion", 1,
    "Enemies within 10 feet have disadvantage on saves against your paladin spells and Channel Divinity. You can cast paladin spells of 1 action as a bonus action.", { steps: [mendsTen] })],

  "subclassFeature:vow of enmity|paladin|xphb|vengeance|xphb|3|xphb": [{ key: "vow", name: "Vow of Enmity", single: "vow-of-enmity", cost, note: "As you take the Attack action, against somebody you see within 30 feet.", steps: [always(one, leaves)],
    effect: { duration: minutes(1), ...remind("The Paladin's attack rolls against it have Advantage. At 0 HP the vow can go to another creature within 30 feet, for the time that is left.") } }],
  "subclassFeature:vow of enmity|paladin|phb|vengeance|phb|3|phb": [{ key: "vow", name: "Vow of Enmity", ...swiftly, note: "Somebody you see within 10 feet.", steps: [always(one, leaves)],
    effect: { duration: minutes(1), ...remind("The Paladin's attack rolls against it have advantage. Ends when it drops to 0 HP or falls unconscious.") } }],
  "subclassFeature:abjure enemy|paladin|phb|vengeance|phb|3|phb": [{ key: "abjure-enemy", name: "Abjure Enemy", ...channel,
    note: "Somebody you see within 60 feet. Fiends and undead have disadvantage on the save. Nothing happens to one immune to fear.",
    steps: [save(one, "wis", { on: "landed", kind: "effect", variant: "frightened" }, { on: "resisted", kind: "effect", variant: "slowed" })],
    effect: { duration: minutes(1), variants: [
      { key: "frightened", name: "Frightened", rules: { ...impose("frightened"), ...change(speedLimit(0)), reminders: [DAMAGE_ENDS] } },
      { key: "slowed", name: "Slowed", rules: { ...change(scaleSpeed(0.5)), reminders: [DAMAGE_ENDS] } }] } }],
  "subclassFeature:avenging angel|paladin|xphb|vengeance|xphb|20|xphb": [form("avenging-angel", "Avenging Angel", 10,
    "An enemy that starts its turn in your Aura of Protection makes the save.", angel(["targetTurnStart"]))],
  "subclassFeature:avenging angel|paladin|phb|vengeance|phb|20|phb": [olderForm("avenging-angel", "Avenging Angel", 60,
    "An enemy makes the save the first time in a battle that it comes within 30 feet or starts its turn there.", angel(["enters", "targetTurnStart"]))],

  // Each is one way to use the oath's Channel Divinity on a Divine Smite.
  "subclassFeature:dao's crush|paladin|xphb|noble genies|frhof|3|frhof": [{ key: "crush", name: "Dao's Crush", cost, note: "On the target of your Divine Smite.", steps: [always(one, leaves)],
    effect: { duration: manual, conditions: [{ name: "grappled" }, { name: "restrained", dependsOn: "grappled" }], endsWhen: [...grappleEndings], ...remind("The escape DC is the Paladin's spell save DC.") } }],
  "subclassFeature:djinni's escape|paladin|xphb|noble genies|frhof|3|frhof": [{ key: "escape", name: "Djinni's Escape", cost, note: `${afterSmite} You teleport up to 30 feet to a free space you see.`, steps: [onSelf],
    effect: { duration: next("source", "end"), ...defend({ resist: WEAPON_DAMAGE, conditionImmune: ["grappled", "prone", "restrained"] }) } }],
  "subclassFeature:efreeti's fury|paladin|xphb|noble genies|frhof|3|frhof": [{ key: "fury", name: "Efreeti's Fury", cost, note: "The target of your Divine Smite, and another creature you see within 30 feet.",
    steps: [always({ who: "creatures", count: { base: 2 } }, { on: "always", kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 2, sides: 4 } } })] }],
  "subclassFeature:marid's surge|paladin|xphb|noble genies|frhof|3|frhof": [{ key: "surge", name: "Marid's Surge", cost,
    note: "The target of your Divine Smite, and those you choose within 10 feet of you. On a failed save they are also pushed 15 feet straight away.", steps: [save(area, "str", falls)], effect: prone }],
  // The Reaction that halves the damage is on the sheet. This is what comes back at the attacker.
  "subclassFeature:elemental rebuke|paladin|xphb|noble genies|frhof|15|frhof": [{ key: "rebuke", name: "Elemental Rebuke: the attacker", note: "Together with the Reaction, which pays for it.",
    steps: [save(one, "dex", { on: "landed", kind: "damage", damageTypes: ["acid", "cold", "fire", "lightning", "thunder"], amount: printed, half: true })] }],
  "subclassFeature:noble scion|paladin|xphb|noble genies|frhof|20|frhof": [form("noble-scion", "Noble Scion", 10,
    "When you or an ally in your Aura of Protection fails a D20 Test, your Reaction makes it succeed.")],

  "subclassFeature:beacon of light|paladin|xphb|holy|wow|3|wow": [{ key: "beacon", name: "Beacon of Light", ...channel, note: "An ally within 60 feet.", steps: [always(one, leaves)],
    effect: { duration: minutes(1), ...remind("Whenever the Paladin heals somebody else with a spell or Lay on Hands, this one regains half as much.") } }],
  "subclassFeature:holy deliverance|paladin|xphb|holy|wow|20|wow": [form("holy-deliverance", "Holy Deliverance", 10,
    "Your aura is sunlight. A Bloodied ally that starts its turn there is healed.",
    { steps: [{ ...always(area, { on: "always", kind: "heal", amount: GLORY }), when: ["targetTurnStart"] }] })],

  "subclassFeature:champion challenge|paladin|phb|crown|scag|3|scag": [{ key: "challenge", name: "Champion Challenge", ...swiftly, note: "Those you choose and see within 30 feet.",
    steps: [save(area, "wis", falls)], effect: { duration: manual, endsWhen: ["sourceIncapacitated", "sourceDead"], ...remind("It cannot willingly move more than 30 feet away from the Paladin. Ends once it is farther away.") } }],
  "subclassFeature:turn the tide|paladin|phb|crown|scag|3|scag": [{ key: "tide", name: "Turn the Tide", ...swiftly,
    note: "Those you choose within 30 feet that hear you and have half their Hit Points or fewer. At least 1 each.", steps: [always(area, { on: "always", kind: "heal", amount: printed })] }],
  "subclassFeature:exalted champion|paladin|phb|crown|scag|20|scag": [olderForm("exalted-champion", "Exalted Champion", 60,
    "You resist bludgeoning, piercing and slashing damage of nonmagical weapons. You, and allies within 30 feet, have advantage on Wisdom saves. Those allies have it on death saves, too.",
    { effect: { endsWhen: ["sourceIncapacitated", "sourceDead"] } })],

  "subclassFeature:watcher's will|paladin|phb|watchers|tce|3|tce": [{ key: "will", name: "Watcher's Will", ...channel,
    note: "You, and as many as your Charisma modifier, at least one, that you see within 30 feet.", steps: [onSelf, always(area, leaves)],
    effect: { duration: minutes(1), ...remind("Advantage on Intelligence, Wisdom and Charisma saves.") } }],
  "subclassFeature:abjure the extraplanar|paladin|phb|watchers|tce|3|tce": [turn("turn-extraplanar", "Abjure the Extraplanar", ["aberration", "celestial", "elemental", "fey", "fiend"],
    "Every one of them within 30 feet that hears you.", "Flees and cannot willingly end its move within 30 feet. Its action is Dash, breaking free, or Dodge where it cannot flee.")],
  "subclassFeature:vigilant rebuke|paladin|phb|watchers|tce|15|tce": [{ key: "vigilant", name: "Vigilant Rebuke: damage", note: "With the Reaction, on whoever forced the save.",
    steps: [always(one, { on: "always", kind: "damage", damageTypes: ["force"], amount: printed })] }],
  "subclassFeature:mortal bulwark|paladin|phb|watchers|tce|20|tce": [form("mortal-bulwark", "Mortal Bulwark", 1,
    "Truesight for 120 feet. Advantage on attack rolls against aberrations, celestials, elementals, fey and fiends. A hit that deals damage can also ask for the save.", {
      ...AGAIN,
      steps: [{ ...save(one, "cha", { on: "landed", kind: "effect", variant: "banished" }, { on: "resisted", kind: "effect", variant: "safe" }), when: ["trigger"] }],
      effect: { variants: [
        { key: "banished", name: "Banished", rules: { duration: manual, ...remind("Sent to its native plane, unless it is there already.") } },
        { key: "safe", name: "Not banished", rules: { duration: minutes(1440), ...remind("Mortal Bulwark cannot banish it.") } }] } })],

  "subclassFeature:conquering presence|paladin|phb|conquest|xge|3|xge": [{ key: "presence", name: "Conquering Presence", ...channel, note: "Those you choose and see within 30 feet.",
    steps: [save(area, "wis", falls)], effect: { duration: minutes(1), ...impose("frightened"), ...repeat("wis") } }],
  "subclassFeature:aura of conquest|paladin|phb|conquest|xge|7|xge": [{ key: "conquest", name: "Aura of Conquest: damage",
    note: "A creature frightened of you that starts its turn within 10 feet, from Paladin level 18 within 30, not behind total cover. Not while you are Incapacitated.",
    steps: [always(one, { on: "always", kind: "damage", damageTypes: ["psychic"], amount: HALF_LEVEL })] }],
  "subclassFeature:scornful rebuke|paladin|phb|conquest|xge|15|xge": [{ key: "scorn", name: "Scornful Rebuke",
    note: "Whenever a creature hits you with an attack. Not while you are Incapacitated.",
    steps: [always(one, { on: "always", kind: "damage", damageTypes: ["psychic"], amount: { plus: [{ of: "cha" }], atLeast: 1 } })] }],
  "subclassFeature:invincible conqueror|paladin|phb|conquest|xge|20|xge": [olderForm("invincible-conqueror", "Invincible Conqueror", 1,
    "One more attack with the Attack action on your turn. Melee weapon attacks are critical on 19 and 20.", { effect: defend({ resist: allBut() }) })],

  "subclassFeature:emissary of peace|paladin|phb|redemption|xge|3|xge": [{ key: "peace", name: "Emissary of Peace", ...swiftly, steps: [onSelf],
    effect: { duration: minutes(10), ...change(rollBonus("check", 5, { only: { skills: ["persuasion"] } })) } }],

  "subclassFeature:protective spirit|paladin|phb|redemption|xge|15|xge": [{ key: "spirit", name: "Protective Spirit", limit: "turn",
    note: "At the end of your turn in a fight, with fewer than half your Hit Points. Not while you are Incapacitated.",
    steps: [always({ who: "self" }, { on: "always", kind: "heal", amount: { dice: { base: 1, sides: 6 }, ...HALF_LEVEL } })] }],

  "subclassFeature:control undead|paladin|phb|oathbreaker|dmg|3|dmg": [{ key: "control", name: "Control Undead", ...channel,
    note: "One you see within 30 feet. A Challenge Rating of your level or higher makes it immune.", steps: [save({ who: "creatures", count: { base: 1 }, creatureTypes: ["undead"] }, "wis", falls)],
    effect: { duration: minutes(1440), ...remind("Obeys the Paladin. Ends on another use.") } }],
  "subclassFeature:dreadful aspect|paladin|phb|oathbreaker|dmg|3|dmg": [{ key: "dread", name: "Dreadful Aspect", ...channel, note: "Those you choose within 30 feet that see you.",
    steps: [save(area, "wis", falls)], effect: { duration: minutes(1), ...impose("frightened"), ...remind("Farther than 30 feet from the Paladin: a Wisdom save ends this.", "end") } }],
  "subclassFeature:dread lord|paladin|phb|oathbreaker|dmg|20|dmg": [olderForm("dread-lord", "Dread Lord", 1,
    "Bright light within 30 feet is dim. An enemy frightened by you takes the damage as it starts its turn there. Whoever needs sight has disadvantage on attack rolls against you and those you choose there.",
    { note: "The shadow's attack is a melee spell attack. Add what your items give to those.", steps: [
      { ...always(area, { on: "always", kind: "damage", damageTypes: ["psychic"], amount: { dice: { base: 4, sides: 10 } } }), when: ["targetTurnStart"] },
      { targets: one, test: { kind: "attack", reach: "melee" }, results: [{ on: "landed", kind: "damage", damageTypes: ["necrotic"], amount: printed }], when: ["bonusAction"] },
    ] })],
};
