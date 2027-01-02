import { speedLimit, allBut, change, defend, extra, growing, HANDS, impose, manual, minutes, next, remind, repeat, WEAPON_DAMAGE, pace, grantSpeed } from "../effectRules.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import { effect, gives, saves, self, some } from "./martial.js";
import { HALF_LEVEL, LEVEL, one, spend, type ClassUses } from "./shared.js";

/** The Rage Damage column of both printings. */
export const RAGE_DAMAGE: [level: number, bonus: number][] = [[1, 2], [9, 3], [16, 4]];

type RageEffect = NonNullable<FeatureUse["effect"]>;
/** What the class table gives to attacks with Strength. */
const rageDamage = (older: boolean) => extra(growing("classLevel", ...RAGE_DAMAGE), undefined, older ? { reach: "melee", with: ["meleeWeapon", "unarmed"], abilities: ["str"] } : { with: HANDS, abilities: ["str"] });
/** Whether it goes on at the end of a turn is the table's to say. */
const rage = (key: string, minutes: number, reminders: RageEffect["reminders"], more: Pick<FeatureUse, "replaces" | "note"> & Pick<RageEffect, "endsWhen"> = {}): FeatureUse => {
  const { replaces, note = "Not in Heavy armor.", ...ends } = more;
  return {
    key, name: "Rage", timing: "bonus action", cost: { pool: "rages", amount: 1 }, endsConcentration: true, ...(replaces && { replaces }), note,
    steps: [gives(self, effect)],
    effect: { duration: { kind: "minutes", count: minutes, anchor: "source", boundary: "end" }, ...defend({ resist: WEAPON_DAMAGE }, rageDamage(minutes === 1)), ...ends, reminders },
  };
};
const RAGE = "Advantage on Strength checks and saves. No spells and no Concentration.";
const OLD_RAGE = "Advantage on Strength checks and saves. In Heavy armor neither that nor the Rage Damage nor the Resistance counts. In any armor: no spells and no Concentration.";
const OLD_NOTE = "In Heavy armor its benefits, the Resistance too, do not count.";

const YOUR_TURN = next("source", "start");
/** What lies on its holder while the Rage lasts. It comes with every Rage, unless the rules leave it to its holder. */
const whileRaging = (key: string, name: string, rules: Omit<RageEffect, "duration">, note?: string): FeatureUse => ({
  key, name, with: "rage", always: true, ...(note && { note }), steps: [gives(self, effect)], effect: { duration: manual, ...rules },
});
/** One effect of a Brutal Strike on whoever it hit. Its extra damage goes into the attack. */
const blow = (key: string, name: string, text: string | number, note?: string): FeatureUse => ({
  key, name: `Brutal Strike: ${name}`, limit: "turn", ...(note && { note }), steps: [gives(one, effect)], effect: { duration: YOUR_TURN, ...(typeof text === "number" ? change(pace(text)) : remind(text)) },
});
const TWO_BLOWS = "One effect for each Brutal Strike. From level 17 two different ones.";
const zealousPresence = (note: string): FeatureUse => ({
  key: "zealous-presence", name: "Zealous Presence", timing: "bonus action", cost: { pool: "zealous-presence", amount: 1 }, note,
  steps: [gives({ who: "creatures", count: { base: 10 } }, effect)],
  effect: { duration: YOUR_TURN, ...remind("Advantage on attack rolls and saves.") },
});
/** The spirits hold back whoever was hit. */
const spirits = (key: string, name: string, text: string, more: Pick<FeatureUse, "limit" | "note">): FeatureUse => ({
  key, name, ...more, steps: [gives(one, effect)], effect: { duration: YOUR_TURN, ...remind(text) },
});
/** The aura works as the Rage begins and again for a Bonus Action. */
const stormAura = (key: string, name: string, note: string, steps: FeatureUse["steps"]): FeatureUse[] => [
  { key, name: `Storm Aura: ${name}`, with: "rage", note, steps },
  { key: `${key}-again`, name: `Storm Aura: ${name}`, timing: "bonus action", note: `While you rage. ${note}`, steps },
];

export const barbarian: ClassUses = {
  "classFeature:rage|barbarian|xphb|1|xphb": [rage("rage", 10, [
    { context: "active", text: `${RAGE} Ends in Heavy armor.` },
    { context: "end", text: "Rage ends now unless this turn you made an attack roll against an enemy, made an enemy roll a save or used a Bonus Action to keep it up. The turn it began does not count." },
  ], { endsWhen: ["sourceIncapacitated"] })],
  // It asks for nothing any more, and only losing consciousness ends it.
  "classFeature:persistent rage|barbarian|xphb|15|xphb": [rage("rage-15", 10, [
    { context: "active", text: `${RAGE} Ends in Heavy armor or when Unconscious.` }], { replaces: "rage" })],
  "classFeature:rage|barbarian|phb|1|phb": [rage("rage", 1, [
    { context: "active", text: `${OLD_RAGE} Ends when Unconscious.` },
    { context: "end", text: "Rage ends now unless you attacked a hostile creature or took damage since your last turn." },
  ], { note: OLD_NOTE })],
  "classFeature:persistent rage|barbarian|phb|15|phb": [rage("rage-15", 1, [
    { context: "active", text: `${OLD_RAGE} Ends when Unconscious.` }], { replaces: "rage", note: OLD_NOTE })],
  "classFeature:reckless attack|barbarian|xphb|2|xphb": [{
    key: "reckless", name: "Reckless Attack", note: "With the first attack roll of your turn.", steps: [gives(self, effect)],
    effect: { duration: YOUR_TURN, ...remind("Its attack rolls with Strength have Advantage, and so have attack rolls against it.") },
  }],
  "subclassFeature:rage of the wilds|barbarian|xphb|wild heart|xphb|3|xphb": [{
    key: "wilds", name: "Rage of the Wilds", with: "rage", always: true,
    steps: [gives(self, effect)],
    effect: { duration: manual, variants: [
      { key: "bear", name: "Bear", rules: defend({ resist: allBut("force", "necrotic", "psychic", "radiant") }) },
      { key: "eagle", name: "Eagle", rules: { reminders: [{ context: "active", text: "Disengage and Dash with the Bonus Action that starts the Rage, and again with any later one." }] } },
      { key: "wolf", name: "Wolf", rules: { reminders: [{ context: "active", text: "Allies have Advantage on attack rolls against your enemies within 5 feet of you." }] } },
    ] },
  }],
  "classFeature:brutal strike|barbarian|xphb|9|xphb": [blow("hamstring", "Hamstring Blow", -15)],
  "classFeature:improved brutal strike|barbarian|xphb|13|xphb": [
    // The save waits as long as it must, the Opportunity Attacks only until the next turn.
    { ...blow("staggering", "Staggering Blow", "No Opportunity Attacks.", TWO_BLOWS), steps: [gives(one, effect, { kind: "effect", variant: "save" })],
      effect: { duration: YOUR_TURN, ...remind("No Opportunity Attacks."), variants: [
        { key: "save", name: "Next save", rules: { duration: manual, ...remind("Disadvantage on its next save. End this once it is rolled.") } }] } },
    blow("sundering", "Sundering Blow", "The next attack roll against it by somebody other than the Barbarian gets +5. End this once it is rolled.", TWO_BLOWS),
  ],

  "subclassFeature:mindless rage|barbarian|xphb|berserker|xphb|6|xphb": [{
    ...whileRaging("mindless", "Mindless Rage", defend({ conditionImmune: ["charmed", "frightened"] })),
    steps: [gives(self, { kind: "end", conditions: ["charmed", "frightened"] }, effect)],
  }],
  "subclassFeature:intimidating presence|barbarian|xphb|berserker|xphb|14|xphb": [{
    key: "intimidate", name: "Intimidating Presence", timing: "bonus action", cost: { pool: "intimidating-presence", amount: 1 },
    note: "Those you choose within 30 feet.",
    steps: [saves("wis", some, effect)], effect: { duration: minutes(1), ...impose("frightened"), ...repeat("wis") },
  }],
  "subclassFeature:power of the wilds|barbarian|xphb|wild heart|xphb|14|xphb": [whileRaging("power", "Power of the Wilds", { variants: [
    { key: "falcon", name: "Falcon", rules: change({ ...grantSpeed("fly", "walk"), when: "without armor" }) },
    { key: "lion", name: "Lion", rules: remind("Enemies within 5 feet have Disadvantage on attack rolls against anybody but you and other Barbarians with an active Lion.") },
    { key: "ram", name: "Ram", rules: remind("Your melee hits can knock a Large or smaller creature Prone.") },
  ] })],
  "subclassFeature:vitality of the tree|barbarian|xphb|world tree|xphb|3|xphb": [
    { key: "vitality-surge", name: "Vitality Surge", with: "rage", always: true, steps: [gives(self, { kind: "tempHp", amount: LEVEL })] },
    { key: "life-giving", name: "Life-Giving Force", limit: "turn", note: "At the start of your turn while you rage. Somebody else within 10 feet.",
      steps: [gives(one, { kind: "tempHp", amount: { printed: true } }, effect)],
      effect: { duration: manual, endsWithoutTempHp: true, losesTempHp: true, ...remind("End this with the Rage of whoever gave it.") } },
  ],
  "subclassFeature:warrior of the gods|barbarian|xphb|zealot|xphb|3|xphb": [{
    key: "warrior", name: "Warrior of the Gods", timing: "bonus action", cost: { pool: "warrior-of-the-gods", amount: 1 },
    note: "One die. For more dice on the same Bonus Action use it again.", steps: [gives(self, { kind: "heal", amount: { printed: true } })],
  }],
  "subclassFeature:zealous presence|barbarian|xphb|zealot|xphb|10|xphb": [zealousPresence("Others within 60 feet.")],
  "subclassFeature:rage of the gods|barbarian|xphb|zealot|xphb|14|xphb": [
    spend("rage-of-the-gods-rescue", "Rage of the Gods: Rescue", "rages", "reaction", "In divine form, a creature within 30 feet that would drop to 0 HP has HP equal to your Barbarian level instead."),
    {
      key: "divine-form", name: "Rage of the Gods", cost: { pool: "rage-of-the-gods", amount: 1 }, note: "As you start to rage.",
      steps: [gives(self, effect)],
      effect: { duration: minutes(1), ...defend({ resist: ["necrotic", "psychic", "radiant"] }, grantSpeed("fly", "walk", true)), reminders: [
        { context: "active", text: "Ends at 0 Hit Points." },
        { context: "active", text: "Reaction and one Rage: somebody within 30 feet who would drop to 0 Hit Points has as many as your Barbarian level instead." }] },
    },
  ],

  "subclassFeature:frenzy|barbarian|phb|berserker|phb|3|phb": [{
    key: "frenzy", name: "Frenzy", with: "rage", steps: [gives(self, effect)],
    effect: { duration: manual, ...remind("Bonus Action on each later turn: one melee weapon attack. When the Rage ends, one level of Exhaustion.") },
  }],
  "subclassFeature:mindless rage|barbarian|phb|berserker|phb|6|phb": [whileRaging("mindless", "Mindless Rage",
    { ...defend({ conditionImmune: ["charmed", "frightened"] }), ...remind("What charmed or frightened you before the Rage does not count until it ends. Then it is back, if it still lasts.") })],
  "subclassFeature:intimidating presence|barbarian|phb|berserker|phb|10|phb": [{
    key: "intimidate", name: "Intimidating Presence", timing: "action",
    note: "You see it within 30 feet, and it sees or hears you. Nobody who made this save in the last 24 hours.",
    steps: [saves("wis", one, effect)],
    effect: { duration: next("source", "end"), ...impose("frightened"), reminders: [
      { context: "active", text: "The Barbarian's action makes it last until the end of their next turn again." },
      { context: "end", text: "Ends if it is out of the Barbarian's sight or more than 60 feet away now." }] },
  }],
  "subclassFeature:bear|barbarian|phb|totem warrior|phb|3|phb": [whileRaging("bear", "Bear Totem", defend({ resist: allBut("psychic") }))],
  "subclassFeature:elk|barbarian|phb|totem warrior|phb|3|scag": [whileRaging("elk-pace", "Elk Totem: speed", change(pace(15, "walk")), "Not in Heavy armor.")],
  "subclassFeature:elk|barbarian|phb|totem warrior|phb|14|scag": [{
    key: "elk", name: "Elk Totem", timing: "bonus action", note: "While you rage, as you move through the space of a Large or smaller creature.",
    steps: [saves("str", one, { kind: "damage", damageTypes: ["bludgeoning"], amount: { printed: true } }, effect)], effect: { duration: manual, ...impose("prone") },
  }],

  "subclassFeature:ancestral protectors|barbarian|phb|ancestral guardian|xge|3|xge": [spirits("protectors", "Ancestral Protectors",
    "Disadvantage on attack rolls against anybody but the Barbarian. Whoever else it hits has Resistance to that damage. End this with the Rage.",
    { limit: "turn", note: "The first creature you hit on your turn while you rage." })],
  "subclassFeature:sea|barbarian|phb|storm herald|xge|3|xge": stormAura("sea", "Sea", "Somebody else within 10 feet whom you see, not behind total cover.",
    [saves("dex", one, { kind: "damage", damageTypes: ["lightning"], amount: { printed: true }, half: true })]),
  "subclassFeature:tundra|barbarian|phb|storm herald|xge|3|xge": stormAura("tundra", "Tundra", "Those you choose within 10 feet, not behind total cover.",
    [gives(some, { kind: "tempHp", amount: { printed: true } })]),
  "subclassFeature:desert|barbarian|phb|storm herald|xge|3|xge": stormAura("desert", "Desert", "Everybody else within 10 feet, not behind total cover.",
    [gives(some, { kind: "damage", damageTypes: ["fire"], amount: { printed: true } })]),
  "subclassFeature:desert|barbarian|phb|storm herald|xge|14|xge": [{
    key: "raging-desert", name: "Raging Storm: Desert", timing: "reaction", note: "Right after a creature in your Storm Aura hits you with an attack.",
    steps: [saves("dex", one, { kind: "damage", damageTypes: ["fire"], amount: HALF_LEVEL })],
  }],
  "subclassFeature:sea|barbarian|phb|storm herald|xge|14|xge": [{
    key: "raging-sea", name: "Raging Storm: Sea", timing: "reaction", note: "On a hit against a creature in your Storm Aura.",
    steps: [saves("str", one, effect)], effect: { duration: manual, ...impose("prone") },
  }],
  "subclassFeature:tundra|barbarian|phb|storm herald|xge|14|xge": [{
    key: "raging-tundra", name: "Raging Storm: Tundra", note: "Whenever your Storm Aura takes effect. Somebody in it whom you see.",
    steps: [saves("str", one, effect)], effect: { duration: YOUR_TURN, ...change(speedLimit(0)) },
  }],
  "subclassFeature:zealous presence|barbarian|phb|zealot|xge|10|xge": [zealousPresence("Others within 60 feet who hear you.")],

  "subclassFeature:form of the beast|barbarian|phb|beast|tce|3|tce": [{
    key: "bite", name: "Bite: heal", limit: "turn", note: "On your turn, when your Bite damages a creature and you had less than half your Hit Points as it hit.",
    steps: [gives(self, { kind: "heal", amount: { plus: [{ of: "proficiency" }] } })],
  }],
  "subclassFeature:infectious fury|barbarian|phb|beast|tce|10|tce": [{
    key: "infect", name: "Infectious Fury", cost: { pool: "infectious-fury", amount: 1 },
    note: "While you rage, on a hit with a natural weapon. Instead of the damage you can make it use its Reaction for a melee attack on another creature that you choose and see.",
    steps: [saves("wis", one, { kind: "damage", damageTypes: ["psychic"], amount: { dice: { base: 2, sides: 12 } } })],
  }],
  "subclassFeature:call the hunt|barbarian|phb|beast|tce|14|tce": [{
    key: "hunt", name: "Call the Hunt", cost: { pool: "call-the-hunt", amount: 1 },
    note: "As you start to rage. As many willing others that you see within 30 feet as your Constitution modifier, at least one. You get 5 for each.",
    steps: [gives(some, effect), gives(self, { kind: "tempHp", amount: "byHand" })],
    effect: { duration: manual, ...change(extra("1d6", undefined, { when: "once on each of your turns" })), ...remind("End this with the Barbarian's Rage.") },
  }],
  "subclassFeature:bolstering magic|barbarian|phb|wild magic|tce|6|tce": [{
    key: "bolster", name: "Bolstering Magic", timing: "action", cost: { pool: "bolstering-magic", amount: 1 },
    note: "You or somebody you touch. To give back a spell slot instead, mark it on the sheets.",
    steps: [gives(one, effect)], effect: { duration: minutes(10), ...remind("Add 1d3 to every attack roll and ability check.") },
  }],
  "subclassFeature:reckless abandon|barbarian|phb|battlerager|scag|6|scag": [{
    key: "abandon", name: "Reckless Abandon", limit: "turn", note: "With a Reckless Attack while you rage.",
    steps: [gives(self, { kind: "tempHp", amount: { plus: [{ of: "con" }], atLeast: 1 } }, effect)],
    effect: { duration: manual, endsWithoutTempHp: true, losesTempHp: true, ...remind("End this with the Rage.") },
  }],

  "subclassFeature:primordial bond|barbarian|xphb|elements|wow|10|wow": [whileRaging("bond", "Primordial Bond", defend({ resist: ["cold", "fire", "lightning"] }))],
  "subclassFeature:spiritual protectors|barbarian|xphb|spiritual guardian|wow|3|wow": [spirits("distract", "Spiritual Protectors: Distract",
    "Disadvantage on attack rolls against anybody but the Barbarian and others with this feature.",
    { note: "While you rage, on a hit with a weapon or an Unarmed Strike." })],
};
