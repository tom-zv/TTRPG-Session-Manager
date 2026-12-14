export interface FileMove {
  fileIds: number[];
  beforeFileId: number | null;
}

/** Preserve collection order within the block. A missing member or anchor makes the move stale. */
export function blockMove<T extends { id: number }>(
  items: readonly T[],
  { fileIds, beforeFileId }: FileMove,
): T[] | null {
  const selected = new Set(fileIds);
  const block: T[] = [];
  const rest: T[] = [];
  for (const item of items) {
    (selected.has(item.id) ? block : rest).push(item);
  }
  if (block.length !== fileIds.length) return null;
  const index = beforeFileId === null ? rest.length : rest.findIndex(item => item.id === beforeFileId);
  if (index < 0) return null;
  return [...rest.slice(0, index), ...block, ...rest.slice(index)];
}
