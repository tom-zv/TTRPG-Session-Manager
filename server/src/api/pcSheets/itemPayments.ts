import type { PcItemCopyState, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { DnD5eIdentifiedInventoryItem as Item } from "shared/domain/encounters/dnd5e/inventory.js";
import { INVENTORY_LIMITS } from "shared/domain/encounters/dnd5e/inventory.js";
import { sameJson } from "shared/domain/sameJson.js";

type Charges = NonNullable<PcItemCopyState["charges"]>;

/** Private, keyed to the actual copy in use. The first charge on a stack separates that copy, and it stays apart after an Undo. */
export interface ItemCharge {
  rowId: string;
  itemId: number;
  before?: Charges;
  after: Charges;
}

/** What was used up, as the row stood with that many alone. An Undo puts them back on their row, or the row back in the bag. */
export interface ItemUsedUp {
  rowId: string;
  used: Item;
  /** Its place in the bag. */
  at: number;
}

/** What something carried paid for a use. */
export type ItemPayment = ItemCharge | ItemUsedUp;

export function spentCharge(rowId: string, before: Item[], after: Item[], amount = 1): ItemCharge {
  const source = before.find(item => item.rowId === rowId);
  const split = source && source.quantity > 1;
  const copy = after.find(item => split ? !before.some(row => row.rowId === item.rowId) : item.rowId === rowId);
  const paid = copy?.copy?.charges;
  if (!source?.itemId || source.itemId !== copy?.itemId || copy.quantity !== 1 || !paid
    || paid.current + amount !== (source.copy?.charges?.current ?? paid.max)) throw new Error("Missing paid charge.");
  return { rowId: copy.rowId, itemId: source.itemId, before: source.copy?.charges, after: paid };
}

/** What a command took from what is carried. Nothing for one that takes nothing there. */
export function itemPayment(command: PcSheetCommand, before: Item[], after: Item[]): ItemPayment | undefined {
  if (command.kind === "consumeItem") {
    const source = before.find(item => item.rowId === command.rowId), left = after.find(item => item.rowId === command.rowId)?.quantity ?? 0;
    if (!source || source.quantity - left !== command.amount) throw new Error("Missing used item.");
    return { rowId: source.rowId, used: { ...source, quantity: command.amount }, at: before.indexOf(source) };
  }
  if (command.kind === "spendCharge") return spentCharge(command.rowId, before, after, command.amount);
  return command.kind === "castItem" && command.payment.kind === "charges" ? spentCharge(command.rowId, before, after, command.payment.amount) : undefined;
}

function restoreCharge(items: Item[], charge: ItemCharge, redo: boolean) {
  const { rowId, itemId, before, after } = charge;
  const item = items.find(entry => entry.rowId === rowId);
  if (item?.itemId !== itemId || item.quantity !== 1 || !sameJson(item.copy?.charges, redo ? before : after)) return;
  const charges = redo ? after : before;
  const copy = { ...item.copy };
  if (charges) copy.charges = charges;
  else delete copy.charges;
  const restored = { ...item, copy: Object.keys(copy).length ? copy : undefined };
  return items.map(entry => entry === item ? restored : entry);
}

/** The row may have been counted up or down since, as by another potion of the same stack. Only another item in its place stops it. */
function restoreUsedUp(items: Item[], { rowId, used, at }: ItemUsedUp, redo: boolean) {
  const row = items.find(entry => entry.rowId === rowId);
  if (row && row.itemId !== used.itemId) return;
  if (!redo) {
    if (!row) return items.length >= INVENTORY_LIMITS.items ? undefined : [...items.slice(0, at), used, ...items.slice(at)];
    return row.copy ? undefined : items.map(entry => entry === row ? { ...row, quantity: row.quantity + used.quantity } : entry);
  }
  if (!row || row.quantity < used.quantity || !sameJson(row.copy, used.copy)) return;
  return items.flatMap(entry => entry !== row ? [entry] : row.quantity === used.quantity ? [] : [{ ...row, quantity: row.quantity - used.quantity }]);
}

/** Recheck the same sequence at preview and commit. A lost or changed copy invalidates the correction. */
export function reverseItemPayments(items: Item[], payments: readonly ItemPayment[], redo: boolean) {
  for (const payment of payments) {
    const restored = "used" in payment ? restoreUsedUp(items, payment, redo) : restoreCharge(items, payment, redo);
    if (!restored) return;
    items = restored;
  }
  return items;
}

/** Whether a character may be attuned to everything an Undo gives back, as when they attuned to it: within the limit, and to no two copies. */
export function canReattune(items: Item[], payments: readonly ItemPayment[], limit: number) {
  const returned = payments.flatMap(payment => "used" in payment && payment.used.copy?.attuned ? [payment.used.itemId] : []);
  // What it cannot give back at all is refused for that.
  const attuned = returned.length ? reverseItemPayments(items, payments, false)?.filter(item => item.copy?.attuned) : undefined;
  return !attuned || attuned.length <= limit && returned.every(id => attuned.filter(item => item.itemId === id).length === 1);
}
