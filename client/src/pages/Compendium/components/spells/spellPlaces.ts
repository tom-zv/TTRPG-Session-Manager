import type { EntitySpellcasting, SpellEntry } from "shared/domain/encounters/dnd5e/entity.js";
import {
  formatSpellFrequencyGroup, formatSpellLevel, formatSpellLevelLabel,
} from "src/pages/EncounterManager/components/dnd5e/Shared/DnD5eEntityCard/DnD5eEntityCard.utils.js";

type AddedSpell = { name: string; source: string; level: number };

/** One list of a stat block that can take the spell, and the spellcasting with it added there. */
export type SpellPlace = { label: string; result: EntitySpellcasting[] };

const lists = (spells: readonly SpellEntry[], { name, source }: AddedSpell) => spells.some(entry =>
  entry.name.trim().toLowerCase() === name.toLowerCase() && (!entry.source || entry.source.toLowerCase() === source.toLowerCase()));

/** Whether the stat block already has the spell in any list. */
export const castsSpell = (blocks: readonly EntitySpellcasting[], spell: AddedSpell): boolean =>
  blocks.some(block => [...block.levels ?? [], ...block.frequencyGroups ?? []].some(group => lists(group.spells, spell)));

/**
 * Where a creature's stat block can take the spell, best first: the list of the spell's level, a new
 * one beside a block's other levels, each usage list ("2/day each"), and a new at-will block. A block
 * whose text names its spells shows no lists, so it takes none.
 */
export function spellPlaces(blocks: readonly EntitySpellcasting[], spell: AddedSpell): SpellPlace[] {
  const entry: SpellEntry = { name: spell.name, source: spell.source };
  const places: SpellPlace[] = [];
  blocks.forEach((block, index) => {
    if (block.hideSpellList) return;
    const add = (label: string, changed: EntitySpellcasting) =>
      places.push({ label: `${block.name}: ${label}`, result: blocks.map((other, at) => (at === index ? changed : other)) });
    const { levels = [], frequencyGroups = [] } = block;
    const own = levels.findIndex(({ level, lowerLevel }) => level === spell.level || (lowerLevel != null && lowerLevel <= spell.level && spell.level <= level));
    if (own !== -1) {
      add(formatSpellLevelLabel(levels[own]), {
        ...block, levels: levels.map((level, at) => (at === own ? { ...level, spells: [...level.spells, entry] } : level)),
      });
    } else if (levels.length > 0) {
      add(`${formatSpellLevel(spell.level)} (new list)`, {
        ...block, levels: [...levels, { level: spell.level, spells: [entry] }].sort((left, right) => left.level - right.level),
      });
    }
    frequencyGroups.forEach((group, at) => add(formatSpellFrequencyGroup(group), {
      ...block, frequencyGroups: frequencyGroups.map((other, position) => (position === at ? { ...group, spells: [...group.spells, entry] } : other)),
    }));
  });
  places.push({
    label: "New spellcasting block, at will",
    result: [...blocks, { name: "Spellcasting", descriptions: [], frequencyGroups: [{ frequency: "will", spells: [entry] }] }],
  });
  return places;
}
