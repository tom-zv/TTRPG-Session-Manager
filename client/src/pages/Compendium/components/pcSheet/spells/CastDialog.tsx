import type { RefObject } from "react";
import type { PcSpellGrantId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { CastPoolDialog, pcCastChoices } from "../play/CastPoolDialog.js";

export type CastDialogProps = {
  open: boolean;
  sourceId: PcSpellSourceId;
  spellId: PcSpellGrantId;
  onClose: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
};

/**
 * Cast from the Spells tab. It is 06's `CastPoolDialog`: every offered payment (slot level, Pact
 * Magic at its fixed level, a free use, a ritual) is one step 01's planner accepts now, so only
 * levels with a remaining slot appear; concentration and material cost show before confirming, and
 * one cast command is sent.
 */
export function CastDialog(props: CastDialogProps) {
  return <CastPoolDialog {...props} />;
}

export { pcCastChoices };
