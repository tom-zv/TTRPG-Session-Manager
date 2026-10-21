import { useMemo } from "react";
import { usePcSheetAdapter } from "../adapter.js";
import { buildStatus, type BuildStatus } from "./buildStatus.js";

/**
 * The open sheet's Build status (design §4.2). Open decisions and marks read the catalog in later
 * steps; until then nothing loads.
 */
export function useBuildStatus(): BuildStatus & { loading: boolean } {
  const { sheet } = usePcSheetAdapter();
  return useMemo(() => ({ ...buildStatus(sheet.build, sheet.play), loading: false }), [sheet.build, sheet.play]);
}
