import type { PcAbility } from "../../../../../DTO/pcSheets/types.js";
import type { UseLasting } from "../types.js";
import type { SpellDefinition } from "../definitions.js";
import { CALM_CHOICE, COMMAND_CHOICE } from "./choices.js";

/** One shared roll, an extra die per slot level, and the same type for damage and caster feature checks. */
function saveForHalf(ability: PcAbility, damageType: "cold" | "fire" | "lightning" | "thunder" | "necrotic" | "psychic", count: number, sides: number, lasting?: UseLasting):
  Pick<SpellDefinition, "resolution" | "checks"> {
  return {
    resolution: { kind: "save", ability, ...(lasting && { lasting }), damage: { damageType, dice: { sides, count, perLevel: 1 }, onPass: "half" } },
    checks: damageType,
  };
}

/** Two rolls with one save. Each type is halved and meets its defenses on its own. */
const splitDamage = (first: [damageType: string, count: number, sides: number, perLevel: number], second: typeof first, choice?: true):
  Extract<SpellDefinition["resolution"], { kind: "save" }>["damage"] => {
  const [damageType, count, sides, perLevel] = first;
  return { damageType, dice: { count, sides, perLevel }, ...(choice && { choice }), onPass: "half",
    others: [{ damageType: second[0], dice: { count: second[1], sides: second[2], perLevel: second[3] } }] };
};

const COVER = "Mark saves by hand for cover, Dodge or Corona of Light.";
const IGNITION = "Flammable objects that nobody wears or carries start burning.";

const CHARM_TRAITS = "Check traits that help against Charmed, such as Fey Ancestry.";
const CHARM_FIGHT = "A target has Advantage on the save if you or your allies are fighting it. The GM decides this and rolls that save by hand.";
const DOMINATE = "Each time the target takes damage, it repeats the save: roll it by hand and end the effect on a success. Run your commands, and your Reaction to use its Reaction, at the table.";
const SUGGESTION = "Say the suggestion in 25 words or fewer. It must sound achievable and not obviously hurt a target or its allies.";
const CHARM_END = "Charmed lasts 1 hour and the target is Friendly to you. It ends for a target you or your allies damage: remove it from that target by hand. A target then knows you charmed it.";

export const SAVE_SPELLS: readonly SpellDefinition[] = [
  {
    // PHB 2024 p. 239
    key: "xphb/acid-splash", revision: 1, name: "Acid Splash", book: "XPHB", level: 0, text: "0bk6pobeuwg", timing: "action", applies: true,
    byHand: ["Include every creature in the 5-foot-radius sphere around a point within 60 feet."],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    resolution: { kind: "save", ability: "dex", damage: { damageType: "acid", dice: { sides: 6, count: 1, perLevel: 1 }, onPass: "zero" } },
    checks: "acid",
  },
  {
    // PHB 2024 pp. 243, 366
    key: "xphb/arms-of-hadar", revision: 1, name: "Arms of Hadar", book: "XPHB", level: 1, text: "1p2bmzc0mvt", timing: "action", applies: true,
    byHand: ["Include every creature in the 10-foot Emanation. The caster can include themselves. A failed save prevents Reactions until that creature’s next turn starts."],
    school: "conjuration",
    targeting: { who: "creature", max: null, facts: ["area"] },
    ...saveForHalf("str", "necrotic", 2, 6, { preset: "core/spells/arms-of-hadar", conditions: [], concentration: false }),
  },
  {
    // PHB 2024 p. 239
    key: "xphb/animal-friendship", revision: 1, name: "Animal Friendship", book: "XPHB", level: 1, text: "1aog75ttg4c", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Druid", "Ranger"], components: "1c897dko5xq" },
    byHand: ["Check V, S and M (a morsel of food). Choose Beasts you can see within 30 feet. " + CHARM_TRAITS,
      "Charmed lasts 24 hours. If you or an ally damages any target, the whole spell ends: remove it from every Beast in this cast by hand."],
    school: "enchantment",
    targeting: { who: "beast", max: { base: 1, perLevel: 1 }, facts: ["range", "sight", "beast"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/animal-friendship", conditions: ["charmed"], concentration: false,
      reminder: "If the caster or an ally damages any Beast charmed by this cast, the spell ends for all of them." } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 245
    key: "xphb/bane", revision: 1, name: "Bane", book: "XPHB", level: 1, text: "1n0tb1ccf37", timing: "action", applies: true,
    byHand: ["Within 30 feet. Concentration, up to 1 minute. Each affected creature subtracts 1d4 from attack rolls and saving throws."],
    school: "enchantment",
    targeting: { who: "creature", max: { base: 3, perLevel: 1 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "cha", lasting: { preset: "core/spells/bane", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 245
    key: "xphb/banishment", revision: 1, name: "Banishment", book: "XPHB", level: 4, text: "27odjwy9x0f", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Paladin", "Sorcerer", "Warlock", "Wizard"], components: "0kzizw6p9q7" },
    byHand: ["Check V, S and M (a pentacle). Choose creatures you can see within 30 feet. Concentration, up to 1 minute.",
      "A creature that fails goes to a harmless demiplane and is Incapacitated. One immune to Incapacitated goes too. Hide it or move it by hand. Damage does not end this and there is no repeat save.",
      "When the spell ends, return it to its space or the nearest free one. An Aberration, Celestial, Elemental, Fey or Fiend does not return if the spell lasts the full minute."],
    school: "abjuration",
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "cha",
      lasting: { preset: "core/spells/banishment", conditions: ["incapacitated"], concentration: true, keepsImmune: true } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 247
    key: "xphb/blight", revision: 1, name: "Blight", book: "XPHB", level: 4, text: "07nqu28o7mm", timing: "action", applies: true,
    typeDecides: { type: "Plant", mark: "fail", exception: "Resolve exceptions such as Legendary Resistance with the sheet and Damage." },
    ordinaryClass: { classes: ["Druid", "Sorcerer", "Warlock", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Choose one creature you can see within 30 feet. Plants automatically fail. Resolve noncreature plants and exceptions at the table."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    ...saveForHalf("con", "necrotic", 8, 8),
  },
  {
    // PHB 2024 pp. 238, 248. The caster selects the preset variant in the draft.
    key: "xphb/blindness-deafness", revision: 1, name: "Blindness/Deafness", book: "XPHB", level: 2, text: "0hb0yhx1z82", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Cleric", "Sorcerer", "Wizard"], components: "1i84upx9yz5" },
    byHand: ["Choose visible creatures within 120 feet without Total Cover. Use Effect for different choices or overlapping casts."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "con", lasting: { preset: "core/spells/blindness-deafness", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 245
    key: "xphb/befuddlement", revision: 1, name: "Befuddlement", book: "XPHB", level: 8, text: "0tyg4u8hjv9", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Druid", "Warlock", "Wizard"], components: "278fjyurf5o" },
    byHand: ["Check V, S and M (a key ring with no keys). Choose one creature you can see within 150 feet.",
      "A creature that fails can’t cast spells or take the Magic action. Track its save every 30 days, and Greater Restoration, Heal or Wish, at the table."],
    school: "enchantment",
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "int", damage: { damageType: "psychic", dice: { count: 10, sides: 12, perLevel: 0 }, onPass: "half" },
      lasting: { preset: "core/spells/befuddlement", conditions: [], concentration: false } },
    checks: "psychic", checksCast: true,
  },
  {
    // PHB 2024 p. 248
    key: "xphb/burning-hands", revision: 1, name: "Burning Hands", book: "XPHB", level: 1, text: "04v7jm35ku5", timing: "action", applies: true,
    byHand: ["15-foot cone from the caster. The caster chooses whether to include the origin.", IGNITION],
    targeting: { who: "creature", max: null, facts: ["area"] },
    ...saveForHalf("dex", "fire", 3, 6),
  },
  {
    // PHB 2024 p. 249. The caster selects the preset variant in the draft.
    key: "xphb/calm-emotions", revision: 1, name: "Calm Emotions", book: "XPHB", level: 2, text: "07eoddbqrm8", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Cleric"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Include Humanoids in a 20-foot-radius sphere centered within 60 feet. Concentration, up to 1 minute.",
      "One outcome covers every creature that fails. For a mix, cast on the sheet and use Effect.",
      "The app does not grant the immunity, suppress Charmed or Frightened, or end Indifference when a target is damaged or sees its allies damaged. Do that by hand."],
    school: "enchantment",
    choice: CALM_CHOICE,
    targeting: { who: "humanoid", max: null, facts: ["range", "area", "humanoid"] },
    resolution: { kind: "save", ability: "cha", lasting: { preset: "core/spells/calm-emotions", conditions: [], concentration: true } },
    checksCast: true,
  },
  {
    // PHB 2024 pp. 237, 250, 374
    key: "xphb/circle-of-death", revision: 1, name: "Circle of Death", book: "XPHB", level: 6, text: "0jlst9ju6ux", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Wizard"], components: "0glh4h23pad" },
    byHand: ["Check for at least 500 GP of crushed black pearl powder. A focus cannot replace it. Keep the powder after casting.",
      "Include every creature in a 60-foot-radius sphere centered within 150 feet. Check Total Cover."],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    resolution: { kind: "save", ability: "con", damage: { damageType: "necrotic", dice: { sides: 8, count: 8, perLevel: 2 }, onPass: "half" } },
    checks: "necrotic",
  },
  {
    // PHB 2024 p. 249
    key: "xphb/charm-monster", revision: 1, name: "Charm Monster", book: "XPHB", level: 4, text: "1lphsgecu84", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Druid", "Sorcerer", "Warlock", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Choose creatures you can see within 30 feet. " + CHARM_TRAITS, CHARM_FIGHT, CHARM_END],
    school: "enchantment",
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/charm-monster", conditions: ["charmed"], concentration: false } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 249
    key: "xphb/charm-person", revision: 1, name: "Charm Person", book: "XPHB", level: 1, text: "025452mc5ow", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Druid", "Sorcerer", "Warlock", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Choose Humanoids you can see within 30 feet. " + CHARM_TRAITS, CHARM_FIGHT, CHARM_END],
    school: "enchantment",
    targeting: { who: "humanoid", max: { base: 1, perLevel: 1 }, facts: ["range", "sight", "humanoid"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/charm-person", conditions: ["charmed"], concentration: false } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 251
    key: "xphb/color-spray", revision: 1, name: "Color Spray", book: "XPHB", level: 1, text: "11ru5ofz5sv", timing: "action", applies: true,
    byHand: ["15-foot cone from the caster. The caster chooses whether to include the origin. Blinded ends at the end of the caster’s next turn."],
    school: "illusion",
    targeting: { who: "creature", max: null, facts: ["area"] },
    resolution: { kind: "save", ability: "con", lasting: { preset: "core/spells/color-spray", conditions: ["blinded"], concentration: false } },
  },
  {
    // PHB 2024 p. 251. The caster selects the preset variant in the draft.
    key: "xphb/command", revision: 1, name: "Command", book: "XPHB", level: 1, text: "28xztmnwcj7", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Cleric", "Paladin"], components: "1i84upx9yz5" },
    byHand: ["Check V. Choose creatures you can see within 60 feet. Each that fails follows the word on its next turn.",
      "One word covers every target. For different words, cast on the sheet and use Effect.",
      "The app does not move anyone or make them drop things. For Grovel, add Prone by hand."],
    school: "enchantment",
    choice: COMMAND_CHOICE,
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/command", conditions: [], concentration: false } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 252
    key: "xphb/compelled-duel", revision: 1, name: "Compelled Duel", book: "XPHB", level: 1, text: "1rew79qlqxb", timing: "bonus action", applies: true,
    ordinaryClass: { classes: ["Paladin"], components: "1i84upx9yz5" },
    byHand: ["Check V. Choose one creature you can see within 30 feet. Concentration, up to 1 minute.",
      "The app does not enforce its Disadvantage or its 30-foot limit.",
      "End it by hand if you attack another creature, cast a spell on another enemy, end your turn more than 30 feet away, or an ally damages the target."],
    school: "enchantment",
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/compelled-duel", conditions: [], concentration: true } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 252
    key: "xphb/compulsion", revision: 1, name: "Compulsion", book: "XPHB", level: 4, text: "0gpdjeng5pf", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Choose creatures you can see within 30 feet. " + CHARM_TRAITS,
      "Concentration, up to 1 minute. Use a Bonus Action to pick a horizontal direction. On its next turn, each target moves that way as far as it can by the safest route. The app does not move anyone.",
      "After a Charmed target moves that way, it repeats the save: roll it by hand and remove it from the effect on a success."],
    school: "enchantment",
    targeting: { who: "creature", max: null, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/compulsion", conditions: ["charmed"], concentration: true } },
    checksCast: true,
  },
  {
    // PHB 2024 pp. 253, 361, 364
    key: "xphb/cone-of-cold", revision: 1, name: "Cone of Cold", book: "XPHB", level: 5, text: "00who76buz5", timing: "action", applies: true,
    ordinaryClass: { classes: ["Druid", "Sorcerer", "Wizard"], components: "0q9r51185vv" },
    byHand: ["Include every creature in the 60-foot cone from the caster. The caster can include the origin. Check Total Cover.",
      "A creature killed by this damage freezes into a statue until it thaws. Track this at the table."],
    targeting: { who: "creature", max: null, facts: ["area"] },
    ...saveForHalf("con", "cold", 8, 8),
  },
  {
    // PHB 2024 p. 253
    key: "xphb/confusion", revision: 1, name: "Confusion", book: "XPHB", level: 4, text: "26zaqvuy7ik", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Druid", "Sorcerer", "Wizard"], components: "1w25orgl3om" },
    byHand: ["Include every creature in the sphere within 90 feet. Its radius is 10 feet, plus 5 per slot level above 4.",
      "Concentration, up to 1 minute. Roll 1d10 for behavior at the start of each affected creature’s turn. It repeats the Wisdom save at the end of each of its turns."],
    school: "enchantment",
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/confusion", conditions: [], concentration: true } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 254
    key: "xphb/conjure-barrage", revision: 1, name: "Conjure Barrage", book: "XPHB", level: 3, text: "2dcozo05pae", timing: "action", applies: true,
    byHand: ["Brandish a melee or ranged weapon worth at least 1 CP. Ammunition or a focus alone won’t do. Choose creatures you can see in a 60-foot cone from you."],
    school: "conjuration",
    targeting: { who: "creature", max: null, facts: ["area", "sight"] },
    resolution: { kind: "save", ability: "dex", damage: { damageType: "force", dice: { sides: 8, count: 5, perLevel: 1 }, onPass: "half" } },
    checks: "force",
  },
  {
    // PHB 2024 p. 255
    key: "xphb/conjure-volley", revision: 1, name: "Conjure Volley", book: "XPHB", level: 5, text: "0a1fyiyd5x6", timing: "action", applies: true,
    byHand: ["Brandish a melee or ranged weapon worth at least 1 CP. Ammunition or a focus alone won’t do. Choose creatures you can see in a cylinder 40 feet in radius and 20 feet high, centered within 150 feet."],
    school: "conjuration",
    targeting: { who: "creature", max: null, facts: ["range", "area", "sight"] },
    resolution: { kind: "save", ability: "dex", damage: { damageType: "force", dice: { sides: 8, count: 8, perLevel: 0 }, onPass: "half" } },
    checks: "force",
  },
  {
    // PHB 2024 p. 259
    key: "xphb/crown-of-madness", revision: 1, name: "Crown of Madness", book: "XPHB", level: 2, text: "234utxolcv3", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Warlock", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Choose one Humanoid you can see within 120 feet. " + CHARM_TRAITS,
      "Concentration, up to 1 minute. Before moving on each of its turns, the target uses its action for a melee attack on a creature you pick, never itself. It acts normally if you pick none or none is in reach. Run that at the table.",
      "Take the Magic action on each of your later turns, or end the spell by hand."],
    school: "enchantment",
    targeting: { who: "humanoid", max: { base: 1, perLevel: 0 }, facts: ["range", "sight", "humanoid"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/crown-of-madness", conditions: ["charmed"], concentration: true,
      reminder: "Before moving, its action is a melee attack on a creature you choose, not itself. It acts normally if you choose none or none is in reach. Take the Magic action on each of your turns or the spell ends." } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 261
    key: "xphb/destructive-wave", revision: 1, name: "Destructive Wave", book: "XPHB", level: 5, text: "0gvo8chujpa", timing: "action", applies: true,
    ordinaryClass: { classes: ["Paladin"], components: "1i84upx9yz5" },
    byHand: ["Choose creatures in the 30-foot Emanation. Enter each damage roll on its own.",
      "Prone lasts until the creature stands."],
    targeting: { who: "creature", max: null, facts: ["area"] },
    resolution: { kind: "save", ability: "con", damage: splitDamage(["thunder", 5, 6, 0], ["radiant", 5, 6, 0], true),
      lasting: { preset: "core/spells/destructive-wave", conditions: ["prone"], concentration: false } },
    checks: ["thunder", "radiant", "necrotic"], school: "evocation", checksCast: true,
  },
  {
    // PHB 2024 p. 263
    key: "xphb/disintegrate", revision: 1, name: "Disintegrate", book: "XPHB", level: 6, text: "2a3ofbqocfw", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Wizard"], components: "0am3gipf4zw" },
    byHand: ["Check V, S and M (a lodestone and dust). Choose one target within 60 feet. A successful save takes nothing.",
      "A creature this reduces to 0 HP turns to dust with what it wears and carries. Objects and magical force are resolved at the table."],
    school: "transmutation",
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: { kind: "save", ability: "dex", damage: { damageType: "force", dice: { count: 10, sides: 6, perLevel: 3 }, flat: 40, onPass: "zero" } },
    checks: "force", checksCast: true,
  },
  {
    // PHB 2024 p. 264
    key: "xphb/dissonant-whispers", revision: 1, name: "Dissonant Whispers", book: "XPHB", level: 1, text: "203ecszppxs", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard"], components: "1i84upx9yz5" },
    byHand: ["Check V. Choose one creature you can see within 60 feet.",
      "A creature that fails uses its Reaction, if available, to move as far from you as it can by the safest route. The app does not move anyone or spend the Reaction."],
    school: "enchantment",
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    ...saveForHalf("wis", "psychic", 3, 6),
    checksCast: true,
  },
  {
    // PHB 2024 p. 265. The slot picks the preset variant.
    key: "xphb/dominate-beast", revision: 1, name: "Dominate Beast", book: "XPHB", level: 4, text: "2e82wkgrnlm", timing: "action", applies: true,
    ordinaryClass: { classes: ["Druid", "Ranger", "Sorcerer"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Choose one Beast you can see within 60 feet. " + CHARM_TRAITS,
      CHARM_FIGHT,
      "Concentration, up to 1 minute, 10 minutes with a level 5 slot, 1 hour with 6, 8 hours with 7 or higher.",
      DOMINATE],
    school: "enchantment",
    slotVariants: { 5: "slot-5", 6: "slot-6", 7: "slot-7" },
    targeting: { who: "beast", max: { base: 1, perLevel: 0 }, facts: ["range", "sight", "beast"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/dominate-beast", conditions: ["charmed"], concentration: true } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 266. The slot picks the preset variant.
    key: "xphb/dominate-monster", revision: 1, name: "Dominate Monster", book: "XPHB", level: 8, text: "14niks160vt", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Warlock", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Choose one creature you can see within 60 feet. " + CHARM_TRAITS,
      CHARM_FIGHT,
      "Concentration, up to 1 hour, 8 hours with a level 9 slot.",
      DOMINATE],
    school: "enchantment",
    slotVariants: { 9: "slot-9" },
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/dominate-monster", conditions: ["charmed"], concentration: true } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 266. The slot picks the preset variant.
    key: "xphb/dominate-person", revision: 1, name: "Dominate Person", book: "XPHB", level: 5, text: "0lwvw71vfm9", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Choose one Humanoid you can see within 60 feet. " + CHARM_TRAITS,
      CHARM_FIGHT,
      "Concentration, up to 1 minute, 10 minutes with a level 6 slot, 1 hour with 7, 8 hours with 8 or higher.",
      DOMINATE],
    school: "enchantment",
    slotVariants: { 6: "slot-6", 7: "slot-7", 8: "slot-8" },
    targeting: { who: "humanoid", max: { base: 1, perLevel: 0 }, facts: ["range", "sight", "humanoid"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/dominate-person", conditions: ["charmed"], concentration: true } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 271
    key: "xphb/faerie-fire", revision: 1, name: "Faerie Fire", book: "XPHB", level: 1, text: "25sji567hjv", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Druid"], components: "1i84upx9yz5" },
    byHand: ["Include every creature in a 20-foot Cube within 60 feet. Objects there are outlined without a save.",
      COVER,
      "Concentration, up to 1 minute. Affected creatures shed Dim Light in a 10-foot radius and gain nothing from Invisible. Attackers who can see them have Advantage."],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    resolution: { kind: "save", ability: "dex", lasting: { preset: "core/spells/faerie-fire", conditions: [], concentration: true } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 271
    key: "xphb/fear", revision: 1, name: "Fear", book: "XPHB", level: 3, text: "10fpq8zq6bj", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Warlock", "Wizard"], components: "0mxwkqmibfx" },
    byHand: ["Include every creature in the 30-foot cone from the caster. Check traits that help against Frightened.",
      "Concentration, up to 1 minute. A creature that fails drops what it holds, then Dashes away on its turns. It repeats the Wisdom save only after ending a turn without line of sight to the caster."],
    school: "illusion",
    targeting: { who: "creature", max: null, facts: ["area"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/fear", conditions: ["frightened"], concentration: true } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 273
    key: "xphb/finger-of-death", revision: 1, name: "Finger of Death", book: "XPHB", level: 7, text: "0yee1zfxxvt", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Warlock", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Choose one creature you can see within 60 feet.",
      "A Humanoid killed by this spell rises at the start of your next turn as a Zombie that follows your verbal orders. Add it at the table."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "con", damage: { damageType: "necrotic", dice: { count: 7, sides: 8, perLevel: 0 }, flat: 30, onPass: "half" } },
    checks: "necrotic", checksCast: true,
  },
  {
    // PHB 2024 p. 275
    key: "xphb/fire-storm", revision: 1, name: "Fire Storm", book: "XPHB", level: 7, text: "0169vilmfma", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Druid", "Sorcerer"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Arrange up to ten 10-foot cubes within 150 feet. Each must touch at least one other cube. Include every creature in the area.",
      "Mark saves by hand for cover, Dodge or Corona of Light. Enemies in the aura’s Bright Light have Disadvantage.", IGNITION],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    resolution: { kind: "save", ability: "dex", damage: { damageType: "fire", dice: { sides: 10, count: 7, perLevel: 0 }, onPass: "half" } },
    checks: "fire",
    checksCast: true,
  },
  {
    // PHB 2024 p. 274
    key: "xphb/fireball", revision: 1, name: "Fireball", book: "XPHB", level: 3, text: "1lmehwqb0lo", timing: "action", applies: true,
    byHand: [IGNITION],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    ...saveForHalf("dex", "fire", 8, 6),
  },
  {
    // PHB 2024 p. 275
    key: "xphb/flame-strike", revision: 1, name: "Flame Strike", book: "XPHB", level: 5, text: "146lotwd63i", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric"], components: "28815t4j7yn" },
    byHand: ["Include every creature in a cylinder 10 feet in radius and 40 feet high, centered within 60 feet. Enter each damage roll on its own.",
      COVER],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    resolution: { kind: "save", ability: "dex", damage: splitDamage(["fire", 5, 6, 1], ["radiant", 5, 6, 1]) },
    checks: ["fire", "radiant"], checksCast: true,
  },
  {
    // PHB 2024 p. 275
    key: "xphb/flesh-to-stone", revision: 1, name: "Flesh to Stone", book: "XPHB", level: 6, text: "0oshgkprvi8", timing: "action", applies: true,
    ordinaryClass: { classes: ["Druid", "Sorcerer", "Wizard"], components: "1fugvt2jiyc" },
    byHand: ["Check V, S and M (a cockatrice feather). Choose one creature you can see within 60 feet. Constructs automatically succeed.",
      "Failure: Restrained, with up to 1 minute of Concentration, and a CON save at the end of each of its turns. The save at the cast does not count. Three successes end the spell and three failures turn the target to stone: the GM counts them and switches to the Stone variant with Effect. After the full minute, switch to Permanent stone.",
      "Success: Speed 0 until the start of your next turn, without Concentration.",
      "A target immune to Restrained keeps nothing on a failure. A success still stops it."],
    school: "transmutation",
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "con",
      lasting: { preset: "core/spells/flesh-to-stone", conditions: ["restrained"], concentration: true,
        reminder: "Count the saves at the end of its turns. The save at the cast does not count. Three successes end this. After three failures, switch to the Stone variant by hand." },
      lastingOnPass: { preset: "core/spells/flesh-to-stone", conditions: [], concentration: false, variantKey: "initial-success",
        reminder: "Speed is 0." } },
    typeDecides: { type: "Construct", mark: "pass", exception: "Mark Pass." },
    checksCast: true,
  },
  {
    // PHB 2024 pp. 283, 370
    key: "xphb/harm", revision: 1, name: "Harm", book: "XPHB", level: 6, text: "1itxk3g0mks", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Choose one creature you can see within 60 feet.",
      "On a failed save, lower its Hit Point maximum by the Necrotic damage it took, to no less than 1. The app does not change the maximum."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "con", damage: { damageType: "necrotic", dice: { count: 14, sides: 6, perLevel: 0 }, onPass: "half" },
      lasting: { preset: "core/spells/harm", conditions: [], concentration: false,
        reminder: "Lower its Hit Point maximum by the damage taken, to no less than 1, until a Long Rest or Greater Restoration." } },
    checks: "necrotic", checksCast: true,
  },
  {
    // PHB 2024 p. 285
    key: "xphb/hold-monster", revision: 1, name: "Hold Monster", book: "XPHB", level: 5, text: "0nz7summc3x", timing: "action", applies: true,
    byHand: ["Within 90 feet. Concentration, up to 1 minute. Each Paralyzed creature repeats the Wisdom save at the end of each of its turns."],
    school: "enchantment",
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/hold-monster", conditions: ["paralyzed"], concentration: true } },
  },
  {
    // PHB 2024 p. 286
    key: "xphb/hold-person", revision: 1, name: "Hold Person", book: "XPHB", level: 2, text: "0zirh3vxw67", timing: "action", applies: true,
    school: "enchantment",
    targeting: { who: "humanoid", max: { base: 1, perLevel: 1 }, facts: ["range", "sight", "humanoid"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/hold-person", conditions: ["paralyzed"], concentration: true } },
  },
  {
    // PHB 2024 p. 287
    key: "xphb/hypnotic-pattern", revision: 1, name: "Hypnotic Pattern", book: "XPHB", level: 3, text: "19qobdwchoa", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Warlock", "Wizard"], components: "075rcjh7dv6" },
    byHand: ["Check S and M (a pinch of confetti). There is no V. Include each creature in a 30-foot Cube within 120 feet that can see the pattern. " + CHARM_TRAITS,
      "Concentration, up to 1 minute. A Charmed creature is Incapacitated with Speed 0, and there is no repeat save. One immune to Charmed is unaffected.",
      "The app does not end it on damage or a shake. Remove that creature from the effect by hand."],
    school: "illusion",
    targeting: { who: "creature", max: null, facts: ["range", "area", "sight"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/hypnotic-pattern", conditions: ["charmed", "incapacitated"], concentration: true } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 287
    key: "xphb/ice-storm", revision: 1, name: "Ice Storm", book: "XPHB", level: 4, text: "196pysksisz", timing: "action", applies: true,
    ordinaryClass: { classes: ["Druid", "Sorcerer", "Wizard"], components: "1dd9n7fasgh" },
    byHand: ["Include every creature in a cylinder 20 feet in radius and 40 feet high, centered within 300 feet. Enter each damage roll on its own.",
      COVER,
      "The ground there is Difficult Terrain until the end of the caster’s next turn."],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    resolution: { kind: "save", ability: "dex", damage: splitDamage(["bludgeoning", 2, 10, 1], ["cold", 4, 6, 0]) },
    checks: ["bludgeoning", "cold"], checksCast: true,
  },
  {
    // PHB 2024 p. 288
    key: "xphb/inflict-wounds", revision: 1, name: "Inflict Wounds", book: "XPHB", level: 1, text: "01vyatwlqka", timing: "action", applies: true,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    ...saveForHalf("con", "necrotic", 2, 10),
  },
  {
    // PHB 2024 p. 292
    key: "xphb/lightning-bolt", revision: 1, name: "Lightning Bolt", book: "XPHB", level: 3, text: "02i1c0xnojq", timing: "action", applies: true,
    byHand: ["Line from the caster, 100 feet long and 5 feet wide. The caster chooses whether to include the origin."],
    targeting: { who: "creature", max: null, facts: ["area"] },
    ...saveForHalf("dex", "lightning", 8, 6),
  },
  {
    // PHB 2024 p. 296. The slot picks the preset variant.
    key: "xphb/mass-suggestion", revision: 1, name: "Mass Suggestion", book: "XPHB", level: 6, text: "0cpk70ajggs", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Wizard"], components: "24t6aw2kjjr" },
    byHand: ["Check V and M (a snake's tongue). Choose up to twelve creatures you can see within 60 feet that can hear and understand you. " + CHARM_TRAITS,
      SUGGESTION + " No concentration. It lasts 24 hours, 10 days with a level 7 slot, 30 days with 8, 366 days with 9.",
      "Remove a target by hand when it finishes the task or when you or an ally damages it."],
    school: "enchantment",
    slotVariants: { 7: "slot-7", 8: "slot-8", 9: "slot-9" },
    targeting: { who: "creature", max: { base: 12, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/mass-suggestion", conditions: ["charmed"], concentration: false } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 298
    key: "xphb/meteor-swarm", revision: 1, name: "Meteor Swarm", book: "XPHB", level: 9, text: "1lm6c474q4y", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Choose four points you can see within 1 mile. Include every creature within 40 feet of any of them, once each. Enter each damage roll on its own.",
      COVER,
      "Nonmagical objects nobody wears or carries take the damage too, and flammable ones start burning."],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    resolution: { kind: "save", ability: "dex", damage: splitDamage(["fire", 20, 6, 0], ["bludgeoning", 20, 6, 0]) },
    checks: ["fire", "bludgeoning"], checksCast: true,
  },
  {
    // PHB 2024 p. 298
    key: "xphb/mind-spike", revision: 1, name: "Mind Spike", book: "XPHB", level: 2, text: "2f6uexftt7x", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Warlock", "Wizard"], components: "1srosdzz09n" },
    byHand: ["Choose a creature you can see within 120 feet. Nondetection prevents the cast. Mind Blank prevents the damage and the tracking. Check both at the table.",
      "Concentration, up to 1 hour. After a failed save the caster knows where the target is on the same plane. It can’t hide from the caster or benefit from Invisible against them."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "wis", damage: { damageType: "psychic", dice: { count: 3, sides: 8, perLevel: 1 }, onPass: "half" },
      lasting: { preset: "core/spells/mind-spike", conditions: [], concentration: true } },
    checks: "psychic", school: "divination", checksCast: true,
  },
  {
    // PHB 2024 p. 303
    key: "xphb/ottos-irresistible-dance", revision: 1, name: "Otto's Irresistible Dance", book: "XPHB", level: 6, text: "01nfy4z8giy", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Wizard"], components: "1i84upx9yz5" },
    byHand: ["Check V. Choose one creature you can see within 30 feet. " + CHARM_TRAITS,
      "Failure: Charmed for up to 1 minute of Concentration, and it dances. It spends all its movement in place, has Disadvantage on attacks and Dexterity saves, and attacks against it have Advantage. On its turn it can take an action to repeat the save, and a success ends the spell: roll it at the table and end the effect by hand.",
      "Success: it dances away its movement until the end of its next turn, without Concentration.",
      "A target immune to Charmed keeps nothing on a failure. A success still makes it dance."],
    school: "enchantment",
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "wis",
      lasting: { preset: "core/spells/otto-s-irresistible-dance", conditions: ["charmed"], concentration: true },
      lastingOnPass: { preset: "core/spells/otto-s-irresistible-dance", conditions: [], concentration: false, variantKey: "initial-success" } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 304. The slot sets the damage of the repeat saves too.
    key: "xphb/phantasmal-killer", revision: 1, name: "Phantasmal Killer", book: "XPHB", level: 4, text: "0pu9vrflfba", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Choose one creature you can see within 120 feet. Concentration, up to 1 minute. A successful save ends the spell.",
      "A creature that fails has Disadvantage on ability checks and attack rolls. It repeats the save at the end of each of its turns. Roll the damage again on a failure, 4d10 plus 1d10 per slot level above 4, and apply it at the table."],
    school: "illusion",
    slotReminder: above => `Disadvantage on ability checks and attack rolls. A failed repeat save deals ${4 + above}d10 Psychic, rolled at the table.`,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "wis", damage: { damageType: "psychic", dice: { count: 4, sides: 10, perLevel: 1 }, onPass: "half" },
      lasting: { preset: "core/spells/phantasmal-killer", conditions: [], concentration: true } },
    checks: "psychic", checksCast: true,
  },
  {
    // PHB 2024 p. 313
    key: "xphb/sacred-flame", revision: 1, name: "Sacred Flame", book: "XPHB", level: 0, text: "1n59z0j9iki", timing: "action", applies: true,
    byHand: ["Choose a creature you can see within 60 feet. Ignore Half Cover and Three-Quarters Cover for this save."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "dex", damage: { damageType: "radiant", dice: { sides: 8, count: 1, perLevel: 1 }, onPass: "zero" } },
    checks: "radiant",
  },
  {
    // PHB 2024 p. 316
    key: "xphb/shatter", revision: 1, name: "Shatter", book: "XPHB", level: 2, text: "04mogbfs3ji", timing: "action", applies: true,
    byHand: ["Include every creature in a 10-foot-radius sphere centered within 60 feet. Constructs save with Disadvantage.",
      "At the table, apply full damage to nonmagical objects nobody wears or carries."],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    ...saveForHalf("con", "thunder", 3, 8),
  },
  {
    // PHB 2024 p. 318
    key: "xphb/slow", revision: 1, name: "Slow", book: "XPHB", level: 3, text: "006lgv715od", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Wizard"], components: "1v5vrpjpm51" },
    byHand: ["Choose up to six creatures in a 40-foot Cube within 120 feet.",
      "Concentration, up to 1 minute. Apply the penalties at the table. Each affected creature repeats the Wisdom save at the end of each of its turns."],
    targeting: { who: "creature", max: { base: 6, perLevel: 0 }, facts: ["range", "area"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/slow", conditions: [], concentration: true } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 321
    key: "xphb/suggestion", revision: 1, name: "Suggestion", book: "XPHB", level: 2, text: "1bht7t0fxat", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Warlock", "Wizard"], components: "1186uxfsfd7" },
    byHand: ["Check V and M (a drop of honey). Choose one creature you can see within 30 feet that can hear and understand you. " + CHARM_TRAITS,
      SUGGESTION + " Concentration, up to 8 hours.",
      "End it by hand when the task is done or when you or an ally damages the target."],
    school: "enchantment",
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/suggestion", conditions: ["charmed"], concentration: true } },
    checksCast: true,
  },
  {
    // PHB 2024 p. 329
    key: "xphb/sunburst", revision: 1, name: "Sunburst", book: "XPHB", level: 8, text: "0hb71wfrzzq", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Druid", "Sorcerer", "Wizard"], components: "1okjah3j0mu" },
    byHand: ["Include every creature in a 60-foot-radius sphere centered within 150 feet. Check Corona of Light by hand.",
      "Blinded lasts up to 1 minute. Each Blinded creature repeats the Constitution save at the end of each of its turns.",
      "End magical Darkness in the area."],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    resolution: { kind: "save", ability: "con", damage: { damageType: "radiant", dice: { count: 12, sides: 6, perLevel: 0 }, onPass: "half" },
      lasting: { preset: "core/spells/sunburst", conditions: ["blinded"], concentration: false } },
    checks: "radiant", checksCast: true,
  },
  {
    // PHB 2024 p. 330
    key: "xphb/synaptic-static", revision: 1, name: "Synaptic Static", book: "XPHB", level: 5, text: "27sxqtwj7q2", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Warlock", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Include every creature in a 20-foot-radius sphere centered within 120 feet.",
      "For up to 1 minute a creature that fails subtracts 1d6 from attack rolls, ability checks and concentration saves, by hand. It repeats the Intelligence save at the end of each of its turns.",
      "The GM rules whether the penalty reaches a concentration save from this same damage."],
    school: "enchantment",
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    resolution: { kind: "save", ability: "int", damage: { damageType: "psychic", dice: { count: 8, sides: 6, perLevel: 0 }, onPass: "half" },
      lasting: { preset: "core/spells/synaptic-static", conditions: [], concentration: false } },
    checks: "psychic", checksCast: true,
  },
  {
    // PHB 2024 pp. 333, 366
    key: "xphb/thunderclap", revision: 1, name: "Thunderclap", book: "XPHB", level: 0, text: "18c0mwxriv2", timing: "action", applies: true,
    byHand: ["Include every creature in the 5-foot Emanation, even unseen creatures and allies. The caster can include themselves. Audible for 100 feet."],
    targeting: { who: "creature", max: null, facts: ["area"] },
    resolution: { kind: "save", ability: "con", damage: { damageType: "thunder", dice: { sides: 6, count: 1, perLevel: 1 }, onPass: "zero" } },
    checks: "thunder",
  },
  {
    // PHB 2024 p. 334
    key: "xphb/thunderwave", revision: 1, name: "Thunderwave", book: "XPHB", level: 1, text: "0ii7ei9x8ad", timing: "action", applies: true,
    byHand: ["15-foot cube from the caster. Move creatures that fail and unsecured objects entirely inside 10 feet away. The boom carries 300 feet."],
    targeting: { who: "creature", max: null, facts: ["area"] },
    ...saveForHalf("con", "thunder", 2, 8),
  },
  {
    // PHB 2024 p. 334
    key: "xphb/toll-the-dead", revision: 1, name: "Toll the Dead", book: "XPHB", level: 0, text: "155eckke5yp", timing: "action", applies: true,
    byHand: ["Choose a creature you can see within 60 feet. The GM enters damage after a failed save, using d12s for missing HP or d8s at full HP."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "wis", damage: { damageType: "necrotic", dice: { sides: 8, count: 1, perLevel: 1 }, woundedSides: 12, onPass: "zero" } },
    checks: "necrotic",
  },
  {
    // PHB 2024 p. 337
    key: "xphb/vicious-mockery", revision: 1, name: "Vicious Mockery", book: "XPHB", level: 0, text: "2fmuwyp04g9", timing: "action", applies: true,
    byHand: ["Choose one creature you can see or hear within 60 feet. On a failed save its next attack roll before the end of its next turn has Disadvantage. End the effect after an attack outside Use."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: {
      kind: "save", ability: "wis", damage: { damageType: "psychic", dice: { sides: 6, count: 1, perLevel: 1 }, onPass: "zero" },
      lasting: { preset: "core/spells/vicious-mockery", conditions: [], concentration: false },
    }, checks: "psychic",
  },
  {
    // PHB 2024 p. 337. The later 5d4 does not grow with the slot.
    key: "xphb/vitriolic-sphere", revision: 1, name: "Vitriolic Sphere", book: "XPHB", level: 4, text: "0n7qr338n43", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Wizard"], components: "19t3hsket2w" },
    byHand: ["Check V, S and M (a drop of bile). Include every creature in a 20-foot-radius sphere centered within 150 feet.",
      "A creature that fails takes another 5d4 Acid at the end of its next turn. Roll and apply that at the table."],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    resolution: { kind: "save", ability: "dex", damage: { damageType: "acid", dice: { count: 10, sides: 4, perLevel: 2 }, onPass: "half" },
      lasting: { preset: "core/spells/vitriolic-sphere", conditions: [], concentration: false } },
    checks: "acid", checksCast: true,
  },
  {
    // PHB 2024 p. 341
    key: "xphb/weird", revision: 1, name: "Weird", book: "XPHB", level: 9, text: "21ee9v26kn1", timing: "action", applies: true,
    ordinaryClass: { classes: ["Warlock", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Choose creatures in a 30-foot-radius sphere centered within 120 feet. Concentration, up to 1 minute.",
      "A Frightened creature repeats the save at the end of each of its turns. Roll 5d10 Psychic on a failure and apply it at the table. A creature immune to Frightened takes only the first damage."],
    school: "illusion",
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    resolution: { kind: "save", ability: "wis", damage: { damageType: "psychic", dice: { count: 10, sides: 10, perLevel: 0 }, onPass: "half" },
      lasting: { preset: "core/spells/weird", conditions: ["frightened"], concentration: true,
        reminder: "A failed repeat save deals 5d10 Psychic, rolled at the table." } },
    checks: "psychic", checksCast: true,
  },
  {
    // PHB 2024 pp. 343, 366
    key: "xphb/word-of-radiance", revision: 1, name: "Word of Radiance", book: "XPHB", level: 0, text: "0vz3ij9ssjj", timing: "action", applies: true,
    byHand: ["Use a sunburst token, pouch or suitable focus. Choose creatures the caster can see in the 5-foot Emanation. The caster can include themselves."],
    targeting: { who: "creature", max: null, facts: ["area", "sight"] },
    resolution: { kind: "save", ability: "con", damage: { damageType: "radiant", dice: { sides: 6, count: 1, perLevel: 1 }, onPass: "zero" } },
    checks: "radiant",
  },
];
