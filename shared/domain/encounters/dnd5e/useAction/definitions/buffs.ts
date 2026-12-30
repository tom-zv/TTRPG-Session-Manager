import type { SpellDefinition } from "../definitions.js";
import { ABILITY_CHOICE, ENERGY_CHOICE, RESISTANCE_CHOICE, SKILL_CHOICE } from "./choices.js";

export const BUFF_SPELLS: readonly SpellDefinition[] = [
  {
    // PHB 2024 p. 245
    key: "xphb/barkskin", revision: 1, name: "Barkskin", book: "XPHB", level: 2, text: "0dkq2c2nev8", timing: "bonus action", applies: true,
    byHand: ["Choose a willing creature. For 1 hour, use AC 17 if its AC is lower."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/barkskin", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 247
    key: "xphb/blade-ward", revision: 1, name: "Blade Ward", book: "XPHB", level: 0, text: "230iuu5c8co", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Warlock", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Concentration, up to 1 minute. Outside Use, subtract a fresh 1d4 from each attack roll against you. Resolve modified casts on the sheet."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/blade-ward", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 247
    key: "xphb/bless", revision: 1, name: "Bless", book: "XPHB", level: 1, text: "0v1k69fqzql", timing: "action", applies: true,
    byHand: ["Each target adds 1d4 to its attack rolls and saving throws."],
    targeting: { who: "creature", max: { base: 3, perLevel: 1 }, facts: ["range"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/bless", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 260
    key: "xphb/darkvision", revision: 1, name: "Darkvision", book: "XPHB", level: 2, text: "1m5ddbukzui", timing: "action", applies: true,
    byHand: ["Choose a willing creature. It gains Darkvision out to 150 feet for 8 hours."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/darkvision", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 261
    key: "xphb/death-ward", revision: 1, name: "Death Ward", book: "XPHB", level: 4, text: "0njsz9hr75k", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Paladin"], components: "17g64q4awoz" },
    school: "abjuration",
    byHand: ["Check V, S and touch. For 8 hours, the first drop to 0 HP leaves 1 HP, or one instant death without damage is stopped, and then the spell ends."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/death-ward", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 268
    key: "xphb/enhance-ability", revision: 1, name: "Enhance Ability", book: "XPHB", level: 2, text: "1m86sglcl26", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Cleric", "Druid", "Ranger", "Sorcerer", "Wizard"], components: "26zd0wqzc0p" },
    choice: ABILITY_CHOICE,
    byHand: ["Check V, S, M (fur, a feather or a focus) and touch. Concentration, up to 1 hour; each target has Advantage on checks with the chosen ability. One ability covers every target here. If targets need different abilities, cast on the sheet and use Effect."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/enhance-ability", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 270
    key: "xphb/expeditious-retreat", revision: 1, name: "Expeditious Retreat", book: "XPHB", level: 1, text: "08wdynntl31", timing: "bonus action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Warlock", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Take the Dash action now. Concentration, up to 10 minutes. Until it ends, you can Dash again as a Bonus Action."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/expeditious-retreat", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 276
    key: "xphb/fly", revision: 1, name: "Fly", book: "XPHB", level: 3, text: "1dp36evrtjo", timing: "action", applies: true,
    byHand: ["Choose willing creatures. Concentration, up to 10 minutes. Each gains a Fly Speed of 60 feet and can hover. Check for falling when the spell ends."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/fly", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 277
    key: "xphb/freedom-of-movement", revision: 1, name: "Freedom of Movement", book: "XPHB", level: 4, text: "0uafhg8vwoo", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Cleric", "Druid", "Ranger"], components: "22o1pvjruhe" },
    school: "abjuration",
    byHand: ["Check V, S, M (a leather strap or a focus) and that each creature is willing. For 1 hour, Difficult Terrain and magic don’t slow or hold them; the spell text lists the rest."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/freedom-of-movement", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 277
    key: "xphb/gaseous-form", revision: 1, name: "Gaseous Form", book: "XPHB", level: 3, text: "1bzr178bi5h", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Warlock", "Wizard"], components: "0gch0zic3yl" },
    byHand: ["Check V, S, M (gauze or a focus) and that each creature is willing. Concentration, up to 1 hour; it ends for a creature at 0 HP or when it takes a Magic action to end it."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/gaseous-form", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 279
    key: "xphb/glibness", revision: 1, name: "Glibness", book: "XPHB", level: 8, text: "0cer8wdswp7", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard"], components: "1i84upx9yz5" },
    byHand: ["Check V. For 1 hour, on a Charisma check you may replace the number you roll with 15. Magic that tests truth reads you as truthful. Cast a Mystic Arcanum from the sheet."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/glibness", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 281
    key: "xphb/greater-invisibility", revision: 1, name: "Greater Invisibility", book: "XPHB", level: 4, text: "0t2qebvcyxk", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Check V, S and touch. Concentration, up to 1 minute; attacking or casting does not end it."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/greater-invisibility", conditions: ["invisible"], concentration: true } },
  },
  {
    // PHB 2024 p. 282
    key: "xphb/guidance", revision: 1, name: "Guidance", book: "XPHB", level: 0, text: "21p9zwyyj4e", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Druid"], components: "17g64q4awoz" },
    choice: SKILL_CHOICE,
    byHand: ["Check V, S, touch and willingness. Concentration, up to 1 minute; add 1d4 to ability checks using the chosen skill."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/guidance", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 289
    key: "xphb/invisibility", revision: 1, name: "Invisibility", book: "XPHB", level: 2, text: "047vazsgcg3", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Warlock", "Wizard"], components: "00x89tc68gk" },
    byHand: ["Check V, S, M (an eyelash in gum arabic or a focus) and touch. Concentration, up to 1 hour; it ends for a creature after it makes an attack roll, deals damage or casts a spell."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/invisibility", conditions: ["invisible"], concentration: true } },
  },
  {
    // PHB 2024 p. 290
    key: "xphb/jump", revision: 1, name: "Jump", book: "XPHB", level: 1, text: "120bq9vpuw7", timing: "bonus action", applies: true,
    byHand: ["Choose willing creatures. For 1 minute, each can use 10 feet of movement to jump up to 30 feet once on each of its turns."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/jump", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 293
    key: "xphb/longstrider", revision: 1, name: "Longstrider", book: "XPHB", level: 1, text: "0wy9z60hv96", timing: "action", applies: true,
    byHand: ["Add 10 feet to each target’s Speed for 1 hour."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/longstrider", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 293
    key: "xphb/mage-armor", revision: 1, name: "Mage Armor", book: "XPHB", level: 1, text: "0d5cd5meowv", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Wizard"], components: "0kc2xx33za3" },
    school: "abjuration",
    byHand: ["Check V, S, M (cured leather or a focus) and that the creature is willing and wears no armor. For 8 hours, its base AC is 13 plus Dexterity; it ends if it dons armor."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/mage-armor", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 298
    key: "xphb/mind-blank", revision: 1, name: "Mind Blank", book: "XPHB", level: 8, text: "0hdqa22a2ge", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Wizard"], components: "17g64q4awoz" },
    school: "abjuration",
    byHand: ["Check V, S, touch and willingness. For 24 hours, it is immune to Psychic damage and Charmed, and magic can’t sense its emotions, alignment, thoughts or location."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/mind-blank", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 309
    key: "xphb/protection-from-energy", revision: 1, name: "Protection from Energy", book: "XPHB", level: 3, text: "1kvp7fje9so", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Druid", "Ranger", "Sorcerer", "Wizard"], components: "17g64q4awoz" },
    school: "abjuration", choice: ENERGY_CHOICE,
    byHand: ["Check V, S, touch and willingness. Concentration, up to 1 hour; apply Resistance to the chosen damage type at the table."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/protection-from-energy", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 310
    key: "xphb/protection-from-poison", revision: 1, name: "Protection from Poison", book: "XPHB", level: 2, text: "0z3xvl3a0uc", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Druid", "Paladin", "Ranger"], components: "17g64q4awoz" },
    school: "abjuration",
    byHand: ["Check V, S, touch and willingness. This does not end Poisoned for you: end it on the target now.",
      "For 1 hour, apply Advantage on saves against being Poisoned and Resistance to Poison damage at the table. The damage review does not apply them."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/protection-from-poison", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 312
    key: "xphb/resistance", revision: 1, name: "Resistance", book: "XPHB", level: 0, text: "2743ce0feen", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Druid"], components: "17g64q4awoz" },
    choice: RESISTANCE_CHOICE,
    byHand: ["Check V, S, touch and willingness. Concentration, up to 1 minute; once per turn, subtract 1d4 from damage of the chosen type."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/resistance", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 314
    key: "xphb/see-invisibility", revision: 1, name: "See Invisibility", book: "XPHB", level: 2, text: "1os7igsjvi9", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Wizard"], components: "1bbfjd2c9cg" },
    byHand: ["Check V, S and M (talc or a focus). For 1 hour, you see Invisible creatures and objects, and into the Ethereal Plane. The board reveals nothing by itself, so the GM says what you see."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/see-invisibility", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 316
    key: "xphb/shield-of-faith", revision: 1, name: "Shield of Faith", book: "XPHB", level: 1, text: "0sd6h1hiqnd", timing: "bonus action", applies: true,
    byHand: ["Choose one creature within 60 feet. Add 2 to its AC. Concentration, up to 10 minutes. Use the sheet for the Channel Divinity version."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/shield-of-faith", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 319
    key: "xphb/spider-climb", revision: 1, name: "Spider Climb", book: "XPHB", level: 2, text: "0spfosyid6f", timing: "action", applies: true,
    byHand: ["Choose willing creatures. Concentration, up to 1 hour. Each gains a Climb Speed equal to its Speed and can climb walls and ceilings hands-free."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/spider-climb", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 321
    key: "xphb/stoneskin", revision: 1, name: "Stoneskin", book: "XPHB", level: 4, text: "0xlxi3hivkq", timing: "action", applies: true,
    ordinaryClass: { classes: ["Druid", "Ranger", "Sorcerer", "Wizard"], components: "1zs4z7zuvng", consumed: true },
    byHand: ["Check V, S, M (diamond dust worth 100+ GP), touch and willingness. The cast consumes the dust, so take it off the sheet’s inventory. Concentration, up to 1 hour; apply Resistance to Bludgeoning, Piercing and Slashing at the table."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/stoneskin", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 334
    key: "xphb/tongues", revision: 1, name: "Tongues", book: "XPHB", level: 3, text: "1r5utiv0bao", timing: "action", applies: true,
    byHand: ["For 1 hour, the target understands spoken and signed languages. Creatures that know a language understand its speech and signs."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/tongues", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 336
    key: "xphb/true-seeing", revision: 1, name: "True Seeing", book: "XPHB", level: 6, text: "1znmqtal9f2", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Cleric", "Sorcerer", "Warlock", "Wizard"], components: "1pzo26v5ody", consumed: true },
    byHand: ["Check V, S, M (mushroom powder worth 25+ GP), touch and willingness. The cast consumes the powder, so take it off the sheet’s inventory. For 1 hour, it has Truesight out to 120 feet. The board reveals nothing by itself, so the GM says what it sees."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/true-seeing", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 340
    key: "xphb/water-breathing", revision: 1, name: "Water Breathing", book: "XPHB", level: 3, text: "2edj36wnxo3", timing: "action", applies: true,
    ordinaryClass: { classes: ["Druid", "Ranger", "Sorcerer", "Wizard"], components: "07uen1svb4q" },
    byHand: ["Check V, S and M (a reed or a focus). Choose up to ten willing creatures within 30 feet, with a clear path to each. For 24 hours, they can breathe underwater and keep their normal breathing. Cast a ritual from the sheet."],
    targeting: { who: "creature", max: { base: 10, perLevel: 0 }, facts: ["range"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/water-breathing", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 340
    key: "xphb/water-walk", revision: 1, name: "Water Walk", book: "XPHB", level: 3, text: "0z0bxbynmyi", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Druid", "Ranger", "Sorcerer"], components: "1rzkfe9n0et" },
    byHand: ["Check V, S and M (cork or a focus). Choose up to ten willing creatures within 30 feet, with a clear path to each. For 1 hour, they walk on liquids. A Bonus Action passes into or out of the liquid, a fall goes through the surface, and lava still harms them. Cast a ritual from the sheet."],
    targeting: { who: "creature", max: { base: 10, perLevel: 0 }, facts: ["range"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/water-walk", conditions: [], concentration: false } },
  },
];
