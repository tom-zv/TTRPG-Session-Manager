type Printing = { name: string; source?: string };

export const spellBookName = (source: string) => source === "XPHB" ? "2024 PHB" : source === "PHB" ? "2014 PHB" : source;

export const bySpellName = (a: Printing, b: Printing) =>
  a.name.localeCompare(b.name) || Number(b.source === "XPHB") - Number(a.source === "XPHB");

/** Count only the visible list, before narrowing it locally. Stored names and selection keys never change. */
export function spellPrintingName(spells: readonly Printing[]) {
  const prints = new Map<string, Set<string>>();
  for (const spell of spells) {
    if (!spell.source) continue;
    const key = spell.name.trim().toLowerCase();
    if (!prints.has(key)) prints.set(key, new Set());
    prints.get(key)!.add(spell.source);
  }
  return ({ name, source }: Printing) => source && (prints.get(name.trim().toLowerCase())?.size ?? 0) > 1
    ? `${name} (${spellBookName(source)})` : name;
}
