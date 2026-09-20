import type { DnD5eEntityDB } from "src/api/compendium/entities/dnd5e/types.js";
import { parseInlineTags } from "shared/domain/dnd5e/richText.js";
import { buildSpellLookup, resolveSpell, spellKey, type SpellLookup, type SpellRef, type SpellSummary } from "shared/domain/dnd5e/spell.js";

export type SpellRefEntry = Pick<SpellSummary, "id" | "name" | "source" | "aliases" | "formerly">;

/**
 * The spell a stored reference can be tied to by id. Unlike resolveSpell, a reference without a
 * source must match exactly one spell: which of several it means depends on the reader's campaign.
 */
export function identifySpell<T extends SpellRefEntry>(lookup: SpellLookup<T>, ref: SpellRef): T | undefined {
  const name = ref.name.trim().toLowerCase();
  const matches = new Set([...lookup.byName.get(name) ?? [], ...lookup.byAlias.get(name) ?? []]);
  const candidates = matches.size > 0 ? matches.size : lookup.byFormerName.get(name)?.length ?? 0;
  return ref.source || candidates === 1 ? resolveSpell(lookup, { name: ref.name, source: ref.source }) : undefined;
}

/** A renamed imported spell's upstream name and source, from its import key (spellKey). */
export function formerSpellName(spell: { import_key: string | null; name: string; source: string }): { name: string; source: string } | undefined {
  if (!spell.import_key || spell.import_key === spellKey(spell.name, spell.source)) return undefined;
  const separator = spell.import_key.lastIndexOf("|");
  return { name: spell.import_key.slice(0, separator), source: spell.import_key.slice(separator + 1) };
}

type EntityText = Pick<DnD5eEntityDB, "name" | "traits" | "actions" | "spellcasting" | "legendary_header">;

export interface UnresolvedSpellRef extends SpellRef {
  entities: string[];
}

// Spell list entries plus inline {@spell} tags in the entity's description text.
export function collectEntitySpellRefs(entity: EntityText): SpellRef[] {
  const refs: SpellRef[] = [];
  const fromText = (text: string) => {
    for (const token of parseInlineTags(text)) {
      if (token.type === "spell") refs.push({ name: token.name, source: token.source });
    }
  };

  for (const entry of [...(entity.traits ?? []), ...(entity.actions ?? [])]) fromText(entry.description);
  for (const line of entity.legendary_header ?? []) fromText(line);
  for (const block of entity.spellcasting ?? []) {
    block.descriptions.forEach(fromText);
    for (const group of [...(block.levels ?? []), ...(block.frequency_groups ?? [])]) {
      refs.push(...group.spells.map(spell => ({ name: spell.name, source: spell.source })));
    }
  }
  return refs;
}

export function findUnresolvedSpellRefs(
  entities: EntityText[],
  spells: Array<Omit<SpellRefEntry, "id">>
): UnresolvedSpellRef[] {
  const lookup = buildSpellLookup(spells);
  const unresolved = new Map<string, UnresolvedSpellRef>();

  for (const entity of entities) {
    for (const ref of collectEntitySpellRefs(entity)) {
      if (resolveSpell(lookup, ref)) continue;
      const key = spellKey(ref.name, ref.source);
      const entry = unresolved.get(key) ?? { ...ref, entities: [] };
      if (!entry.entities.includes(entity.name)) entry.entities.push(entity.name);
      unresolved.set(key, entry);
    }
  }
  return [...unresolved.values()].sort((left, right) => left.name.localeCompare(right.name));
}
