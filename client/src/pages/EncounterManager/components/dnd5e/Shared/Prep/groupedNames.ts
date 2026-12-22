/** "Wraith ×9, Scout" instead of nine repeats of one name. */
export function groupedNames(ids: readonly number[], names: ReadonlyMap<number, string | undefined>): string {
  const counts = new Map<string, number>();
  for (const id of ids) {
    const name = names.get(id) ?? `#${id}`;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].map(([name, count]) => count > 1 ? `${name} ×${count}` : name).join(", ");
}

/** Each copy's name without its own number, so "Wraith 1" and "Wraith 2" count as one creature. */
export function creatureNames(members: readonly { instanceId: number; copyNumber?: number; name: string; displayName?: string | null;
  privateLabel?: string | null }[]): Map<number, string> {
  return new Map(members.map(member => [member.instanceId,
    (member.privateLabel || member.displayName || member.name).replace(new RegExp(`\\s+#?${member.copyNumber}$`), "")]));
}
