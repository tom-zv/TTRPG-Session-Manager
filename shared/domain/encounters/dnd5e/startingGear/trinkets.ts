/** Short inventory labels for the d100 results on the 2024 Player's Handbook trinket table, pp. 46–47. */
export const TRINKETS = [
  "Preserved goblin hand", "Moonlight crystal", "Foreign gold coin", "Unreadable diary", "Untarnished brass ring",
  "Glass chessman", "Skull-marked knucklebones", "Nightmare idol", "Lock of hair", "Deed to distant land",
  "Strange one-ounce block", "Pin-stuck cloth doll", "Mystery beast’s tooth", "Oversized scale", "Vivid green plume",
  "Fortune card showing you", "Smoky glass globe", "Red one-pound egg", "Bubble pipe", "Jar of pickled flesh",
  "Gnomish music box", "Smirking halfling carving", "Runed brass sphere", "Colorful stone disc", "Silver raven emblem",
  "Pouch of 47 teeth", "Warm obsidian fragment", "Dragon claw pendant", "Worn socks", "Book that rejects ink",
  "Star-shaped silver badge", "Family knife", "Vial of nail trimmings", "Water-triggered spark device", "Sequined white glove",
  "Hundred-pocket waistcoat", "Stone without weight", "Goblin drawing", "Perfume-scented empty vial", "Gem disguised as coal",
  "Torn banner fragment", "Lost soldier’s insignia", "Silent silver bell", "Lamp with clockwork canary", "Many-footed miniature chest",
  "Bottled sprite remains", "Sealed rattling tin", "Mechanical goldfish globe", "Silver spoon engraved M", "Golden wood whistle",
  "Large dead scarab", "Toy soldiers, one headless", "Box of assorted buttons", "Unlightable candle", "Doorless miniature cage",
  "Aged key", "Unintelligible treasure chart", "Broken blade’s hilt", "Rabbit paw", "Artificial glass eye",
  "Grotesque portrait cameo", "Coin-sized silver skull", "Carved alabaster mask", "Foul black incense", "Sweet-dream nightcap",
  "Bone caltrop", "Empty gold monocle frame", "Six-color inch cube", "Cut crystal doorknob", "Packet of rosy powder",
  "Two sheets of incomplete music", "Silver earring holding a tear", "Eggshell painted with suffering", "Sleeping cat fan", "Pipes of bone",
  "Lucky clover in an etiquette book", "Mechanical sketch", "Mismatched decorated scabbard", "Invitation to a deadly party", "Rat-marked bronze pentacle",
  "Archmage’s purple handkerchief", "Half a building plan", "Fold-out cloth cap", "Distant bank slip", "Journal missing seven pages",
  "Silver snuffbox marked Dreams", "Unknown faith’s iron symbol", "Unfinished heroic biography", "Dragon blood sample", "Old elven arrow",
  "Unbending needle", "Dwarven clasp", "Empty Red Dragon Crush bottle", "Glazed mosaic fragment", "Mouse turned to stone",
  "Dragon-skull pirate flag", "Secretly moving mechanical creature", "Jar marked Griffon Grease", "Box with two-headed worm", "Hero’s funeral urn",
] as const;

export function trinketName(roll: number) {
  return TRINKETS[roll - 1];
}
