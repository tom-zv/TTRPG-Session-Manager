import type { PcSheetBinding } from "./pcSheetModel.js";

export type PcSheetChange =
  | { entityId: number; reason: "sheet"; armor?: PcSheetBinding }
  | { entityId: number; reason: "live-vitals"; campaignId: number; gmOnly: boolean };

interface PcSheetListeners {
  changed(change: PcSheetChange): void;
  campaignChanged(campaignId: number, userId?: number): void;
}

const defaultListeners: PcSheetListeners = {
  changed: () => undefined,
  campaignChanged: () => undefined,
};
let listeners: PcSheetListeners = defaultListeners;

export function setPcSheetListeners(next: Partial<PcSheetListeners>): () => void {
  const previous = listeners;
  listeners = { ...listeners, ...next };
  return () => { listeners = previous; };
}

export function notifyPcSheetChanges(changes: readonly PcSheetChange[]): void {
  for (const change of changes) listeners.changed(change);
}

/** Post-commit signal for writes outside the PC sheet service, e.g. a legacy template save. */
export function notifyPcSheetChanged(entityId: number, armor?: PcSheetBinding): void {
  notifyPcSheetChanges([{ entityId, reason: "sheet", ...(armor && { armor }) }]);
}

/** Refresh authorized campaign watches after access or encounter metadata changes. */
export function notifyPcSheetCampaignChanged(campaignId: number, userId?: number): void {
  listeners.campaignChanged(campaignId, userId);
}
