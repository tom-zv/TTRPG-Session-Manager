import { grappleEndings, manual, minutes, next, remind } from "./spellVariants.js";
import type { EffectCondition, EffectDuration, EffectRules, EffectSave } from "shared/DTO/effects/types.js";

export interface ItemDecision {
  name: string;
  origin?: string;
  source?: string;
  bases?: string[];
  tracks?: { name: string; rules: EffectRules }[];
  spells?: string[];
  dc?: number;
  noConcentration?: boolean;
  spellModes?: Record<string, string[]>;
  guidance?: string;
  /** Text for one of the listed spells only. */
  notes?: Record<string, string>;
  /** Listed spells that don't use the item's printed DC. */
  noDc?: string[];
  attackBonus?: number;
  /** Replaces a spell's reminder where the item narrows who it covers. */
  narrowed?: Record<string, string>;
  /** The level it casts at, for all its spells or by spell. Without one a spell is cast at its own level. */
  castLevel?: number | Record<string, number>;
  excluded?: string;
  // Nested paths are relative to the family or the specific. A mapped
  // heading selects a track or the listed spells, not every sibling power.
  sections?: Record<string, string[]>;
  skipped?: string[];
}

function track(name: string, duration: EffectDuration, text: string, rules: EffectRules = {}) {
  return { name, rules: { duration, ...remind(text), ...rules } };
}

function conditions(...names: EffectCondition["name"][]): EffectCondition[] {
  return names.map((name, index) => index ? { name, dependsOn: names[0] } : { name });
}

function repeat(ability: EffectSave["ability"], value: number, overrides: Partial<EffectSave> = {}): EffectSave[] {
  return [{ ability, dc: { kind: "fixed", value }, anchor: "target", boundary: "end",
    onSuccess: "endRecipient", onFailure: "continue", ...overrides }];
}

const passive = "Equipment, property or inventory benefit without a separate encounter timer.";
const immediate = "Resolve the roll, damage, movement, recovery or sheet change immediately.";
const vocabulary = "Import vocabulary or reusable text. Track on the concrete item.";
const group = "Index of choices. Use the selected item.";
const mundane = "Goods or supplies without an ongoing encounter effect.";

const basesFor1Ammunition = ["energy cell", "arrow", "bolt", "firearm bullet", "needle", "sling bullet"];
const basesFor1Armor = ["breastplate", "chain mail", "chain shirt", "half plate armor", "hide armor", "leather armor", "padded armor", "plate armor", "ring mail", "scale mail", "splint armor", "studded leather armor"];
const basesFor1Shield = ["shield"];
const basesFor1Weapon = ["antimatter rifle", "automatic rifle", "hunting rifle", "laser pistol", "laser rifle", "revolver", "semiautomatic pistol", "shotgun", "battleaxe", "blowgun", "club", "dagger", "dart", "flail", "glaive", "greataxe", "greatclub", "greatsword", "halberd", "hand crossbow", "handaxe", "heavy crossbow", "javelin", "lance", "light crossbow", "light hammer", "longbow", "longsword", "mace", "maul", "morningstar", "musket", "pike", "pistol", "quarterstaff", "rapier", "scimitar", "shortbow", "shortsword", "sickle", "sling", "spear", "trident", "war pick", "warhammer", "whip"];
const basesForAdamantineArmor = ["breastplate", "chain mail", "chain shirt", "half plate armor", "plate armor", "ring mail", "scale mail", "splint armor"];
const basesForAdamantineWeapon = ["energy cell", "arrow", "battleaxe", "bolt", "club", "dagger", "firearm bullet", "flail", "glaive", "greataxe", "greatclub", "greatsword", "halberd", "handaxe", "javelin", "lance", "light hammer", "longsword", "mace", "maul", "morningstar", "needle", "pike", "quarterstaff", "rapier", "scimitar", "shortsword", "sickle", "sling bullet", "spear", "trident", "war pick", "warhammer", "whip"];
const basesForBerserkerAxe = ["battleaxe", "greataxe", "halberd"];
const basesForDancingSword = ["greatsword", "longsword", "rapier", "scimitar", "shortsword"];
const basesForDefender = ["battleaxe", "club", "dagger", "flail", "glaive", "greataxe", "greatclub", "greatsword", "halberd", "handaxe", "javelin", "lance", "light hammer", "longsword", "mace", "maul", "morningstar", "pike", "quarterstaff", "rapier", "scimitar", "shortsword", "sickle", "spear", "trident", "war pick", "warhammer", "whip"];
const basesForDragonSlayer = ["antimatter rifle", "automatic rifle", "hunting rifle", "laser pistol", "laser rifle", "revolver", "semiautomatic pistol", "shotgun", "battleaxe", "blowgun", "club", "dagger", "dart", "flail", "glaive", "greataxe", "greatclub", "greatsword", "halberd", "hand crossbow", "handaxe", "heavy crossbow", "javelin", "lance", "light crossbow", "light hammer", "longbow", "longsword", "mace", "maul", "morningstar", "musket", "pike", "pistol", "quarterstaff", "rapier", "scimitar", "shortbow", "shortsword", "sickle", "sling", "spear", "staff", "trident", "war pick", "warhammer", "whip", "wooden staff"];
const basesForDwarvenPlate = ["half plate armor", "plate armor"];
const basesForEfreetiChain = ["chain mail", "chain shirt"];
const basesForEnergyBow = ["longbow", "shortbow"];
const basesForExecutionersAxe = ["battleaxe", "greataxe", "halberd", "handaxe"];
const basesForFrostBrand = ["glaive", "greatsword", "longsword", "rapier", "scimitar", "shortsword"];
const basesForHammerofThunderbolts = ["maul", "warhammer"];
const basesForLuckBlade = ["glaive", "greatsword", "longsword", "rapier", "scimitar", "shortsword", "sickle"];
const basesForSwordofSharpness = ["glaive", "greatsword", "longsword", "scimitar"];
const basesForSylvanTalon = ["dagger", "rapier", "scimitar", "shortsword", "sickle", "spear"];

// Closed inventory. New inputs and changed inheritance must be reviewed explicitly.
export const itemDecisions: ItemDecision[] = [
  { name: "Antimatter Rifle", origin: "baseitem", excluded: passive },
  { name: "Automatic Rifle", origin: "baseitem", excluded: passive },
  { name: "Energy Cell", origin: "baseitem", excluded: passive },
  { name: "Hunting Rifle", origin: "baseitem", excluded: passive },
  { name: "Laser Pistol", origin: "baseitem", excluded: passive },
  { name: "Laser Rifle", origin: "baseitem", excluded: passive },
  { name: "Revolver", origin: "baseitem", excluded: passive },
  { name: "Semiautomatic Pistol", origin: "baseitem", excluded: passive },
  { name: "Shotgun", origin: "baseitem", excluded: passive },
  { name: "Armor of Resistance", origin: "itemEntry", excluded: vocabulary },
  { name: "Dragon Scale Mail", origin: "itemEntry", excluded: vocabulary },
  { name: "Grenade", origin: "itemEntry", excluded: vocabulary },
  { name: "Ioun Stone", origin: "itemEntry", excluded: vocabulary },
  { name: "Potion of Resistance", origin: "itemEntry", excluded: vocabulary },
  { name: "Ring of Resistance", origin: "itemEntry", excluded: vocabulary },
  { name: "Scroll of Protection", origin: "itemEntry", excluded: vocabulary },
  { name: "Armor of Resistance", origin: "itemGroup", excluded: group },
  { name: "Armor of Vulnerability", origin: "itemGroup", excluded: group },
  { name: "Bag of Tricks", origin: "itemGroup", excluded: group },
  { name: "Belt of Giant Strength", origin: "itemGroup", excluded: group },
  { name: "Carpet of Flying", origin: "itemGroup", excluded: group },
  { name: "Dragon Scale Mail", origin: "itemGroup", excluded: group },
  { name: "Elemental Gem", origin: "itemGroup", excluded: group },
  { name: "Enspelled Armor", origin: "itemGroup", excluded: group },
  { name: "Enspelled Staff", origin: "itemGroup", excluded: group },
  { name: "Enspelled Weapon", origin: "itemGroup", excluded: group },
  { name: "Eye and Hand of Vecna", origin: "itemGroup", tracks: [
    track("X-ray Vision", minutes(1), "See through solid objects within 30 feet: up to 1 foot of stone, 1 inch of common metal or 3 feet of wood or dirt. Thicker material or a thin sheet of lead blocks it."),
    track("Hand compulsion", minutes(480), "Each time you cast a spell from the hand, it casts Suggestion on you (DC 18 Wisdom, no Concentration), demanding an evil act. Apply on a failed save. Ends on completion, or if the source's side harms you.", { conditions: conditions("charmed") }),
    track("Necrotic Reduction", manual, "A creature reduced to 0 Hit Points by this damage becomes green slime. Mark a separate patch for each 5-foot square of its space."),
  ], spells: ["clairvoyance", "crown of madness", "disintegrate", "dominate monster", "eyebite", "finger of death", "sleep", "slow", "teleport", "wish"], dc: 18, sections: { "properties of the eye": ["clairvoyance", "crown of madness", "disintegrate", "dominate monster", "eyebite", "X-ray Vision"], "properties of the eye and hand": ["wish", "X-ray Vision", "Hand compulsion"], "properties of the eye and hand/necrotic reduction": ["Necrotic Reduction"], "properties of the eye and hand/wish": ["wish"], "properties of the eye/spellcasting": ["clairvoyance", "crown of madness", "disintegrate", "dominate monster", "eyebite"], "properties of the eye/x-ray vision": ["X-ray Vision"], "properties of the hand": ["finger of death", "sleep", "slow", "teleport", "Hand compulsion"], "properties of the hand/spellcasting": ["finger of death", "sleep", "slow", "teleport"] }, skipped: ["attuning to the eye", "attuning to the hand", "destroying the eye and hand", "properties of the eye and hand/danger sense", "properties of the eye and hand/poison immunity", "properties of the eye and hand/regeneration", "properties of the eye/truesight", "properties of the hand/great strength", "properties of the hand/icy touch", "random properties of the eye and hand"], notes: { "finger of death": "Then resolve the hand compulsion.", "sleep": "Then resolve the hand compulsion.", "slow": "Then resolve the hand compulsion.", "teleport": "Then resolve the hand compulsion." }, noDc: ["wish"] },
  { name: "Figurine of Wondrous Power", origin: "itemGroup", excluded: group },
  { name: "Horn of Valhalla", origin: "itemGroup", excluded: group },
  { name: "Instrument of the Bards", origin: "itemGroup", excluded: group },
  { name: "Ioun Stone", origin: "itemGroup", excluded: group },
  { name: "Manual of Golems", origin: "itemGroup", excluded: group },
  { name: "Potion of Giant Strength", origin: "itemGroup", excluded: group },
  { name: "Potion of Resistance", origin: "itemGroup", excluded: group },
  { name: "Potions of Healing", origin: "itemGroup", excluded: group },
  { name: "Quaal's Feather Token", origin: "itemGroup", excluded: group },
  { name: "Ring of Elemental Command", origin: "itemGroup", excluded: group },
  { name: "Ring of Resistance", origin: "itemGroup", excluded: group },
  { name: "Rod of the Pact Keeper", origin: "itemGroup", excluded: group },
  { name: "Scroll of Protection", origin: "itemGroup", excluded: group },
  { name: "Scroll of Titan Summoning", origin: "itemGroup", excluded: group },
  { name: "Spell Scroll", origin: "itemGroup", excluded: group },
  { name: "Wand of the War Mage", origin: "itemGroup", excluded: group },
  { name: "Wraps of Unarmed Power", origin: "itemGroup", excluded: group },
  { name: "AF", origin: "itemProperty", excluded: vocabulary, skipped: ["ammunition"] },
  { name: "BF", origin: "itemProperty", excluded: vocabulary, skipped: ["burst fire"] },
  { name: "RLD", origin: "itemProperty", excluded: vocabulary, skipped: ["reload"] },
  { name: "$A", origin: "itemType", excluded: vocabulary, skipped: ["treasure (art object)"] },
  { name: "$G", origin: "itemType", excluded: vocabulary, skipped: ["treasure (gemstone)"] },
  { name: "AF", origin: "itemType", excluded: vocabulary },
  { name: "EXP", origin: "itemType", excluded: vocabulary },
  { name: "GV", origin: "itemType", excluded: vocabulary },
  { name: "RD", origin: "itemType", excluded: vocabulary },
  { name: "RG", origin: "itemType", excluded: vocabulary },
  { name: "TB", origin: "itemType", excluded: vocabulary, skipped: ["trade bar"] },
  { name: "TG", origin: "itemType", excluded: vocabulary, skipped: ["trade good"] },
  { name: "WD", origin: "itemType", excluded: vocabulary },
  { name: "+1 Rod of the Pact Keeper", excluded: passive },
  { name: "+1 Wand of the War Mage", excluded: passive },
  { name: "+1 Wraps of Unarmed Power", excluded: passive },
  { name: "+2 Rod of the Pact Keeper", excluded: passive },
  { name: "+2 Wand of the War Mage", excluded: passive },
  { name: "+2 Wraps of Unarmed Power", excluded: passive },
  { name: "+3 Rod of the Pact Keeper", excluded: passive },
  { name: "+3 Wand of the War Mage", excluded: passive },
  { name: "+3 Wraps of Unarmed Power", excluded: passive },
  { name: "Alchemy Jug", excluded: passive },
  { name: "Alexandrite", excluded: passive },
  { name: "Amber", excluded: passive },
  { name: "Amethyst", excluded: passive },
  { name: "Amulet of Health", excluded: passive },
  { name: "Amulet of Proof against Detection and Location", excluded: passive },
  { name: "Amulet of the Planes", spells: ["plane shift"] },
  { name: "Animated Shield", tracks: [
    track("Animated", minutes(1), "Shield hovers and protects you with your hands free. Take a Bonus Action to end it. It ends if you die or are Incapacitated.", { endsWhen: ["sourceDead", "sourceIncapacitated"] }),
  ] },
  { name: "Apparatus of Kwalish", tracks: [
    track("Air supply", minutes(600), "While the hatch is closed, divide 10 hours of air among the breathing creatures inside. Adjust the remaining time as occupants change."),
    track("Claws", manual, "Grappled until released. Escape DC 15.", { conditions: conditions("grappled") }),
    track("Legs retracted", manual, "Speed and Swim Speed are 0 and ignore speed bonuses until lever 1 is moved up."),
    track("Lights", manual, "Bright Light 30 feet and Dim Light 30 feet more until lever 8 is moved down."),
  ] },
  { name: "Aquamarine", excluded: passive },
  { name: "Armor of Invulnerability", tracks: [
    track("Metal Shell", minutes(10), "Physical damage immunity ends on removing armor."),
  ], sections: { "metal shell": ["Metal Shell"] } },
  { name: "Arrow-Catching Shield", excluded: passive },
  { name: "Assassin's Blood", tracks: [
    track("Poison", minutes(1440), "Apply only on failed DC 10 Constitution.", { conditions: conditions("poisoned") }),
  ] },
  { name: "Axe of the Dwarvish Lords", tracks: [
    track("Conjure Earth Elemental", minutes(1440), "Acts after wielder. Remove on death or dismissal."),
  ], spells: ["teleport"], sections: { "conjure earth elemental": ["Conjure Earth Elemental"] }, skipped: ["blessings of moradin", "blessings of moradin/darkvision", "blessings of moradin/fortitude of stone", "blessings of moradin/gifts of the creator", "blessings of moradin/one with the forge", "blessings of moradin/sunder", "destroying the axe", "magic weapon", "random properties", "travel the depths"] },
  { name: "Azurite", excluded: passive },
  { name: "Baba Yaga's Dancing Broom", tracks: [
    track("Animated broom", manual, "Command it within 30 feet while not Incapacitated. A Bonus Action reverts it and restores its Hit Points. At 0 Hit Points it is destroyed."),
  ] },
  { name: "Bag of Beans", tracks: [
    track("Germination", minutes(1), "Roll the table at expiry."),
    track("Poison", minutes(60), "Failed mushroom save.", { conditions: conditions("poisoned") }),
    track("Temporary HP", minutes(60), "Remove remaining mushroom HP at expiry."),
    track("Geyser", manual, "Roll 1d4 minutes."),
    track("Statue or fire", minutes(1440), "Track the rolled creation. Fire can be extinguished."),
    track("Toad monster", minutes(1), "Remove transformed monster."),
    track("Tree", minutes(60), "Record picked fruit separately."),
    track("Fruit", minutes(43200), "Use rolled potion on consumption before expiry."),
  ] },
  { name: "Bag of Devouring", tracks: [
    track("Swallowed", next("target", "start"), "Devoured, body destroyed, if it starts its turn inside. Escape: action, DC 15 Strength (Athletics); another creature can pull it out with DC 20."),
  ] },
  { name: "Bag of Holding", tracks: [
    track("Air supply", manual, "Divide ten minutes among the breathing creatures inside. Others use no air. Start suffocation at expiry."),
  ] },
  { name: "Bag of Tricks, Gray", tracks: [
    track("Companion", manual, "Track orders until next dawn or 0 HP."),
  ] },
  { name: "Bag of Tricks, Rust", tracks: [
    track("Companion", manual, "Track orders until next dawn or 0 HP."),
  ] },
  { name: "Bag of Tricks, Tan", tracks: [
    track("Companion", manual, "Track orders until next dawn or 0 HP."),
  ] },
  { name: "Banded Agate", excluded: passive },
  { name: "Bead of Force", tracks: [
    track("Force sphere", minutes(1), "Trap only fully enclosed failed savers. Others move outside."),
  ] },
  { name: "Bead of Nourishment", excluded: immediate },
  { name: "Bead of Refreshment", excluded: immediate },
  { name: "Bejeweled gold bracelet", excluded: mundane },
  { name: "Bejeweled ivory drinking horn with gold filigree", excluded: mundane },
  { name: "Belt of Cloud Giant Strength", excluded: passive },
  { name: "Belt of Dwarvenkind", excluded: passive, skipped: ["darkvision", "dwarvish", "friend of dwarvenkind", "resilience", "toughness"] },
  { name: "Belt of Fire Giant Strength", excluded: passive },
  { name: "Belt of Frost Giant Strength", excluded: passive },
  { name: "Belt of Hill Giant Strength", excluded: passive },
  { name: "Belt of Stone Giant Strength", excluded: passive },
  { name: "Belt of Storm Giant Strength", excluded: passive },
  { name: "Black Dragon Scale Mail", excluded: passive },
  { name: "Black Opal", excluded: passive },
  { name: "Black Pearl", excluded: passive },
  { name: "Black Sapphire", excluded: passive },
  { name: "Black velvet mask stitched with silver thread", excluded: mundane },
  { name: "Blackrazor", tracks: [
    track("Haste", minutes(1), "Starts at the start of your turn without Concentration. The sword can end it only at the end of one of your turns. Apply lethargy when it ends.", { extraAction: true }),
    track("Lethargy", next("target", "end"), "After Haste ends, set Speed to zero.", { conditions: conditions("incapacitated") }),
    track("Devour Soul", manual, "Gain Temporary Hit Points equal to the slain creature's Hit Point maximum, but not for your own soul. After three days without a soul, check for conflict at sunset."),
  ], sections: { "devour soul": ["Devour Soul"], "haste": ["Haste"] }, skipped: ["destroying blackrazor", "personality", "sentience"] },
  { name: "Bloodstone", excluded: passive },
  { name: "Blue Dragon Scale Mail", excluded: passive },
  { name: "Blue Quartz", excluded: passive },
  { name: "Blue Sapphire", excluded: passive },
  { name: "Blue Spinel", excluded: passive },
  { name: "Bomb", excluded: immediate },
  { name: "Book of Exalted Deeds", tracks: [
    track("Halo", manual, "Bright Light 10 feet and Dim Light 10 feet more. Advantage on Persuasion. Fiends and Undead in the Bright Light attack you with Disadvantage. A Bonus Action dismisses or restores it."),
  ], sections: { "halo": ["Halo"] }, skipped: ["celestial calm", "destroying the book", "divine wisdom", "enlightened magic", "random properties"] },
  { name: "Book of Vile Darkness", tracks: [
    track("Larva", manual, "A creature other than a Fiend or Undead that fails DC 17 Charisma on attuning becomes a Larva under the DM's control. Only Wish reverses it."),
    track("Imprisoned soul", manual, "If you die attuned, your soul is imprisoned and you can't be restored to life until it is freed."),
  ], spells: ["animate dead", "circle of death", "dominate monster", "finger of death"], dc: 18, sections: { "spells": ["animate dead", "circle of death", "dominate monster", "finger of death"] }, skipped: ["adjusted ability scores", "destroying the book", "random properties", "tireless form", "vile lore", "vile speech"] },
  { name: "Boots of Elvenkind", excluded: passive },
  { name: "Boots of False Tracks", excluded: passive },
  { name: "Boots of Levitation", spells: ["levitate"], notes: { levitate: "Target the wearer only." } },
  { name: "Boots of Speed", tracks: [
    track("Speed", manual, "Double Speed; Opportunity Attacks against you have Disadvantage. Click your heels again to end it. Deduct the time used from ten minutes per Long Rest."),
  ] },
  { name: "Boots of Striding and Springing", excluded: passive },
  { name: "Boots of the Winterlands", excluded: passive, skipped: ["cold resistance", "winter strider"] },
  { name: "Bottle stopper cork embossed with gold leaf and set with amethysts", excluded: mundane },
  { name: "Bowl of Commanding Water Elementals", tracks: [
    track("Elemental", minutes(60), "Track summoned elemental until death or dismissal."),
  ] },
  { name: "Box of turquoise animal figurines", excluded: mundane },
  { name: "Bracers of Archery", excluded: passive },
  { name: "Bracers of Defense", excluded: passive },
  { name: "Brass Dragon Scale Mail", excluded: passive },
  { name: "Brass mug with jade inlay", excluded: mundane },
  { name: "Brazier of Commanding Fire Elementals", tracks: [
    track("Elemental", minutes(60), "Track summoned elemental until death or dismissal."),
  ] },
  { name: "Bronze crown", excluded: mundane },
  { name: "Bronze Dragon Scale Mail", excluded: passive },
  { name: "Brooch of Shielding", excluded: passive },
  { name: "Broom of Flying", tracks: [
    track("Hover", manual, "Activate astride the broom with a Magic action. Fly Speed 50 feet carrying up to 200 pounds, 30 feet up to 400 pounds. Ends when you land or dismount."),
  ] },
  { name: "Bundle of sheet music representing the lost dirges of a famous composer", excluded: mundane },
  { name: "Burnt Othur Fumes", tracks: [
    track("Recurring poison", manual, "Count three successful saves. Deal 1d6 poison on each repeat failure.", { saves: repeat("con", 13, { boundary: "start", onSuccess: "manual" }) }),
  ] },
  { name: "Candle of Invocation", tracks: [
    track("Candle", manual, "Dim Light 30 feet. In it you have Advantage on D20 Tests, and a Cleric or Druid casts prepared level 1 spells without slots. Deduct lit minutes from four hours."),
  ], spells: ["gate"], notes: { gate: "Only when first lighting the candle, which destroys it. Record the chosen or rolled Outer Plane." } },
  { name: "Candle of the Deep", excluded: passive },
  { name: "Canvas (1 sq. yd.)", excluded: mundane },
  { name: "Cap of Water Breathing", tracks: [
    track("Air bubble", manual, "End when removed or out of water."),
  ] },
  { name: "Cape of the Mountebank", tracks: [
    track("Smoke", next("source", "end"), "The space you left is Lightly Obscured. Remove the smoke at expiry."),
  ], spells: ["dimension door"] },
  { name: "Carnelian", excluded: passive },
  { name: "Carpet of Flying, 3 ft. × 5 ft.", tracks: [
    track("Flight", manual, "Magic action and command word. Fly Speed 80 feet up to 200 pounds, halved up to 400 pounds. Obeys directions while you are within 30 feet."),
  ] },
  { name: "Carpet of Flying, 4 ft. × 6 ft.", tracks: [
    track("Flight", manual, "Magic action and command word. Fly Speed 60 feet up to 400 pounds, halved up to 800 pounds. Obeys directions while you are within 30 feet."),
  ] },
  { name: "Carpet of Flying, 5 ft. × 7 ft.", tracks: [
    track("Flight", manual, "Magic action and command word. Fly Speed 40 feet up to 600 pounds, halved up to 1200 pounds. Obeys directions while you are within 30 feet."),
  ] },
  { name: "Carpet of Flying, 6 ft. × 9 ft.", tracks: [
    track("Flight", manual, "Magic action and command word. Fly Speed 30 feet up to 800 pounds, halved up to 1600 pounds. Obeys directions while you are within 30 feet."),
  ] },
  { name: "Carrion Crawler Mucus", tracks: [
    track("Paralytic poison", minutes(1), "Both conditions end on successful repeat or poison removal.", { conditions: conditions("poisoned", "paralyzed"), saves: repeat("con", 13) }),
  ] },
  { name: "Carved bone statuette", excluded: mundane },
  { name: "Carved ivory statuette", excluded: mundane },
  { name: "Carved wooden harp with ivory inlay and zircon gems", excluded: mundane },
  { name: "Cauldron of Rebirth", tracks: [
    track("Brew Potion", minutes(1440), "Discard unconsumed potion."),
    track("Raise Dead", manual, "After eight hours in salt resolve at dawn and apply revival penalties."),
    track("Enlarged", manual, "Large enough for a Medium creature until a Magic action reverts it, shunting out anything that doesn't fit."),
  ], sections: { "brew potion": ["Brew Potion"], "raise dead": ["Raise Dead"] } },
  { name: "Censer of Controlling Air Elementals", tracks: [
    track("Elemental", minutes(60), "Track summoned elemental until death or dismissal."),
  ] },
  { name: "Ceremonial gold armor with black pearls", excluded: mundane },
  { name: "Chalcedony", excluded: passive },
  { name: "Charlatan's Die", excluded: immediate },
  { name: "Chicken", excluded: mundane },
  { name: "Chime of Opening", spells: ["knock"] },
  { name: "Chrysoberyl", excluded: passive },
  { name: "Chrysoprase", excluded: passive },
  { name: "Cinnamon", excluded: mundane },
  { name: "Circlet of Blasting", spells: ["scorching ray"] },
  { name: "Citrine", excluded: passive },
  { name: "Cloak of Arachnida", spells: ["web"], dc: 13, guidance: "Double the web area.", sections: { "web": ["web"] }, skipped: ["poison resistance", "spider climb", "spider walk"] },
  { name: "Cloak of Billowing", tracks: [
    track("Billow", minutes(1), "Track cloak display."),
  ] },
  { name: "Cloak of Displacement", tracks: [
    track("Displacement suppressed", next("source", "start"), "After damage suspend attack disadvantage until next turn."),
    track("Speed zero", manual, "Suppressed while your Speed is 0: no Disadvantage on attacks against you until your Speed returns."),
  ] },
  { name: "Cloak of Elvenkind", excluded: passive },
  { name: "Cloak of Invisibility", tracks: [
    track("Hood raised", minutes(60), "End on lowering hood or removing cloak.", { conditions: conditions("invisible") }),
  ] },
  { name: "Cloak of Many Fashions", excluded: passive },
  { name: "Cloak of Protection", excluded: passive },
  { name: "Cloak of the Bat", tracks: [
    track("Flight", manual, "Fly Speed 40 feet while you grip the edges in Dim Light or Darkness."),
  ], spells: ["polymorph"], guidance: "Self only in dim light or darkness. Use bat form and retain mental scores." },
  { name: "Cloak of the Manta Ray", excluded: passive },
  { name: "Clockwork Amulet", excluded: passive },
  { name: "Cloth-of-gold vestments", excluded: mundane },
  { name: "Clothes of Mending", excluded: passive },
  { name: "Cloves", excluded: mundane },
  { name: "Copper", excluded: mundane },
  { name: "Copper chalice with silver filigree", excluded: mundane },
  { name: "Copper Dragon Scale Mail", excluded: passive },
  { name: "Coral", excluded: passive },
  { name: "Cotton Cloth (1 sq. yd.)", excluded: mundane },
  { name: "Cow", excluded: mundane },
  { name: "Crystal Ball", spells: ["scrying"], dc: 17 },
  { name: "Crystal Ball of Mind Reading", tracks: [
    track("Detect Thoughts", minutes(1), "DC 17 on creatures you see within 30 feet of the sensor. No Concentration; ends with Scrying. Apply after Scrying.", { endsWhen: ["sourceConcentrationEnds"] }),
  ], spells: ["scrying"], dc: 17 },
  { name: "Crystal Ball of Telepathy", tracks: [
    track("Suggestion", minutes(480), "DC 17 on a creature you see within 30 feet of the sensor. No Concentration; end on completion, disruption or end of Scrying. Apply after Scrying.", { endsWhen: ["sourceConcentrationEnds"], conditions: conditions("charmed") }),
  ], spells: ["scrying"], dc: 17, guidance: "Allow telepathy with creatures you see within 30 feet of the sensor." },
  { name: "Crystal Ball of True Seeing", tracks: [
    track("Sensor sight", minutes(10), "Truesight 120 feet centred on the sensor. Ends with Scrying. Apply after Scrying.", { endsWhen: ["sourceConcentrationEnds"] }),
  ], spells: ["scrying"], dc: 17, guidance: "Use Truesight through the sensor." },
  { name: "Cube of Force", spells: ["leomund's tiny hut", "mage armor", "mordenkainen's private sanctum", "otiluke's resilient sphere", "shield", "wall of force"], dc: 17 },
  { name: "Cube of Summoning", noConcentration: true, spells: ["summon aberration", "summon beast", "summon construct", "summon dragon", "summon elemental", "summon fey"], dc: 17, guidance: "Roll creature. Cast at level 5 without Concentration.", attackBonus: 9, castLevel: 5 },
  { name: "Cubic Gate", spells: ["gate", "plane shift"], sections: { "gate": ["gate"] }, skipped: ["plane shift"] },
  { name: "Daern's Instant Fortress", tracks: [
    track("Tower", manual, "Tower until the command word is repeated while it is empty. Damage stays on the statuette."),
  ] },
  { name: "Dagger of Venom", tracks: [
    track("Coating", minutes(1), "Consume on the first hit on a creature. Resolve DC 15 Constitution separately."),
    track("Failed save", minutes(1), "Start a fresh minute at the hit.", { conditions: conditions("poisoned") }),
  ] },
  { name: "Dark Shard Amulet", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves with the item's casting values. Skip instantaneous results."),
  ], sections: { "unknown spell": ["Stored or chosen spell"] }, skipped: ["spellcasting focus"] },
  { name: "Decanter of Endless Water", tracks: [
    track("Geyser", manual, "After failed Strength save remove on standing.", { conditions: conditions("prone") }),
    track("Pouring", next("source", "start"), "Splash, Fountain or Geyser water pours until the start of your next turn."),
  ], sections: { "geyser": ["Geyser"] }, skipped: ["fountain", "splash"] },
  { name: "Deck of Illusions", tracks: [
    track("Illusion", manual, "End when card moves or illusion is dispelled."),
  ] },
  { name: "Deck of Many Things", tracks: [
    track("Comet", manual, "Choose a foe at your next combat. If you reduce it to 0 Hit Points in that combat, even without killing it, gain one year of Advantage on Death Saving Throws."),
    track("Donjon", manual, "Remove prisoner from play until rescued."),
    track("Euryale", manual, "Subtract two from saves until divine or Fates intervention."),
    track("Flames", manual, "Enmity until you or the devil dies. Clear it when the devil dies.", { endsWhen: ["sourceDead"] }),
    track("Skull", manual, "The avatar attacks only you. An ally damaging it summons one for that ally, once per creature. Each attacks only its own duelist and leaves at 0 Hit Points or that duelist's death."),
    track("Void", manual, "Body inert and draws no more cards. Wish only reveals where the soul is held."),
    track("Fool", minutes(4320), "Disadvantage on tests."),
    track("Jester", minutes(4320), "Advantage on tests unless choosing extra cards."),
    track("Draw deadline", minutes(60), "Resolve outstanding draws if time runs out."),
    track("Knight", manual, "Track loyal companion until death."),
    track("Rogue", manual, "Keep hostile NPC secret until revealed. Remove on Wish or divine intervention."),
    track("Fates", manual, "Record one unused reversal until spent or death."),
  ], spells: ["wish"], sections: { "comet": ["Comet"], "donjon": ["Donjon"], "euryale": ["Euryale"], "fates": ["Fates"], "flames": ["Flames"], "fool": ["Fool"], "jester": ["Jester"], "knight": ["Knight"], "moon": ["wish"], "rogue": ["Rogue"], "skull": ["Skull"], "void": ["Void"] }, skipped: ["a question of enmity", "balance", "gem", "key", "puzzle", "ruin", "sage", "star", "sun", "talons", "throne"] },
  { name: "Demonomicon of Iggwilv", tracks: [
    track("Containment", manual, "After a Long Rest on the same plane, one trapped Fiend may try to possess you: DC 20 Charisma. Success bars that Fiend for seven days."),
    track("Possession resisted", minutes(10080), "Only the resisted fiend is barred from retrying."),
    track("Possession", manual, "Fiend controls you until it takes a Magic action to release you and appears in the nearest unoccupied space."),
    track("Missing pages", minutes(1440), "Check opening hazard until pages regenerate."),
    track("Magic Circle", minutes(420), "Fiends only: cast at level 9, and the Fiend saves with Disadvantage (DC 20 from the book)."),
    track("Planar Binding", minutes(527040), "Fiends only: cast at level 9, and the Fiend saves with Disadvantage (DC 20 from the book). Record a year and a day."),
  ], spells: ["magic circle", "magic jar", "planar ally", "planar binding", "plane shift", "summon fiend", "tasha's hideous laughter"], castLevel: { "summon fiend": 6 }, dc: 20, notes: { "magic circle": "Naming only Fiends, use the book's Magic Circle mode instead (level 9).", "planar binding": "Targeting a Fiend, use the book's Planar Binding mode instead (level 9)." }, sections: { "containment": ["Containment", "Possession", "Possession resisted"], "destroying the demonomicon": ["Missing pages"], "ensnarement": ["Magic Circle", "Planar Binding"], "spells": ["magic circle", "magic jar", "planar ally", "planar binding", "plane shift", "summon fiend", "tasha's hideous laughter"] }, skipped: ["abyssal lore", "fiendish scourging", "random properties"] },
  { name: "Detailed, life-sized dragonborn skull cast in electrum", excluded: mundane },
  { name: "Diamond", excluded: passive },
  { name: "Dimensional Shackles", tracks: [
    track("Shackled", manual, "No teleporting or other extradimensional movement; portals still work. Removed by you or your designees, or a DC 30 Strength (Athletics) check once every 30 days."),
  ] },
  { name: "Dread Helm", excluded: passive },
  { name: "Driftglobe", tracks: [
    track("Hover", manual, "Follows to stay within 60 feet of you until grasped. If it can't move, it sinks to the ground and goes dark."),
  ], spells: ["daylight", "light"] },
  { name: "Dust of Disappearance", tracks: [
    track("Disappearance", manual, "Roll 2d4 minutes once. Ends for a creature after it makes an attack roll, deals damage or casts a spell.", { conditions: conditions("invisible") }),
  ] },
  { name: "Dust of Dryness", tracks: [
    track("Water pellet", manual, "Holds up to a 15-foot cube of water until a creature smashes it with a Utilize action."),
  ] },
  { name: "Dust of Sneezing and Choking", tracks: [
    track("Suffocation", manual, "Track suffocation separately. Lesser Restoration also ends this.", { conditions: conditions("incapacitated"), saves: repeat("con", 15) }),
  ] },
  { name: "Dwarven Thrower", excluded: passive },
  { name: "Dynamite Stick", tracks: [
    track("Fuse", manual, "Record chosen delay before detonation."),
  ] },
  { name: "Ear Horn of Hearing", excluded: passive },
  { name: "Efreeti Bottle", tracks: [
    track("Hostile", { kind: "rounds", count: 5, anchor: "source", boundary: "start" }, "Remove after five rounds of fighting."),
    track("Service", minutes(60), "Obeys you for 1 hour, then returns to the bottle under a new stopper. On a roll of 10 it disappears on granting Wish or after 1 hour, with no stopper."),
    track("Stopper", minutes(1440), "After service prevent reopening."),
    track("Smoke", manual, "Smoke until the end of this turn, when the Efreeti appears within 30 feet."),
  ], spells: ["wish"] },
  { name: "Elemental Gem, Blue Sapphire", tracks: [
    track("Elemental", minutes(60), "Track summoned elemental until death or dismissal."),
  ] },
  { name: "Elemental Gem, Emerald", tracks: [
    track("Elemental", minutes(60), "Track summoned elemental until death or dismissal."),
  ] },
  { name: "Elemental Gem, Red Corundum", tracks: [
    track("Elemental", minutes(60), "Track summoned elemental until death or dismissal."),
  ] },
  { name: "Elemental Gem, Yellow Diamond", tracks: [
    track("Elemental", minutes(60), "Track summoned elemental until death or dismissal."),
  ] },
  { name: "Elixir of Health", excluded: immediate },
  { name: "Embroidered glove set with jewel chips", excluded: mundane },
  { name: "Embroidered silk and velvet mantle set with numerous moonstones", excluded: mundane },
  { name: "Embroidered silk handkerchief", excluded: mundane },
  { name: "Emerald", excluded: passive },
  { name: "Enduring Spellbook", excluded: passive },
  { name: "Enspelled Staff (Cantrip)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13 with +5 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Staff (Level 1)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13 with +5 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Staff (Level 2)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13 with +5 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Staff (Level 3)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 15 with +7 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Staff (Level 4)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 15 with +7 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Staff (Level 5)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 17 with +9 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Staff (Level 6)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 17 with +9 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Staff (Level 7)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 18 with +10 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Staff (Level 8)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 18 with +10 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Ersatz Eye", excluded: passive },
  { name: "Essence of Ether", tracks: [
    track("Sleep", minutes(480), "Damage or shaking wakes. Retain poison for remaining time.", { conditions: conditions("poisoned", "unconscious") }),
  ] },
  { name: "Eversmoking Bottle", tracks: [
    track("Smoke", manual, "Heavily Obscured 60-foot Emanation, growing 10 feet each minute open to 120 feet."),
    track("Closed", minutes(10), "Closing fixes the cloud in place until it disperses."),
    track("Strong wind", minutes(1), "A strong wind disperses a closed bottle's cloud after 1 minute."),
  ] },
  { name: "Eye Agate", excluded: passive },
  { name: "Eye of Vecna", tracks: [
    track("X-ray Vision", minutes(1), "See through solid objects within 30 feet: up to 1 foot of stone, 1 inch of common metal or 3 feet of wood or dirt. Thicker material or a thin sheet of lead blocks it."),
  ], spells: ["clairvoyance", "crown of madness", "disintegrate", "dominate monster", "eyebite"], dc: 18, sections: { "properties of the eye": ["clairvoyance", "crown of madness", "disintegrate", "dominate monster", "eyebite", "X-ray Vision"], "properties of the eye/spellcasting": ["clairvoyance", "crown of madness", "disintegrate", "dominate monster", "eyebite"], "properties of the eye/x-ray vision": ["X-ray Vision"] }, skipped: ["attuning to the eye", "destroying the eye and hand", "properties of the eye/truesight", "random properties of the eye and hand"] },
  { name: "Eye patch decorated with tiny blue sapphires and moonstones", excluded: mundane },
  { name: "Eyes of Charming", spells: ["charm person"], dc: 13, notes: { "charm person": "One charge casts level 1; each extra charge adds a level and a target, up to three charges." } },
  { name: "Eyes of Minute Seeing", excluded: passive },
  { name: "Eyes of the Eagle", excluded: passive },
  { name: "Figurine of Wondrous Power, Bronze Griffon", tracks: [
    track("Companion", minutes(360), "Revert on zero HP or touch dismissal. Record reuse delay."),
  ], sections: { "bronze griffon (rare)": ["Companion"] } },
  { name: "Figurine of Wondrous Power, Ebony Fly", tracks: [
    track("Companion", minutes(720), "Revert on zero HP or touch dismissal. Record reuse delay."),
  ], sections: { "ebony fly (rare)": ["Companion"] } },
  { name: "Figurine of Wondrous Power, Golden Lions", tracks: [
    track("Companion", minutes(60), "Track each lion separately until dismissed or at zero HP."),
  ], sections: { "golden lions (rare)": ["Companion"] } },
  { name: "Figurine of Wondrous Power, Ivory Goats", tracks: [
    track("Goat of Terror", minutes(180), "Cannot attack. While you ride it, a Hostile creature starting its turn within 30 feet saves DC 15 Wisdom. Reverts at 0 Hit Points or by Magic action while touching it."),
    track("Goat of Travail", minutes(180), "Revert on dismissal or zero HP."),
    track("Goat of Traveling", manual, "Spend a charge per started hour until empty, dismissed or at 0 Hit Points."),
    track("Fear", minutes(1), "End on dismount or reversion. Success grants immunity.", { conditions: conditions("frightened"), saves: repeat("wis", 15) }),
    track("Immunity", minutes(1440), "After successful save mark immunity to this particular effect."),
    track("Horn weapons", manual, "Removed horns are a +1 Lance and a +2 Longsword until the goat reverts."),
  ], sections: { "ivory goats (rare)": ["Goat of Terror", "Goat of Travail", "Goat of Traveling", "Fear", "Immunity"], "ivory goats (rare)/goat of terror": ["Goat of Terror", "Fear", "Immunity"], "ivory goats (rare)/goat of travail": ["Goat of Travail"], "ivory goats (rare)/goat of traveling": ["Goat of Traveling"] } },
  { name: "Figurine of Wondrous Power, Marble Elephant", tracks: [
    track("Companion", minutes(1440), "Reverts at 0 Hit Points or by a Magic action while touching it."),
  ], sections: { "marble elephant (rare)": ["Companion"] } },
  { name: "Figurine of Wondrous Power, Obsidian Steed", tracks: [
    track("Companion", minutes(1440), "Fights only to defend itself. Reverts at 0 Hit Points or by a Magic action while touching it. Each use has a 10 percent chance that it ignores orders."),
    track("Disobedient", minutes(1440), "Ignores orders, including to revert. Mounting it sends you both to Hades, where it reverts. It still reverts at 0 Hit Points."),
  ], sections: { "obsidian steed (very rare)": ["Companion"] } },
  { name: "Figurine of Wondrous Power, Onyx Dog", tracks: [
    track("Companion", minutes(360), "Intelligence 8, speaks Common, Blindsight 60 feet. Reverts at 0 Hit Points or by touch with a Magic action. Record reuse delay."),
  ], sections: { "onyx dog (rare)": ["Companion"] } },
  { name: "Figurine of Wondrous Power, Serpentine Owl", tracks: [
    track("Companion", minutes(480), "Telepathy with you at any range on the same plane. Reverts at 0 Hit Points or by Magic action while touching it."),
  ], sections: { "serpentine owl (rare)": ["Companion"] } },
  { name: "Figurine of Wondrous Power, Silver Raven", tracks: [
    track("Companion", minutes(720), "Revert on zero HP or touch dismissal. Record reuse delay."),
  ], spells: ["animal messenger"], guidance: "Use the raven as messenger.", sections: { "silver raven (uncommon)": ["Companion"] } },
  { name: "Fine gold chain set with a fire opal", excluded: mundane },
  { name: "Fire Opal", excluded: passive },
  { name: "Flour", excluded: mundane },
  { name: "Folding Boat", tracks: [
    track("Unfolded", manual, "Rowboat or Keelboat until the third command word, used with no creatures aboard. At 0 Hit Points the Folding Boat is destroyed."),
  ], skipped: ["first command word", "second command word", "third command word"] },
  { name: "Fragmentation Grenade", excluded: immediate },
  { name: "Garnet", excluded: passive },
  { name: "Gauntlets of Ogre Power", excluded: passive },
  { name: "Gem of Brightness", tracks: [
    track("First Command Word", manual, "Light ends on command or another function."),
    track("Second Command Word", minutes(1), "Single failed saver.", { conditions: conditions("blinded"), saves: repeat("con", 15) }),
    track("Third Command Word", minutes(1), "Apply only to failed savers in cone.", { conditions: conditions("blinded"), saves: repeat("con", 15) }),
  ], sections: { "first command word": ["First Command Word"], "second command word": ["Second Command Word"], "third command word": ["Third Command Word"] } },
  { name: "Gem of Seeing", tracks: [
    track("Truesight", minutes(10), "Truesight 120 feet only while you peer through the gem."),
  ] },
  { name: "Gilded royal coach or funeral barge", excluded: mundane },
  { name: "Ginger", excluded: mundane },
  { name: "Glamoured Studded Leather", tracks: [
    track("Disguise", manual, "End on reuse or doffing."),
  ] },
  { name: "Gloves of Missile Snaring", excluded: passive },
  { name: "Gloves of Swimming and Climbing", excluded: passive },
  { name: "Gloves of Thievery", excluded: passive },
  { name: "Goat", excluded: mundane },
  { name: "Goggles of Night", excluded: passive },
  { name: "Gold", excluded: mundane },
  { name: "Gold Bar (5-pound)", excluded: mundane },
  { name: "Gold birdcage with electrum filigree", excluded: mundane },
  { name: "Gold bracelet", excluded: mundane },
  { name: "Gold circlet set with four aquamarines", excluded: mundane },
  { name: "Gold comb shaped like a dragon with red garnets as eyes", excluded: mundane },
  { name: "Gold cup set with emeralds", excluded: mundane },
  { name: "Gold Dragon Scale Mail", excluded: passive },
  { name: "Gold idol", excluded: mundane },
  { name: "Gold jewelry box with platinum filigree", excluded: mundane },
  { name: "Gold locket with a painted portrait inside", excluded: mundane },
  { name: "Gold music box", excluded: mundane },
  { name: "Gold ring set with bloodstones", excluded: mundane },
  { name: "Gold statuette set with rubies", excluded: mundane },
  { name: "Green Dragon Scale Mail", excluded: passive },
  { name: "Grenade Launcher", excluded: passive },
  { name: "Gunpowder (keg)", excluded: immediate },
  { name: "Gunpowder (powder horn)", excluded: immediate },
  { name: "Hag Eye", tracks: [
    track("Coven Sensor", manual, "Track each concentrating hag separately on the same plane.", { concentration: true }),
  ], spells: ["darkvision", "see invisibility"], notes: { darkvision: "Target yourself only." }, sections: { "coven sensor": ["Coven Sensor"] }, skipped: ["creating a hag eye"] },
  { name: "Hand of Vecna", tracks: [
    track("Hand compulsion", minutes(480), "Each time you cast a spell from the hand, it casts Suggestion on you (DC 18 Wisdom, no Concentration), demanding an evil act. Apply on a failed save. Ends on completion, or if the source's side harms you.", { conditions: conditions("charmed") }),
  ], spells: ["finger of death", "sleep", "slow", "teleport"], dc: 18, sections: { "properties of the hand": ["finger of death", "sleep", "slow", "teleport", "Hand compulsion"], "properties of the hand/spellcasting": ["finger of death", "sleep", "slow", "teleport"] }, skipped: ["attuning to the hand", "destroying the eye and hand", "properties of the hand/great strength", "properties of the hand/icy touch", "random properties of the eye and hand"], notes: { "finger of death": "Then resolve the hand compulsion.", "sleep": "Then resolve the hand compulsion.", "slow": "Then resolve the hand compulsion.", "teleport": "Then resolve the hand compulsion." } },
  { name: "Handheld mirror set in a painted wooden frame", excluded: mundane },
  { name: "Hat of Disguise", spells: ["disguise self"], notes: { "disguise self": "Ends at once if the hat is removed." } },
  { name: "Hat of Many Spells", tracks: [
    track("Unknown Spell", manual, "Use the chosen Wizard spell on success. On mishap select the rolled outcome instead."),
    track("Stun", next("source", "end"), "You, the caster holding the hat, are affected even if not wearing it.", { conditions: conditions("stunned") }),
    track("Butterflies", minutes(1), "Track swarm location."),
    track("Sickness", minutes(60), "You, the caster holding the hat, are Poisoned for 1 hour, even if not wearing it.", { conditions: conditions("poisoned") }),
    track("Stone", next("source", "end"), "You, the caster holding the hat, are affected even if not wearing it.", { conditions: conditions("petrified") }),
    track("Creature", minutes(60), "Not under your control; it acts as it normally would. Remove at 0 Hit Points."),
    track("Portal", next("source", "end"), "Record destination and location."),
    track("Item", minutes(60), "Remove if consumed or destroyed."),
  ], spells: ["enlarge/reduce", "faerie fire", "fireball", "gust of wind", "invisibility", "lightning bolt", "phantasmal force", "polymorph", "stinking cloud"], guidance: "Use the rolled mishap.", notes: { "enlarge/reduce": "Enlarge on a 1, reduce on a 2.", invisibility: "Cast on yourself only." }, sections: { "unknown spell": ["Unknown Spell"] }, skipped: ["spellcasting focus"] },
  { name: "Hat of Vermin", tracks: [
    track("Summon", minutes(60), "Remove at zero HP. Creature is independent."),
  ] },
  { name: "Hat of Wizardry", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves with the item's casting values. Skip instantaneous results."),
  ], sections: { "unknown spell": ["Stored or chosen spell"] }, skipped: ["spellcasting focus"] },
  { name: "Headband of Intellect", excluded: passive },
  { name: "Helm of Brilliance", tracks: [
    track("Fire Opal Flames", manual, "The blazing weapon deals 1d6 extra Fire damage on a hit and sheds Bright Light 10 feet and Dim Light 10 feet more. End with a Bonus Action or by dropping or stowing it."),
  ], spells: ["daylight", "fireball", "prismatic spray", "wall of fire"], dc: 18, sections: { "fire opal flames": ["Fire Opal Flames"], "spells": ["daylight", "fireball", "prismatic spray", "wall of fire"] }, skipped: ["diamond light", "ruby resistance", "taking fire damage"] },
  { name: "Helm of Comprehending Languages", spells: ["comprehend languages"] },
  { name: "Helm of Telepathy", spells: ["detect thoughts", "suggestion"], dc: 13 },
  { name: "Helm of Teleportation", spells: ["teleport"] },
  { name: "Hematite", excluded: passive },
  { name: "Heward's Handy Haversack", tracks: [
    track("Air supply", manual, "Each pouch holds ten minutes of air, divided among the breathing creatures in that pouch. Start suffocation at expiry."),
  ] },
  { name: "Heward's Handy Spice Pouch", excluded: passive },
  { name: "Horn of Blasting", tracks: [
    track("Blast", minutes(1), "Only failed DC 15 Constitution saves.", { conditions: conditions("deafened") }),
  ] },
  { name: "Horn of Silent Alarm", excluded: passive },
  { name: "Horn of Valhalla, Brass", tracks: [
    track("Berserkers", minutes(60), "Meet the requirement or they attack you; otherwise Friendly and obedient. Immune to Charmed and Frightened. Remove at 0 Hit Points."),
  ] },
  { name: "Horn of Valhalla, Bronze", tracks: [
    track("Berserkers", minutes(60), "Meet the requirement or they attack you; otherwise Friendly and obedient. Immune to Charmed and Frightened. Remove at 0 Hit Points."),
  ] },
  { name: "Horn of Valhalla, Iron", tracks: [
    track("Berserkers", minutes(60), "Meet the requirement or they attack you; otherwise Friendly and obedient. Immune to Charmed and Frightened. Remove at 0 Hit Points."),
  ] },
  { name: "Horn of Valhalla, Silver", tracks: [
    track("Berserkers", minutes(60), "Two Friendly, obedient Berserkers; no requirement. Immune to Charmed and Frightened. Remove at 0 Hit Points."),
  ] },
  { name: "Horseshoes of a Zephyr", excluded: passive },
  { name: "Horseshoes of Speed", excluded: passive },
  { name: "Immovable Rod", tracks: [
    track("Fixed", manual, "Press the button to fix the rod. End on another press or more than 8,000 pounds of load. DC 30 Strength (Athletics) moves it up to 10 feet but it remains fixed."),
  ] },
  { name: "Instrument of Illusions", tracks: [
    track("Illusions", manual, "End display when playing stops."),
  ] },
  { name: "Instrument of Scribing", tracks: [
    track("Inscription", minutes(1440), "Remove when dispelled."),
  ] },
  { name: "Instrument of the Bards, Anstruth Harp", spells: ["cure wounds", "fly", "ice storm", "invisibility", "levitate", "protection from evil and good", "wall of thorns"] },
  { name: "Instrument of the Bards, Canaith Mandolin",
    spellModes: { "protection from energy": ["Lightning"] }, notes: { "protection from energy": "Lightning resistance only." },
    spells: ["cure wounds", "dispel magic", "fly", "invisibility", "levitate", "protection from energy", "protection from evil and good"] },
  { name: "Instrument of the Bards, Cli Lyre", spells: ["fly", "invisibility", "levitate", "protection from evil and good", "stone shape", "wall of fire", "wind wall"] },
  { name: "Instrument of the Bards, Doss Lute",
    spellModes: { "protection from energy": ["Fire"] }, notes: { "protection from energy": "Fire resistance only." },
    spells: ["animal friendship", "fly", "invisibility", "levitate", "protection from energy", "protection from evil and good", "protection from poison"] },
  { name: "Instrument of the Bards, Fochlucan Bandore", spells: ["entangle", "faerie fire", "fly", "invisibility", "levitate", "protection from evil and good", "shillelagh", "speak with animals"] },
  { name: "Instrument of the Bards, Mac-Fuirmidh Cittern", spells: ["barkskin", "cure wounds", "fly", "fog cloud", "invisibility", "levitate", "protection from evil and good"] },
  { name: "Instrument of the Bards, Ollamh Harp", spells: ["confusion", "control weather", "fire storm", "fly", "invisibility", "levitate", "protection from evil and good"] },
  { name: "Ioun Stone, Absorption", excluded: passive },
  { name: "Ioun Stone, Agility", excluded: passive },
  { name: "Ioun Stone, Awareness", excluded: passive },
  { name: "Ioun Stone, Fortitude", excluded: passive },
  { name: "Ioun Stone, Greater Absorption", excluded: passive },
  { name: "Ioun Stone, Insight", excluded: passive },
  { name: "Ioun Stone, Intellect", excluded: passive },
  { name: "Ioun Stone, Leadership", excluded: passive },
  { name: "Ioun Stone, Mastery", excluded: passive },
  { name: "Ioun Stone, Protection", excluded: passive },
  { name: "Ioun Stone, Regeneration", tracks: [
    track("Regeneration", minutes(60), "Restore 15 HP if above zero HP and restart while orbiting."),
  ] },
  { name: "Ioun Stone, Reserve", tracks: [
    track("Stored or chosen spell", manual, "Cast the stored spell at its stored slot level with the original caster's save DC, attack bonus and ability. You are otherwise the caster, including Concentration. Use that spell's preset. Skip instantaneous results."),
  ] },
  { name: "Ioun Stone, Strength", excluded: passive },
  { name: "Ioun Stone, Sustenance", excluded: passive },
  { name: "Iron", excluded: mundane },
  { name: "Iron Bands of Bilarro", tracks: [
    track("Bound", manual, "Restrained until you release it or an action with DC 20 Strength (Athletics) breaks the bands.", { conditions: conditions("restrained") }),
    track("Failed escape", minutes(1440), "This creature, captive or helper, automatically fails further attempts to break the bands."),
  ] },
  { name: "Iron Flask", tracks: [
    track("Captured", manual, "Record occupant until released. Prior prisoners have advantage against recapture."),
    track("Service", minutes(60), "Obeys you for 1 hour. Without orders, or ordered into likely death or imprisonment, it only defends itself."),
    track("Prior capture", manual, "Remember advantage on future saves against this flask."),
  ] },
  { name: "Jacinth", excluded: passive },
  { name: "Jade", excluded: passive },
  { name: "Jade game board with gold playing pieces", excluded: mundane },
  { name: "Jasper", excluded: passive },
  { name: "Javelin of Lightning", excluded: immediate, skipped: ["lightning bolt"] },
  { name: "Jet", excluded: passive },
  { name: "Jeweled anklet", excluded: mundane },
  { name: "Jeweled gold crown", excluded: mundane },
  { name: "Jeweled platinum ring", excluded: mundane },
  { name: "Keoghtom's Ointment", excluded: immediate },
  { name: "Lantern of Revealing", tracks: [
    track("Revealing light", minutes(360), "Bright Light 30 feet reveals Invisible creatures and objects. Lowering the hood leaves Dim Light 5 feet, which reveals nothing."),
  ] },
  { name: "Lapis Lazuli", excluded: passive },
  { name: "Linen (1 sq. yd.)", excluded: mundane },
  { name: "Lock of Trickery", excluded: passive },
  { name: "Lolth's Sting", tracks: [
    track("Poison", minutes(60), "Failed DC 13 Constitution.", { conditions: conditions("poisoned") }),
    track("Deep sleep", minutes(60), "Failure by five or more. Damage or shaking wakes without curing poison.", { conditions: conditions("poisoned", "unconscious") }),
  ] },
  { name: "Lute of Thunderous Thumping", excluded: passive, skipped: ["sing and swing"] },
  { name: "Mace of Disruption", tracks: [
    track("Survived destruction", next("source", "end"), "Successful save only.", { conditions: conditions("frightened") }),
  ], skipped: ["light"] },
  { name: "Mace of Smiting", excluded: passive },
  { name: "Mace of Terror", tracks: [
    track("Terror", minutes(1), "Must move as far from you as it can, with no Opportunity Attacks; only Dash or escaping restraint as its action, or Dodge if it can't move.", { conditions: conditions("frightened"), saves: repeat("wis", 15) }),
  ] },
  { name: "Malachite", excluded: passive },
  { name: "Malice", tracks: [
    track("Malice", minutes(60), "Blindness lasts while poisoned.", { conditions: conditions("poisoned", "blinded") }),
  ] },
  { name: "Mantle of Spell Resistance", excluded: passive },
  { name: "Manual of Bodily Health", excluded: passive },
  { name: "Manual of Clay Golems", excluded: passive },
  { name: "Manual of Flesh Golems", excluded: passive },
  { name: "Manual of Gainful Exercise", excluded: passive },
  { name: "Manual of Iron Golems", excluded: passive },
  { name: "Manual of Quickness of Action", excluded: passive },
  { name: "Manual of Stone Golems", excluded: passive },
  { name: "Medallion of Thoughts", spells: ["detect thoughts"], dc: 13 },
  { name: "Midnight Tears", tracks: [
    track("Latent poison", manual, "At midnight resolve DC 17 Constitution. Any effect that ends the Poisoned condition before then neutralizes it."),
  ] },
  { name: "Mirror of Life Trapping", tracks: [
    track("Trapped", manual, "Held in a cell until freed, the mirror shatters or planar travel escapes it. A thirteenth capture frees one at random."),
    track("Activated", manual, "Until the command word is repeated, a creature other than you seeing its reflection within 30 feet saves DC 15 Charisma (Advantage if it knows the mirror; Constructs succeed)."),
  ] },
  { name: "Moonstone", excluded: passive },
  { name: "Moss Agate", excluded: passive },
  { name: "Mystery Key", excluded: passive },
  { name: "Nature's Mantle", excluded: passive },
  { name: "Necklace of Adaptation", excluded: passive },
  { name: "Necklace of Fireballs", spells: ["fireball"], dc: 15 },
  { name: "Necklace of Prayer Beads", spells: ["bless", "cure wounds", "greater restoration", "guardian of faith", "shining smite", "wind walk"], guidance: "Cast the selected bead as a Bonus Action while wearing the necklace." },
  { name: "Necklace string of small pink pearls", excluded: mundane },
  { name: "Nolzur's Marvelous Pigments", tracks: [
    track("Painting", minutes(10), "Losing Concentration or leaving the 20-foot cube before finishing erases the work and wastes the pot.", { concentration: true }),
  ] },
  { name: "Obsidian", excluded: passive },
  { name: "Obsidian statuette with gold fittings and inlay", excluded: mundane },
  { name: "Oil of Etherealness", tracks: [
    track("Ethereal", minutes(60), "After coating, track planar movement and return."),
  ] },
  { name: "Oil of Sharpness", excluded: passive },
  { name: "Oil of Slipperiness", tracks: [
    track("Freedom of Movement", minutes(480), "Apply to coated creature after ten minutes."),
    track("Grease", minutes(480), "Mark slippery square. Check falls on entry and turn end."),
    track("Fall", manual, "Apply only after failed save. Clear on standing.", { conditions: conditions("prone") }),
  ] },
  { name: "Oil of Taggit", tracks: [
    track("Sleep", minutes(1440), "Damage wakes without curing poison.", { conditions: conditions("poisoned", "unconscious") }),
  ] },
  { name: "Old masterpiece painting", excluded: mundane },
  { name: "Onyx", excluded: passive },
  { name: "Opal", excluded: passive },
  { name: "Orb of Direction", excluded: passive },
  { name: "Orb of Dragonkind", tracks: [
    track("Control lost", manual, "On a failed DC 15 Charisma save, you cannot voluntarily end attunement. End the charm when attunement ends.", { conditions: conditions("charmed") }),
    track("Suggestion", minutes(480), "While you are charmed, the orb casts Suggestion on you (DC 18 Wisdom). End on completion, harm from the orb or its allies, or loss of the orb's concentration.", { concentration: true, conditions: conditions("charmed") }),
    track("Call Dragons", manual, "Nondeity chromatic dragons within 40 miles must come by the most direct route."),
    track("Control", manual, "On a successful DC 15 Charisma save you control the orb until your attunement ends, allowing its spells and Call Dragons."),
  ], spells: ["daylight", "death ward", "detect magic", "scrying"], dc: 18, sections: { "call dragons": ["Call Dragons"], "spells": ["daylight", "death ward", "detect magic", "scrying"] }, skipped: ["destroying an orb", "random properties"], noDc: ["daylight", "death ward", "detect magic"] },
  { name: "Orb of Time", excluded: passive },
  { name: "Ox", excluded: mundane },
  { name: "Painted gold war mask", excluded: mundane },
  { name: "Pair of engraved bone dice", excluded: mundane },
  { name: "Pale Tincture", tracks: [
    track("Tincture", manual, "Block healing of poison damage. Repeat DC 16 Constitution daily for seven successes. Deal 1d6 poison on failure.", { conditions: conditions("poisoned") }),
  ] },
  { name: "Pearl", excluded: passive },
  { name: "Pearl of Power", excluded: immediate },
  { name: "Pepper", excluded: mundane },
  { name: "Perfume of Bewitching", tracks: [
    track("Perfume", minutes(60), "Advantage on Deception and Persuasion checks to influence a creature within 5 feet of you."),
  ] },
  { name: "Periapt of Health", excluded: passive },
  { name: "Periapt of Proof against Poison", excluded: passive },
  { name: "Periapt of Wound Closure", excluded: passive, skipped: ["life preservation", "natural healing boost"] },
  { name: "Peridot", excluded: passive },
  { name: "Philter of Love", tracks: [
    track("First sight", minutes(10), "Watch for first creature seen. Start charm separately."),
    track("Charm", minutes(60), "Record creature seen.", { conditions: conditions("charmed") }),
  ] },
  { name: "Pig", excluded: mundane },
  { name: "Pipe of Smoke Monsters", excluded: passive },
  { name: "Pipes of Haunting", tracks: [
    track("Fear", minutes(1), "Start immunity on success.", { conditions: conditions("frightened"), saves: repeat("wis", 15) }),
    track("Immunity", minutes(1440), "After successful save mark immunity to this particular effect."),
  ] },
  { name: "Pipes of the Sewers", tracks: [
    track("Control", manual, "Keep playing each round. A successful DC 15 Wisdom save, or starting a turn beyond 30 feet of you, gives the swarm a day of immunity."),
    track("Immunity", minutes(1440), "After successful save mark immunity to this particular effect."),
  ] },
  { name: "Platinum", excluded: mundane },
  { name: "Platinum bracelet set with an emerald", excluded: mundane },
  { name: "Pole of Angling", tracks: [
    track("Fishing pole", manual, "Fishing pole until a Magic action reverts it."),
  ] },
  { name: "Pole of Collapsing", tracks: [
    track("Collapsed", manual, "One-foot rod until a Magic action extends it as space permits."),
  ] },
  { name: "Portable Hole", tracks: [
    track("Air supply", manual, "While folded, divide one hour of air among the breathing creatures inside. Start suffocation at expiry."),
    track("Open hole", manual, "A 10-foot-deep hole until folded. Creatures can climb out."),
    track("Folded confinement", manual, "Trapped inside until the hole is unfolded, even without needing air. An action and a DC 10 Strength (Athletics) check forces a way out."),
  ] },
  { name: "Pot of Awakening", tracks: [
    track("Awakening", minutes(43200), "Keep planted until awakening."),
  ] },
  { name: "Potion of Acid Resistance", tracks: [
    track("Resistance", minutes(60), "Resist the named damage type."),
  ] },
  { name: "Potion of Animal Friendship", tracks: [
    track("Animal Friendship", minutes(1440), "Level three, DC 13 Wisdom. Track failed beasts and break on harm.", { conditions: conditions("charmed") }),
  ] },
  { name: "Potion of Clairvoyance", tracks: [
    track("Clairvoyance", minutes(10), "Choose sensor location and sense."),
  ] },
  { name: "Potion of Climbing", tracks: [
    track("Climbing", minutes(60), "Climb at Speed with climbing advantage."),
  ] },
  { name: "Potion of Cloud Giant Strength", tracks: [
    track("Giant Strength", minutes(60), "Strength 27 if higher than your own. Restore it at expiry."),
  ] },
  { name: "Potion of Cold Resistance", tracks: [
    track("Resistance", minutes(60), "Resist the named damage type."),
  ] },
  { name: "Potion of Comprehension", tracks: [
    track("Comprehension", minutes(60), "Apply Comprehend Languages."),
  ] },
  { name: "Potion of Diminution", tracks: [
    track("Reduce", manual, "Roll 1d4 hours. Reduced size and damage, and Disadvantage on Strength checks and saves."),
  ] },
  { name: "Potion of Fire Breath", tracks: [
    track("Fire breath", minutes(60), "End after three breaths. Resolve DC 13 Dexterity per use."),
  ] },
  { name: "Potion of Fire Giant Strength", tracks: [
    track("Giant Strength", minutes(60), "Strength 25 if higher than your own. Restore it at expiry."),
  ] },
  { name: "Potion of Fire Resistance", tracks: [
    track("Resistance", minutes(60), "Resist the named damage type."),
  ] },
  { name: "Potion of Flying", tracks: [
    track("Flight", minutes(60), "Fly Speed equal to your Speed, with hover. At expiry you fall unless something else holds you aloft."),
  ] },
  { name: "Potion of Force Resistance", tracks: [
    track("Resistance", minutes(60), "Resist the named damage type."),
  ] },
  { name: "Potion of Frost Giant Strength", tracks: [
    track("Giant Strength", minutes(60), "Strength 23 if higher than your own. Restore it at expiry."),
  ] },
  { name: "Potion of Gaseous Form", tracks: [
    track("Gaseous Form", minutes(60), "Track gaseous restrictions until dismissed."),
  ] },
  { name: "Potion of Greater Healing", excluded: immediate },
  { name: "Potion of Greater Invisibility", tracks: [
    track("Greater invisibility", minutes(60), "Keep through attacks and spells.", { conditions: conditions("invisible") }),
  ] },
  { name: "Potion of Growth", tracks: [
    track("Enlarge", minutes(10), "Increased size and damage, and Advantage on Strength checks and saves."),
  ] },
  { name: "Potion of Healing", excluded: immediate },
  { name: "Potion of Heroism", tracks: [
    track("Heroism", minutes(60), "Grant 10 temporary HP and Bless. Remove remaining temporary HP at expiry."),
  ] },
  { name: "Potion of Hill Giant Strength", tracks: [
    track("Giant Strength", minutes(60), "Strength 21 if higher than your own. Restore it at expiry."),
  ] },
  { name: "Potion of Invisibility", tracks: [
    track("Invisibility", minutes(60), "End on attack roll, damage dealt or spellcasting.", { conditions: conditions("invisible") }),
  ] },
  { name: "Potion of Invulnerability", tracks: [
    track("Invulnerability", minutes(1), "Resist all damage."),
  ] },
  { name: "Potion of Lightning Resistance", tracks: [
    track("Resistance", minutes(60), "Resist the named damage type."),
  ] },
  { name: "Potion of Longevity", excluded: immediate },
  { name: "Potion of Mind Reading", tracks: [
    track("Mind Reading", minutes(10), "Use Detect Thoughts with DC 13."),
  ] },
  { name: "Potion of Necrotic Resistance", tracks: [
    track("Resistance", minutes(60), "Resist the named damage type."),
  ] },
  { name: "Potion of Poison", tracks: [
    track("Poison", minutes(60), "Resolve damage immediately. Apply only on failed DC 13 Constitution.", { conditions: conditions("poisoned") }),
  ] },
  { name: "Potion of Poison Resistance", tracks: [
    track("Resistance", minutes(60), "Resist the named damage type."),
  ] },
  { name: "Potion of Psychic Resistance", tracks: [
    track("Resistance", minutes(60), "Resist the named damage type."),
  ] },
  { name: "Potion of Pugilism", tracks: [
    track("Pugilism", minutes(10), "Add 1d6 Force on unarmed hits."),
  ] },
  { name: "Potion of Radiant Resistance", tracks: [
    track("Resistance", minutes(60), "Resist the named damage type."),
  ] },
  { name: "Potion of Speed", tracks: [
    track("Speed", minutes(1), "Apply Haste bonuses and extra action. End cleanly without lethargy.", { extraAction: true }),
  ] },
  { name: "Potion of Stone Giant Strength", tracks: [
    track("Giant Strength", minutes(60), "Strength 23 if higher than your own. Restore it at expiry."),
  ] },
  { name: "Potion of Storm Giant Strength", tracks: [
    track("Giant Strength", minutes(60), "Strength 29 if higher than your own. Restore it at expiry."),
  ] },
  { name: "Potion of Superior Healing", excluded: immediate },
  { name: "Potion of Supreme Healing", excluded: immediate },
  { name: "Potion of Thunder Resistance", tracks: [
    track("Resistance", minutes(60), "Resist the named damage type."),
  ] },
  { name: "Potion of Vitality", tracks: [
    track("Vitality", minutes(1440), "After immediate cures maximize recovery from Hit Dice."),
  ] },
  { name: "Potion of Water Breathing", tracks: [
    track("Water breathing", minutes(1440), "Allow underwater breathing."),
  ] },
  { name: "Prosthetic Limb", excluded: passive },
  { name: "Purple Worm Poison", excluded: immediate },
  { name: "Quaal's Feather Token, Anchor", tracks: [
    track("Anchor", minutes(1440), "The vessel can't be moved. Touching the token to it again ends the effect and the token disappears."),
  ] },
  { name: "Quaal's Feather Token, Bird", tracks: [
    track("Bird", manual, "Roc statistics but cannot attack; obeys simple commands. Ends at its daily flight limit, 0 Hit Points or Magic action dismissal."),
  ] },
  { name: "Quaal's Feather Token, Fan", tracks: [
    track("Fan", minutes(480), "One ship gains 5 miles per hour until expiry or Magic action dismissal."),
  ] },
  { name: "Quaal's Feather Token, Swan Boat", tracks: [
    track("Boat", minutes(1440), "Track vessel until dismissal."),
  ] },
  { name: "Quaal's Feather Token, Tree", excluded: immediate },
  { name: "Quaal's Feather Token, Whip", tracks: [
    track("Whip", minutes(60), "Bonus Action attacks. A Magic action dismisses it. It ends if you die or are Incapacitated.", { endsWhen: ["sourceDead", "sourceIncapacitated"] }),
  ] },
  { name: "Quarterstaff of the Acrobat", tracks: [
    track("Green light", manual, "Dim Light 10 feet until extinguished with a Bonus Action."),
    track("Form", manual, "Bonus Action changes rod, pole or staff. Acrobatics Advantage in staff or pole form; deflection and throwing only as a staff."),
  ], skipped: ["acrobatic assist (quarterstaff and 10-foot pole forms only)", "attack deflection (quarterstaff form only)", "ranged weapon (quarterstaff form only)"] },
  { name: "Quartz", excluded: passive },
  { name: "Quiver of Ehlonna", excluded: passive },
  { name: "Red Dragon Scale Mail", excluded: passive },
  { name: "Rhodochrosite", excluded: passive },
  { name: "Ring of Acid Resistance", excluded: passive },
  { name: "Ring of Animal Influence", spells: ["animal friendship", "fear", "speak with animals"], dc: 13, notes: { fear: "Affects Beasts only." } },
  { name: "Ring of Cold Resistance", excluded: passive },
  { name: "Ring of Djinni Summoning", tracks: [
    track("Djinni", minutes(60), "Remove at 0 Hit Points. If it dies the ring becomes nonmagical; otherwise record the resummoning delay.", { concentration: true }),
    track("Cooldown", minutes(1440), "Track time until next summons."),
  ] },
  { name: "Ring of Elemental Command (Air)", tracks: [
    track("Elemental Compulsion", next("source", "start"), "After failed DC 18 Wisdom choose movement and action.", { conditions: conditions("charmed") }),
  ], spells: ["chain lightning", "feather fall", "gust of wind", "wind wall"], dc: 18, sections: { "elemental compulsion": ["Elemental Compulsion"], "spellcasting": ["chain lightning", "feather fall", "gust of wind", "wind wall"] }, skipped: ["elemental bane", "elemental focus", "elemental focus/air"] },
  { name: "Ring of Elemental Command (Earth)", tracks: [
    track("Elemental Compulsion", next("source", "start"), "After failed DC 18 Wisdom choose movement and action.", { conditions: conditions("charmed") }),
  ], spells: ["earthquake", "stone shape", "stoneskin", "wall of stone"], dc: 18, sections: { "elemental compulsion": ["Elemental Compulsion"], "spellcasting": ["earthquake", "stone shape", "stoneskin", "wall of stone"] }, skipped: ["elemental bane", "elemental focus", "elemental focus/earth"] },
  { name: "Ring of Elemental Command (Fire)", tracks: [
    track("Elemental Compulsion", next("source", "start"), "After failed DC 18 Wisdom choose movement and action.", { conditions: conditions("charmed") }),
  ], spells: ["burning hands", "fire storm", "fireball", "wall of fire"], dc: 18, sections: { "elemental compulsion": ["Elemental Compulsion"], "spellcasting": ["burning hands", "fire storm", "fireball", "wall of fire"] }, skipped: ["elemental bane", "elemental focus", "elemental focus/fire"] },
  { name: "Ring of Elemental Command (Water)", tracks: [
    track("Elemental Compulsion", next("source", "start"), "After failed DC 18 Wisdom choose movement and action.", { conditions: conditions("charmed") }),
  ], spells: ["create or destroy water", "ice storm", "tsunami", "wall of ice", "water walk"], dc: 18, sections: { "elemental compulsion": ["Elemental Compulsion"], "spellcasting": ["create or destroy water", "ice storm", "tsunami", "wall of ice", "water walk"] }, skipped: ["elemental bane", "elemental focus", "elemental focus/water"] },
  { name: "Ring of Evasion", excluded: passive },
  { name: "Ring of Feather Falling", excluded: passive },
  { name: "Ring of Fire Resistance", excluded: passive },
  { name: "Ring of Force Resistance", excluded: passive },
  { name: "Ring of Free Action", excluded: passive },
  { name: "Ring of Invisibility", tracks: [
    track("Invisibility", manual, "End on ring removal or dismissal.", { conditions: conditions("invisible") }),
  ] },
  { name: "Ring of Jumping", spells: ["jump"], notes: { jump: "Target yourself only." } },
  { name: "Ring of Lightning Resistance", excluded: passive },
  { name: "Ring of Mind Shielding", tracks: [
    track("Soul", manual, "Only one soul at a time. It can speak telepathically with any wearer, who can't block it. It may depart for the afterlife."),
    track("Imperceptible", manual, "Ring can't be perceived until a Magic action, removing it or your death.", { endsWhen: ["sourceDead"] }),
  ] },
  { name: "Ring of Necrotic Resistance", excluded: passive },
  { name: "Ring of Poison Resistance", excluded: passive },
  { name: "Ring of Protection", excluded: passive },
  { name: "Ring of Psychic Resistance", excluded: passive },
  { name: "Ring of Radiant Resistance", excluded: passive },
  { name: "Ring of Regeneration", tracks: [
    track("Regeneration", minutes(10), "Regain 1d6 HP if above zero and restart while worn."),
    track("Regrowth", manual, "Roll 1d6 plus one days. Check that HP stays positive."),
  ] },
  { name: "Ring of Shooting Stars", tracks: [
    track("Lightning Spheres", minutes(1), "A sphere discharges at the first creature other than you within 5 feet without Total Cover: DC 15 Dexterity, half on success. 1 to 4 spheres created: 4d12, 5d4, 2d6 or 2d4 Lightning.", { concentration: true }),
  ], spells: ["dancing lights", "faerie fire", "light"], sections: { "faerie fire": ["faerie fire"], "lightning spheres": ["Lightning Spheres"] }, skipped: ["shooting stars"] },
  { name: "Ring of Spell Storing", tracks: [
    track("Stored or chosen spell", manual, "Cast the stored spell at its stored slot level with the original caster's save DC, attack bonus and ability. You are otherwise the caster, including Concentration. Use that spell's preset. Skip instantaneous results."),
  ] },
  { name: "Ring of Spell Turning", excluded: passive },
  { name: "Ring of Swimming", excluded: passive },
  { name: "Ring of Telekinesis", spells: ["telekinesis"] },
  { name: "Ring of the Ram", excluded: passive },
  { name: "Ring of Three Wishes", spells: ["wish"] },
  { name: "Ring of Thunder Resistance", excluded: passive },
  { name: "Ring of Warmth", excluded: passive },
  { name: "Ring of Water Walking", spells: ["water walk"], guidance: "Target the wearer only.", narrowed: { "water walk": "You walk on liquids; a Bonus Action passes into or out of them. A fall goes through the surface. Lava still burns." } },
  { name: "Ring of X-ray Vision", tracks: [
    track("Vision", minutes(1), "See through solid objects within 30 feet: up to 1 foot of stone, 1 inch of common metal or 3 feet of wood or dirt. Thicker material or a thin sheet of lead blocks it."),
    track("Repeat risk", manual, "Clear at long rest."),
    track("Exhaustion", manual, "A failed DC 15 Constitution save on reusing the ring before a Long Rest gives 1 Exhaustion level."),
  ] },
  { name: "Rival Coin", tracks: [
    track("Heads", next("target", "end"), "Disadvantage on next attack after failed save. Remove when spent."),
  ], sections: { "heads": ["Heads"] }, skipped: ["tails"] },
  { name: "Robe of Eyes", tracks: [
    track("Light", minutes(1), "Light on robe.", { conditions: conditions("blinded"), saves: repeat("con", 11) }),
    track("Daylight", minutes(1), "Daylight nearby.", { conditions: conditions("blinded"), saves: repeat("con", 15) }),
  ], sections: { "drawbacks": ["Light", "Daylight"] }, skipped: ["all-around vision", "special senses"] },
  { name: "Robe of Scintillating Colors", tracks: [
    track("Dazzling hues", next("source", "end"), "Creatures that can see you attack you with Disadvantage. When activated, those in Bright Light that see you save DC 15 Wisdom or are Stunned."),
    track("Failed save", next("source", "end"), "End with robe display.", { conditions: conditions("stunned") }),
  ] },
  { name: "Robe of Stars", tracks: [
    track("Astral travel", manual, "Record departure and return action."),
  ] },
  { name: "Robe of the Archmagi", excluded: passive, skipped: ["armor", "magic resistance", "war mage"] },
  { name: "Robe of Useful Items", excluded: passive },
  { name: "Rod of Absorption", excluded: passive },
  { name: "Rod of Alertness", tracks: [
    track("Protective Aura", minutes(10), "In its 60-foot Bright Light, you and allies gain +1 AC and saves and sense Invisible creatures there. Ends if a Magic action pulls the rod out."),
  ], spells: ["detect evil and good", "detect magic", "detect poison and disease", "see invisibility"], sections: { "protective aura": ["Protective Aura"], "spells": ["detect evil and good", "detect magic", "detect poison and disease", "see invisibility"] }, skipped: ["alertness"] },
  { name: "Rod of Lordly Might", tracks: [
    track("Buttons", manual, "Record the form until the button or another is pushed. The pole reverts above 4,000 pounds or without solid anchoring."),
    track("Paralyze", minutes(1), "On failed Constitution.", { conditions: conditions("paralyzed"), saves: repeat("con", 17) }),
    track("Terrify", minutes(1), "On failed Wisdom.", { conditions: conditions("frightened"), saves: repeat("wis", 17) }),
  ], sections: { "buttons": ["Buttons"], "buttons/button 1": ["Buttons"], "buttons/button 2": ["Buttons"], "buttons/button 3": ["Buttons"], "buttons/button 4": ["Buttons"], "buttons/button 5": ["Buttons"], "buttons/button 6": ["Buttons"], "paralyze": ["Paralyze"], "terrify": ["Terrify"] }, skipped: ["drain life"] },
  { name: "Rod of Resurrection", spells: ["heal", "resurrection"] },
  { name: "Rod of Rulership", tracks: [
    track("Rule", minutes(480), "Regards you as its trusted leader. Ends for a target harmed by you or your allies or ordered against its nature.", { conditions: conditions("charmed") }),
  ] },
  { name: "Rod of Security", tracks: [
    track("Refuge", manual, "Stay up to 200 days divided by the creatures present, rounded down. A Magic action returns everyone early. Track hourly healing."),
  ] },
  { name: "Rope of Climbing", tracks: [
    track("Climb", manual, "Moves 10 feet when first commanded and at the start of each of your later turns, until it arrives or you stop it."),
    track("Knotted", manual, "50 feet long, with Advantage on checks to climb it, until you unknot it."),
  ] },
  { name: "Rope of Entanglement", tracks: [
    track("Entangle", manual, "Escape: action, DC 15 Strength (Athletics) or Dexterity (Acrobatics). Release by letting go or with a Bonus Action.", { conditions: conditions("restrained") }),
  ] },
  { name: "Rope of Mending", excluded: passive },
  { name: "Ruby", excluded: passive },
  { name: "Ruby of the War Mage", excluded: passive },
  { name: "Saddle of the Cavalier", excluded: passive },
  { name: "Saffron", excluded: mundane },
  { name: "Salt", excluded: mundane },
  { name: "Sardonyx", excluded: passive },
  { name: "Scarab of Protection", excluded: passive, skipped: ["defense", "preservation", "spell resistance"] },
  { name: "Scimitar of Speed", excluded: passive },
  { name: "Scroll of Protection (Aberrations)", tracks: [
    track("Protection", minutes(5), "Aberrations can't enter or affect anything inside the 5-foot Emanation. Ends if your movement would put one inside. A creature within 5 feet can use a Magic action: a DC 15 Charisma save ignores the ward."),
  ] },
  { name: "Scroll of Protection (Beasts)", tracks: [
    track("Protection", minutes(5), "Beasts can't enter or affect anything inside the 5-foot Emanation. Ends if your movement would put one inside. A creature within 5 feet can use a Magic action: a DC 15 Charisma save ignores the ward."),
  ] },
  { name: "Scroll of Protection (Celestials)", tracks: [
    track("Protection", minutes(5), "Celestials can't enter or affect anything inside the 5-foot Emanation. Ends if your movement would put one inside. A creature within 5 feet can use a Magic action: a DC 15 Charisma save ignores the ward."),
  ] },
  { name: "Scroll of Protection (Constructs)", tracks: [
    track("Protection", minutes(5), "Constructs can't enter or affect anything inside the 5-foot Emanation. Ends if your movement would put one inside. A creature within 5 feet can use a Magic action: a DC 15 Charisma save ignores the ward."),
  ] },
  { name: "Scroll of Protection (Dragons)", tracks: [
    track("Protection", minutes(5), "Dragons can't enter or affect anything inside the 5-foot Emanation. Ends if your movement would put one inside. A creature within 5 feet can use a Magic action: a DC 15 Charisma save ignores the ward."),
  ] },
  { name: "Scroll of Protection (Elementals)", tracks: [
    track("Protection", minutes(5), "Elementals can't enter or affect anything inside the 5-foot Emanation. Ends if your movement would put one inside. A creature within 5 feet can use a Magic action: a DC 15 Charisma save ignores the ward."),
  ] },
  { name: "Scroll of Protection (Fey)", tracks: [
    track("Protection", minutes(5), "Fey can't enter or affect anything inside the 5-foot Emanation. Ends if your movement would put one inside. A creature within 5 feet can use a Magic action: a DC 15 Charisma save ignores the ward."),
  ] },
  { name: "Scroll of Protection (Fiends)", tracks: [
    track("Protection", minutes(5), "Fiends can't enter or affect anything inside the 5-foot Emanation. Ends if your movement would put one inside. A creature within 5 feet can use a Magic action: a DC 15 Charisma save ignores the ward."),
  ] },
  { name: "Scroll of Protection (Giants)", tracks: [
    track("Protection", minutes(5), "Giants can't enter or affect anything inside the 5-foot Emanation. Ends if your movement would put one inside. A creature within 5 feet can use a Magic action: a DC 15 Charisma save ignores the ward."),
  ] },
  { name: "Scroll of Protection (Humanoids)", tracks: [
    track("Protection", minutes(5), "Humanoids can't enter or affect anything inside the 5-foot Emanation. Ends if your movement would put one inside. A creature within 5 feet can use a Magic action: a DC 15 Charisma save ignores the ward."),
  ] },
  { name: "Scroll of Protection (Monstrosities)", tracks: [
    track("Protection", minutes(5), "Monstrosities can't enter or affect anything inside the 5-foot Emanation. Ends if your movement would put one inside. A creature within 5 feet can use a Magic action: a DC 15 Charisma save ignores the ward."),
  ] },
  { name: "Scroll of Protection (Oozes)", tracks: [
    track("Protection", minutes(5), "Oozes can't enter or affect anything inside the 5-foot Emanation. Ends if your movement would put one inside. A creature within 5 feet can use a Magic action: a DC 15 Charisma save ignores the ward."),
  ] },
  { name: "Scroll of Protection (Plants)", tracks: [
    track("Protection", minutes(5), "Plants can't enter or affect anything inside the 5-foot Emanation. Ends if your movement would put one inside. A creature within 5 feet can use a Magic action: a DC 15 Charisma save ignores the ward."),
  ] },
  { name: "Scroll of Protection (Undead)", tracks: [
    track("Protection", minutes(5), "Undead can't enter or affect anything inside the 5-foot Emanation. Ends if your movement would put one inside. A creature within 5 feet can use a Magic action: a DC 15 Charisma save ignores the ward."),
  ] },
  { name: "Scroll of Titan Summoning (Animal Lord)", tracks: [
    track("Titan", manual, "Track hostile titan until zero HP."),
  ] },
  { name: "Scroll of Titan Summoning (Blob of Annihilation)", tracks: [
    track("Titan", manual, "Track hostile titan until zero HP."),
  ] },
  { name: "Scroll of Titan Summoning (Colossus)", tracks: [
    track("Titan", manual, "Track hostile titan until zero HP."),
  ] },
  { name: "Scroll of Titan Summoning (Elemental Cataclysm)", tracks: [
    track("Titan", manual, "Track hostile titan until zero HP."),
  ] },
  { name: "Scroll of Titan Summoning (Empyrean)", tracks: [
    track("Titan", manual, "Track hostile titan until zero HP."),
  ] },
  { name: "Scroll of Titan Summoning (Kraken)", tracks: [
    track("Titan", manual, "Track hostile titan until zero HP."),
  ] },
  { name: "Scroll of Titan Summoning (Tarrasque)", tracks: [
    track("Titan", manual, "Track hostile titan until zero HP."),
  ] },
  { name: "Sending Stones", spells: ["sending"], notes: { sending: "The target is the bearer of the paired stone. No bearer, no casting." } },
  { name: "Sentinel Shield", excluded: passive },
  { name: "Serpent Venom", excluded: immediate },
  { name: "Set of gold nesting dolls", excluded: mundane },
  { name: "Sheep", excluded: mundane },
  { name: "Shield of Expression", excluded: passive },
  { name: "Shield of Missile Attraction", tracks: [
    track("Curse", manual, "Ranged weapon attacks aimed at creatures within 10 feet of you target you instead, even without the shield."),
  ], sections: { "curse": ["Curse"] } },
  { name: "Shield of the Cavalier", tracks: [
    track("Protective Field", minutes(1), "Immobile 5-foot Emanation: the triggering attack or effect does nothing inside. Nothing passes in or out, and no damage crosses either way.", { concentration: true }),
    track("Forceful Bash", manual, "When knocked down clear on standing.", { conditions: conditions("prone") }),
  ], sections: { "forceful bash": ["Forceful Bash"], "protective field": ["Protective Field"] } },
  { name: "Silk", excluded: mundane },
  { name: "Silk vestments with gold embroidery", excluded: mundane },
  { name: "Silver", excluded: mundane },
  { name: "Silver and gold brooch", excluded: mundane },
  { name: "Silver Bar (2-pound)", excluded: mundane },
  { name: "Silver Bar (5-pound)", excluded: mundane },
  { name: "Silver chalice set with moonstones", excluded: mundane },
  { name: "Silver Dragon Scale Mail", excluded: passive },
  { name: "Silver ewer", excluded: mundane },
  { name: "Silver necklace with a gemstone pendant", excluded: mundane },
  { name: "Slippers of Spider Climbing", excluded: passive },
  { name: "Smoke Grenade", tracks: [
    track("Smoke", minutes(1), "20-foot-radius Sphere is Heavily Obscured. A strong wind disperses it."),
  ] },
  { name: "Sovereign Glue", tracks: [
    track("Bond", minutes(1), "Track setting time before permanent adhesion."),
    track("Set bond", manual, "Permanent once set. Only Universal Solvent, Oil of Etherealness or Wish breaks it."),
  ] },
  { name: "Spell Scroll (Cantrip)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13 with +5 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Spell Scroll (Level 1)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13 with +5 spell attacks. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spell Scroll (Level 2)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13 with +5 spell attacks. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spell Scroll (Level 3)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 15 with +7 spell attacks. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spell Scroll (Level 4)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 15 with +7 spell attacks. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spell Scroll (Level 5)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 17 with +9 spell attacks. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spell Scroll (Level 6)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 17 with +9 spell attacks. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spell Scroll (Level 7)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 18 with +10 spell attacks. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spell Scroll (Level 8)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 18 with +10 spell attacks. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spell Scroll (Level 9)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 19 with +11 spell attacks. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spellguard Shield", excluded: passive },
  { name: "Sphere of Annihilation", tracks: [
    track("Controlling the Sphere", next("source", "start"), "Control until the start of your next turn. Clear any other creature's control when this check succeeds."),
  ], sections: { "controlling the sphere": ["Controlling the Sphere"] }, skipped: ["sphere interactions"] },
  { name: "Spinel", excluded: passive },
  { name: "Spirit Board", spells: ["augury", "commune"] },
  { name: "Staff of Adornment", tracks: [
    track("Floating objects", manual, "Up to three objects float until removed, or all fall when the staff leaves your possession."),
  ] },
  { name: "Staff of Birdcalls", excluded: passive, skipped: ["regaining charges"] },
  { name: "Staff of Charming", spells: ["charm person", "command", "comprehend languages"], sections: { "cast spell": ["charm person", "command", "comprehend languages"] }, skipped: ["reflect enchantment", "regaining charges", "resist enchantment"] },
  { name: "Staff of Fire", spells: ["burning hands", "fireball", "wall of fire"], sections: { "spells": ["burning hands", "fireball", "wall of fire"] }, skipped: ["regaining charges"] },
  { name: "Staff of Flowers", excluded: passive, skipped: ["regaining charges"] },
  { name: "Staff of Frost", spells: ["cone of cold", "fog cloud", "ice storm", "wall of ice"], sections: { "spells": ["cone of cold", "fog cloud", "ice storm", "wall of ice"] }, skipped: ["regaining charges"] },
  { name: "Staff of Healing", spells: ["cure wounds", "lesser restoration", "mass cure wounds"], skipped: ["regaining charges"] },
  { name: "Staff of Power", spells: ["cone of cold", "fireball", "globe of invulnerability", "hold monster", "levitate", "lightning bolt", "magic missile", "ray of enfeeblement", "wall of force"], sections: { "spells": ["cone of cold", "fireball", "globe of invulnerability", "hold monster", "levitate", "lightning bolt", "magic missile", "ray of enfeeblement", "wall of force"] }, skipped: ["regaining charges", "retributive strike"] },
  { name: "Staff of Striking", excluded: passive, skipped: ["regaining charges"] },
  { name: "Staff of Swarming Insects", tracks: [
    track("Insect Cloud", minutes(10), "30-foot Emanation is Heavily Obscured for others. A strong wind disperses it and ends the effect."),
  ], spells: ["giant insect", "insect plague"], castLevel: { "giant insect": 4 }, sections: { "insect cloud": ["Insect Cloud"], "spells": ["giant insect", "insect plague"] }, skipped: ["regaining charges"] },
  { name: "Staff of the Adder", tracks: [
    track("Adder", minutes(1), "Snake head attacks while animate. AC 15, HP 20, immune to Poison and Psychic. At 0 HP the staff is destroyed. Reverting by Bonus Action restores its HP."),
  ] },
  { name: "Staff of the Magi", spells: ["arcane lock", "conjure elemental", "detect magic", "dispel magic", "enlarge/reduce", "fireball", "flaming sphere", "ice storm", "invisibility", "knock", "light", "lightning bolt", "mage hand", "passwall", "plane shift", "protection from evil and good", "telekinesis", "wall of fire", "web"], sections: { "spells": ["arcane lock", "conjure elemental", "detect magic", "dispel magic", "enlarge/reduce", "fireball", "flaming sphere", "ice storm", "invisibility", "knock", "light", "lightning bolt", "mage hand", "passwall", "plane shift", "protection from evil and good", "telekinesis", "wall of fire", "web"] }, skipped: ["regaining charges", "retributive strike", "spell absorption"] },
  { name: "Staff of the Python", tracks: [
    track("Python", manual, "Acts after you. Command it within 60 feet while not Incapacitated, otherwise it defends itself. A Bonus Action reverts it in place, restoring its Hit Points; 1 hour before reuse. At 0 Hit Points the staff is destroyed."),
  ] },
  { name: "Staff of the Woodlands", tracks: [
    track("Tree Form", manual, "Touch the tree and take a Magic action to revert it. Creatures in the tree fall."),
  ], spells: ["animal friendship", "awaken", "barkskin", "locate animals or plants", "pass without trace", "speak with animals", "speak with plants", "wall of thorns"], sections: { "spells": ["animal friendship", "awaken", "barkskin", "locate animals or plants", "pass without trace", "speak with animals", "speak with plants", "wall of thorns"], "tree form": ["Tree Form"] }, skipped: ["regaining charges"] },
  { name: "Staff of Thunder and Lightning", tracks: [
    track("Thunder", next("source", "end"), "Apply only on failed DC 17 Constitution.", { conditions: conditions("stunned") }),
    track("Thunderclap", minutes(1), "Failed saves only.", { conditions: conditions("deafened") }),
    track("Thunder and Lightning", next("source", "end"), "Apply Thunder stun only on failed Constitution. Resolve Lightning damage separately.", { conditions: conditions("stunned") }),
  ], sections: { "thunder": ["Thunder"], "thunder and lightning": ["Thunder and Lightning"], "thunderclap": ["Thunderclap"] }, skipped: ["lightning", "lightning strike"] },
  { name: "Staff of Withering", tracks: [
    track("Withering", minutes(60), "Disadvantage on Strength and Constitution checks and saves."),
  ] },
  { name: "Star rose quartz", excluded: passive },
  { name: "Star Ruby", excluded: passive },
  { name: "Star Sapphire", excluded: passive },
  { name: "Stone of Controlling Earth Elementals", tracks: [
    track("Elemental", minutes(60), "Track summoned elemental until death or dismissal."),
  ] },
  { name: "Stone of Good Luck", excluded: passive },
  { name: "Sun Blade", tracks: [
    track("Sunlight", manual, "Sunlight: Bright and Dim Light 15 feet each. A Magic action changes both by 5 feet, within 10 to 30. A Bonus Action dismisses the blade."),
  ], sections: { "sunlight": ["Sunlight"] }, skipped: ["blade of radiance"] },
  { name: "Sword of Answering", excluded: passive },
  { name: "Sword of Kas", tracks: [
    track("Bloodthirst", minutes(1), "Check for blood before DC 15 Charisma."),
    track("Domination", manual, "On failure track sword control until demand is met.", { conditions: conditions("charmed") }),
    track("Blade of Defense", next("source", "start"), "Record transferred attack bonus as AC."),
  ], spells: ["call lightning", "divine word", "finger of death"], dc: 18, sections: { "bloodthirst": ["Bloodthirst"], "spells": ["call lightning", "divine word", "finger of death"], "spirit of kas": ["Blade of Defense"], "spirit of kas/blade of defense": ["Blade of Defense"] }, skipped: ["destroying the sword", "magic weapon", "personality", "random properties", "sentience", "spirit of kas/battle hunger", "spirit of kas/necrotic resistance"] },
  { name: "Talisman of Pure Good", tracks: [
    track("Searing touch", manual, "A Fiend or Undead takes 8d6 Radiant on touching it and at the end of each of its turns holding or carrying it."),
  ], skipped: ["holy symbol", "pure rebuke"] },
  { name: "Talisman of the Sphere", excluded: passive },
  { name: "Talisman of Ultimate Evil", tracks: [
    track("Searing touch", manual, "A creature other than a Fiend or Undead takes 8d6 Necrotic on touching it and at the end of each of its turns holding or carrying it."),
  ], skipped: ["holy symbol", "ultimate end"] },
  { name: "Talking Doll", excluded: passive },
  { name: "Tankard of Sobriety", excluded: passive },
  { name: "Tentacle Rod", tracks: [
    track("Tentacles", manual, "Deal 3d6 psychic at turn start. End on release, wielder incapacitation or beyond 15 feet.", { conditions: conditions("restrained"), saves: repeat("dex", 15), endsWhen: [...grappleEndings] }),
  ] },
  { name: "Thunderous Greatclub", tracks: [
    track("Clap of Thunder", manual, "Failed Strength save. Clear on standing.", { conditions: conditions("prone") }),
    track("Earthquake", manual, "Failed Dexterity save. Check concentration separately. Clear on standing.", { conditions: conditions("prone") }),
  ], sections: { "clap of thunder": ["Clap of Thunder"], "earthquake": ["Earthquake"] } },
  { name: "Tiger Eye", excluded: passive },
  { name: "Tome of Clear Thought", excluded: passive },
  { name: "Tome of Leadership and Influence", excluded: passive },
  { name: "Tome of the Stilled Tongue", tracks: [
    track("Stored or chosen spell", manual, "Cast a spell you wrote in the tome as a Bonus Action, without a slot or Verbal or Somatic components, using your own casting values. Use that spell's preset. Skip instantaneous results."),
  ] },
  { name: "Tome of Understanding", excluded: passive },
  { name: "Topaz", excluded: passive },
  { name: "Torpor", tracks: [
    track("Torpor", manual, "Roll 4d6 hours and halve Speed.", { conditions: conditions("poisoned") }),
  ] },
  { name: "Tourmaline", excluded: passive },
  { name: "Trident of Fish Command", spells: ["dominate beast"], dc: 15, notes: { "dominate beast": "Only a Beast with a Swim Speed." } },
  { name: "Truth Serum", tracks: [
    track("Truth", minutes(60), "Prevent deliberate lies.", { conditions: conditions("poisoned") }),
  ] },
  { name: "Turquoise", excluded: passive },
  { name: "Universal Solvent", excluded: immediate },
  { name: "Veteran's Cane", tracks: [
    track("Longsword form", manual, "Longsword until a Bonus Action, while holding it, turns it back into a cane."),
  ] },
  { name: "Wand of Binding", spells: ["hold monster", "hold person"], dc: 17, sections: { "spells": ["hold monster", "hold person"] }, skipped: ["regaining charges"] },
  { name: "Wand of Conducting", tracks: [
    track("Music", manual, "End when waving stops."),
  ], skipped: ["regaining charges"] },
  { name: "Wand of Enemy Detection", tracks: [
    track("Detection", minutes(1), "Direction, not distance, of the nearest Hostile creature within 60 feet, even Invisible, ethereal, disguised or hidden. Ends if you stop holding the wand."),
  ], skipped: ["regaining charges"] },
  { name: "Wand of Fear", spellModes: { command: ["Flee", "Grovel"] },
    guidance: "Use Flee or Grovel for Command and a 60-foot cone for Fear.",
    spells: ["command", "fear"], dc: 15, sections: { "spells": ["command", "fear"] }, skipped: ["regaining charges"] },
  { name: "Wand of Fireballs", spells: ["fireball"], dc: 15, skipped: ["regaining charges"] },
  { name: "Wand of Lightning Bolts", spells: ["lightning bolt"], dc: 15, skipped: ["regaining charges"] },
  { name: "Wand of Magic Detection", spells: ["detect magic"] },
  { name: "Wand of Magic Missiles", spells: ["magic missile"], skipped: ["regaining charges"] },
  { name: "Wand of Orcus", tracks: [
    track("Call Undead", manual, "Skeletons and Zombies until destroyed or the next dawn. Orcus may call any Undead, which stay until dismissed."),
  ], spells: ["animate dead", "blight", "circle of death", "finger of death", "power word kill", "speak with dead"], dc: 18, sections: { "call undead": ["Call Undead"], "spells": ["animate dead", "blight", "circle of death", "finger of death", "power word kill", "speak with dead"] }, skipped: ["destroying the wand", "magic weapon", "personality", "protection", "random properties", "sentience"] },
  { name: "Wand of Paralysis", tracks: [
    track("Paralysis", minutes(1), "Only after failed DC 15 Constitution.", { conditions: conditions("paralyzed"), saves: repeat("con", 15) }),
  ], skipped: ["regaining charges"] },
  { name: "Wand of Polymorph", spells: ["polymorph"], dc: 15, skipped: ["regaining charges"] },
  { name: "Wand of Pyrotechnics", excluded: immediate, skipped: ["regaining charges"] },
  { name: "Wand of Secrets", excluded: immediate },
  { name: "Wand of Web", spells: ["web"], dc: 13, skipped: ["regaining charges"] },
  { name: "Wand of Wonder", tracks: [
    track("Stun", next("source", "start"), "Affect wielder.", { conditions: conditions("stunned") }),
    track("Rain", minutes(1), "Light obscurement."),
    track("Butterflies", minutes(10), "Heavy obscurement."),
    track("Enlarge", minutes(1), "Enlarge the creature nearest the point. If it isn't you and can't be affected, you are enlarged instead."),
    track("Creature", minutes(60), "Not under your control. d4: 1 Rhinoceros, 2 Elephant, 3-4 Rat. Remove at 0 Hit Points."),
    track("Grass", minutes(1), "Track overgrowth."),
    track("Shrink", minutes(1), "Reduce wielder only."),
    track("Leaves", minutes(1440), "End if picked."),
    track("Flash", minutes(1), "Apply to failed savers in burst.", { conditions: conditions("blinded"), saves: repeat("con", 15) }),
    track("Turning to stone", manual, "On repeat failure replace restraint with petrification.", { conditions: conditions("restrained"), saves: repeat("con", 15, { onFailure: "manual" }) }),
    track("Stone", manual, "Petrified until Greater Restoration or similar magic frees it.", { conditions: conditions("petrified") }),
  ], spells: ["darkness", "faerie fire", "fireball", "gust of wind", "invisibility", "lightning bolt", "polymorph", "slow", "stinking cloud"], dc: 15, notes: { "gust of wind": "The line runs from you to the chosen point, up to 120 feet.", invisibility: "Only you can be targeted.", polymorph: "Target the creature closest to the point. d4: 1 Black Bear, 2 Giant Wasp, 3-4 Frog." }, skipped: ["regaining charges"] },
  { name: "Wave", spells: ["dominate beast", "globe of invulnerability"], dc: 20, castLevel: { "globe of invulnerability": 9 }, notes: { "dominate beast": "Only a Beast with a Swim Speed.", "globe of invulnerability": "Cast at level 9: blocks spells of level 8 and lower." }, noDc: ["globe of invulnerability"], sections: { "aquatic command": ["dominate beast"], "globe of invulnerability": ["globe of invulnerability"] }, skipped: ["combat ready", "destroying wave", "personality", "sentience", "underwater adaptation"] },
  { name: "Well of Many Worlds", tracks: [
    track("Portal", manual, "Track connection until folded. Roll reuse delay."),
  ] },
  { name: "Well-made tapestry that is 10 feet by 10 feet", excluded: mundane },
  { name: "Wheat", excluded: mundane },
  { name: "Whelm", tracks: [
    track("Shock Wave", minutes(1), "Only grounded failed savers.", { conditions: conditions("stunned"), saves: repeat("con", 20) }),
  ], spells: ["detect evil and good", "locate object"], sections: { "shock wave": ["Shock Wave"], "supernatural awareness": ["detect evil and good", "locate object"] }, skipped: ["destroying whelm", "hurl", "personality", "sentience"] },
  { name: "White Dragon Scale Mail", excluded: passive },
  { name: "Wind Fan", tracks: [
    track("Repeat risk", manual, "Add 20% failure risk per reuse until dawn. Destroy fan on failure."),
  ], spells: ["gust of wind"], dc: 13 },
  { name: "Winged Boots", tracks: [
    track("Flight", minutes(60), "Fly 30 feet. Descend at expiry."),
    track("Descent", manual, "If airborne when flight ends, descend 30 feet each round until you land."),
  ] },
  { name: "Wings of Flying", tracks: [
    track("Flight", minutes(60), "Fly 60 feet. Check fall on dismissal or expiry."),
    track("Recovery", manual, "Roll 1d12 hours before reuse."),
  ] },
  { name: "Wyvern Poison", excluded: immediate },
  { name: "Yellow Sapphire", excluded: passive },
  { name: "Zircon", excluded: passive },
  { name: "+1 Ammunition", origin: "magicvariant", bases: basesFor1Ammunition, excluded: passive },
  { name: "+1 Armor", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "+1 Shield (*)", origin: "magicvariant", bases: basesFor1Shield, excluded: passive },
  { name: "+1 Weapon", origin: "magicvariant", bases: basesFor1Weapon, excluded: passive },
  { name: "+2 Ammunition", origin: "magicvariant", bases: basesFor1Ammunition, excluded: passive },
  { name: "+2 Armor", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "+2 Shield (*)", origin: "magicvariant", bases: basesFor1Shield, excluded: passive },
  { name: "+2 Weapon", origin: "magicvariant", bases: basesFor1Weapon, excluded: passive },
  { name: "+3 Ammunition", origin: "magicvariant", bases: basesFor1Ammunition, excluded: passive },
  { name: "+3 Armor", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "+3 Shield (*)", origin: "magicvariant", bases: basesFor1Shield, excluded: passive },
  { name: "+3 Weapon", origin: "magicvariant", bases: basesFor1Weapon, excluded: passive },
  { name: "Adamantine Armor", origin: "magicvariant", bases: basesForAdamantineArmor, excluded: passive },
  { name: "Adamantine Weapon", origin: "magicvariant", bases: basesForAdamantineWeapon, excluded: passive },
  { name: "Ammunition of Slaying", origin: "magicvariant", bases: basesFor1Ammunition, excluded: immediate },
  { name: "Armor of Acid Resistance", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "Armor of Cold Resistance", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "Armor of Fire Resistance", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "Armor of Force Resistance", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "Armor of Gleaming", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "Armor of Lightning Resistance", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "Armor of Necrotic Resistance", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "Armor of Poison Resistance", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "Armor of Psychic Resistance", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "Armor of Radiant Resistance", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "Armor of Thunder Resistance", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "Armor of Vulnerability (Bludgeoning)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Curse", manual, "Track vulnerabilities to the other two physical types until curse removal."),
  ], sections: { "curse": ["Curse"] } },
  { name: "Armor of Vulnerability (Piercing)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Curse", manual, "Track vulnerabilities to the other two physical types until curse removal."),
  ], sections: { "curse": ["Curse"] } },
  { name: "Armor of Vulnerability (Slashing)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Curse", manual, "Track vulnerabilities to the other two physical types until curse removal."),
  ], sections: { "curse": ["Curse"] } },
  { name: "Berserker Axe", origin: "magicvariant", bases: basesForBerserkerAxe, tracks: [
    track("Curse", manual, "Disadvantage with other weapons. While the axe is in your possession, damage from another creature calls for DC 15 Wisdom or you go berserk."),
    track("Berserk", manual, "Each turn move to the nearest creature you see or hear (random on ties) and take the Attack action, or end your turn after using your movement. Ends at turn start with none within 60 feet."),
  ], sections: { "curse": ["Curse"] } },
  { name: "Cast-Off Armor", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "Dancing Sword", origin: "magicvariant", bases: basesForDancingSword, tracks: [
    track("Dancing", manual, "Count four attacks. End on grasp or beyond 30 feet."),
  ] },
  { name: "Defender", origin: "magicvariant", bases: basesForDefender, tracks: [
    track("Defense", next("source", "start"), "On your first attack with this weapon on your turn, move 0 to 3 of the bonus from both attack and damage rolls to AC while you hold it."),
  ] },
  { name: "Demon Armor", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Curse", manual, "Can't doff it until Remove Curse or similar. While worn, Disadvantage on attacks against demons and on saves against their spells and special abilities."),
  ], sections: { "curse": ["Curse"] } },
  { name: "Dragon Slayer", origin: "magicvariant", bases: basesForDragonSlayer, excluded: passive },
  { name: "Dwarven Plate", origin: "magicvariant", bases: basesForDwarvenPlate, excluded: passive },
  { name: "Efreeti Chain", origin: "magicvariant", bases: basesForEfreetiChain, excluded: passive },
  { name: "Elven Chain", origin: "magicvariant", bases: basesForEfreetiChain, excluded: passive },
  { name: "Energy Bow", origin: "magicvariant", bases: basesForEnergyBow, tracks: [
    track("Arrow of Restraint", minutes(1), "Failed DC 15 Strength. Action DC 20 Athletics to escape.", { conditions: conditions("restrained") }),
    track("Energy Ladder", minutes(1), "Mark climbing route."),
  ], sections: { "arrow of restraint": ["Arrow of Restraint"], "energy ladder": ["Energy Ladder"] }, skipped: ["arrow of transport"] },
  { name: "Enspelled Armor (Cantrip)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13 with +5 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Armor (Level 1)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13 with +5 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Armor (Level 2)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13 with +5 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Armor (Level 3)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 15 with +7 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Armor (Level 4)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 15 with +7 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Armor (Level 5)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 17 with +9 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Armor (Level 6)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 17 with +9 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Armor (Level 7)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 18 with +10 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Armor (Level 8)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 18 with +10 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Cantrip)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13 with +5 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Level 1)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13 with +5 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Level 2)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13 with +5 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Level 3)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 15 with +7 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Level 4)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 15 with +7 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Level 5)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 17 with +9 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Level 6)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 17 with +9 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Level 7)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 18 with +10 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Level 8)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 18 with +10 spell attacks. Skip instantaneous results."),
  ] },
  { name: "Executioner's Axe", origin: "magicvariant", bases: basesForExecutionersAxe, excluded: immediate },
  { name: "Flame Tongue", origin: "magicvariant", bases: basesForDefender, tracks: [
    track("Ignition", manual, "2d6 extra Fire damage on a hit; Bright Light 40 feet and Dim 40 more. Ends by command, or if you drop, stow or sheathe it."),
  ] },
  { name: "Frost Brand", origin: "magicvariant", bases: basesForFrostBrand, tracks: [
    track("Extinguish", minutes(60), "Block another use of flame suppression."),
  ] },
  { name: "Giant Slayer", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Knockdown", manual, "Clear on standing after failed Strength save.", { conditions: conditions("prone") }),
  ] },
  { name: "Hammer of Thunderbolts", origin: "magicvariant", bases: basesForHammerofThunderbolts, tracks: [
    track("Thunderclap", next("source", "end"), "Apply to each failed DC 17 Constitution save except thrower.", { conditions: conditions("stunned") }),
  ], skipped: ["giant's bane", "giant's bane/giants' bane", "giant's bane/might of giants"] },
  { name: "Holy Avenger", origin: "magicvariant", bases: basesForDragonSlayer, excluded: passive },
  { name: "Luck Blade", origin: "magicvariant", bases: basesForLuckBlade, spells: ["wish"], sections: { "wish": ["wish"] }, skipped: ["luck"] },
  { name: "Mariner's Armor", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "Mithral Armor", origin: "magicvariant", bases: basesForAdamantineArmor, excluded: passive },
  { name: "Moon-Touched Sword", origin: "magicvariant", bases: basesForDancingSword, excluded: passive },
  { name: "Moonblade", origin: "magicvariant", bases: basesForDancingSword, tracks: [
    track("Rejection", minutes(1440), "Disadvantage on tests until curse removed."),
    track("Blindness", minutes(1), "Only if this property was rolled. Other creatures within 30 feet without Total Cover save; you are not affected.", { conditions: conditions("blinded"), saves: repeat("con", 15) }),
    track("Shadow", manual, "Rune 100: one controlled Neutral Fey Shadow that creates no shadows. Remove at 0 Hit Points or dismiss with a Magic action."),
  ], skipped: ["minor property", "personality", "sentience"] },
  { name: "Nine Lives Stealer", origin: "magicvariant", bases: basesForDragonSlayer, excluded: immediate, skipped: ["life stealing"] },
  { name: "Oathbow", origin: "magicvariant", bases: basesForEnergyBow, tracks: [
    track("Sworn enemy", manual, "Against the marked foe: Advantage, no Half or Three-Quarters Cover or long range Disadvantage, and 3d6 extra Piercing. Other weapons have Disadvantage until it dies or the seventh dawn."),
    track("New oath blocked", manual, "After enemy death wait for next dawn."),
  ] },
  { name: "Plate Armor of Etherealness (*)", origin: "magicvariant", bases: basesForDwarvenPlate, tracks: [
    track("Etherealness", minutes(480), "End on armor removal or repeated command."),
  ] },
  { name: "Silvered Weapon", origin: "magicvariant", bases: basesForDragonSlayer, excluded: passive },
  { name: "Smoldering Armor", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "Sword of Life Stealing", origin: "magicvariant", bases: basesForFrostBrand, excluded: immediate },
  { name: "Sword of Sharpness", origin: "magicvariant", bases: basesForSwordofSharpness, tracks: [
    track("Exhaustion", manual, "A 20 on an attack against a creature gives it 1 Exhaustion level."),
  ] },
  { name: "Sword of Vengeance", origin: "magicvariant", bases: basesForFrostBrand, tracks: [
    track("Curse", manual, "Cursed, you keep it on you. While attuned, Disadvantage with other weapons. Only while carrying it, damage from another creature in combat calls for DC 15 Wisdom; on a failure apply Vengeance. Break the curse normally or with Banishment on the sword."),
    track("Vengeance", manual, "Attack offender until either drops or melee reach becomes impossible."),
  ], sections: { "curse": ["Curse"] } },
  { name: "Sword of Wounding", origin: "magicvariant", bases: basesForFrostBrand, tracks: [
    track("Wound", minutes(60), "Block all HP recovery after failed DC 15 Constitution.", { saves: repeat("con", 15) }),
  ] },
  { name: "Sylvan Talon", origin: "magicvariant", bases: basesForSylvanTalon, spells: ["message"], skipped: ["secret message"] },
  { name: "Vicious Weapon", origin: "magicvariant", bases: basesForDragonSlayer, excluded: passive },
  { name: "Vorpal Sword", origin: "magicvariant", bases: basesForSwordofSharpness, excluded: immediate },
  { name: "Walloping Ammunition", origin: "magicvariant", bases: basesFor1Ammunition, tracks: [
    track("Knockdown", manual, "Clear on standing after failed Strength save.", { conditions: conditions("prone") }),
  ] },
  { name: "Weapon of Warning", origin: "magicvariant", bases: basesForDragonSlayer, excluded: passive, skipped: ["alarm", "supernatural readiness"] },
  { name: "Command Amulet", source: "XMM", excluded: passive },
  { name: "Alchemist's Supplies", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Arrow", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Arrows (20)", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Bagpipes", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Battleaxe", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Blowgun", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Bolt", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Bolts (20)", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Breastplate", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Brewer's Supplies", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Calligrapher's Supplies", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Carpenter's Tools", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Cartographer's Tools", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Chain Mail", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Chain Shirt", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Club", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Cobbler's Tools", origin: "baseitem", source: "XPHB", tracks: [
    track("Modified footwear", manual, "Wearer has Advantage on their next Dexterity (Acrobatics) check. Then clear."),
  ], sections: { "utilize:": ["Modified footwear"] }, skipped: ["ability:", "craft:"] },
  { name: "Cook's Utensils", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Crystal", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Dagger", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Dart", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Drum", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Dulcimer", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Firearm Bullet", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Firearm Bullets (10)", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Flail", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Flute", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Glaive", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Glassblower's Tools", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Greataxe", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Greatclub", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Greatsword", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Halberd", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Half Plate Armor", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Hand Crossbow", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Handaxe", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Heavy Crossbow", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Hide Armor", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Horn", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Javelin", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Jeweler's Tools", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Lance", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Leather Armor", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Leatherworker's Tools", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Light Crossbow", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Light Hammer", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Longbow", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Longsword", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Lute", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Lyre", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Mace", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Mason's Tools", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Maul", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Morningstar", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Musket", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Needle", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Needles (50)", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Orb", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Padded Armor", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Painter's Supplies", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Pan Flute", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Pike", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Pistol", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Plate Armor", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Potter's Tools", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Quarterstaff", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Rapier", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Ring Mail", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Rod", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Scale Mail", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Scimitar", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Shawm", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Shield", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Shortbow", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Shortsword", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Sickle", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Sling", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Sling Bullet", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Sling Bullets (20)", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Smith's Tools", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Spear", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Splint Armor", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Staff", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Studded Leather Armor", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Tinker's Tools", origin: "baseitem", source: "XPHB", tracks: [
    track("Scrap item", minutes(1), "Tiny item of scrap falls apart at expiry."),
  ], sections: { "utilize:": ["Scrap item"] }, skipped: ["ability:", "craft:"] },
  { name: "Trident", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Viol", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Wand", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "War Pick", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Warhammer", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Weaver's Tools", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Whip", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Woodcarver's Tools", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Wooden Staff", origin: "baseitem", source: "XPHB", excluded: passive },
  { name: "Arcane Focus", origin: "itemGroup", source: "XPHB", excluded: group },
  { name: "Artisan's Tools", origin: "itemGroup", source: "XPHB", excluded: group },
  { name: "Druidic Focus", origin: "itemGroup", source: "XPHB", excluded: group },
  { name: "Gaming Set", origin: "itemGroup", source: "XPHB", excluded: group },
  { name: "Holy Symbol", origin: "itemGroup", source: "XPHB", excluded: group },
  { name: "Musical Instrument", origin: "itemGroup", source: "XPHB", excluded: group },
  { name: "Cleave", origin: "itemMastery", source: "XPHB", excluded: vocabulary },
  { name: "Graze", origin: "itemMastery", source: "XPHB", excluded: vocabulary },
  { name: "Nick", origin: "itemMastery", source: "XPHB", excluded: vocabulary },
  { name: "Push", origin: "itemMastery", source: "XPHB", excluded: vocabulary },
  { name: "Sap", origin: "itemMastery", source: "XPHB", excluded: vocabulary },
  { name: "Slow", origin: "itemMastery", source: "XPHB", excluded: vocabulary },
  { name: "Topple", origin: "itemMastery", source: "XPHB", excluded: vocabulary },
  { name: "Vex", origin: "itemMastery", source: "XPHB", excluded: vocabulary },
  { name: "2H", origin: "itemProperty", source: "XPHB", excluded: vocabulary, skipped: ["two-handed"] },
  { name: "A", origin: "itemProperty", source: "XPHB", excluded: vocabulary, skipped: ["ammunition"] },
  { name: "F", origin: "itemProperty", source: "XPHB", excluded: vocabulary, skipped: ["finesse"] },
  { name: "H", origin: "itemProperty", source: "XPHB", excluded: vocabulary, skipped: ["heavy"] },
  { name: "L", origin: "itemProperty", source: "XPHB", excluded: vocabulary, skipped: ["light"] },
  { name: "LD", origin: "itemProperty", source: "XPHB", excluded: vocabulary, skipped: ["loading"] },
  { name: "R", origin: "itemProperty", source: "XPHB", excluded: vocabulary, skipped: ["reach"] },
  { name: "T", origin: "itemProperty", source: "XPHB", excluded: vocabulary, skipped: ["thrown"] },
  { name: "V", origin: "itemProperty", source: "XPHB", excluded: vocabulary, skipped: ["versatile"] },
  { name: "$C", origin: "itemType", source: "XPHB", excluded: vocabulary, skipped: ["treasure (coinage)"] },
  { name: "A", origin: "itemType", source: "XPHB", excluded: vocabulary },
  { name: "AIR", origin: "itemType", source: "XPHB", excluded: vocabulary, skipped: ["crew", "damage threshold", "passengers", "ship repair", "speed"] },
  { name: "AT", origin: "itemType", source: "XPHB", excluded: vocabulary, skipped: ["artisan's tool"] },
  { name: "FD", origin: "itemType", source: "XPHB", excluded: vocabulary },
  { name: "G", origin: "itemType", source: "XPHB", excluded: vocabulary },
  { name: "GS", origin: "itemType", source: "XPHB", excluded: vocabulary, skipped: ["tool (gaming set)"] },
  { name: "HA", origin: "itemType", source: "XPHB", excluded: vocabulary },
  { name: "INS", origin: "itemType", source: "XPHB", excluded: vocabulary, skipped: ["tool (musical instrument)"] },
  { name: "LA", origin: "itemType", source: "XPHB", excluded: vocabulary },
  { name: "M", origin: "itemType", source: "XPHB", excluded: vocabulary },
  { name: "MA", origin: "itemType", source: "XPHB", excluded: vocabulary },
  { name: "MNT", origin: "itemType", source: "XPHB", excluded: vocabulary },
  { name: "OTH", origin: "itemType", source: "XPHB", excluded: vocabulary },
  { name: "P", origin: "itemType", source: "XPHB", excluded: vocabulary },
  { name: "R", origin: "itemType", source: "XPHB", excluded: vocabulary, skipped: ["range"] },
  { name: "S", origin: "itemType", source: "XPHB", excluded: vocabulary },
  { name: "SC", origin: "itemType", source: "XPHB", excluded: vocabulary },
  { name: "SCF", origin: "itemType", source: "XPHB", excluded: vocabulary },
  { name: "SHP", origin: "itemType", source: "XPHB", excluded: vocabulary, skipped: ["crew", "damage threshold", "passengers", "ship repair", "speed"] },
  { name: "T", origin: "itemType", source: "XPHB", excluded: vocabulary, skipped: ["tool"] },
  { name: "TAH", origin: "itemType", source: "XPHB", excluded: vocabulary },
  { name: "VEH", origin: "itemType", source: "XPHB", excluded: vocabulary },
  { name: "Acid", source: "XPHB", excluded: immediate },
  { name: "Airship", source: "XPHB", excluded: mundane },
  { name: "Alchemist's Fire", source: "XPHB", tracks: [
    track("Burning", manual, "Resolve ongoing fire at turn start until extinguished."),
  ] },
  { name: "Ale (mug)", source: "XPHB", excluded: mundane },
  { name: "Amulet", source: "XPHB", excluded: passive },
  { name: "Antitoxin", source: "XPHB", tracks: [
    track("Antitoxin", minutes(60), "Advantage on saves against poison condition."),
  ] },
  { name: "Backpack", source: "XPHB", excluded: passive },
  { name: "Ball Bearings", source: "XPHB", tracks: [
    track("Hazard", manual, "A creature entering the 10-foot square for the first time on a turn saves DC 10 Dexterity or falls Prone. Recovery takes 10 minutes."),
    track("Fall", manual, "Failed Dexterity. End on standing.", { conditions: conditions("prone") }),
  ] },
  { name: "Barrel", source: "XPHB", excluded: passive },
  { name: "Basic Poison", source: "XPHB", tracks: [
    track("Coating", minutes(1), "One weapon or up to three pieces of ammunition. Adds 1d4 Poison to Piercing or Slashing damage, then is consumed."),
  ] },
  { name: "Basket", source: "XPHB", excluded: passive },
  { name: "Bedroll", source: "XPHB", excluded: passive },
  { name: "Bell", source: "XPHB", excluded: passive },
  { name: "Blanket", source: "XPHB", excluded: passive },
  { name: "Block and Tackle", source: "XPHB", excluded: passive },
  { name: "Book", source: "XPHB", excluded: passive },
  { name: "Bread (loaf)", source: "XPHB", excluded: mundane },
  { name: "Bucket", source: "XPHB", excluded: passive },
  { name: "Bullseye Lantern", source: "XPHB", excluded: passive },
  { name: "Burglar's Pack", source: "XPHB", excluded: passive },
  { name: "Caltrops", source: "XPHB", tracks: [
    track("Hazard", manual, "First entry on a turn into the 5-foot square: DC 15 Dexterity or 1 Piercing and Speed 0. Recovery takes 10 minutes."),
    track("Stopped", next("target", "start"), "Speed zero after failed save."),
  ] },
  { name: "Camel", source: "XPHB", excluded: mundane },
  { name: "Candle", source: "XPHB", tracks: [
    track("Light", minutes(60), "Track burn time until extinguished."),
  ] },
  { name: "Carriage", source: "XPHB", excluded: mundane },
  { name: "Cart", source: "XPHB", excluded: mundane },
  { name: "Chain", source: "XPHB", tracks: [
    track("Bound legs", manual, "Escape: action, DC 18 Dexterity (Acrobatics). Burst: action, DC 20 Strength (Athletics).", { conditions: conditions("restrained") }),
    track("Other binding", manual, "Record bound limbs. Escape: action, DC 18 Dexterity (Acrobatics). Burst: action, DC 20 Strength (Athletics)."),
  ] },
  { name: "Chariot", source: "XPHB", excluded: mundane },
  { name: "Cheese (wedge)", source: "XPHB", excluded: mundane },
  { name: "Chest", source: "XPHB", excluded: passive },
  { name: "Climber's Kit", source: "XPHB", tracks: [
    track("Anchor", manual, "Can't fall or move more than 25 feet from the anchor. A Bonus Action undoes it."),
  ] },
  { name: "Common Wine (bottle)", source: "XPHB", excluded: mundane },
  { name: "Component Pouch", source: "XPHB", excluded: passive },
  { name: "Costume", source: "XPHB", excluded: passive },
  { name: "Crossbow Bolt Case", source: "XPHB", excluded: passive },
  { name: "Crowbar", source: "XPHB", excluded: passive },
  { name: "Dice Set", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Diplomat's Pack", source: "XPHB", excluded: passive },
  { name: "Disguise Kit", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Draft Horse", source: "XPHB", excluded: mundane },
  { name: "Dragonchess Set", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Dungeoneer's Pack", source: "XPHB", excluded: passive },
  { name: "Elephant", source: "XPHB", excluded: mundane },
  { name: "Emblem", source: "XPHB", excluded: passive },
  { name: "Entertainer's Pack", source: "XPHB", excluded: passive },
  { name: "Exotic Saddle", source: "XPHB", excluded: passive },
  { name: "Explorer's Pack", source: "XPHB", excluded: passive },
  { name: "Feed (per day)", source: "XPHB", excluded: mundane },
  { name: "Fine Clothes", source: "XPHB", excluded: passive },
  { name: "Fine Wine (bottle)", source: "XPHB", excluded: mundane },
  { name: "Flask", source: "XPHB", excluded: passive },
  { name: "Forgery Kit", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Galley", source: "XPHB", excluded: mundane },
  { name: "Glass Bottle", source: "XPHB", excluded: passive },
  { name: "Grappling Hook", source: "XPHB", excluded: passive },
  { name: "Healer's Kit", source: "XPHB", excluded: passive },
  { name: "Herbalism Kit", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Holy Water", source: "XPHB", excluded: immediate },
  { name: "Hooded Lantern", source: "XPHB", tracks: [
    track("Hood raised", manual, "Bright Light 30 feet and Dim Light 30 more. A Bonus Action lowers the hood."),
    track("Hood lowered", manual, "Dim Light 5 feet. A Bonus Action raises the hood."),
  ] },
  { name: "Hunting Trap", source: "XPHB", tracks: [
    track("Tether", manual, "Movement limited by the chain, typically 3 feet. Action DC 13 Strength (Athletics) by the victim or a creature in reach; each failure deals 1 Piercing."),
    track("Stopped", next("target", "start"), "Only after a failed DC 13 Dexterity save. Speed 0 until the start of its next turn, then apply Tether if still trapped."),
    track("Set trap", manual, "Armed until stepped on: DC 13 Dexterity or 1d4 Piercing and Speed 0."),
  ] },
  { name: "Ink", source: "XPHB", excluded: passive },
  { name: "Ink Pen", source: "XPHB", excluded: passive },
  { name: "Iron Pot", source: "XPHB", excluded: passive },
  { name: "Iron Spike", source: "XPHB", tracks: [
    track("Jammed door", manual, "The spike holds the door shut until removed."),
  ] },
  { name: "Iron Spikes", source: "XPHB", excluded: passive },
  { name: "Jug", source: "XPHB", excluded: passive },
  { name: "Keelboat", source: "XPHB", excluded: mundane },
  { name: "Ladder", source: "XPHB", excluded: passive },
  { name: "Lamp", source: "XPHB", excluded: passive },
  { name: "Lock", source: "XPHB", excluded: passive },
  { name: "Longship", source: "XPHB", excluded: mundane },
  { name: "Magnifying Glass", source: "XPHB", excluded: passive },
  { name: "Manacles", source: "XPHB", tracks: [
    track("Bound", manual, "Disadvantage on attacks. Escape: action DC 20 Sleight of Hand, or burst DC 25 Athletics. The key unlocks them; Thieves' Tools DC 15 Sleight of Hand picks them."),
    track("Anchored", manual, "Disadvantage on attacks. Escape: action DC 20 Sleight of Hand, or burst DC 25 Athletics. The key unlocks them; Thieves' Tools DC 15 Sleight of Hand picks them.", { conditions: conditions("restrained") }),
  ] },
  { name: "Map", source: "XPHB", excluded: passive },
  { name: "Map or Scroll Case", source: "XPHB", excluded: passive },
  { name: "Mastiff", source: "XPHB", excluded: mundane },
  { name: "Military Saddle", source: "XPHB", excluded: passive },
  { name: "Mirror", source: "XPHB", excluded: passive },
  { name: "Mule", source: "XPHB", excluded: mundane },
  { name: "Navigator's Tools", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Net", source: "XPHB", tracks: [
    track("Caught", manual, "Action by the target or a creature within 5 feet: DC 10 Strength (Athletics). Destroying the Net (AC 10, 5 HP) also frees it.", { conditions: conditions("restrained") }),
  ] },
  { name: "Oil", source: "XPHB", tracks: [
    track("Dousing a Creature or an Object", minutes(1), "If it takes Fire damage before the oil dries, it takes 5 extra Fire damage."),
    track("Dousing a Space", { kind: "rounds", count: 2, anchor: "source", boundary: "end" }, "Starts at ignition. 5 Fire damage on entering or ending a turn there, once per turn."),
    track("Fuel", minutes(360), "Six hours of burn time in total. On extinguishing, record the time left and resume it when relit."),
    track("Oiled space", manual, "Unlit 5-foot square. On ignition apply Dousing a Space."),
  ], sections: { "dousing a creature or an object": ["Dousing a Creature or an Object"], "dousing a space": ["Dousing a Space"], "fuel": ["Fuel"] } },
  { name: "Paper", source: "XPHB", excluded: passive },
  { name: "Parchment", source: "XPHB", excluded: passive },
  { name: "Perfume", source: "XPHB", tracks: [
    track("Scent", minutes(60), "Advantage only on Persuasion checks to influence an Indifferent Humanoid within 5 feet of you."),
  ] },
  { name: "Playing Cards", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Poisoner's Kit", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
  { name: "Pole", source: "XPHB", excluded: passive },
  { name: "Pony", source: "XPHB", excluded: mundane },
  { name: "Portable Ram", source: "XPHB", excluded: passive },
  { name: "Pouch", source: "XPHB", excluded: passive },
  { name: "Priest's Pack", source: "XPHB", excluded: passive },
  { name: "Psychic Blade", source: "XPHB", excluded: mundane },
  { name: "Quiver", source: "XPHB", excluded: passive },
  { name: "Rations", source: "XPHB", excluded: passive },
  { name: "Reliquary", source: "XPHB", excluded: passive },
  { name: "Riding Horse", source: "XPHB", excluded: mundane },
  { name: "Riding Saddle", source: "XPHB", excluded: passive },
  { name: "Robe", source: "XPHB", excluded: passive },
  { name: "Rope", source: "XPHB", tracks: [
    track("Bound legs", manual, "Escape: action, DC 15 Dexterity (Acrobatics). Burst: DC 20 Strength (Athletics).", { conditions: conditions("restrained") }),
    track("Other binding", manual, "Record bound limbs. Escape: action, DC 15 Dexterity (Acrobatics). Burst: DC 20 Strength (Athletics)."),
  ] },
  { name: "Rowboat", source: "XPHB", excluded: mundane },
  { name: "Sack", source: "XPHB", excluded: passive },
  { name: "Sailing Ship", source: "XPHB", excluded: mundane },
  { name: "Scholar's Pack", source: "XPHB", excluded: passive },
  { name: "Shovel", source: "XPHB", excluded: passive },
  { name: "Signal Whistle", source: "XPHB", excluded: passive },
  { name: "Sled", source: "XPHB", excluded: mundane },
  { name: "Sprig of Mistletoe", source: "XPHB", excluded: mundane },
  { name: "Spyglass", source: "XPHB", excluded: passive },
  { name: "Stabling (per day)", source: "XPHB", excluded: mundane },
  { name: "String", source: "XPHB", excluded: passive },
  { name: "Tent", source: "XPHB", excluded: passive },
  { name: "Thieves' Tools", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Three-Dragon Ante Set", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Tinderbox", source: "XPHB", excluded: passive },
  { name: "Torch", source: "XPHB", tracks: [
    track("Light", minutes(60), "Track burn time until extinguished."),
  ] },
  { name: "Traveler's Clothes", source: "XPHB", excluded: passive },
  { name: "Trinket", source: "XPHB", excluded: passive },
  { name: "Vial", source: "XPHB", excluded: passive },
  { name: "Wagon", source: "XPHB", excluded: mundane },
  { name: "Warhorse", source: "XPHB", excluded: mundane },
  { name: "Warship", source: "XPHB", excluded: mundane },
  { name: "Waterskin", source: "XPHB", excluded: passive },
  { name: "Yew Wand", source: "XPHB", excluded: mundane },
];
