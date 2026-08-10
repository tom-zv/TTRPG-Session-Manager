import { useEffect, useRef, useState } from "react";
import type { DnD5eInventory, DnD5eInventoryItem, DnD5eInventoryReplacement } from "shared/domain/encounters/dnd5e/inventory.js";
import type { PcInventoryRow } from "shared/DTO/pcSheets/types.js";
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

type ListChange = (items: DnD5eInventoryItem[]) => DnD5eInventoryItem[];

export type InventoryWriter = {
  viewer: ItemViewer;
  /** An `update` is in flight. Quantity steps never set it. */
  pending: boolean;
  /** Applies one change to the newest list, in turn with the sheet's other writes. Rejects when not saved. */
  update: (change: ListChange) => Promise<void>;
  /** Shows the quantity at once and saves it in the background. */
  setQuantity: (rowId: string, quantity: number) => void;
};

/** A stepped quantity. Once saved, it is shown until the sheet reaches the revision that holds it. */
type Step = { quantity: number; savedAt?: number };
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
  const stepping = useRef(false);
  const stored = useRef<DnD5eInventory | null>(null);
  const current = useRef({ adapter, editing, onStepError });
  useEffect(() => {
    current.current = { adapter, editing, onStepError };
  });

  const write = async (change: ListChange): Promise<number> => {
    const assertConfirmed = () => {
      if (gate.getSnapshot().unconfirmed) throw new Error("Refresh the sheet before making another change.");
    };
    assertConfirmed();
    const turn = gate.claim();
    try {
      await turn.ready;
      assertConfirmed();
      const { adapter: { latest, sheet }, editing: host } = current.current;
      if (!host) throw new Error("Inventory changes are paused.");
      const { inventory } = latest?.() ?? sheet;
      const base = stored.current && stored.current.revision > inventory.revision ? stored.current : inventory;
      stored.current = await host.save({ items: change(toInventoryItems(base.items)), expectedRevision: base.revision });
      return stored.current.revision;
    } finally {
      turn.release(false);
    }
  };

  const replaceSteps = (next: Steps) => {
    stepsRef.current = next;
    setSteps(next);
  };

  const saveSteps = async () => {
    if (stepping.current) return;
    stepping.current = true;
    try {
      while (Object.values(stepsRef.current).some(step => step.savedAt === undefined)) {
        let sent: Steps = {};
        const savedAt = await write(items => {
          sent = stepsRef.current;
          return items.map(item => {
            const step = item.rowId === undefined ? undefined : sent[item.rowId];
            return step && step.savedAt === undefined ? { ...item, quantity: step.quantity } : item;
          });
        });
        replaceSteps(Object.fromEntries(Object.entries(stepsRef.current).map(([rowId, step]) =>
          [rowId, step.savedAt === undefined && sent[rowId] === step ? { ...step, savedAt } : step])));
      }
    } catch (error) {
      replaceSteps(Object.fromEntries(Object.entries(stepsRef.current).filter(([, step]) => step.savedAt !== undefined)));
      current.current.onStepError(error);
    } finally {
      stepping.current = false;
    }
  };

  const { items, revision } = adapter.sheet.inventory;
  return {
    items: items.map(row => {
      const step = steps[row.rowId];
      return step && (step.savedAt === undefined || revision < step.savedAt) ? { ...row, quantity: step.quantity } : row;
    }),
    writer: editing && {
      viewer: editing.viewer,
      pending: updates > 0,
      update: async change => {
        setUpdates(count => count + 1);
        try {
          await write(change);
        } finally {
          setUpdates(count => count - 1);
        }
      },
      setQuantity: (rowId, quantity) => {
        if (quantity < 1) return;
        replaceSteps({ ...stepsRef.current, [rowId]: { quantity } });
        void saveSteps();
      },
    },
  };
}
