import type { QueryClient } from "@tanstack/react-query";

type Pending = { count: number; overlapped: boolean };

/**
 * One registry per record family; call it at module level. Call the result in `onMutate` and keep
 * the marker it returns as the mutation context: `hasOverlap` tells the reconcile whether another
 * write to the same record started before this one settled, and `finish` goes in `onSettled`.
 *
 * Two writes to one record can commit or answer in either order. While any of them is in flight the
 * record stays marked, so the last answer re-reads the record instead of storing an older answer
 * that a later write has already replaced. Families never share a registry: item 5 and spell 5 are
 * different records.
 */
export function overlappingWrites() {
  const registry = new WeakMap<QueryClient, Map<number, Pending>>();
  return (queryClient: QueryClient, id: number): { hasOverlap: () => boolean; finish: () => void } => {
    const writes = registry.get(queryClient) ?? new Map<number, Pending>();
    registry.set(queryClient, writes);
    const pending = writes.get(id) ?? { count: 0, overlapped: false };
    pending.count += 1;
    if (pending.count > 1) pending.overlapped = true;
    writes.set(id, pending);
    return {
      hasOverlap: () => pending.overlapped,
      finish: () => {
        pending.count -= 1;
        if (pending.count === 0) writes.delete(id);
      },
    };
  };
}
