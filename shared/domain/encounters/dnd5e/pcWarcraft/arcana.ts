import { writingCost } from "../pcWizard/writing.js";

/** XDMG pp. 326–327. The favor is limited to Arcana, even at the same rarity.
 * Expand choices so an archmage's offer can name its actual variant and scroll level. */
export const rarities = ["Common", "Uncommon", "Rare", "Very Rare", "Legendary"] as const;
const byRarity = [
  [
    "Bead of Nourishment", "Bead of Refreshment", "Candle of the Deep", "Cloak of Billowing", "Cloak of Many Fashions",
    "Clothes of Mending", "Dark Shard Amulet", "Enduring Spellbook", "Ersatz Eye", "Hat of Vermin", "Hat of Wizardry",
    "Heward's Handy Spice Pouch", "Horn of Silent Alarm", "Instrument of Illusions", "Instrument of Scribing", "Lock of Trickery",
    "Mystery Key", "Orb of Direction", "Orb of Time", "Perfume of Bewitching", "Pipe of Smoke Monsters", "Potion of Climbing",
    "Potion of Comprehension", "Pot of Awakening", "Prosthetic Limb", "Rival Coin", "Rope of Mending", "Ruby of the War Mage",
    "Spell Scroll (Cantrip)", "Spell Scroll (Level 1)", "Staff of Adornment", "Staff of Birdcalls", "Staff of Flowers", "Talking Doll",
    "Tankard of Sobriety", "Wand of Conducting", "Wand of Pyrotechnics",
  ],
  [
    "Amulet of Proof against Detection and Location", "Baba Yaga's Dancing Broom", "Bag of Holding", "Bag of Tricks", "Brooch of Shielding",
    "Broom of Flying", "Cap of Water Breathing", "Circlet of Blasting", "Cloak of Protection", "Cloak of the Manta Ray",
    "Decanter of Endless Water", "Deck of Illusions", "Driftglobe", "Dust of Disappearance", "Dust of Dryness", "Dust of Sneezing and Choking",
    "Elemental Gem", "Enspelled Staff (Cantrip or Level 1)", "Eversmoking Bottle", "Eyes of Charming", "Eyes of Minute Seeing",
    "Figurine of Wondrous Power (Silver Raven)", "Gem of Brightness", "Hag Eye", "Hat of Disguise", "Headband of Intellect",
    "Helm of Comprehending Languages", "Helm of Telepathy", "Immovable Rod", "Lantern of Revealing", "Medallion of Thoughts",
    "Mithral Armor", "Necklace of Adaptation", "Oil of Slipperiness", "Pearl of Power", "Periapt of Health", "Philter of Love",
    "Potion of Animal Friendship", "Potion of Fire Breath", "Potion of Hill Giant Strength", "Potion of Growth", "Potion of Poison",
    "Potion of Resistance", "Potion of Water Breathing", ...variants("Quaal's Feather Token", ["Anchor", "Fan", "Tree"]),
    "Ring of Mind Shielding", "Robe of Useful Items", "Rod of the Pact Keeper, +1", "Rope of Climbing", "Saddle of the Cavalier",
    "Sending Stones", "Slippers of Spider Climbing", "Spell Scroll (Level 2)", "Spell Scroll (Level 3)", "Staff of the Adder",
    "Staff of the Python", "Wand of Magic Detection", "Wand of Magic Missiles", "Wand of Secrets", "Wand of the War Mage, +1",
    "Wand of Web", "Wind Fan", "Winged Boots",
  ],
  [
    "Bag of Beans", "Bead of Force", "Bowl of Commanding Water Elementals", "Bracers of Defense", "Brazier of Commanding Fire Elementals",
    "Cape of the Mountebank", "Censer of Controlling Air Elementals", "Chime of Opening", "Cloak of Displacement", "Cloak of the Bat",
    "Cube of Force", "Cube of Summoning", "Daern's Instant Fortress", "Enspelled Staff (Level 2 or 3)",
    ...variants("Figurine of Wondrous Power", ["Bronze Griffon", "Ebony Fly", "Golden Lions", "Ivory Goats", "Marble Elephant", "Onyx Dog", "Serpentine Owl"]),
    "Folding Boat", "Gem of Seeing", "Helm of Teleportation", "Heward's Handy Haversack", "Horseshoes of Speed", "Ioun Stone (Reserve)",
    "Iron Bands of Bilarro", "Mantle of Spell Resistance", "Necklace of Fireballs", "Oil of Etherealness", "Portable Hole",
    "Potion of Clairvoyance", "Potion of Diminution", "Potion of Gaseous Form", "Potion of Fire Giant Strength", "Potion of Frost Giant Strength",
    "Potion of Stone Giant Strength", "Potion of Heroism", "Potion of Invisibility", "Potion of Invulnerability", "Potion of Mind Reading",
    ...variants("Quaal's Feather Token", ["Bird", "Swan Boat", "Whip"]), "Ring of Feather Falling", "Ring of Spell Storing", "Ring of X-ray Vision",
    "Robe of Eyes", "Rod of Rulership", "Rod of the Pact Keeper, +2", "Scroll of Protection", "Spell Scroll (Level 4)", "Spell Scroll (Level 5)",
    "Staff of Charming", "Staff of Swarming Insects", "Staff of Withering", "Stone of Controlling Earth Elementals", "Wand of Binding",
    "Wand of Fear", "Wand of Fireballs", "Wand of Lightning Bolts", "Wand of the War Mage, +2", "Wand of Wonder", "Wings of Flying",
  ],
  [
    "Amulet of the Planes", "Bag of Devouring", "Carpet of Flying", "Cauldron of Rebirth", "Cloak of Arachnida", "Crystal Ball", "Dancing Sword",
    "Efreeti Bottle", "Enspelled Staff (Level 4 or 5)", "Figurine of Wondrous Power (Obsidian Steed)", "Hat of Many Spells", "Helm of Brilliance",
    "Horseshoes of a Zephyr", ...variants("Ioun Stone", ["Absorption", "Fortitude", "Intellect", "Leadership"]),
    ...variants("Manual of Golems", ["Clay", "Flesh", "Iron", "Stone"]), "Mirror of Life Trapping", "Nolzur's Marvelous Pigments",
    "Oil of Sharpness", "Potion of Flying", "Potion of Cloud Giant Strength", "Potion of Greater Invisibility", "Potion of Longevity",
    "Potion of Speed", "Potion of Vitality", "Ring of Regeneration", "Ring of Shooting Stars", "Ring of Telekinesis", "Robe of Scintillating Colors",
    "Robe of Stars", "Rod of Absorption", "Rod of Security", "Rod of the Pact Keeper, +3", "Spell Scroll (Level 6)", "Spell Scroll (Level 7)",
    "Spell Scroll (Level 8)", "Staff of Fire", "Staff of Frost", "Staff of Power", "Staff of Thunder and Lightning", "Tome of Clear Thought",
    "Wand of Polymorph", "Wand of the War Mage, +3",
  ],
  [
    "Apparatus of Kwalish", "Cloak of Invisibility", "Crystal Ball of Mind Reading", "Crystal Ball of Telepathy", "Crystal Ball of True Seeing",
    "Cubic Gate", "Deck of Many Things", "Enspelled Staff (Level 6, 7 or 8)", ...variants("Ioun Stone", ["Greater Absorption", "Mastery", "Regeneration"]),
    "Iron Flask", "Potion of Storm Giant Strength", "Ring of Djinni Summoning", ...variants("Ring of Elemental Command", ["Air", "Earth", "Fire", "Water"]),
    "Ring of Invisibility", "Ring of Spell Turning", "Ring of Three Wishes", "Robe of the Archmagi", "Scroll of Titan Summoning", "Sovereign Glue",
    "Spell Scroll (Level 9)", "Sphere of Annihilation", "Staff of the Magi", "Talisman of the Sphere", "Tome of the Stilled Tongue",
    "Universal Solvent", "Well of Many Worlds",
  ],
];
function variants(name: string, options: string[]) {
  return options.map(option => name + " (" + option + ")");
}

export function kirinArcana(tier: number): string[] {
  return tier > 0 ? byRarity.slice(0, tier + 1).flat().sort() : [];
}

/** Suggested usual value (XDMG p. 217, XPHB p. 233). The table adds mundane
 * equipment, spell materials and any other adjustments before halving it. */
export function arcanaPrice(name: string) {
  const index = byRarity.findIndex(group => group.includes(name));
  if (index < 0) return;
  const scroll = name.match(/^Spell Scroll \((?:Cantrip|Level (\d))\)$/);
  const consumable = /^(Potion |Oil |Spell Scroll |Scroll |Philter |Dust |Quaal's |Bead |Perfume |Elemental Gem|Sovereign Glue|Universal Solvent)/.test(name);
  const gp = scroll ? writingCost("scribe", Number(scroll[1] ?? 0), false).gp * 2
    : [100, 400, 4_000, 40_000, 200_000][index] / (consumable ? 2 : 1);
  return { gp, rarity: rarities[index] };
}

export const spellServicePrice = [30, 50, 200, 300, 2_000, 2_000, 20_000, 20_000, 20_000];
