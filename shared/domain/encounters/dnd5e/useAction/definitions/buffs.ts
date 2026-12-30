import type { SpellDefinition } from "../definitions.js";
import { ABILITY_CHOICE, ALTER_SELF_CHOICE, ENERGY_CHOICE, FIRE_SHIELD_CHOICE, HEX_CHOICE, RESISTANCE_CHOICE, SKILL_CHOICE } from "./choices.js";

export const BUFF_SPELLS: readonly SpellDefinition[] = [
  {
    // PHB 2024 p. 239
    key: "xphb/alter-self", revision: 1, name: "Alter Self", book: "XPHB", level: 2, text: "1w7zsoke4ji", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Wizard"], components: "17g64q4awoz" },
    choice: ALTER_SELF_CHOICE,
    byHand: ["Check V and S. Concentration, up to 1 hour. Apply the chosen option at the table.",
      "A Magic action replaces the option. The record keeps the one chosen now, so note the change at the table."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/alter-self", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 244
    key: "xphb/aura-of-life", revision: 1, name: "Aura of Life", book: "XPHB", level: 4, text: "18n4gc8xons", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Paladin"], components: "1i84upx9yz5" },
    school: "abjuration",
    byHand: ["Check V. Concentration, up to 10 minutes. The record sits on you. You and your allies have the benefit while within 30 feet of you, and the aura moves with you.",
      "Apply at the table: Resistance to Necrotic damage, Hit Point maximums that can’t be reduced, and 1 Hit Point for an ally at 0 HP that starts its turn in the aura."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/aura-of-life", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 244
    key: "xphb/aura-of-purity", revision: 1, name: "Aura of Purity", book: "XPHB", level: 4, text: "1p72iykxrbr", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Paladin"], components: "1i84upx9yz5" },
    school: "abjuration",
    byHand: ["Check V. Concentration, up to 10 minutes. The record sits on you. You and your allies have the benefit while within 30 feet of you, and the aura moves with you.",
      "Apply at the table: Resistance to Poison damage, and Advantage on saves to avoid or end Blinded, Charmed, Deafened, Frightened, Paralyzed, Poisoned or Stunned."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/aura-of-purity", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 245
    key: "xphb/barkskin", revision: 1, name: "Barkskin", book: "XPHB", level: 2, text: "0dkq2c2nev8", timing: "bonus action", applies: true,
    byHand: ["Choose a willing creature. For 1 hour, use AC 17 if its AC is lower."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/barkskin", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 245
    key: "xphb/beacon-of-hope", revision: 1, name: "Beacon of Hope", book: "XPHB", level: 3, text: "1y69kiylbvl", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric"], components: "17g64q4awoz" },
    school: "abjuration",
    byHand: ["Check V and S. Choose any number of creatures within 30 feet. Concentration, up to 1 minute.",
      "Each has Advantage on Wisdom saves and Death Saving Throws and regains the most Hit Points any healing can give. Enter the maximum when you heal one."],
    targeting: { who: "creature", max: null, facts: ["range"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/beacon-of-hope", conditions: [], concentration: true,
      reminder: "Advantage on Wisdom saves and Death Saving Throws. Healing restores the most it can." } },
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
    school: "enchantment",
    targeting: { who: "creature", max: { base: 3, perLevel: 1 }, facts: ["range"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/bless", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 248
    key: "xphb/blink", revision: 1, name: "Blink", book: "XPHB", level: 3, text: "15x7rewggcq", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Check V and S. It lasts 1 minute without concentration.",
      "Roll 1d6 at the end of each of your turns. On 4 to 6 you are in the Ethereal Plane until your next turn starts. Move or hide the creature at the table."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/blink", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 248
    key: "xphb/blur", revision: 1, name: "Blur", book: "XPHB", level: 2, text: "193ywe0y3bq", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Wizard"], components: "1i84upx9yz5" },
    school: "illusion",
    byHand: ["Check V. Concentration, up to 1 minute. Attack rolls against you have Disadvantage unless the attacker perceives you with Blindsight or Truesight. Use does not apply it."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/blur", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 250
    key: "xphb/circle-of-power", revision: 1, name: "Circle of Power", book: "XPHB", level: 5, text: "127i28zpe49", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Paladin", "Wizard"], components: "1i84upx9yz5" },
    school: "abjuration",
    byHand: ["Check V. Concentration, up to 10 minutes. The record sits on you. You and your allies have the benefit while within 30 feet of you, and the aura moves with you.",
      "Apply at the table: Advantage on saves against spells and magical effects, and no damage instead of half on a successful save. The damage review does not apply it."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/circle-of-power", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 252
    key: "xphb/comprehend-languages", revision: 1, name: "Comprehend Languages", book: "XPHB", level: 1, text: "24fr0cexjgm", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Warlock", "Wizard"], components: "0tmkxntry4s" },
    school: "divination",
    byHand: ["Check V, S and M (soot and salt, or a focus). For 1 hour, you understand spoken and signed languages, and written ones while you touch the surface. Cast a ritual from the sheet."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/comprehend-languages", conditions: [], concentration: false,
      reminder: "Understands spoken and signed languages, and written ones while touching the surface." } },
  },
  {
    // PHB 2024 p. 259
    key: "xphb/crusaders-mantle", revision: 1, name: "Crusader's Mantle", book: "XPHB", level: 3, text: "1f5ixdt02pt", timing: "action", applies: true,
    ordinaryClass: { classes: ["Paladin"], components: "1i84upx9yz5" },
    byHand: ["Check V. Concentration, up to 1 minute. The record sits on you. You and your allies have the benefit while within 30 feet of you, and the aura moves with you.",
      "Each adds 1d4 Radiant damage to weapon and Unarmed Strike hits, by hand."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/crusader-s-mantle", conditions: [], concentration: true } },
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
    // PHB 2024 p. 261
    key: "xphb/detect-evil-and-good", revision: 1, name: "Detect Evil and Good", book: "XPHB", level: 1, text: "01o9xcdd7n6", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Paladin"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Concentration, up to 10 minutes. It sits on you and senses within 30 feet. Answer what it finds at the table."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/detect-evil-and-good", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 262
    key: "xphb/detect-magic", revision: 1, name: "Detect Magic", book: "XPHB", level: 1, text: "2ezpp07f3pj", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Cleric", "Druid", "Paladin", "Ranger", "Sorcerer", "Warlock", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Concentration, up to 10 minutes. It senses magic within 30 feet. Answer what it finds at the table.",
      "Cast it as a Ritual on the sheet, not here."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/detect-magic", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 262
    key: "xphb/detect-poison-and-disease", revision: 1, name: "Detect Poison and Disease", book: "XPHB", level: 1, text: "08havuq54vn", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Druid", "Paladin", "Ranger"], components: "23iub33tzay" },
    byHand: ["Check V, S and M (a yew leaf). Concentration, up to 10 minutes. It senses within 30 feet. Answer what it finds at the table.",
      "Cast it as a Ritual on the sheet, not here."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/detect-poison-and-disease", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 262
    key: "xphb/disguise-self", revision: 1, name: "Disguise Self", book: "XPHB", level: 1, text: "0lt7s3790ho", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Wizard"], components: "17g64q4awoz" },
    school: "illusion",
    byHand: ["Check V and S. For 1 hour, you look different. Your token and statistics do not change.",
      "Physical contact gives it away. A creature that takes the Study action and succeeds on Intelligence (Investigation) against your spell save DC sees the disguise."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/disguise-self", conditions: [], concentration: false,
      reminder: "Looks different. Touch gives it away, and a Study action with Investigation against the spell save DC sees through." } },
  },
  {
    // PHB 2024 p. 265
    key: "xphb/divine-favor", revision: 1, name: "Divine Favor", book: "XPHB", level: 1, text: "0opyrrjf4b0", timing: "bonus action", applies: true,
    ordinaryClass: { classes: ["Paladin"], components: "17g64q4awoz" },
    byHand: ["Check V and S. For 1 minute, add 1d4 Radiant damage to each of your weapon hits. The app does not add it."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/divine-favor", conditions: [], concentration: false } },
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
    // PHB 2024 p. 274
    key: "xphb/fire-shield", revision: 1, name: "Fire Shield", book: "XPHB", level: 4, text: "0egyadnf6fh", timing: "action", applies: true,
    ordinaryClass: { classes: ["Druid", "Sorcerer", "Wizard"], components: "1gyvr3qjli1" },
    choice: FIRE_SHIELD_CHOICE,
    byHand: ["Check V, S and M (phosphorus, a firefly or a focus). 10 minutes, no concentration. You shed Bright Light for 10 feet and Dim Light 10 feet more.",
      "Apply the Resistance at the table. A creature within 5 feet that hits you with a melee attack roll takes 2d8 damage: apply it by hand."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/fire-shield", conditions: [], concentration: false } },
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
    school: "enchantment",
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/glibness", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 281
    key: "xphb/greater-invisibility", revision: 1, name: "Greater Invisibility", book: "XPHB", level: 4, text: "0t2qebvcyxk", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Wizard"], components: "17g64q4awoz" },
    school: "illusion",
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
    // PHB 2024 p. 285
    key: "xphb/heroism", revision: 1, name: "Heroism", book: "XPHB", level: 1, text: "1j92nuh9p41", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Paladin"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Touch willing creatures, one more per slot level above 1. Concentration, up to 1 minute.",
      "The app does not grant the immunity to Frightened or the temporary HP. Give each target temporary HP equal to your spellcasting modifier at the start of each of its turns."],
    school: "enchantment",
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/heroism", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 285. Moving the curse stays with the table.
    key: "xphb/hex", revision: 1, name: "Hex", book: "XPHB", level: 1, text: "1dvrlulsl4h", timing: "bonus action", applies: true,
    ordinaryClass: { classes: ["Warlock"], components: "0222s5ruzs6" },
    choice: HEX_CHOICE,
    byHand: ["Check V, S and M (the petrified eye of a newt). Choose one creature you can see within 90 feet. There is no save. It has Disadvantage on ability checks with the ability you name.",
      "Concentration, up to 1 hour, 4 hours with a level 2 slot, 8 hours with 3 or 4, 24 hours with 5 or higher. Use asks for the 1d6 Necrotic on each of your spell attacks that hits. Add it to weapon hits with Damage.",
      "If it drops to 0 HP, move the curse to another creature with a Bonus Action on a later turn. Remove this record and apply Hex to the new creature with Effect, with you as its source."],
    school: "enchantment",
    slotVariants: { 2: "slot-2", 3: "slot-3-4", 5: "slot-5" },
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/hex", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 286
    key: "xphb/holy-aura", revision: 1, name: "Holy Aura", book: "XPHB", level: 8, text: "1zszudoa9lo", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric"], components: "1a2mf5q1f2h" },
    school: "abjuration",
    byHand: ["Check V, S and M (a reliquary worth 1,000+ GP). The cast keeps it. Concentration, up to 1 minute.",
      "The record sits on you and the aura moves with you. Creatures you choose have the benefit while within 30 feet of you: Advantage on all saves, and other creatures have Disadvantage attacking them.",
      "A Fiend or Undead that hits one with a melee attack roll makes a Constitution save or is Blinded until the end of its next turn. Roll it and use Effect."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/holy-aura", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 289
    key: "xphb/invisibility", revision: 1, name: "Invisibility", book: "XPHB", level: 2, text: "047vazsgcg3", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Warlock", "Wizard"], components: "00x89tc68gk" },
    school: "illusion",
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
    // PHB 2024 p. 299
    key: "xphb/mirror-image", revision: 1, name: "Mirror Image", book: "XPHB", level: 2, text: "0k130kgbxvn", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Warlock", "Wizard"], components: "17g64q4awoz" },
    school: "illusion",
    byHand: ["Check V and S. 1 minute, no concentration. Each time an attack roll hits you, roll 1d6 per duplicate left. On any 3 or higher a duplicate takes the hit and is destroyed. A Blinded attacker or one with Blindsight or Truesight ignores them.",
      "The app does not count duplicates or stop the hit. End the spell when all three are gone."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/mirror-image", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 303
    key: "xphb/pass-without-trace", revision: 1, name: "Pass without Trace", book: "XPHB", level: 2, text: "0nrag6xzss6", timing: "action", applies: true,
    ordinaryClass: { classes: ["Druid", "Ranger"], components: "1xkwf50r1z0" },
    school: "abjuration",
    byHand: ["Check V, S and M (ashes of burned mistletoe, or a focus). Concentration, up to 1 hour. The record sits on you and the aura moves with you.",
      "You and each creature you choose have +10 to Dexterity (Stealth) checks and leave no tracks while within 30 feet of you. Add it by hand."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/pass-without-trace", conditions: [], concentration: true } },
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
    // PHB 2024 p. 309
    key: "xphb/protection-from-evil-and-good", revision: 1, name: "Protection from Evil and Good", book: "XPHB", level: 1, text: "1771cb2stcp", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Druid", "Paladin", "Warlock", "Wizard"], components: "0jtgirlft48", consumed: true },
    school: "abjuration",
    byHand: ["Check V, S, M (Holy Water worth 25+ GP), touch and willingness. The cast consumes the water, so take it off the sheet’s inventory.",
      "Concentration, up to 10 minutes. Apply its protections against Aberrations, Celestials, Elementals, Fey, Fiends and Undead at the table."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/protection-from-evil-and-good", conditions: [], concentration: true } },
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
    // PHB 2024 p. 313
    key: "xphb/sanctuary", revision: 1, name: "Sanctuary", book: "XPHB", level: 1, text: "0h9qkwwrv2t", timing: "bonus action", applies: true,
    ordinaryClass: { classes: ["Cleric"], components: "232bugw97wr" },
    school: "abjuration",
    byHand: ["Check V, S and M (a shard of mirror glass, or a focus). Choose one creature within 30 feet. 1 minute, no concentration.",
      "The app does not stop anyone. Before an attack roll or damaging spell against it, the attacker makes a Wisdom save against your DC or picks a new target or loses it. Areas still affect it.",
      "Remove it by hand when the warded creature makes an attack roll, casts a spell or deals damage."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/sanctuary", conditions: [], concentration: false } },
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
    // PHB 2024 p. 318
    key: "xphb/speak-with-animals", revision: 1, name: "Speak with Animals", book: "XPHB", level: 1, text: "2fqtdoeiu9r", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Druid", "Ranger", "Warlock"], components: "17g64q4awoz" },
    school: "divination",
    byHand: ["Check V and S. For 10 minutes, you can talk with Beasts and use Influence with them. Cast a ritual from the sheet."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/speak-with-animals", conditions: [], concentration: false } },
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
    // PHB 2024 p. 331
    key: "xphb/telepathy", revision: 1, name: "Telepathy", book: "XPHB", level: 8, text: "0j1aioh867m", timing: "action", applies: true,
    ordinaryClass: { classes: ["Wizard"], components: "1f5767aoqis" },
    byHand: ["Check V, S and M (a pair of linked silver rings). Choose one other willing creature you know. It lasts 24 hours without concentration.",
      "It ends if you or the target leave the same plane. Carry messages and senses at the table."],
    targeting: { who: "other", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/telepathy", conditions: [], concentration: false } },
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
