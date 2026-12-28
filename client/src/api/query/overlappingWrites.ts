import type { QueryClient } from "@tanstack/react-query";

type Pending = { count: number; started: number };

/**
 * One registry per record family; call it at module level. Call the result in `onMutate` and keep
 * the marker it returns as the mutation context: `hasOverlap` tells the reconcile whether another
 * write to the same record started before this one settled, and `finish` goes in `onSettled`.
 *
 * For serialized writes, `isLatest` distinguishes the last edit from earlier queued saves.
 * Two writes to one record can commit or answer in either order. While any of them is in flight the
 * record stays marked, so the last answer re-reads the record instead of storing an older answer
 * that a later write has already replaced. Families never share a registry: item 5 and spell 5 are
 * different records.
 */
export function overlappingWrites() {
  const registry = new WeakMap<QueryClient, Map<number, Pending>>();
  return (queryClient: QueryClient, id: number) => {
    const writes = registry.get(queryClient) ?? new Map<number, Pending>();
    registry.set(queryClient, writes);
    const pending = writes.get(id) ?? { count: 0, started: 0 };
    pending.count += 1;
    const order = ++pending.started;
    writes.set(id, pending);
    return {
      hasOverlap: () => pending.started > 1,
      isLatest: () => pending.started === order,
      finish: () => {
        pending.count -= 1;
        if (pending.count === 0) writes.delete(id);
      },
    };
  };
}
