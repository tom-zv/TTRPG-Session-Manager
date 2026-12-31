import { spellEffectPreset } from "shared/domain/dnd5e/spellEffect.js";
import { needsConcentration } from "src/imports/5etools/convert/spell-converter.js";
import { SPELL_RULES, spellCastOf } from "src/imports/5etools/convert/spellRules.js";

/** The revised spells that need concentration. The rest of what they leave is in SPELL_RULES. */
const CONCENTRATION = new Set([
  "Alter Self", "Animate Objects", "Antilife Shell", "Antimagic Field", "Arcane Eye", "Arcane Gate", "Aura of Life",
  "Aura of Purity", "Aura of Vitality", "Bane", "Banishing Smite", "Banishment", "Beacon of Hope", "Beast Sense", "Bestow Curse",
  "Bigby's Hand", "Blade Barrier", "Blade Ward", "Bless", "Blur", "Call Lightning", "Calm Emotions", "Circle of Power",
  "Clairvoyance", "Cloud of Daggers", "Cloudkill", "Compelled Duel", "Compulsion", "Confusion", "Conjure Animals",
  "Conjure Celestial", "Conjure Elemental", "Conjure Fey", "Conjure Minor Elementals", "Conjure Woodland Beings", "Control Water",
  "Control Weather", "Crown of Madness", "Crusader's Mantle", "Dancing Lights", "Darkness", "Delayed Blast Fireball",
  "Detect Evil and Good", "Detect Magic", "Detect Poison and Disease", "Detect Thoughts", "Dispel Evil and Good",
  "Dominate Beast", "Dominate Monster", "Dominate Person", "Dragon's Breath", "Earthquake", "Elemental Weapon", "Enhance Ability",
  "Enlarge/Reduce", "Ensnaring Strike", "Entangle", "Enthrall", "Evard's Black Tentacles", "Expeditious Retreat", "Eyebite",
  "Faerie Fire", "Fear", "Find the Path", "Flame Blade", "Flaming Sphere", "Flesh to Stone", "Fly", "Fog Cloud", "Forcecage",
  "Fount of Moonlight", "Friends", "Gaseous Form", "Gate", "Giant Insect", "Globe of Invulnerability", "Grasping Vine",
  "Greater Invisibility", "Guidance", "Gust of Wind", "Haste", "Heat Metal", "Heroism", "Hex", "Hold Monster", "Hold Person",
  "Holy Aura", "Hunger of Hadar", "Hunter's Mark", "Hypnotic Pattern", "Incendiary Cloud", "Insect Plague", "Invisibility",
  "Jallarzi's Storm of Radiance", "Levitate", "Locate Creature", "Locate Object", "Major Image", "Maze", "Mind Spike", "Mislead",
  "Modify Memory", "Moonbeam", "Mordenkainen's Sword", "Move Earth", "Otiluke's Resilient Sphere", "Otto's Irresistible Dance",
  "Pass without Trace", "Phantasmal Force", "Phantasmal Killer", "Polymorph", "Project Image", "Protection from Energy",
  "Protection from Evil and Good", "Ray of Enfeeblement", "Resistance", "Reverse Gravity", "Scrying", "Shapechange",
  "Shield of Faith", "Shining Smite", "Silence", "Silent Image", "Sleep", "Sleet Storm", "Slow", "Spider Climb", "Spike Growth",
  "Spirit Guardians", "Spiritual Weapon", "Stinking Cloud", "Stoneskin", "Storm of Vengeance", "Suggestion", "Summon Aberration",
  "Summon Beast", "Summon Celestial", "Summon Construct", "Summon Dragon", "Summon Elemental", "Summon Fey", "Summon Fiend",
  "Summon Undead", "Sunbeam", "Swift Quiver", "Tasha's Hideous Laughter", "Telekinesis", "Tree Stride", "True Polymorph",
  "Tsunami", "Vampiric Touch", "Wall of Fire", "Wall of Force", "Wall of Ice", "Wall of Stone", "Wall of Thorns", "Web", "Weird",
  "Wind Wall", "Witch Bolt", "Yolande's Regal Presence",
]);

/** Stand-ins for the records of the book, with one spell that leaves nothing. spellRules.test.ts holds them against the pinned one. */
export const spellRecords = [
  ...Object.keys(SPELL_RULES).map(name => ({ name, duration: [{ type: "timed", ...(CONCENTRATION.has(name) && { concentration: true }) }] })),
  { name: "Lesser Restoration", duration: [{ type: "instant" }] },
].map(record => ({ ...record, source: "XPHB", level: 0 }));

/** What a revised spell leaves when it is cast at a level, its own when omitted. Nothing when it leaves no effect. */
export function castSpell(name: string, castLevel?: number) {
  const record = spellRecords.find(row => row.name === name);
  if (!record) throw new Error(`Unknown XPHB spell ${name}`);
  return spellEffectPreset({ name, level: record.level, concentration: needsConcentration(record), cast: spellCastOf(record) }, { castLevel });
}
