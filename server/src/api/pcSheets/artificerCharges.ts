import type { PcItemCopyState } from "shared/DTO/pcSheets/types.js";
import { INVENTORY_LIMITS, type DnD5eIdentifiedInventoryItem as Item } from "shared/domain/encounters/dnd5e/inventory.js";
import { sameJson } from "shared/domain/sameJson.js";

type Charges = NonNullable<PcItemCopyState["charges"]>;

/** Private, keyed to the actual copy in use. The first charge on a stack separates an equipped copy. */
export interface ArtificerCharge {
  rowId: string;
  itemId: number;
  before?: Charges;
  after: Charges;
  split?: { source: string; quantity: number };
}

export function spentArtificerCharge(rowId: string, before: Item[], after: Item[], amount = 1): ArtificerCharge {
  const source = before.find(item => item.rowId === rowId);
  const split = source && source.quantity > 1;
  const copy = after.find(item => split ? !before.some(row => row.rowId === item.rowId) : item.rowId === rowId);
  const paid = copy?.copy?.charges;
  if (!source?.itemId || source.itemId !== copy?.itemId || copy.quantity !== 1 || !paid
    || paid.current + amount !== (source.copy?.charges?.current ?? paid.max)) throw new Error("Missing paid charge.");
  return { rowId: copy.rowId, itemId: source.itemId, before: source.copy?.charges, after: paid,
    ...(split && { split: { source: source.rowId, quantity: source.quantity } }) };
}

function restoreCharge(items: Item[], charge: ArtificerCharge, redo: boolean) {
  const { rowId, itemId, before, after, split } = charge;
  const item = items.find(entry => entry.rowId === rowId);
  if (split) {
    const stack = items.find(entry => entry.rowId === split.source);
    if (stack?.itemId !== itemId || stack.copy) return;
    if (redo) {
      if (items.length >= INVENTORY_LIMITS.items || item || !stack.equipped || stack.quantity !== split.quantity) return;
      const rest = { ...stack, quantity: stack.quantity - 1 };
      delete rest.equipped;
      return items.flatMap(entry => entry === stack ? [rest, { ...stack, rowId, quantity: 1, copy: { charges: after } }] : [entry]);
    }
    // A later change to either half must never get merged away with the original charge.
    if (stack.quantity !== split.quantity - 1 || stack.equipped || item?.itemId !== itemId || !item.equipped || item.quantity !== 1
      || item.name !== stack.name || item.notes !== stack.notes || !sameJson(item.copy, { charges: after })) return;
    return items.filter(entry => entry !== item).map(entry => entry === stack ? { ...stack, quantity: split.quantity, equipped: true } : entry);
  }
  if (item?.itemId !== itemId || item.quantity !== 1 || !sameJson(item.copy?.charges, redo ? before : after)) return;
  const charges = redo ? after : before;
  const copy = { ...item.copy };
  if (charges) copy.charges = charges;
  else delete copy.charges;
  const restored = { ...item, copy: Object.keys(copy).length ? copy : undefined };
  return items.map(entry => entry === item ? restored : entry);
}

/** Recheck the same sequence at preview and commit. A lost or changed copy invalidates the correction. */
export function reverseArtificerCharges(items: Item[], charges: readonly ArtificerCharge[], redo: boolean) {
  for (const charge of charges) {
    const restored = restoreCharge(items, charge, redo);
    if (!restored) return;
    items = restored;
  }
  return items;
}
