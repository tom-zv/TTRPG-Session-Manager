import { pace, scaleSpeed, cover, rollBonus, ac, change, impose, manual, minutes, next, remind, repeat } from "../effectRules.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { UseResult } from "shared/domain/dnd5e/useRules.js";
import { effect, gives, saves, self, some } from "./martial.js";
import { one, spend, type ClassUses } from "./shared.js";

type Effect = NonNullable<FeatureUse["effect"]>;

const die = { printed: true } as const;
const plusCha = { printed: true as const, plus: [{ of: "cha" as const }] };
const inspired = { pool: "bardic-inspiration", amount: 1 } as const;

const inspire = (duration: number, note: string, reminder: string, more: Pick<FeatureUse, "key" | "replaces"> = { key: "inspire" }): FeatureUse => ({
  name: "Bardic Inspiration", timing: "bonus action", cost: inspired, note, ...more,
  steps: [gives(one, effect)],
  effect: { duration: minutes(duration), shows: "printed", ...remind(reminder) },
});

const INSPIRED = "Somebody else within 60 feet who sees or hears you. One die each.";
const OLD_INSPIRED = "Somebody else within 60 feet who hears you. One die each.";

/** The College of Valor's die does more (`when`: what it does for Armor Class, and at which moment), so it is offered in place of the plain one. */
const combat = (duration: number, note: string, when: string, reminder: string): FeatureUse => {
  const use = inspire(duration, note, reminder, { key: "inspire-valor", replaces: "inspire" });
  return { ...use, effect: { ...use.effect!, ...change(ac({ ask: "the Bardic die" }, { when })) } };
};

const majesty = (again: string): FeatureUse[] => [{
  key: "mantle-of-majesty", name: "Mantle of Majesty", timing: "bonus action", concentration: true, cost: { pool: "mantle-of-majesty", amount: 1 },
  note: `Cast Command with it as well.${again}`,
  steps: [gives(self, effect)],
  effect: { duration: minutes(1), ...remind("Can cast Command as a Bonus Action without a slot. A creature the Bard has Charmed fails its save against it.") },
}];

const unbreakable = (note: string, text: string): FeatureUse[] => [{
  key: "majesty", name: "Unbreakable Majesty", timing: "bonus action", cost: { pool: "unbreakable-majesty", amount: 1 }, ...(note && { note }), steps: [gives(self, effect)],
  effect: { duration: minutes(1), endsWhen: ["sourceIncapacitated"], ...remind(text) },
}];

// ─── Spirits ──────────────────────────────────────────────────────────────────

/** The die is rolled as often as there are results: one total for each roll. */
const rolls = (count: number, type: string, more: Partial<Extract<UseResult, { kind: "damage" }>> = {}): Omit<Extract<UseResult, { kind: "damage" }>, "on">[] =>
  Array.from({ length: count }, () => ({ kind: "damage", damageTypes: [type], amount: die, ...more }));
const ROLL_EACH = "Roll the die once for each damage row.";

/** A spirit that is channeled, or a tale that was rolled, is let loose with an action. */
const spirit = (key: string, name: string, more: Pick<FeatureUse, "steps"> & { note?: string; effect?: Effect }): FeatureUse => ({
  key, name, timing: "action", ...more,
});
const CHANNELED = "The spirit you channel. Somebody within 30 feet whom you see.";
const channeled = (key: string, name: string, more: Parameters<typeof spirit>[2]): FeatureUse =>
  spirit(key, `Spirit: ${name}`, { note: CHANNELED, ...more });
/** The die was spent when the tale was rolled. */
const tale = (key: string, name: string, more: Parameters<typeof spirit>[2], note = ""): FeatureUse =>
  spirit(key, `Tale: ${name}`, { ...more, note: `The tale you rolled. Within 30 feet, you too.${note && ` ${note}`}` });

/** Whoever hits the one under it in melee is hurt. */
const avenging = (duration: Effect["duration"]): Pick<FeatureUse, "steps" | "effect"> => ({
  steps: [gives(one, effect), { when: ["trigger"], targets: one, test: null, results: [{ on: "always", kind: "damage", damageTypes: ["force"], amount: die }] }],
  effect: { duration, ...remind("Whoever hits it with a melee attack takes Force damage: one die.") },
});

const prone: Effect = { duration: manual, ...impose("prone"), ...remind("Clear when standing.") };
const toAngelCure: StandardCondition[] = ["blinded", "deafened", "paralyzed", "petrified", "poisoned"];
const toPriestCure: StandardCondition[] = ["blinded", "charmed", "deafened", "paralyzed", "poisoned", "stunned"];

const SPIRITS: FeatureUse[] = [
  spend("controlled", "Controlled Channeling", inspired.pool, "bonus action", "Choose a spirit within your die’s range. For a random spirit give Bardic Inspiration instead. At Bard 14 roll twice and choose, doubles allow any spirit."),
  channeled("beloved", "Beloved", { steps: [gives(one, { kind: "heal", amount: plusCha })] }),
  channeled("sharpshooter", "Sharpshooter", { steps: [gives(one, { kind: "damage", damageTypes: ["force"], amount: plusCha })] }),
  channeled("avenger", "Avenger", avenging(next("source", "end"))),
  channeled("fortune", "Fortune Teller", { steps: [gives(one, effect)], effect: { duration: next("source", "start"), ...remind("Advantage on D20 Tests.") } }),
  channeled("wayfarer", "Wayfarer", {
    steps: [gives(one, { kind: "tempHp", amount: { printed: true, plus: [{ of: "classLevel" }] } }, effect)],
    effect: { duration: manual, endsWithoutTempHp: true, ...change(pace(10)) },
  }),
  channeled("trickster", "Trickster", {
    note: `${CHANNELED} ${ROLL_EACH}`, steps: [saves("wis", one, ...rolls(2, "psychic", { half: true }), effect)],
    effect: { duration: next("source", "start"), ...impose("charmed") },
  }),
  channeled("shade", "Shade", {
    note: `${CHANNELED} The damage follows when the invisibility ends, within 5 feet of it. ${ROLL_EACH}`,
    steps: [gives(one, effect), { ...saves("con", some, ...rolls(2, "necrotic")), when: ["ends"] }],
    effect: { duration: next("target", "end"), ...impose("invisible"), ...remind("Ends early once it attacks, deals damage or casts a spell.") },
  }),
  channeled("arsonist", "Arsonist", { note: `${CHANNELED} ${ROLL_EACH}`, steps: [saves("dex", one, ...rolls(4, "fire", { half: true }))] }),
  channeled("coward", "Coward", {
    note: `${CHANNELED} Also those you choose within 30 feet of the target.`, steps: [saves("wis", some, effect)],
    effect: { duration: next("source", "start"), ...impose("frightened"), ...change(scaleSpeed(0.5)), ...remind("It takes an action or a Bonus Action, not both.") },
  }),
  channeled("brute", "Brute", {
    note: `Those you choose within 30 feet of somebody you see within 30 feet. ${ROLL_EACH}`,
    steps: [saves("str", some, ...rolls(3, "thunder", { half: true }), effect)], effect: prone,
  }),
  channeled("priest", "Priest", {
    note: `${CHANNELED} Two rolls of the die.`, steps: [gives(one, { kind: "heal", amount: "byHand" }, { kind: "end", conditions: toPriestCure, one: true })],
  }),
];

const TALES: FeatureUse[] = [
  spend("roll-tale", "Roll a Tale", inspired.pool, "bonus action", "Hold your Spiritual Focus and roll for a tale. At Bard 14 roll twice and choose, doubles allow any tale."),
  tale("animal", "Clever Animal", {
    steps: [gives(one, effect)], effect: { duration: minutes(10), shows: "printed", ...remind("One extra die on Intelligence, Wisdom and Charisma checks.") },
  }),
  tale("duelist", "Renowned Duelist", {
    steps: [{ targets: one, test: { kind: "attack", reach: "melee" }, results: [
      { on: "landed", kind: "damage", damageTypes: ["force"], amount: plusCha }, { on: "landed", kind: "damage", damageTypes: ["force"], amount: die }] }],
  }, ROLL_EACH),
  tale("friends", "Beloved Friends", {
    steps: [gives({ who: "creatures", count: { base: 2 } }, { kind: "tempHp", amount: plusCha })],
  }, "The second one is within 5 feet of the first."),
  tale("avenger", "Avenger", avenging(minutes(1))),
  tale("traveler", "Traveler", {
    steps: [gives(one, { kind: "tempHp", amount: { printed: true, plus: [{ of: "classLevel" }] } }, effect)],
    effect: { duration: manual, endsWithoutTempHp: true, ...change(pace(10, "walk"), ac(1)) },
  }),
  tale("beguiler", "Beguiler", {
    steps: [saves("wis", one, ...rolls(2, "psychic"), effect)], effect: { duration: next("target", "end"), ...impose("incapacitated") },
  }, ROLL_EACH),
  tale("phantom", "Phantom", {
    steps: [gives(one, effect), { when: ["trigger"], targets: one, test: null, results: [
      { on: "always", kind: "damage", damageTypes: ["necrotic"], amount: die }, { on: "always", kind: "effect", variant: "frightened" }] }],
    effect: { duration: next("target", "end"), ...impose("invisible"), ...remind("Ends once it hits. Then use the later step on whoever it hit."), variants: [
      { key: "frightened", name: "Frightened", rules: { duration: next("target", "end"), ...impose("frightened"), ...remind("Frightened of the one the tale hid.") } }] },
  }),
  tale("brute", "Brute", {
    steps: [saves("str", some, ...rolls(3, "thunder", { half: true }), effect)], effect: prone,
  }, `Those it chooses within 30 feet of it. ${ROLL_EACH}`),
  tale("dragon", "Dragon", {
    steps: [saves("dex", some, ...rolls(4, "fire", { half: true }))],
  }, `A 30-foot cone from its mouth. ${ROLL_EACH}`),
  tale("angel", "Angel", {
    steps: [gives(one, { kind: "heal", amount: "byHand" }, { kind: "end", conditions: toAngelCure, one: true })],
  }, "Two rolls of the die plus your Charisma modifier."),
  tale("mind-bender", "Mind-Bender", {
    steps: [saves("int", one, ...rolls(3, "psychic"), effect)], effect: { duration: next("target", "end"), ...impose("stunned") },
  }, ROLL_EACH),
];

// ─── Moon, Creation, Eloquence, Swords, Whispers ──────────────────────────────

const lunar = (key: string, name: string, more: Pick<FeatureUse, "cost" | "note">, amount: typeof die | { dice: { base: number; sides: number } }): FeatureUse => ({
  key, name, limit: "turn", limitName: "Lunar Vitality", ...more,
  steps: [gives(one, { kind: "heal", amount }, effect)], effect: { duration: next("target", "end"), ...change(pace(10)) },
});

const flourish = (key: string, name: string, note: string, more: Pick<FeatureUse, "steps"> & { effect?: Effect }): FeatureUse =>
  ({ key, name, cost: inspired, limit: "turn", limitName: "Blade Flourish", note, ...more });

/** From level 14 a d6 can take the place of the Bardic die, and costs nothing. */
const FREE_FLOURISH = "A d6 in place of a Bardic Inspiration die. One flourish per turn either way.";

const bardicReminder = { duration: manual, shows: "printed" } as const;

const MOBILE = "On a weapon hit in your Attack action, add the roll to damage and push up to 5 feet plus the roll. Mark a Reaction separately if you follow.";

export const bard: ClassUses = {
  "classFeature:words of creation|bard|xphb|20|xphb": [{
    key: "words", name: "Words of Creation", steps: [],
    onCast: { spells: ["Power Word Heal", "Power Word Kill"], change: "secondTarget" },
    note: "Choose a second creature within 10 feet of the first. Both must be in sight and in the spell’s range.",
  }],
  "subclassFeature:cutting words|bard|xphb|lore|xphb|3|xphb": [
    spend("cutting", "Cutting Words", inspired.pool, "reaction", "Subtract the die from damage or a successful check or attack by a creature you see within 60 feet."),
  ],
  "subclassFeature:cutting words|bard|phb|lore|phb|3|phb": [
    spend("cutting", "Cutting Words", inspired.pool, "reaction", "Subtract the die from a check, attack or damage before the outcome. Within sight and 60 feet, able to hear you and not immune to charm."),
  ],
  "subclassFeature:peerless skill|bard|xphb|lore|xphb|14|xphb": [
    spend("peerless", "Peerless Skill", inspired.pool, undefined, "Add the die to a failed check or attack. Undo if it still fails."),
  ],
  "subclassFeature:peerless skill|bard|phb|lore|phb|14|phb": [
    spend("peerless", "Peerless Skill", inspired.pool, undefined, "Add the die to your check before you learn the outcome."),
  ],
  "subclassFeature:inspiring movement|bard|xphb|dance|xphb|6|xphb": [
    spend("movement", "Inspiring Movement", inspired.pool, "reaction", "When a visible enemy ends its turn within 5 feet, move half Speed. An ally within 30 feet can do likewise as a Reaction. Neither provokes."),
  ],
  "subclassFeature:tandem footwork|bard|xphb|dance|xphb|6|xphb": [
    spend("tandem", "Tandem Footwork", inspired.pool, undefined, "At Initiative unless Incapacitated. Add the die for yourself and allies within 30 feet who see or hear you."),
  ],
  "subclassFeature:psychic blades|bard|phb|whispers|xge|3|xge": [
    { ...spend("blades", "Psychic Blades", inspired.pool, undefined, "Once a round on your turn. Add the card’s Psychic damage to a weapon hit."), limit: "turn" },
  ],
  "subclassFeature:mantle of whispers|bard|phb|whispers|xge|6|xge": [
    spend("whispers", "Mantle of Whispers", "mantle-of-whispers", "reaction", "Capture the shadow of a Humanoid dying within 30 feet. Spend an action later to wear it."),
  ],
  "subclassFeature:mobile flourish|bard|phb|swords|xge|3|xge": [flourish("mobile", "Mobile Flourish", MOBILE, { steps: [] })],
  "classFeature:bardic inspiration|bard|xphb|1|xphb": [inspire(60, `${INSPIRED} With Spirits from Beyond you may also channel a random spirit for free.`, "Roll the die after a failed D20 Test and add it. End this once it is rolled.")],
  "classFeature:bardic inspiration|bard|phb|1|phb": [inspire(10, OLD_INSPIRED, "Add the die to one check, attack roll or save before its outcome is told. End this once it is rolled.")],
  "classFeature:countercharm|bard|phb|6|phb": [{
    key: "countercharm", name: "Countercharm", timing: "action", note: "You and friends within 30 feet who hear you.", steps: [gives(some, effect)],
    effect: { duration: next("source", "end"), endsWhen: ["sourceIncapacitated"], ...remind("Advantage on saves against being Frightened or Charmed. Ends when the performance is silenced or stopped.") },
  }],

  "subclassFeature:beguiling magic|bard|xphb|glamour|xphb|3|xphb": [{
    key: "beguile", name: "Beguiling Magic", cost: { pool: "beguiling-magic", amount: 1 },
    note: "Right after you cast an Enchantment or Illusion spell with a slot. A creature you see within 60 feet. One Bardic Inspiration gives the use back.",
    steps: [saves("wis", one, effect)],
    effect: { duration: minutes(1), ...repeat("wis"), variants: [
      { key: "charmed", name: "Charmed", rules: impose("charmed") }, { key: "frightened", name: "Frightened", rules: impose("frightened") }] },
  }],
  "subclassFeature:mantle of inspiration|bard|xphb|glamour|xphb|3|xphb": [{
    key: "mantle", name: "Mantle of Inspiration", timing: "bonus action", cost: inspired,
    note: "Others within 60 feet, as many as your Charisma modifier and at least one. Twice what the Bardic Inspiration die shows. Each can then move up to its Speed as a Reaction, without Opportunity Attacks.",
    steps: [gives(some, { kind: "tempHp", amount: "byHand" })],
  }],
  "subclassFeature:mantle of inspiration|bard|phb|glamour|xge|3|xge": [{
    key: "mantle", name: "Mantle of Inspiration", timing: "bonus action", cost: inspired,
    note: "Those you see within 60 feet who see you, as many as your Charisma modifier and at least one. Each can use its Reaction to move up to its Speed, without Opportunity Attacks.",
    steps: [gives(some, { kind: "tempHp", amount: die })],
  }],
  "subclassFeature:enthralling performance|bard|phb|glamour|xge|3|xge": [{
    key: "enthrall", name: "Enthralling Performance", cost: { pool: "enthralling-performance", amount: 1 },
    note: "After a performance of at least a minute. Humanoids within 60 feet who saw and heard all of it, as many as your Charisma modifier, at least one. One who saves does not know.",
    steps: [saves("wis", { who: "creatures", count: null, creatureTypes: ["humanoid"] }, effect)],
    effect: { duration: minutes(60), ...impose("charmed"), reminders: [
      { context: "active", text: "Idolizes the Bard and hinders whoever opposes them." },
      { context: "damage", text: "Ends if it takes damage, or if the Bard attacks it or it sees the Bard attack its allies." }] },
  }],
  "subclassFeature:mantle of majesty|bard|xphb|glamour|xphb|6|xphb": majesty(" A slot of level 3 or higher gives the use back: mark it on the sheet."),
  "subclassFeature:mantle of majesty|bard|phb|glamour|xge|6|xge": majesty(""),
  "subclassFeature:unbreakable majesty|bard|xphb|glamour|xphb|14|xphb": unbreakable("", "The first hit of each attacker on a turn misses if it fails a Charisma save against the Bard's spell save DC."),
  "subclassFeature:unbreakable majesty|bard|phb|glamour|xge|14|xge": unbreakable("",
    "An attacker's first attack of a turn against the Bard asks a Charisma save against the spell save DC. Failed: it cannot attack the Bard this turn. Passed: Disadvantage on saves against the Bard's spells on the Bard's next turn."),

  "subclassFeature:moon's inspiration|bard|xphb|moon|frhof|3|frhof": [
    // Not an extra of Bardic Inspiration: what an extra leaves ends with the die, and this lasts one round.
    { key: "eclipse", name: "Inspired Eclipse", note: "As part of the Bonus Action that gives a die. You teleport up to 30 feet as well.", steps: [gives(self, effect)],
      effect: { duration: next("source", "start"), ...impose("invisible"), ...remind("Ends early once you attack, deal damage or cast a spell.") } },
    lunar("lunar", "Lunar Vitality", { cost: inspired, note: "As a spell of yours restores Hit Points: one creature it heals." }, die),
  ],
  "subclassFeature:eventide's splendor|bard|xphb|moon|frhof|14|frhof": [
    { key: "new-moon", name: "Shadow of the New Moon", note: "With Inspired Eclipse, whoever got the die. It can teleport up to 30 feet as a Reaction.",
      steps: [gives(one, effect)], effect: { duration: next("target", "start"), ...impose("invisible") } },
    lunar("lunar-free", "Lunar Vitality: d6", { note: "In place of the Bardic die, as a spell of yours restores Hit Points. Once per turn either way." },
      { dice: { base: 1, sides: 6 } }),
  ],
  "subclassFeature:blessing of moonlight|bard|xphb|moon|frhof|6|frhof": [{
    key: "moonlight", name: "Blessing of Moonlight", cost: { pool: "blessing-of-moonlight", amount: 1 }, note: "As you cast Moonbeam.",
    steps: [gives(self, effect), { when: ["trigger"], targets: one, test: null, results: [{ on: "always", kind: "heal", amount: { dice: { base: 2, sides: 4 } } }] }],
    effect: { duration: minutes(1), ...remind("Glows. Whenever a creature fails its save against this Moonbeam, another one you see within 60 feet heals: the later step. Ends with the Moonbeam.") },
  }],

  "subclassFeature:spirits from beyond|bard|xphb|spirits|rhw|3|rhw": SPIRITS,
  "subclassFeature:tales from beyond|bard|phb|spirits|vrgr|3|vrgr": TALES,
  "subclassFeature:empowered channeling|bard|xphb|spirits|rhw|6|rhw": [{
    key: "manifestation", name: "Spiritual Manifestation", cost: { pool: "spiritual-manifestation", amount: 1 }, note: "As you cast Spirit Guardians. The spell itself is cast beside this.",
    steps: [gives(self, effect)], effect: { duration: minutes(10), ...change(...cover(2)), ...remind("Allies in Spirit Guardians have Half Cover too. Ends with the spell.") },
  }],

  "subclassFeature:combat inspiration|bard|xphb|valor|xphb|3|xphb": [combat(60, INSPIRED, "against one hit, as a Reaction",
    "Roll the die after a failed D20 Test, or after its own hit to add it to the damage. End this once it is rolled.")],
  "subclassFeature:combat inspiration|bard|phb|valor|phb|3|phb": [
    { ...combat(10, OLD_INSPIRED, "as a Reaction to one attack, after its roll and before its outcome is known",
      "Add the die to one check, attack roll, save or weapon damage roll. End this once it is rolled."),
      requiresFeature: "Bardic Inspiration", requiresBook: "PHB" },
    { ...combat(60, INSPIRED, "as a Reaction to one attack, after its roll and before its outcome is known",
      "Add the die after a failed D20 Test or to a weapon damage roll. End this once it is rolled."),
      key: "inspire-valor-revised", requiresFeature: "Bardic Inspiration", requiresBook: "XPHB" },
  ],

  "subclassFeature:mote of potential|bard|phb|creation|tce|3|tce": [
    { key: "mote-attack", name: "Mote: attack", note: "As the die is added to an attack roll: the target, and those you choose within 5 feet of it.",
      steps: [saves("con", some, { kind: "damage", damageTypes: ["thunder"], amount: die })] },
    { key: "mote-save", name: "Mote: save", note: "As the die is added to a save: the one who rolled it.",
      steps: [gives(one, { kind: "tempHp", amount: { printed: true, plus: [{ of: "cha" }] } })] },
  ],

  "subclassFeature:unsettling words|bard|phb|eloquence|tce|3|tce": [{
    key: "unsettle", name: "Unsettling Words", timing: "bonus action", cost: inspired, note: "A creature you see within 60 feet.", steps: [gives(one, effect)],
    effect: { duration: next("source", "start"), shows: "printed", ...change(rollBonus("save", { ask: "the Bardic Inspiration roll", subtract: true }, { when: "on the next save" })), ...remind("End after the next save.") },
  }],
  "subclassFeature:universal speech|bard|phb|eloquence|tce|6|tce": [{
    key: "speech", name: "Universal Speech", timing: "action", cost: { pool: "universal-speech", amount: 1 },
    note: "Those you choose within 60 feet, as many as your Charisma modifier and at least one. A spell slot gives the use back: mark it on the sheet.",
    steps: [gives(some, effect)], effect: { duration: minutes(60), ...remind("Understands the Bard whatever its language.") },
  }],
  "subclassFeature:infectious inspiration|bard|phb|eloquence|tce|14|tce": [{
    key: "infectious", name: "Infectious Inspiration", timing: "reaction", cost: { pool: "infectious-inspiration", amount: 1 },
    note: "When a die of yours turns a roll into a success: somebody else within 60 feet who hears you. It spends no Bardic Inspiration.",
    steps: [gives(one, effect)], effect: { ...bardicReminder, ...remind("Add the die as with any Bardic Inspiration. End this once it is rolled.") },
  }],

  "subclassFeature:defensive flourish|bard|phb|swords|xge|3|xge": [flourish("defensive", "Defensive Flourish",
    "As a weapon of your Attack action hits. The die goes into that damage too.", {
      steps: [gives(self, effect)], effect: { duration: next("source", "start"), shows: "printed", ...change(ac({ ask: "the Bardic die" })) },
    })],
  "subclassFeature:slashing flourish|bard|phb|swords|xge|3|xge": [flourish("slashing", "Slashing Flourish",
    "As a weapon of your Attack action hits. The target's own extra die goes into that damage. These are others you see within 5 feet of you, hurt by the same roll of the weapon's damage type.", {
      steps: [gives(some, { kind: "damage", damageTypes: ["bludgeoning", "piercing", "slashing"], amount: die })],
    })],
  "subclassFeature:master's flourish|bard|phb|swords|xge|14|xge": [
    { key: "mobile-free", name: "Mobile Flourish: d6", limit: "turn", limitName: "Blade Flourish", note: `${FREE_FLOURISH} ${MOBILE}`, steps: [] },
    { key: "defensive-free", name: "Defensive Flourish: d6", limit: "turn", limitName: "Blade Flourish", note: `${FREE_FLOURISH} As a weapon of your Attack action hits. The d6 goes into that damage too.`,
      steps: [gives(self, effect)], effect: { duration: next("source", "start"), ...change(ac({ ask: "the d6" })) } },
    { key: "slashing-free", name: "Slashing Flourish: d6", limit: "turn", limitName: "Blade Flourish", note: `${FREE_FLOURISH} As a weapon of your Attack action hits. The target's own d6 goes into that damage. These are others you see within 5 feet of you, hurt by the same roll of the weapon's damage type.`,
      steps: [gives(some, { kind: "damage", damageTypes: ["bludgeoning", "piercing", "slashing"], amount: { dice: { base: 1, sides: 6 } } })] },
  ],

  "subclassFeature:words of terror|bard|phb|whispers|xge|3|xge": [{
    key: "terror", name: "Words of Terror", cost: { pool: "words-of-terror", amount: 1 },
    note: "After a minute of talk, alone with a Humanoid. One who saves does not know. You can name another creature that it fears.",
    steps: [saves("wis", { who: "creatures", count: { base: 1 }, creatureTypes: ["humanoid"] }, effect)],
    effect: { duration: minutes(60), ...impose("frightened"), reminders: [{ context: "damage", text: "Ends if it is attacked or damaged, or sees its allies attacked or damaged." }] },
  }],
  "subclassFeature:shadow lore|bard|phb|whispers|xge|14|xge": [{
    key: "shadow", name: "Shadow Lore", timing: "action", cost: { pool: "shadow-lore", amount: 1 },
    note: "Somebody within 30 feet. It passes the save if it cannot hear you or shares no language with you.",
    steps: [saves("wis", one, effect)],
    effect: { duration: minutes(480), ...impose("charmed"), reminders: [
      { context: "active", text: "Obeys the Bard for fear of a secret. It does not fight or risk its life for them unless already inclined to." },
      { context: "damage", text: "Ends if the Bard or an ally attacks or damages it, or makes it save." }] },
  }],
};
