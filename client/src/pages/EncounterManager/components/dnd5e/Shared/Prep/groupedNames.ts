/** "Wraith ×9, Scout" instead of nine repeats of one name. */
export function groupedNames(ids: readonly number[], names: ReadonlyMap<number, string | undefined>): string {
  const counts = new Map<string, number>();
  for (const id of ids) {
    const name = names.get(id) ?? `#${id}`;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].map(([name, count]) => count > 1 ? `${name} ×${count}` : name).join(", ");
}
