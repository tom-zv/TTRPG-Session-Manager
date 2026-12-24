import { useEffect, useMemo, useRef, useState } from "react";
import { usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import { buildStatus, heldItems, openDecisions, type BuildStatus } from "./buildStatus.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";

const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });

/**
 * The open sheet's Build status (design §4.2). The open decisions read the details of every option the
 * build holds through the catalog seam, then those the previews ask for. While any is read, `loading`
 * is set and nothing is counted, so the chip never says "0 open" too early. Without a catalog (a host
 * that has none) nothing is open.
 *
 * Once counted, a read again of options already in hand (a stop that reads an option mounts a new reader,
 * and each new reader reads it again) does not hide the count: the decisions stay while it runs. Hiding
 * them made the stop drop its reader and mount it again when they came back, which read again without end.
 */
export function useBuildStatus(): BuildStatus & { loading: boolean } {
  const { sheet } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const { build, entity, play, catalogStates, leftOutClassFeatures } = sheet;
  const conModifier = scoreModifier(entity.abilityScores.con);
  const held = useMemo(() => heldItems(build).map(item => item.optionId), [build]);
  const [found, setFound] = useState<readonly number[]>([]);
  const ids = useMemo(() => [...new Set([...held, ...found])].sort((a, b) => a - b), [held, found]);
  // The adapter stays the same for the life of the tree, so this is always the same hook.
  const details = (catalog?.useDetails ?? noDetails)(ids);
  const open = useMemo(() => catalog ? openDecisions(build, entity, details, leftOutClassFeatures) : undefined,
    [catalog, build, entity, details, leftOutClassFeatures]);
  const missing = open ? open.needed.filter(id => !ids.includes(id)) : [];
  const missingKey = missing.join();
  useEffect(() => {
    if (missingKey === "") return;
    setFound(current => [...new Set([...current, ...missingKey.split(",").map(Number)])]);
  }, [missingKey]);
  const unread = open !== undefined && (open.loading || missing.length > 0);
  const counted = useRef(false);
  if (open !== undefined && !unread && !details.loading) counted.current = true;
  const loading = open !== undefined && (unread || (details.loading && !counted.current));
  return useMemo(() => ({ ...buildStatus(build, play, loading ? undefined : open, { catalogStates, conModifier }), loading }), [build, play, open, loading, catalogStates, conModifier]);
}
