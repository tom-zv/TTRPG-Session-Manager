import { itemImportKey, itemUid } from "../../../dnd5e/item.js";

/** These are the contents when found. A page written later belongs to one physical copy. */
const infinitus = [
  "Alarm", "Antimagic Field", "Bigby's Hand", "Blight", "Charm Person", "Confusion", "Control Weather", "Create Undead",
  "Detect Thoughts", "Enlarge/Reduce", "Fear", "Foresight", "Gaseous Form", "Glyph of Warding", "Legend Lore",
  "Leomund's Tiny Hut", "Mass Suggestion", "Mislead", "Misty Step", "Mordenkainen's Faithful Hound", "Prismatic Spray",
  "Ray of Enfeeblement", "Silent Image", "Teleport", "Thunderwave",
];

export interface Volume {
  names: string[];
  source: string;
  pages: string[];
  school?: string;
  extra?: number;
}

const charged = (name: string, school: string, pages: string[]): Volume => ({ source: "TCE", names: [name], school, pages });
const grimoire = (tier: string, extra: number): Volume => ({ names: ["Grimoire Infinitus (" + tier + ")"], source: "EGW", extra, pages: infinitus });

/** TCE pp. 119–134, EGW p. 271 and XDMG p. 317. The school limits the charge exchange, not normal preparation. */
const books = {
  arcaneGrimoire: { names: [1, 2, 3].map(n => "+" + n + " Arcane Grimoire"), source: "TCE", pages: [] },
  dormant: grimoire("Dormant", 1),
  awakened: grimoire("Awakened", 2),
  exalted: grimoire("Exalted", 3),
  compendium: charged("Alchemical Compendium", "transmutation", [
    "Enlarge/Reduce", "Feather Fall", "Flesh to Stone", "Gaseous Form", "Magic Weapon", "Polymorph",
  ]),
  archive: charged("Astromancy Archive", "divination", [
    "Augury", "Divination", "Find the Path", "Foresight", "Locate Creature", "Locate Object",
  ]),
  atlas: charged("Atlas of Endless Horizons", "conjuration", [
    "Arcane Gate", "Dimension Door", "Gate", "Misty Step", "Plane Shift", "Teleportation Circle", "Word of Recall",
  ]),
  chronicle: charged("Crystalline Chronicle", "any", [
    "Detect Thoughts", "Intellect Fortress", "Rary's Telepathic Bond", "Sending", "Telekinesis", "Tasha's Mind Whip",
    "Tenser's Floating Disk", "Mage Hand", "Message", "Mind Sliver",
  ]),
  manuscript: charged("Duplicitous Manuscript", "illusion", [
    "Hallucinatory Terrain", "Major Image", "Mirror Image", "Mislead", "Nystul's Magic Aura", "Phantasmal Force", "Silent Image",
  ]),
  treatise: charged("Fulminating Treatise", "evocation", [
    "Contingency", "Fireball", "Gust of Wind", "Leomund's Tiny Hut", "Magic Missile", "Thunderwave", "Wall of Force",
  ]),
  primer: charged("Heart Weaver's Primer", "enchantment", [
    "Antipathy/Sympathy", "Charm Person", "Dominate Person", "Enthrall", "Hypnotic Pattern", "Modify Memory", "Suggestion",
  ]),
  libram: charged("Libram of Souls and Flesh", "necromancy", [
    "Animate Dead", "Circle of Death", "False Life", "Finger of Death", "Speak with Dead", "Summon Undead", "Vampiric Touch",
  ]),
  codex: charged("Planecaller's Codex", "conjuration", [
    "Banishment", "Find Familiar", "Gate", "Magic Circle", "Planar Binding", "Summon Elemental",
  ]),
  verses: charged("Protective Verses", "abjuration", [
    "Arcane Lock", "Dispel Magic", "Globe of Invulnerability", "Glyph of Warding", "Mordenkainen's Private Sanctum",
    "Protection from Evil and Good", "Symbol",
  ]),
  tongue: { names: ["Tome of the Stilled Tongue"], source: "XDMG", pages: [] },
} satisfies Record<string, Volume>;

export type WizardBook = keyof typeof books;
export const wizardBooks: Record<WizardBook, Volume> = books;
const byKey = new Map((Object.keys(books) as WizardBook[]).flatMap(key => books[key].names.map(name =>
  [itemImportKey({ kind: "named", uid: itemUid(name, books[key].source) }), key] as const)));

export const wizardBookFromKey = (importKey: string): WizardBook | undefined => byKey.get(importKey);
