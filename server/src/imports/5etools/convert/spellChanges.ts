import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";

type SpellChanges = NonNullable<PcCatalogMetadata["spellChanges"]>;

// What each caster's own spellcasting text lets it replace, and when, in our words. Reviewed edition by edition
// (C9-1, design D1): the sheet shows it and enforces nothing. A record without an entry shows nothing.
const line = (text: string): SpellChanges => [{ text }];
const LONG = "After a Long Rest, change any prepared spells.";
const longOne = line("After a Long Rest, replace one prepared spell.");
const cantripToo = (name: string) => line(`${LONG} When you gain ${name} level, you can replace one cantrip.`);
const both = (name: string) => line(`When you gain ${name} level, you can replace one cantrip and one prepared spell.`);
const known = (name: string, spell: string) => line(`When you gain ${name} level, you can replace one ${spell} you know.`);
/** PHB pp. 75 and 98: the new spell keeps the subclass's two schools unless the replaced one was free of them. */
const limited = (name: string) => line(`When you gain ${name} level, you can replace one Wizard spell you know, keeping its school limit.`);
/** XPHB p. 167: Memorize Spell arrives at Wizard 5. */
const wizard: SpellChanges = [
  { text: "After a Long Rest, change any prepared spells and one cantrip." },
  { text: "After a Short Rest, change one prepared spell.", level: 5 },
];

export const SPELL_CHANGES: ReadonlyMap<string, SpellChanges> = new Map([
  ["class:artificer|tce", cantripToo("an Artificer")],
  ["class:artificer|efa", line("After a Long Rest, change any prepared spells and one cantrip.")],
  ["class:bard|phb", known("a Bard", "Bard spell")],
  ["class:bard|xphb", both("a Bard")],
  ["class:cleric|phb", line(LONG)],
  ["class:cleric|xphb", cantripToo("a Cleric")],
  ["class:death knight|wow", longOne],
  ["class:demon hunter|wow", longOne],
  ["class:druid|phb", line(LONG)],
  ["class:druid|xphb", cantripToo("a Druid")],
  ["class:druid|wow", cantripToo("a Druid")],
  ["class:evoker|wow", both("an Evoker")],
  ["subclass:eldritch knight|fighter|phb|phb", limited("a Fighter")],
  ["subclass:eldritch knight|fighter|xphb|phb", limited("a Fighter")],
  ["subclass:eldritch knight|fighter|xphb|xphb", both("a Fighter")],
  ["class:hunter|wow", longOne],
  ["class:mage|wow", wizard],
  ["subclass:mystic arts|monk|xphb|au", both("a Monk")],
  ["class:paladin|phb", line(LONG)],
  ["class:paladin|xphb", longOne],
  ["class:paladin|wow", longOne],
  ["class:priest|wow", cantripToo("a Priest")],
  ["class:ranger|phb", known("a Ranger", "Ranger spell")],
  ["class:ranger|xphb", longOne],
  ["subclass:arcane trickster|rogue|phb|phb", limited("a Rogue")],
  ["subclass:arcane trickster|rogue|xphb|phb", limited("a Rogue")],
  ["subclass:arcane trickster|rogue|xphb|xphb", line("When you gain a Rogue level, you can replace one cantrip other than Mage Hand and one prepared spell.")],
  ["class:spellcaster sidekick|tce", known("a Spellcaster", "spell")],
  ["class:sorcerer|phb", known("a Sorcerer", "Sorcerer spell")],
  ["class:sorcerer|xphb", both("a Sorcerer")],
  ["class:warlock|phb", known("a Warlock", "Warlock spell")],
  ["class:warlock|xphb", both("a Warlock")],
  ["class:warlock|wow", both("a Warlock")],
  ["class:wizard|phb", line(LONG)],
  ["class:wizard|xphb", wizard],
]);
