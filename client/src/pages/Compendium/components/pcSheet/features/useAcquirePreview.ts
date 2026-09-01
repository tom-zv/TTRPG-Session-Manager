import { useEffect, useMemo, useRef, useState } from "react";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import type { PcCatalogAdapter, PcCatalogDetails } from "../catalogAdapter.js";
import { previewAcquire, type AcquireAnswers, type AcquireItem, type AcquirePreview } from "./acquireDraft.js";

export type AcquirePreviewBase = { build: PcBuild; entity: DnD5eEntityDetails; previous?: PcBuild };

/**
 * The acquire preview for `items`, reading the options it needs as it finds them: the requested ones
 * first, then the features they grant. `refresh` reads them all again (after the server refused a line).
 */
export function useAcquirePreview(
  catalog: PcCatalogAdapter | null, unstableBase: AcquirePreviewBase, unstableItems: readonly AcquireItem[], answers: AcquireAnswers,
): { preview: AcquirePreview; refresh: () => void } {
  const base = useStable(unstableBase);
  const items = useStable(unstableItems);
  const [found, setFound] = useState<readonly number[]>([]);
  const ids = useMemo(() => [...new Set([...items.map(item => item.optionId), ...found])].sort((a, b) => a - b), [items, found]);
  // The adapter stays the same for the life of the tree, so this is always the same hook.
  const details = (catalog?.useDetails ?? noDetails)(ids);
  const preview = useMemo(() => previewAcquire(base, items, answers, details), [base, items, answers, details]);
  const missing = preview.needed.filter(id => !ids.includes(id));
  const missingKey = missing.join();
  useEffect(() => {
    if (missingKey === "") return;
    setFound(current => [...new Set([...current, ...missingKey.split(",").map(Number)])]);
  }, [missingKey]);
  return { preview: { ...preview, loading: preview.loading || details.loading || missing.length > 0 }, refresh: details.refresh };
}

const noDetails = (ids: readonly number[]): PcCatalogDetails =>
  ({ options: new Map(), failed: new Set(ids), loading: false, refresh: () => {} });

/** The same object while the value's JSON stays the same, so a preview is not worked out again on every keystroke. */
function useStable<T>(value: T): T {
  const key = JSON.stringify(value);
  const last = useRef<{ key: string; value: T }>(null);
  if (last.current?.key !== key) last.current = { key, value };
  return last.current.value;
}
