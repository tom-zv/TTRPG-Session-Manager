import { createContext } from "react";
import type { PcFeatureId } from "shared/DTO/pcSheets/types.js";

/**
 * Where a host that shows the sheet read-only sends its viewer to edit the character: the GM's reader on the
 * board links to the Compendium. `paused` while the sheet shown may be out of
 * date. `onLeave` lets the host keep the place its viewer comes back to.
 */
export const CharacterEditorContext = createContext<{
  name: string;
  hrefOf: (featureId: PcFeatureId) => string;
  onLeave: (featureId: PcFeatureId) => void;
  paused: boolean;
} | undefined>(undefined);
