import { useEffect, useRef, useState } from "react";
import type { DnD5eInventory, DnD5eInventoryItem, DnD5eInventoryReplacement } from "shared/domain/encounters/dnd5e/inventory.js";
import type { PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { InventoryConflictError } from "../../../api/inventoryApi.js";
import type { ItemViewer } from "../../../api/query/itemKeys.js";
import { usePcSheetAdapter } from "../adapter.js";
import { usePcCommandGate } from "../useCommand.js";
import { toInventoryItems } from "./gearGroups.js";

/** The host's whole-list save: PUT /inventory with its revision check. Returns the stored list. */
export type GearInventoryEdit = {
  /** Viewer scope for the inline catalog picker. */
  viewer: ItemViewer;
  save: (replacement: DnD5eInventoryReplacement) => Promise<DnD5eInventory>;
};

export function inventoryErrorMessage(error: unknown): string {
  if (error instanceof InventoryConflictError) {
    return "Inventory changed elsewhere. Review the updated list and try again.";
  }
  return error instanceof Error ? error.message : "Could not save inventory.";
}

type ListChange = (items: DnD5eInventory["items"]) => DnD5eInventoryItem[];

export type InventoryWriter = {
  viewer: ItemViewer;
  /** An `update` is in flight. Quantity steps never set it. */
  pending: boolean;
  /** Applies one change to the newest list, in turn with the sheet's other writes. Rejects when not saved. */
  update: (change: ListChange) => Promise<DnD5eInventory>;
  /** Shows the quantity at once and saves it in the background. */
  setQuantity: (rowId: string, quantity: number) => void;
};

type Step = { quantity: number };
type Steps = Readonly<Record<string, Step>>;

/**
 * The inventory as Gear shows it, and its writes. Quantity steps are optimistic: the first one saves
 * immediately, and steps made meanwhile (on any row) go out together in the next save, so a burst of
 * clicks is a few requests. A failed save drops the unsaved steps, which shows the stored quantities.
 */
export function useInventoryWriter(editing: GearInventoryEdit | undefined, onStepError: (error: unknown) => void): {
  items: PcInventoryRow[];
  writer?: InventoryWriter;
} {
  const adapter = usePcSheetAdapter();
  const [gate] = usePcCommandGate();
  const [updates, setUpdates] = useState(0);
  const [steps, setSteps] = useState<Steps>({});
  // The same steps, readable by a save that outlives the render that started it.
  const stepsRef = useRef<Steps>(steps);
  const queued = useRef(false);
  const [receipt, setReceipt] = useState<DnD5eInventory>();
  const stored = useRef<DnD5eInventory | null>(null);
  const current = useRef({ adapter, editing, onStepError });
  useEffect(() => {
    current.current = { adapter, editing, onStepError };
  });

  const replaceSteps = (next: Steps) => {
    stepsRef.current = next;
    setSteps(next);
  };

  const remember = (answer: DnD5eInventory) => {
    stored.current = answer;
    setReceipt(answer);
  };

  const write = async (change?: ListChange): Promise<DnD5eInventory> => {
    const turn = gate.claim();
    try {
      await turn.ready;
      if (!change) queued.current = false;
      if (gate.getSnapshot().unconfirmed) throw new Error("Refresh the sheet before making another change.");
      const { adapter: { latest, sheet }, editing: host } = current.current;
      if (!host) throw new Error("Inventory changes are paused.");
      const { inventory } = latest?.() ?? sheet;
      const base = stored.current && stored.current.revision > inventory.revision ? stored.current : inventory;
      const sent = stepsRef.current;
      if (!change && !Object.keys(sent).length) return base; // An earlier step failed.
      const replacement = change ? change(base.items) : base.items.map(item => {
        const step = item.rowId === undefined ? undefined : sent[item.rowId];
        return step && !item.copy ? { ...item, quantity: step.quantity } : item;
      });
      const answer = await host.save({ items: toInventoryItems(replacement), expectedRevision: base.revision });
      remember(answer);
      if (!change) {
        replaceSteps(Object.fromEntries(Object.entries(stepsRef.current).filter(([id, step]) => sent[id] !== step)));
      }
      return answer;
    } catch (error) {
      if (error instanceof InventoryConflictError) remember(error.current);
      if (!change) replaceSteps({});
      throw error;
    } finally {
      turn.release(false);
    }
  };

  const { items, revision } = adapter.sheet.inventory;
  // Keep the latest saved quantities visible until the sheet's projections catch up.
  const quantities = receipt && receipt.revision > revision
    ? new Map(receipt.items.map(item => [item.rowId, item.quantity])) : undefined;
  return {
    items: items.map(row => {
      const quantity = steps[row.rowId]?.quantity ?? quantities?.get(row.rowId);
      return quantity === undefined || row.copy ? row : { ...row, quantity };
    }),
    writer: editing && {
      viewer: editing.viewer,
      pending: updates > 0,
      update: async change => {
        setUpdates(count => count + 1);
        try {
          return await write(change);
        } finally {
          setUpdates(count => count - 1);
        }
      },
      setQuantity: (rowId, quantity) => {
        if (quantity < 1) return;
        replaceSteps({ ...stepsRef.current, [rowId]: { quantity } });
        // Reserve the follow-up turn immediately. Otherwise an edit can overtake it
        // and the older step will overwrite the quantity that the form just saved.
        if (queued.current) return;
        queued.current = true;
        void write().catch(error => current.current.onStepError(error));
      },
    },
  };
}
