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
    track("X-ray Vision", minutes(1), "Record sight through intervening material."),
    track("Hand compulsion", minutes(480), "After casting, resolve DC 18 Suggestion against the wielder. End on completion or disruption.", { conditions: conditions("charmed") }),
    track("Necrotic Reduction", manual, "On death mark separate green slime patches until cleared."),
  ], spells: ["clairvoyance", "crown of madness", "disintegrate", "dominate monster", "eyebite", "finger of death", "sleep", "slow", "teleport", "wish"], dc: 18, sections: { "properties of the eye": ["clairvoyance", "crown of madness", "disintegrate", "dominate monster", "eyebite", "X-ray Vision"], "properties of the eye and hand": ["wish", "X-ray Vision", "Hand compulsion"], "properties of the eye and hand/necrotic reduction": ["Necrotic Reduction"], "properties of the eye and hand/wish": ["wish"], "properties of the eye/spellcasting": ["clairvoyance", "crown of madness", "disintegrate", "dominate monster", "eyebite"], "properties of the eye/x-ray vision": ["X-ray Vision"], "properties of the hand": ["finger of death", "sleep", "slow", "teleport", "Hand compulsion"], "properties of the hand/spellcasting": ["finger of death", "sleep", "slow", "teleport"] }, skipped: ["attuning to the eye", "attuning to the hand", "destroying the eye and hand", "properties of the eye and hand/danger sense", "properties of the eye and hand/poison immunity", "properties of the eye and hand/regeneration", "properties of the eye/truesight", "properties of the hand/great strength", "properties of the hand/icy touch", "random properties of the eye and hand"] },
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
    track("Animated", minutes(1), "Dismiss or end on death or incapacitation."),
  ] },
  { name: "Apparatus of Kwalish", tracks: [
    track("Air supply", minutes(600), "Divide by occupants and deduct elapsed time manually."),
    track("Claws", manual, "Track grapple until released or escaped.", { conditions: conditions("grappled") }),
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
    track("Animated broom", manual, "Track commands until reverted or disabled."),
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
    track("Swallowed", manual, "Devoured at start of trapped creature’s turn unless freed."),
  ] },
  { name: "Bag of Holding", tracks: [
    track("Air supply", manual, "Divide ten minutes by occupants. Start suffocation at expiry."),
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
    track("Haste", minutes(1), "Sword controls early ending. Apply lethargy on expiry."),
    track("Lethargy", next("target", "end"), "After Haste ends, set Speed to zero.", { conditions: conditions("incapacitated") }),
    track("Devour Soul", manual, "Record consumed soul and temporary HP. Check hunger after three days."),
  ], sections: { "devour soul": ["Devour Soul"], "haste": ["Haste"] }, skipped: ["destroying blackrazor", "personality", "sentience"] },
  { name: "Bloodstone", excluded: passive },
  { name: "Blue Dragon Scale Mail", excluded: passive },
  { name: "Blue Quartz", excluded: passive },
  { name: "Blue Sapphire", excluded: passive },
  { name: "Blue Spinel", excluded: passive },
  { name: "Bomb", excluded: immediate },
  { name: "Book of Exalted Deeds", tracks: [
    track("Halo", manual, "Track halo while displayed."),
  ], sections: { "halo": ["Halo"] }, skipped: ["celestial calm", "destroying the book", "divine wisdom", "enlightened magic", "random properties"] },
  { name: "Book of Vile Darkness", spells: ["animate dead", "circle of death", "dominate monster", "finger of death"], dc: 18, sections: { "spells": ["animate dead", "circle of death", "dominate monster", "finger of death"] }, skipped: ["adjusted ability scores", "destroying the book", "random properties", "tireless form", "vile lore", "vile speech"] },
  { name: "Boots of Elvenkind", excluded: passive },
  { name: "Boots of False Tracks", excluded: passive },
  { name: "Boots of Levitation", spells: ["levitate"] },
  { name: "Boots of Speed", tracks: [
    track("Speed", manual, "Deduct active time from ten minutes per long rest. Double Speed and hinder opportunity attacks."),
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
    track("Hover", manual, "Activate astride the broom with a Magic action. End when you land or dismount."),
  ] },
  { name: "Bundle of sheet music representing the lost dirges of a famous composer", excluded: mundane },
  { name: "Burnt Othur Fumes", tracks: [
    track("Recurring poison", manual, "Count three successful saves. Deal 1d6 poison on each repeat failure.", { saves: repeat("con", 13, { boundary: "start", onSuccess: "manual" }) }),
  ] },
  { name: "Candle of Invocation", tracks: [
    track("Candle", manual, "Deduct lit minutes from four hours. Apply aura only in range. Gate consumes candle."),
  ], spells: ["gate"] },
  { name: "Candle of the Deep", excluded: passive },
  { name: "Canvas (1 sq. yd.)", excluded: mundane },
  { name: "Cap of Water Breathing", tracks: [
    track("Air bubble", manual, "End when removed or out of water."),
  ] },
  { name: "Cape of the Mountebank", tracks: [
    track("Smoke", next("source", "end"), "Remove departure smoke at expiry."),
  ], spells: ["dimension door"] },
  { name: "Carnelian", excluded: passive },
  { name: "Carpet of Flying, 3 ft. × 5 ft.", excluded: passive },
  { name: "Carpet of Flying, 4 ft. × 6 ft.", excluded: passive },
  { name: "Carpet of Flying, 5 ft. × 7 ft.", excluded: passive },
  { name: "Carpet of Flying, 6 ft. × 9 ft.", excluded: passive },
  { name: "Carrion Crawler Mucus", tracks: [
    track("Paralytic poison", minutes(1), "Both conditions end on successful repeat or poison removal.", { conditions: conditions("poisoned", "paralyzed"), saves: repeat("con", 13) }),
  ] },
  { name: "Carved bone statuette", excluded: mundane },
  { name: "Carved ivory statuette", excluded: mundane },
  { name: "Carved wooden harp with ivory inlay and zircon gems", excluded: mundane },
  { name: "Cauldron of Rebirth", tracks: [
    track("Brew Potion", minutes(1440), "Discard unconsumed potion."),
    track("Raise Dead", manual, "After eight hours in salt resolve at dawn and apply revival penalties."),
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
  ] },
  { name: "Cloak of Elvenkind", excluded: passive },
  { name: "Cloak of Invisibility", tracks: [
    track("Hood raised", minutes(60), "End on lowering hood or removing cloak.", { conditions: conditions("invisible") }),
  ] },
  { name: "Cloak of Many Fashions", excluded: passive },
  { name: "Cloak of Protection", excluded: passive },
  { name: "Cloak of the Bat", tracks: [
    track("Flight", manual, "Requires both grip and dim light or darkness."),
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
    track("Detect Thoughts", minutes(1), "DC 17 through sensor. End immediately with Scrying."),
  ], spells: ["scrying"], dc: 17 },
  { name: "Crystal Ball of Telepathy", tracks: [
    track("Suggestion", minutes(480), "DC 17 through sensor. End on completion, disruption or end of Scrying.", { conditions: conditions("charmed") }),
  ], spells: ["scrying"], dc: 17, guidance: "Allow telepathy through the active sensor." },
  { name: "Crystal Ball of True Seeing", tracks: [
    track("Sensor sight", minutes(10), "Use enhanced sight through sensor only while Scrying."),
  ], spells: ["scrying"], dc: 17, guidance: "Use Truesight through the sensor." },
  { name: "Cube of Force", spells: ["leomund's tiny hut", "mage armor", "mordenkainen's private sanctum", "otiluke's resilient sphere", "shield", "wall of force"], dc: 17 },
  { name: "Cube of Summoning", noConcentration: true, spells: ["summon aberration", "summon beast", "summon construct", "summon dragon", "summon elemental", "summon fey"], dc: 17, guidance: "Roll creature. Cast at level five without concentration." },
  { name: "Cubic Gate", spells: ["gate", "plane shift"], sections: { "gate": ["gate"] }, skipped: ["plane shift"] },
  { name: "Daern's Instant Fortress", excluded: passive },
  { name: "Dagger of Venom", tracks: [
    track("Coating", minutes(1), "Consume on first hit. Resolve DC 15 Constitution separately."),
    track("Failed save", minutes(1), "Start a fresh minute at the hit.", { conditions: conditions("poisoned") }),
  ] },
  { name: "Dark Shard Amulet", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves with the item's casting values. Skip instantaneous results."),
  ], sections: { "unknown spell": ["Stored or chosen spell"] }, skipped: ["spellcasting focus"] },
  { name: "Decanter of Endless Water", tracks: [
    track("Geyser", manual, "After failed Strength save remove on standing.", { conditions: conditions("prone") }),
  ], sections: { "geyser": ["Geyser"] }, skipped: ["fountain", "splash"] },
  { name: "Deck of Illusions", tracks: [
    track("Illusion", manual, "End when card moves or illusion is dispelled."),
  ] },
  { name: "Deck of Many Things", tracks: [
    track("Comet", manual, "Mark next combat foe. On personal kill record one year of death save advantage."),
    track("Donjon", manual, "Remove prisoner from play until rescued."),
    track("Euryale", manual, "Subtract two from saves until divine or Fates intervention."),
    track("Flames", manual, "Track enemy until either party dies."),
    track("Skull", manual, "Track avatars per duelist. Remove at defeat or duelist death."),
    track("Void", manual, "Track missing soul until recovered."),
    track("Fool", minutes(4320), "Disadvantage on tests."),
    track("Jester", minutes(4320), "Advantage on tests unless choosing extra cards."),
    track("Draw deadline", minutes(60), "Resolve outstanding draws if time runs out."),
    track("Knight", manual, "Track loyal companion until death."),
    track("Rogue", manual, "Keep hostile NPC secret until revealed. Remove on Wish or divine intervention."),
    track("Fates", manual, "Record one unused reversal until spent or death."),
  ], spells: ["wish"], sections: { "comet": ["Comet"], "donjon": ["Donjon"], "euryale": ["Euryale"], "fates": ["Fates"], "flames": ["Flames"], "fool": ["Fool"], "jester": ["Jester"], "knight": ["Knight"], "moon": ["wish"], "rogue": ["Rogue"], "skull": ["Skull"], "void": ["Void"] }, skipped: ["a question of enmity", "balance", "gem", "key", "puzzle", "ruin", "sage", "star", "sun", "talons", "throne"] },
  { name: "Demonomicon of Iggwilv", tracks: [
    track("Containment", manual, "Record bound fiend and check possession at long rest."),
    track("Possession resisted", minutes(10080), "Only the resisted fiend is barred from retrying."),
    track("Possession", manual, "Track possessing fiend until expelled."),
    track("Missing pages", minutes(1440), "Check opening hazard until pages regenerate."),
    track("Magic Circle", minutes(420), "Level nine against fiends only. Impose saving throw disadvantage."),
    track("Planar Binding", minutes(527040), "Level nine against fiends only. Record a year and a day. Impose saving throw disadvantage."),
  ], spells: ["magic circle", "magic jar", "planar ally", "planar binding", "plane shift", "summon fiend", "tasha's hideous laughter"], dc: 20, sections: { "containment": ["Containment", "Possession", "Possession resisted"], "destroying the demonomicon": ["Missing pages"], "ensnarement": ["Magic Circle", "Planar Binding"], "spells": ["magic circle", "magic jar", "planar ally", "planar binding", "plane shift", "summon fiend", "tasha's hideous laughter"] }, skipped: ["abyssal lore", "fiendish scourging", "random properties"] },
  { name: "Detailed, life-sized dragonborn skull cast in electrum", excluded: mundane },
  { name: "Diamond", excluded: passive },
  { name: "Dimensional Shackles", tracks: [
    track("Shackled", manual, "Block planar travel until unlocked or broken. Track monthly escape attempts."),
  ] },
  { name: "Dread Helm", excluded: passive },
  { name: "Driftglobe", tracks: [
    track("Hover", manual, "Track distance and retrieval of globe."),
  ], spells: ["daylight", "light"] },
  { name: "Dust of Disappearance", tracks: [
    track("Disappearance", manual, "Roll 2d4 minutes once. End individually on offensive action or spell.", { conditions: conditions("invisible") }),
  ] },
  { name: "Dust of Dryness", excluded: immediate },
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
    track("Service", minutes(60), "Track orders or wish, then return or dismiss."),
    track("Stopper", minutes(1440), "After service prevent reopening."),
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
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13. Skip instantaneous results."),
  ] },
  { name: "Enspelled Staff (Level 1)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13. Skip instantaneous results."),
  ] },
  { name: "Enspelled Staff (Level 2)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13. Skip instantaneous results."),
  ] },
  { name: "Enspelled Staff (Level 3)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 15. Skip instantaneous results."),
  ] },
  { name: "Enspelled Staff (Level 4)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 15. Skip instantaneous results."),
  ] },
  { name: "Enspelled Staff (Level 5)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 17. Skip instantaneous results."),
  ] },
  { name: "Enspelled Staff (Level 6)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 17. Skip instantaneous results."),
  ] },
  { name: "Enspelled Staff (Level 7)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 18. Skip instantaneous results."),
  ] },
  { name: "Enspelled Staff (Level 8)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 18. Skip instantaneous results."),
  ] },
  { name: "Ersatz Eye", excluded: passive },
  { name: "Essence of Ether", tracks: [
    track("Sleep", minutes(480), "Damage or shaking wakes. Retain poison for remaining time.", { conditions: conditions("poisoned", "unconscious") }),
  ] },
  { name: "Eversmoking Bottle", tracks: [
    track("Smoke", manual, "Grow while open. Track wind and dispersal after sealing."),
  ] },
  { name: "Eye Agate", excluded: passive },
  { name: "Eye of Vecna", tracks: [
    track("X-ray Vision", minutes(1), "Record sight through intervening material."),
  ], spells: ["clairvoyance", "crown of madness", "disintegrate", "dominate monster", "eyebite"], dc: 18, sections: { "properties of the eye": ["clairvoyance", "crown of madness", "disintegrate", "dominate monster", "eyebite", "X-ray Vision"], "properties of the eye/spellcasting": ["clairvoyance", "crown of madness", "disintegrate", "dominate monster", "eyebite"], "properties of the eye/x-ray vision": ["X-ray Vision"] }, skipped: ["attuning to the eye", "destroying the eye and hand", "properties of the eye/truesight", "random properties of the eye and hand"] },
  { name: "Eye patch decorated with tiny blue sapphires and moonstones", excluded: mundane },
  { name: "Eyes of Charming", spells: ["charm person"], dc: 13 },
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
    track("Goat of Terror", minutes(180), "Check nearby hostiles at turn start while mounted."),
    track("Goat of Travail", minutes(180), "Revert on dismissal or zero HP."),
    track("Goat of Traveling", manual, "Spend a charge per started hour until empty or dismissed."),
    track("Fear", minutes(1), "End on dismount or reversion. Success grants immunity.", { conditions: conditions("frightened"), saves: repeat("wis", 15) }),
    track("Immunity", minutes(1440), "After successful save mark immunity to this particular effect."),
  ], sections: { "ivory goats (rare)": ["Goat of Terror", "Goat of Travail", "Goat of Traveling", "Fear", "Immunity"], "ivory goats (rare)/goat of terror": ["Goat of Terror", "Fear", "Immunity"], "ivory goats (rare)/goat of travail": ["Goat of Travail"], "ivory goats (rare)/goat of traveling": ["Goat of Traveling"] } },
  { name: "Figurine of Wondrous Power, Marble Elephant", tracks: [
    track("Companion", minutes(1440), "Check obedience and early reversion."),
  ], sections: { "marble elephant (rare)": ["Companion"] } },
  { name: "Figurine of Wondrous Power, Obsidian Steed", tracks: [
    track("Companion", minutes(1440), "Check obedience and early reversion."),
  ], sections: { "obsidian steed (very rare)": ["Companion"] } },
  { name: "Figurine of Wondrous Power, Onyx Dog", tracks: [
    track("Companion", minutes(360), "Revert on zero HP or touch dismissal. Record reuse delay."),
  ], sections: { "onyx dog (rare)": ["Companion"] } },
  { name: "Figurine of Wondrous Power, Serpentine Owl", tracks: [
    track("Companion", minutes(480), "Revert on dismissal or zero HP."),
  ], sections: { "serpentine owl (rare)": ["Companion"] } },
  { name: "Figurine of Wondrous Power, Silver Raven", tracks: [
    track("Companion", minutes(720), "Revert on zero HP or touch dismissal. Record reuse delay."),
  ], spells: ["animal messenger"], guidance: "Use the raven as messenger.", sections: { "silver raven (uncommon)": ["Companion"] } },
  { name: "Fine gold chain set with a fire opal", excluded: mundane },
  { name: "Fire Opal", excluded: passive },
  { name: "Flour", excluded: mundane },
  { name: "Folding Boat", excluded: passive, skipped: ["first command word", "second command word", "third command word"] },
  { name: "Fragmentation Grenade", excluded: immediate },
  { name: "Garnet", excluded: passive },
  { name: "Gauntlets of Ogre Power", excluded: passive },
  { name: "Gem of Brightness", tracks: [
    track("First Command Word", manual, "Light ends on command or another function."),
    track("Second Command Word", minutes(1), "Single failed saver.", { conditions: conditions("blinded"), saves: repeat("con", 15) }),
    track("Third Command Word", minutes(1), "Apply only to failed savers in cone.", { conditions: conditions("blinded"), saves: repeat("con", 15) }),
  ], sections: { "first command word": ["First Command Word"], "second command word": ["Second Command Word"], "third command word": ["Third Command Word"] } },
  { name: "Gem of Seeing", tracks: [
    track("Truesight", minutes(10), "Track enhanced sight."),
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
  ], spells: ["darkvision", "see invisibility"], guidance: "Darkvision targets the user only.", sections: { "coven sensor": ["Coven Sensor"] }, skipped: ["creating a hag eye"] },
  { name: "Hand of Vecna", tracks: [
    track("Hand compulsion", minutes(480), "After casting, resolve DC 18 Suggestion against the wielder. End on completion or disruption.", { conditions: conditions("charmed") }),
  ], spells: ["finger of death", "sleep", "slow", "teleport"], dc: 18, sections: { "properties of the hand": ["finger of death", "sleep", "slow", "teleport", "Hand compulsion"], "properties of the hand/spellcasting": ["finger of death", "sleep", "slow", "teleport"] }, skipped: ["attuning to the hand", "destroying the eye and hand", "properties of the hand/great strength", "properties of the hand/icy touch", "random properties of the eye and hand"] },
  { name: "Handheld mirror set in a painted wooden frame", excluded: mundane },
  { name: "Hat of Disguise", spells: ["disguise self"] },
  { name: "Hat of Many Spells", tracks: [
    track("Unknown Spell", manual, "Use the chosen Wizard spell on success. On mishap select the rolled outcome instead."),
    track("Stun", next("source", "end"), "Apply to wearer.", { conditions: conditions("stunned") }),
    track("Butterflies", minutes(1), "Track swarm location."),
    track("Sickness", minutes(60), "Apply to wearer.", { conditions: conditions("poisoned") }),
    track("Stone", next("source", "end"), "Apply to wearer.", { conditions: conditions("petrified") }),
    track("Creature", minutes(60), "Remove at zero HP."),
    track("Portal", next("source", "end"), "Record destination and location."),
    track("Item", minutes(60), "Remove if consumed or destroyed."),
  ], spells: ["enlarge/reduce", "faerie fire", "fireball", "gust of wind", "invisibility", "lightning bolt", "phantasmal force", "polymorph", "stinking cloud"], guidance: "Use the rolled mishap and prescribed target or size.", sections: { "unknown spell": ["Unknown Spell"] }, skipped: ["spellcasting focus"] },
  { name: "Hat of Vermin", tracks: [
    track("Summon", minutes(60), "Remove at zero HP. Creature is independent."),
  ] },
  { name: "Hat of Wizardry", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves with the item's casting values. Skip instantaneous results."),
  ], sections: { "unknown spell": ["Stored or chosen spell"] }, skipped: ["spellcasting focus"] },
  { name: "Headband of Intellect", excluded: passive },
  { name: "Helm of Brilliance", tracks: [
    track("Fire Opal Flames", manual, "End on dismissal, dropping or stowing weapon."),
  ], spells: ["daylight", "fireball", "prismatic spray", "wall of fire"], dc: 18, sections: { "fire opal flames": ["Fire Opal Flames"], "spells": ["daylight", "fireball", "prismatic spray", "wall of fire"] }, skipped: ["diamond light", "ruby resistance", "taking fire damage"] },
  { name: "Helm of Comprehending Languages", spells: ["comprehend languages"] },
  { name: "Helm of Telepathy", spells: ["detect thoughts", "suggestion"], dc: 13 },
  { name: "Helm of Teleportation", spells: ["teleport"] },
  { name: "Hematite", excluded: passive },
  { name: "Heward's Handy Haversack", tracks: [
    track("Air supply", manual, "Divide ten minutes by occupants. Start suffocation at expiry."),
  ] },
  { name: "Heward's Handy Spice Pouch", excluded: passive },
  { name: "Horn of Blasting", tracks: [
    track("Blast", minutes(1), "Only failed DC 15 Constitution saves.", { conditions: conditions("deafened") }),
  ] },
  { name: "Horn of Silent Alarm", excluded: passive },
  { name: "Horn of Valhalla, Brass", tracks: [
    track("Berserkers", minutes(60), "Check horn requirement for allegiance. Remove defeated summons."),
  ] },
  { name: "Horn of Valhalla, Bronze", tracks: [
    track("Berserkers", minutes(60), "Check horn requirement for allegiance. Remove defeated summons."),
  ] },
  { name: "Horn of Valhalla, Iron", tracks: [
    track("Berserkers", minutes(60), "Check horn requirement for allegiance. Remove defeated summons."),
  ] },
  { name: "Horn of Valhalla, Silver", tracks: [
    track("Berserkers", minutes(60), "Check horn requirement for allegiance. Remove defeated summons."),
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
    spellModes: { "protection from energy": ["Lightning"] }, guidance: "Protection from Energy grants only Lightning resistance.",
    spells: ["cure wounds", "dispel magic", "fly", "invisibility", "levitate", "protection from energy", "protection from evil and good"] },
  { name: "Instrument of the Bards, Cli Lyre", spells: ["fly", "invisibility", "levitate", "protection from evil and good", "stone shape", "wall of fire", "wind wall"] },
  { name: "Instrument of the Bards, Doss Lute",
    spellModes: { "protection from energy": ["Fire"] }, guidance: "Protection from Energy grants only Fire resistance.",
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
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves with the item's casting values. Skip instantaneous results."),
  ] },
  { name: "Ioun Stone, Strength", excluded: passive },
  { name: "Ioun Stone, Sustenance", excluded: passive },
  { name: "Iron", excluded: mundane },
  { name: "Iron Bands of Bilarro", tracks: [
    track("Bound", manual, "Release by command or broken bands. Track failed attempts separately.", { conditions: conditions("restrained") }),
    track("Failed escape", minutes(1440), "This creature automatically fails further attempts."),
  ] },
  { name: "Iron Flask", tracks: [
    track("Captured", manual, "Record occupant until released. Prior prisoners have advantage against recapture."),
    track("Service", minutes(60), "On release track obedience and exceptions."),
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
    track("Revealing light", minutes(360), "Check fuel and range for revealing invisible creatures."),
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
    track("Terror", minutes(1), "Track forced retreat.", { conditions: conditions("frightened"), saves: repeat("wis", 15) }),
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
    track("Latent poison", manual, "At midnight resolve DC 17 Constitution unless neutralized."),
  ] },
  { name: "Mirror of Life Trapping", tracks: [
    track("Trapped", manual, "Record cell until released or mirror breaks."),
  ] },
  { name: "Moonstone", excluded: passive },
  { name: "Moss Agate", excluded: passive },
  { name: "Mystery Key", excluded: passive },
  { name: "Nature's Mantle", excluded: passive },
  { name: "Necklace of Adaptation", excluded: passive },
  { name: "Necklace of Fireballs", spells: ["fireball"], dc: 15 },
  { name: "Necklace of Prayer Beads", spells: ["bless", "cure wounds", "greater restoration", "guardian of faith", "shining smite", "wind walk"], guidance: "Use the selected bead and its casting time." },
  { name: "Necklace string of small pink pearls", excluded: mundane },
  { name: "Nolzur's Marvelous Pigments", tracks: [
    track("Painting", minutes(10), "Check interruption while completing the painted area.", { concentration: true }),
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
    track("Call Dragons", manual, "Record responding dragons until arrival."),
  ], spells: ["daylight", "death ward", "detect magic", "scrying"], dc: 18, sections: { "call dragons": ["Call Dragons"], "spells": ["daylight", "death ward", "detect magic", "scrying"] }, skipped: ["destroying an orb", "random properties"] },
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
    track("Perfume", minutes(60), "Check social advantage in range."),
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
    track("Control", manual, "Keep playing each round. Check range at swarm turn start. Beyond 30 feet switch to immunity."),
    track("Immunity", minutes(1440), "After successful save mark immunity to this particular effect."),
  ] },
  { name: "Platinum", excluded: mundane },
  { name: "Platinum bracelet set with an emerald", excluded: mundane },
  { name: "Pole of Angling", excluded: passive },
  { name: "Pole of Collapsing", excluded: passive },
  { name: "Portable Hole", tracks: [
    track("Air supply", manual, "Divide one hour by occupants. Start suffocation at expiry."),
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
    track("Giant Strength", minutes(60), "Use named giant score only if higher. Restore previous Strength at expiry."),
  ] },
  { name: "Potion of Cold Resistance", tracks: [
    track("Resistance", minutes(60), "Resist the named damage type."),
  ] },
  { name: "Potion of Comprehension", tracks: [
    track("Comprehension", minutes(60), "Apply Comprehend Languages."),
  ] },
  { name: "Potion of Diminution", tracks: [
    track("Reduce", manual, "Roll 1d4 hours. Apply only the reduced size and damage adjustments."),
  ] },
  { name: "Potion of Fire Breath", tracks: [
    track("Fire breath", minutes(60), "End after three breaths. Resolve DC 13 Dexterity per use."),
  ] },
  { name: "Potion of Fire Giant Strength", tracks: [
    track("Giant Strength", minutes(60), "Use named giant score only if higher. Restore previous Strength at expiry."),
  ] },
  { name: "Potion of Fire Resistance", tracks: [
    track("Resistance", minutes(60), "Resist the named damage type."),
  ] },
  { name: "Potion of Flying", tracks: [
    track("Flight", minutes(60), "Allow hovering. Check landing at expiry."),
  ] },
  { name: "Potion of Force Resistance", tracks: [
    track("Resistance", minutes(60), "Resist the named damage type."),
  ] },
  { name: "Potion of Frost Giant Strength", tracks: [
    track("Giant Strength", minutes(60), "Use named giant score only if higher. Restore previous Strength at expiry."),
  ] },
  { name: "Potion of Gaseous Form", tracks: [
    track("Gaseous Form", minutes(60), "Track gaseous restrictions until dismissed."),
  ] },
  { name: "Potion of Greater Healing", excluded: immediate },
  { name: "Potion of Greater Invisibility", tracks: [
    track("Greater invisibility", minutes(60), "Keep through attacks and spells.", { conditions: conditions("invisible") }),
  ] },
  { name: "Potion of Growth", tracks: [
    track("Enlarge", minutes(10), "Apply increased size and damage adjustments."),
  ] },
  { name: "Potion of Healing", excluded: immediate },
  { name: "Potion of Heroism", tracks: [
    track("Heroism", minutes(60), "Grant 10 temporary HP and Bless. Remove remaining temporary HP at expiry."),
  ] },
  { name: "Potion of Hill Giant Strength", tracks: [
    track("Giant Strength", minutes(60), "Use named giant score only if higher. Restore previous Strength at expiry."),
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
    track("Speed", minutes(1), "Apply Haste bonuses and extra action. End cleanly without lethargy."),
  ] },
  { name: "Potion of Stone Giant Strength", tracks: [
    track("Giant Strength", minutes(60), "Use named giant score only if higher. Restore previous Strength at expiry."),
  ] },
  { name: "Potion of Storm Giant Strength", tracks: [
    track("Giant Strength", minutes(60), "Use named giant score only if higher. Restore previous Strength at expiry."),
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
    track("Anchor", minutes(1440), "Hold vessel in place."),
  ] },
  { name: "Quaal's Feather Token, Bird", tracks: [
    track("Bird", manual, "Track travel and required rest until departure."),
  ] },
  { name: "Quaal's Feather Token, Fan", tracks: [
    track("Fan", minutes(480), "Track wind or early dismissal."),
  ] },
  { name: "Quaal's Feather Token, Swan Boat", tracks: [
    track("Boat", minutes(1440), "Track vessel until dismissal."),
  ] },
  { name: "Quaal's Feather Token, Tree", excluded: immediate },
  { name: "Quaal's Feather Token, Whip", tracks: [
    track("Whip", minutes(60), "Track attacks. End on dismissal, death or incapacitation."),
  ] },
  { name: "Quarterstaff of the Acrobat", excluded: passive, skipped: ["acrobatic assist (quarterstaff and 10-foot pole forms only)", "attack deflection (quarterstaff form only)", "ranged weapon (quarterstaff form only)"] },
  { name: "Quartz", excluded: passive },
  { name: "Quiver of Ehlonna", excluded: passive },
  { name: "Red Dragon Scale Mail", excluded: passive },
  { name: "Rhodochrosite", excluded: passive },
  { name: "Ring of Acid Resistance", excluded: passive },
  { name: "Ring of Animal Influence", spells: ["animal friendship", "fear", "speak with animals"], dc: 13, guidance: "Fear affects Beasts only." },
  { name: "Ring of Cold Resistance", excluded: passive },
  { name: "Ring of Djinni Summoning", tracks: [
    track("Djinni", minutes(60), "Remove on zero HP. Record resummoning delay.", { concentration: true }),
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
  { name: "Ring of Jumping", spells: ["jump"] },
  { name: "Ring of Lightning Resistance", excluded: passive },
  { name: "Ring of Mind Shielding", tracks: [
    track("Soul", manual, "Record resident soul until departure."),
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
    track("Lightning Spheres", minutes(1), "Track each sphere until discharged.", { concentration: true }),
  ], spells: ["dancing lights", "faerie fire", "light"], sections: { "faerie fire": ["faerie fire"], "lightning spheres": ["Lightning Spheres"] }, skipped: ["shooting stars"] },
  { name: "Ring of Spell Storing", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves with the item's casting values. Skip instantaneous results."),
  ] },
  { name: "Ring of Spell Turning", excluded: passive },
  { name: "Ring of Swimming", excluded: passive },
  { name: "Ring of Telekinesis", spells: ["telekinesis"] },
  { name: "Ring of the Ram", excluded: passive },
  { name: "Ring of Three Wishes", spells: ["wish"] },
  { name: "Ring of Thunder Resistance", excluded: passive },
  { name: "Ring of Warmth", excluded: passive },
  { name: "Ring of Water Walking", spells: ["water walk"], guidance: "Target the wearer only." },
  { name: "Ring of X-ray Vision", tracks: [
    track("Vision", minutes(1), "Check repeat use before long rest for DC 15 Constitution and exhaustion."),
    track("Repeat risk", manual, "Clear at long rest."),
  ] },
  { name: "Rival Coin", tracks: [
    track("Heads", next("target", "end"), "Disadvantage on next attack after failed save. Remove when spent."),
  ], sections: { "heads": ["Heads"] }, skipped: ["tails"] },
  { name: "Robe of Eyes", tracks: [
    track("Light", minutes(1), "Light on robe.", { conditions: conditions("blinded"), saves: repeat("con", 11) }),
    track("Daylight", minutes(1), "Daylight nearby.", { conditions: conditions("blinded"), saves: repeat("con", 15) }),
  ], sections: { "drawbacks": ["Light", "Daylight"] }, skipped: ["all-around vision", "special senses"] },
  { name: "Robe of Scintillating Colors", tracks: [
    track("Dazzling hues", next("source", "end"), "Hinder attacks against wearer. Check observers separately."),
    track("Failed save", next("source", "end"), "End with robe display.", { conditions: conditions("stunned") }),
  ] },
  { name: "Robe of Stars", tracks: [
    track("Astral travel", manual, "Record departure and return action."),
  ] },
  { name: "Robe of the Archmagi", excluded: passive, skipped: ["armor", "magic resistance", "war mage"] },
  { name: "Robe of Useful Items", excluded: passive },
  { name: "Rod of Absorption", excluded: passive },
  { name: "Rod of Alertness", tracks: [
    track("Protective Aura", minutes(10), "Apply bonuses in range until rod is uprooted."),
  ], spells: ["detect evil and good", "detect magic", "detect poison and disease", "see invisibility"], sections: { "protective aura": ["Protective Aura"], "spells": ["detect evil and good", "detect magic", "detect poison and disease", "see invisibility"] }, skipped: ["alertness"] },
  { name: "Rod of Lordly Might", tracks: [
    track("Buttons", manual, "Record chosen form until switched or reset."),
    track("Paralyze", minutes(1), "On failed Constitution.", { conditions: conditions("paralyzed"), saves: repeat("con", 17) }),
    track("Terrify", minutes(1), "On failed Wisdom.", { conditions: conditions("frightened"), saves: repeat("wis", 17) }),
  ], sections: { "buttons": ["Buttons"], "buttons/button 1": ["Buttons"], "buttons/button 2": ["Buttons"], "buttons/button 3": ["Buttons"], "buttons/button 4": ["Buttons"], "buttons/button 5": ["Buttons"], "buttons/button 6": ["Buttons"], "paralyze": ["Paralyze"], "terrify": ["Terrify"] }, skipped: ["drain life"] },
  { name: "Rod of Resurrection", spells: ["heal", "resurrection"] },
  { name: "Rod of Rulership", tracks: [
    track("Rule", minutes(480), "Track affected subjects. End individually on hostile treatment.", { conditions: conditions("charmed") }),
  ] },
  { name: "Rod of Security", tracks: [
    track("Refuge", manual, "Divide 200 days by occupants. Track hourly healing and return."),
  ] },
  { name: "Rope of Climbing", tracks: [
    track("Climb", manual, "Track movement each turn until destination or command."),
  ] },
  { name: "Rope of Entanglement", tracks: [
    track("Entangle", manual, "End on release, escape or destruction.", { conditions: conditions("restrained") }),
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
    track("Protection", minutes(5), "Bar named type. End on forced overlap by reader. Record individual DC 15 Charisma bypasses."),
  ] },
  { name: "Scroll of Protection (Beasts)", tracks: [
    track("Protection", minutes(5), "Bar named type. End on forced overlap by reader. Record individual DC 15 Charisma bypasses."),
  ] },
  { name: "Scroll of Protection (Celestials)", tracks: [
    track("Protection", minutes(5), "Bar named type. End on forced overlap by reader. Record individual DC 15 Charisma bypasses."),
  ] },
  { name: "Scroll of Protection (Constructs)", tracks: [
    track("Protection", minutes(5), "Bar named type. End on forced overlap by reader. Record individual DC 15 Charisma bypasses."),
  ] },
  { name: "Scroll of Protection (Dragons)", tracks: [
    track("Protection", minutes(5), "Bar named type. End on forced overlap by reader. Record individual DC 15 Charisma bypasses."),
  ] },
  { name: "Scroll of Protection (Elementals)", tracks: [
    track("Protection", minutes(5), "Bar named type. End on forced overlap by reader. Record individual DC 15 Charisma bypasses."),
  ] },
  { name: "Scroll of Protection (Fey)", tracks: [
    track("Protection", minutes(5), "Bar named type. End on forced overlap by reader. Record individual DC 15 Charisma bypasses."),
  ] },
  { name: "Scroll of Protection (Fiends)", tracks: [
    track("Protection", minutes(5), "Bar named type. End on forced overlap by reader. Record individual DC 15 Charisma bypasses."),
  ] },
  { name: "Scroll of Protection (Giants)", tracks: [
    track("Protection", minutes(5), "Bar named type. End on forced overlap by reader. Record individual DC 15 Charisma bypasses."),
  ] },
  { name: "Scroll of Protection (Humanoids)", tracks: [
    track("Protection", minutes(5), "Bar named type. End on forced overlap by reader. Record individual DC 15 Charisma bypasses."),
  ] },
  { name: "Scroll of Protection (Monstrosities)", tracks: [
    track("Protection", minutes(5), "Bar named type. End on forced overlap by reader. Record individual DC 15 Charisma bypasses."),
  ] },
  { name: "Scroll of Protection (Oozes)", tracks: [
    track("Protection", minutes(5), "Bar named type. End on forced overlap by reader. Record individual DC 15 Charisma bypasses."),
  ] },
  { name: "Scroll of Protection (Plants)", tracks: [
    track("Protection", minutes(5), "Bar named type. End on forced overlap by reader. Record individual DC 15 Charisma bypasses."),
  ] },
  { name: "Scroll of Protection (Undead)", tracks: [
    track("Protection", minutes(5), "Bar named type. End on forced overlap by reader. Record individual DC 15 Charisma bypasses."),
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
  { name: "Sending Stones", spells: ["sending"] },
  { name: "Sentinel Shield", excluded: passive },
  { name: "Serpent Venom", excluded: immediate },
  { name: "Set of gold nesting dolls", excluded: mundane },
  { name: "Sheep", excluded: mundane },
  { name: "Shield of Expression", excluded: passive },
  { name: "Shield of Missile Attraction", tracks: [
    track("Curse", manual, "Track redirected attacks until curse removal."),
  ], sections: { "curse": ["Curse"] } },
  { name: "Shield of the Cavalier", tracks: [
    track("Protective Field", minutes(1), "Mark barrier and block transit.", { concentration: true }),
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
    track("Smoke", minutes(1), "Mark cloud. Check wind dispersal."),
  ] },
  { name: "Sovereign Glue", tracks: [
    track("Bond", minutes(1), "Track setting time before permanent adhesion."),
  ] },
  { name: "Spell Scroll (Cantrip)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13. Skip instantaneous results."),
  ] },
  { name: "Spell Scroll (Level 1)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spell Scroll (Level 2)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spell Scroll (Level 3)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 15. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spell Scroll (Level 4)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 15. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spell Scroll (Level 5)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 17. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spell Scroll (Level 6)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 17. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spell Scroll (Level 7)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 18. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spell Scroll (Level 8)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 18. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spell Scroll (Level 9)", tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 19. Skip instantaneous results."),
  ], skipped: ["copying a scroll into a spellbook"] },
  { name: "Spellguard Shield", excluded: passive },
  { name: "Sphere of Annihilation", tracks: [
    track("Controlling the Sphere", next("source", "start"), "On successful check track control until next turn."),
  ], sections: { "controlling the sphere": ["Controlling the Sphere"] }, skipped: ["sphere interactions"] },
  { name: "Spinel", excluded: passive },
  { name: "Spirit Board", spells: ["augury", "commune"] },
  { name: "Staff of Adornment", excluded: passive },
  { name: "Staff of Birdcalls", excluded: passive, skipped: ["regaining charges"] },
  { name: "Staff of Charming", spells: ["charm person", "command", "comprehend languages"], sections: { "cast spell": ["charm person", "command", "comprehend languages"] }, skipped: ["reflect enchantment", "regaining charges", "resist enchantment"] },
  { name: "Staff of Fire", spells: ["burning hands", "fireball", "wall of fire"], sections: { "spells": ["burning hands", "fireball", "wall of fire"] }, skipped: ["regaining charges"] },
  { name: "Staff of Flowers", excluded: passive, skipped: ["regaining charges"] },
  { name: "Staff of Frost", spells: ["cone of cold", "fog cloud", "ice storm", "wall of ice"], sections: { "spells": ["cone of cold", "fog cloud", "ice storm", "wall of ice"] }, skipped: ["regaining charges"] },
  { name: "Staff of Healing", spells: ["cure wounds", "lesser restoration", "mass cure wounds"], skipped: ["regaining charges"] },
  { name: "Staff of Power", spells: ["cone of cold", "fireball", "globe of invulnerability", "hold monster", "levitate", "lightning bolt", "magic missile", "ray of enfeeblement", "wall of force"], sections: { "spells": ["cone of cold", "fireball", "globe of invulnerability", "hold monster", "levitate", "lightning bolt", "magic missile", "ray of enfeeblement", "wall of force"] }, skipped: ["regaining charges", "retributive strike"] },
  { name: "Staff of Striking", excluded: passive, skipped: ["regaining charges"] },
  { name: "Staff of Swarming Insects", tracks: [
    track("Insect Cloud", minutes(10), "Heavy obscurement for others. Check dispersal."),
  ], spells: ["giant insect", "insect plague"], sections: { "insect cloud": ["Insect Cloud"], "spells": ["giant insect", "insect plague"] }, skipped: ["regaining charges"] },
  { name: "Staff of the Adder", tracks: [
    track("Adder", minutes(1), "Allow snake attacks until reverted."),
  ] },
  { name: "Staff of the Magi", spells: ["arcane lock", "conjure elemental", "detect magic", "dispel magic", "enlarge/reduce", "fireball", "flaming sphere", "ice storm", "invisibility", "knock", "light", "lightning bolt", "mage hand", "passwall", "plane shift", "protection from evil and good", "telekinesis", "wall of fire", "web"], sections: { "spells": ["arcane lock", "conjure elemental", "detect magic", "dispel magic", "enlarge/reduce", "fireball", "flaming sphere", "ice storm", "invisibility", "knock", "light", "lightning bolt", "mage hand", "passwall", "plane shift", "protection from evil and good", "telekinesis", "wall of fire", "web"] }, skipped: ["regaining charges", "retributive strike", "spell absorption"] },
  { name: "Staff of the Python", tracks: [
    track("Python", manual, "Track commands until recalled or destroyed."),
  ] },
  { name: "Staff of the Woodlands", tracks: [
    track("Tree Form", manual, "Record transformation until reversed."),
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
    track("Sunlight", manual, "Record radius changes until extinguished."),
  ], sections: { "sunlight": ["Sunlight"] }, skipped: ["blade of radiance"] },
  { name: "Sword of Answering", excluded: passive },
  { name: "Sword of Kas", tracks: [
    track("Bloodthirst", minutes(1), "Check for blood before DC 15 Charisma."),
    track("Domination", manual, "On failure track sword control until demand is met.", { conditions: conditions("charmed") }),
    track("Blade of Defense", next("source", "start"), "Record transferred attack bonus as AC."),
  ], spells: ["call lightning", "divine word", "finger of death"], dc: 18, sections: { "bloodthirst": ["Bloodthirst"], "spells": ["call lightning", "divine word", "finger of death"], "spirit of kas": ["Blade of Defense"], "spirit of kas/blade of defense": ["Blade of Defense"] }, skipped: ["destroying the sword", "magic weapon", "personality", "random properties", "sentience", "spirit of kas/battle hunger", "spirit of kas/necrotic resistance"] },
  { name: "Talisman of Pure Good", excluded: passive, skipped: ["holy symbol", "pure rebuke"] },
  { name: "Talisman of the Sphere", excluded: passive },
  { name: "Talisman of Ultimate Evil", excluded: passive, skipped: ["holy symbol", "ultimate end"] },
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
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves with the item's casting values. Skip instantaneous results."),
  ] },
  { name: "Tome of Understanding", excluded: passive },
  { name: "Topaz", excluded: passive },
  { name: "Torpor", tracks: [
    track("Torpor", manual, "Roll 4d6 hours and halve Speed.", { conditions: conditions("poisoned") }),
  ] },
  { name: "Tourmaline", excluded: passive },
  { name: "Trident of Fish Command", spells: ["dominate beast"], dc: 15, guidance: "Choose a Beast with a Swim Speed." },
  { name: "Truth Serum", tracks: [
    track("Truth", minutes(60), "Prevent deliberate lies.", { conditions: conditions("poisoned") }),
  ] },
  { name: "Turquoise", excluded: passive },
  { name: "Universal Solvent", excluded: immediate },
  { name: "Veteran's Cane", excluded: immediate },
  { name: "Wand of Binding", spells: ["hold monster", "hold person"], dc: 17, sections: { "spells": ["hold monster", "hold person"] }, skipped: ["regaining charges"] },
  { name: "Wand of Conducting", tracks: [
    track("Music", manual, "End when waving stops."),
  ], skipped: ["regaining charges"] },
  { name: "Wand of Enemy Detection", tracks: [
    track("Detection", minutes(1), "Track nearest hostile direction while held."),
  ], skipped: ["regaining charges"] },
  { name: "Wand of Fear", spellModes: { command: ["Flee", "Grovel"] },
    guidance: "Use Flee or Grovel for Command and a 60-foot cone for Fear.",
    spells: ["command", "fear"], dc: 15, sections: { "spells": ["command", "fear"] }, skipped: ["regaining charges"] },
  { name: "Wand of Fireballs", spells: ["fireball"], dc: 15, skipped: ["regaining charges"] },
  { name: "Wand of Lightning Bolts", spells: ["lightning bolt"], dc: 15, skipped: ["regaining charges"] },
  { name: "Wand of Magic Detection", spells: ["detect magic"] },
  { name: "Wand of Magic Missiles", spells: ["magic missile"], skipped: ["regaining charges"] },
  { name: "Wand of Orcus", tracks: [
    track("Call Undead", manual, "Track servants until destroyed or next dawn. Check Orcus exception."),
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
    track("Enlarge", minutes(1), "Closest eligible target or wielder. Increase size as a spell effect."),
    track("Creature", minutes(60), "Remove at zero HP."),
    track("Grass", minutes(1), "Track overgrowth."),
    track("Shrink", minutes(1), "Reduce wielder only."),
    track("Leaves", minutes(1440), "End if picked."),
    track("Flash", minutes(1), "Apply to failed savers in burst.", { conditions: conditions("blinded"), saves: repeat("con", 15) }),
    track("Turning to stone", manual, "On repeat failure replace restraint with petrification.", { conditions: conditions("restrained"), saves: repeat("con", 15, { onFailure: "manual" }) }),
    track("Stone", manual, "After second failure only. End on restorative magic.", { conditions: conditions("petrified") }),
  ], spells: ["darkness", "faerie fire", "fireball", "gust of wind", "invisibility", "lightning bolt", "polymorph", "slow", "stinking cloud"], dc: 15, guidance: "Use rolled targets and forms, including self for invisibility.", skipped: ["regaining charges"] },
  { name: "Wave", spells: ["dominate beast", "globe of invulnerability"], dc: 20, guidance: "Aquatic beasts only for domination. Globe is level nine.", sections: { "aquatic command": ["dominate beast"], "globe of invulnerability": ["globe of invulnerability"] }, skipped: ["combat ready", "destroying wave", "personality", "sentience", "underwater adaptation"] },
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
    track("Curse", manual, "Disadvantage with other weapons. Check DC 15 Wisdom when damaged."),
    track("Berserk", manual, "Attack nearest perceived creature. End at turn start if none perceived within 60 feet."),
  ], sections: { "curse": ["Curse"] } },
  { name: "Cast-Off Armor", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "Dancing Sword", origin: "magicvariant", bases: basesForDancingSword, tracks: [
    track("Dancing", manual, "Count four attacks. End on grasp or beyond 30 feet."),
  ] },
  { name: "Defender", origin: "magicvariant", bases: basesForDefender, tracks: [
    track("Defense", next("source", "start"), "Shift up to three attack bonus points into AC while held."),
  ] },
  { name: "Demon Armor", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Curse", manual, "Track curse until lifted."),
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
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13. Skip instantaneous results."),
  ] },
  { name: "Enspelled Armor (Level 1)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13. Skip instantaneous results."),
  ] },
  { name: "Enspelled Armor (Level 2)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13. Skip instantaneous results."),
  ] },
  { name: "Enspelled Armor (Level 3)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 15. Skip instantaneous results."),
  ] },
  { name: "Enspelled Armor (Level 4)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 15. Skip instantaneous results."),
  ] },
  { name: "Enspelled Armor (Level 5)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 17. Skip instantaneous results."),
  ] },
  { name: "Enspelled Armor (Level 6)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 17. Skip instantaneous results."),
  ] },
  { name: "Enspelled Armor (Level 7)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 18. Skip instantaneous results."),
  ] },
  { name: "Enspelled Armor (Level 8)", origin: "magicvariant", bases: basesFor1Armor, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 18. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Cantrip)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Level 1)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Level 2)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 13. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Level 3)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 15. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Level 4)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 15. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Level 5)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 17. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Level 6)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 17. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Level 7)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 18. Skip instantaneous results."),
  ] },
  { name: "Enspelled Weapon (Level 8)", origin: "magicvariant", bases: basesForDragonSlayer, tracks: [
    track("Stored or chosen spell", manual, "Select the actual spell and level. Use its preset for timing, concentration and saves at DC 18. Skip instantaneous results."),
  ] },
  { name: "Executioner's Axe", origin: "magicvariant", bases: basesForExecutionersAxe, excluded: immediate },
  { name: "Flame Tongue", origin: "magicvariant", bases: basesForDefender, tracks: [
    track("Ignition", manual, "End on command, dropping or stowing."),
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
    track("Blindness", minutes(1), "Only if this property was rolled.", { conditions: conditions("blinded"), saves: repeat("con", 15) }),
  ], skipped: ["minor property", "personality", "sentience"] },
  { name: "Nine Lives Stealer", origin: "magicvariant", bases: basesForDragonSlayer, excluded: immediate, skipped: ["life stealing"] },
  { name: "Oathbow", origin: "magicvariant", bases: basesForEnergyBow, tracks: [
    track("Sworn enemy", manual, "Mark one enemy until death or seventh dawn. Penalize other weapons."),
    track("New oath blocked", manual, "After enemy death wait for next dawn."),
  ] },
  { name: "Plate Armor of Etherealness (*)", origin: "magicvariant", bases: basesForDwarvenPlate, tracks: [
    track("Etherealness", minutes(480), "End on armor removal or repeated command."),
  ] },
  { name: "Silvered Weapon", origin: "magicvariant", bases: basesForDragonSlayer, excluded: passive },
  { name: "Smoldering Armor", origin: "magicvariant", bases: basesFor1Armor, excluded: passive },
  { name: "Sword of Life Stealing", origin: "magicvariant", bases: basesForFrostBrand, excluded: immediate },
  { name: "Sword of Sharpness", origin: "magicvariant", bases: basesForSwordofSharpness, excluded: immediate },
  { name: "Sword of Vengeance", origin: "magicvariant", bases: basesForFrostBrand, tracks: [
    track("Curse", manual, "Track curse and check Wisdom on damage."),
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
  { name: "Cobbler's Tools", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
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
  { name: "Tinker's Tools", origin: "baseitem", source: "XPHB", excluded: passive, skipped: ["ability:", "craft:", "utilize:"] },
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
    track("Hazard", manual, "Mark square until recovered."),
    track("Fall", manual, "Failed Dexterity. End on standing.", { conditions: conditions("prone") }),
  ] },
  { name: "Barrel", source: "XPHB", excluded: passive },
  { name: "Basic Poison", source: "XPHB", tracks: [
    track("Coating", minutes(1), "Consume when poison damage dealt."),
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
    track("Hazard", manual, "Mark square until recovered."),
    track("Stopped", next("target", "start"), "Speed zero after failed save."),
  ] },
  { name: "Camel", source: "XPHB", excluded: mundane },
  { name: "Candle", source: "XPHB", tracks: [
    track("Light", minutes(60), "Track burn time until extinguished."),
  ] },
  { name: "Carriage", source: "XPHB", excluded: mundane },
  { name: "Cart", source: "XPHB", excluded: mundane },
  { name: "Chain", source: "XPHB", tracks: [
    track("Bound legs", manual, "Remove on escape or breakage.", { conditions: conditions("restrained") }),
    track("Other binding", manual, "Record bound limbs and escape check."),
  ] },
  { name: "Chariot", source: "XPHB", excluded: mundane },
  { name: "Cheese (wedge)", source: "XPHB", excluded: mundane },
  { name: "Chest", source: "XPHB", excluded: passive },
  { name: "Climber's Kit", source: "XPHB", excluded: passive },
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
  { name: "Hooded Lantern", source: "XPHB", excluded: passive },
  { name: "Hunting Trap", source: "XPHB", tracks: [
    track("Tether", manual, "Limit movement until freed. Deal piercing damage on failed escape."),
    track("Stopped", next("target", "start"), "Prevent movement after trigger."),
  ] },
  { name: "Ink", source: "XPHB", excluded: passive },
  { name: "Ink Pen", source: "XPHB", excluded: passive },
  { name: "Iron Pot", source: "XPHB", excluded: passive },
  { name: "Iron Spike", source: "XPHB", excluded: passive },
  { name: "Iron Spikes", source: "XPHB", excluded: passive },
  { name: "Jug", source: "XPHB", excluded: passive },
  { name: "Keelboat", source: "XPHB", excluded: mundane },
  { name: "Ladder", source: "XPHB", excluded: passive },
  { name: "Lamp", source: "XPHB", excluded: passive },
  { name: "Lock", source: "XPHB", excluded: passive },
  { name: "Longship", source: "XPHB", excluded: mundane },
  { name: "Magnifying Glass", source: "XPHB", excluded: passive },
  { name: "Manacles", source: "XPHB", tracks: [
    track("Bound", manual, "Disadvantage on attacks until freed."),
    track("Anchored", manual, "Disadvantage on attacks. End restraint on detachment.", { conditions: conditions("restrained") }),
  ] },
  { name: "Map", source: "XPHB", excluded: passive },
  { name: "Map or Scroll Case", source: "XPHB", excluded: passive },
  { name: "Mastiff", source: "XPHB", excluded: mundane },
  { name: "Military Saddle", source: "XPHB", excluded: passive },
  { name: "Mirror", source: "XPHB", excluded: passive },
  { name: "Mule", source: "XPHB", excluded: mundane },
  { name: "Navigator's Tools", source: "XPHB", excluded: passive, skipped: ["ability:", "utilize:"] },
  { name: "Net", source: "XPHB", tracks: [
    track("Caught", manual, "Remove after escape or net destruction.", { conditions: conditions("restrained") }),
  ] },
  { name: "Oil", source: "XPHB", tracks: [
    track("Dousing a Creature or an Object", minutes(1), "Apply extra damage when ignited."),
    track("Dousing a Space", { kind: "rounds", count: 2, anchor: "source", boundary: "end" }, "Start at ignition. Damage on entry or turn end once per turn."),
    track("Fuel", minutes(360), "Track remaining lamp fuel."),
  ], sections: { "dousing a creature or an object": ["Dousing a Creature or an Object"], "dousing a space": ["Dousing a Space"], "fuel": ["Fuel"] } },
  { name: "Paper", source: "XPHB", excluded: passive },
  { name: "Parchment", source: "XPHB", excluded: passive },
  { name: "Perfume", source: "XPHB", tracks: [
    track("Scent", minutes(60), "Check social advantage."),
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
    track("Bound legs", manual, "Remove on escape or breakage.", { conditions: conditions("restrained") }),
    track("Other binding", manual, "Record bound limbs and escape check."),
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
