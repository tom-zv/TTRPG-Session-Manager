import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { FiCheck, FiEye, FiMinus, FiPlus, FiSearch, FiX } from "react-icons/fi";
import {
  ITEM_CATEGORIES,
  ITEM_RARITIES,
  type ItemCategory,
  type ItemRarity,
} from "shared/domain/dnd5e/item.js";
import { INVENTORY_LIMITS, type DnD5eInventoryReplacement } from "shared/domain/encounters/dnd5e/inventory.js";
import type { PcInventoryRow, PcSheet } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { InventoryConflictError } from "../../../api/inventoryApi.js";
import type { ItemViewer } from "../../../api/query/itemKeys.js";
import { ActionMenu, type ActionMenuItem } from "../../ActionMenu/ActionMenu.js";
import { useItemLinks } from "../../items/ItemLink.js";
import { ItemPicker } from "../../items/ItemPicker.js";
import { RichText } from "../../RichText/RichText.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { usePcSheetFrameState } from "../PcSheetFrame.js";
import { chargeCounter } from "../play/ResourceCounter.js";
import { MicroBadge } from "../ui/MicroBadge.js";
import { PipCounter } from "../ui/PipCounter.js";
import { SheetSection } from "../ui/SheetPrimitives.js";
import { useCommand, type CommandState } from "../useCommand.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import {
  chargeCapacity,
  GEAR_FILTER_LABELS,
  GEAR_GROUP_LABELS,
  GEAR_SORT_LABELS,
  groupGearRows,
  isAttunable,
  isCharged,
  isTrackedCopy,
  matchesGearFilter,
  matchesGearSearch,
  quantityControlMode,
  toInventoryItems,
  type GearFilter,
  type GearGroupBy,
  type GearSortBy,
} from "./gearGroups.js";
import { GearRowEditor, type EditFocus } from "./GearRowEditor.js";
import { Purse } from "./Purse.js";
import styles from "./GearTab.module.css";

export type GearInventoryEdit = {
  /** Viewer scope for the inline catalog picker. */
  viewer: ItemViewer;
  /** True while a whole-list inventory save is in flight. */
  pending: boolean;
  /** Whole-list replacement using the existing PUT /inventory endpoint and revision handling. */
  save: (replacement: DnD5eInventoryReplacement) => Promise<void>;
};

export type GearTabProps = {
  layout: PcSheetLayout;
  /** In-place inventory editing capability; absent means read-only inventory list. */
  inventoryEdit?: GearInventoryEdit;
};

const GROUP_MODES: GearGroupBy[] = ["type", "rarity", "flat"];
const SORT_MODES: GearSortBy[] = ["name", "order"];
const FILTER_MODES: GearFilter[] = ["all", "attuned", "attunable", "charged"];

const rowState = (sheet: PcSheet, rowId: string) => sheet.inventory.items.find(item => item.rowId === rowId);

function selectedIcon(selected: boolean) {
  return selected ? <FiCheck aria-hidden="true" /> : <span />;
}

function titleCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function inventoryErrorMessage(error: unknown): string {
  if (error instanceof InventoryConflictError) {
    return "Inventory changed elsewhere. Review the updated list and try again.";
  }
  return error instanceof Error ? error.message : "Could not save inventory.";
}

function parseChargeCap(text: string): number | undefined | { error: string } {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1 || value > INVENTORY_LIMITS.charges) {
    return { error: `Max charges must be a whole number from 1 to ${INVENTORY_LIMITS.charges}.` };
  }
  return value;
}

/** A linked row's name as the catalog `ItemLink` (with its preview) when the viewer can see the item. */
function LinkedRowName({ row, item }: { row: PcInventoryRow; item: NonNullable<PcInventoryRow["item"]> }) {
  const text = `{@item ${item.name}|${item.source}|${row.name}}`;
  const renderItem = useItemLinks([text]);
  return <RichText inline text={text} renderItem={renderItem} />;
}

/** Moves focus into an inline form opened from a row's menu or stepper, so keyboard users land on it. */
function useFocusFirst(ref: RefObject<HTMLFormElement | null>, selector?: string) {
  useEffect(() => {
    const query = selector ?? "input:not(:disabled), select:not(:disabled), button:not(:disabled)";
    const target = ref.current?.querySelector<HTMLElement>(query)
      ?? ref.current?.querySelector<HTMLElement>("input:not(:disabled), select:not(:disabled), button:not(:disabled)");
    target?.focus();
    if (target instanceof HTMLInputElement && (target.type === "number" || target.type === "text")) {
      target.select();
    }
  }, [ref, selector]);
}

const RowName = ({ row }: { row: PcInventoryRow }) => (row.item ? <LinkedRowName row={row} item={row.item} /> : <>{row.name}</>);

/**
 * Attuning and ending attunement each record a qualifying rest (step 01 refuses either without
 * one), so the user confirms that the rest happened before anything is sent. A prerequisite is
 * shown only when the item's catalog rule declares one.
 */
function AttunementForm({ row, command, ending, onClose }: { row: PcInventoryRow; command: CommandState; ending: boolean; onClose: () => void }) {
  const { sheet } = usePcSheetAdapter();
  const [rested, setRested] = useState(false);
  const [prerequisiteMet, setPrerequisiteMet] = useState(false);
  const prerequisite = row.attunement?.prerequisite;
  const optional = row.attunement?.optional;
  const { used, limit } = sheet.calculated.attunement;
  const slotsFull = !ending && used >= limit;
  const label = ending ? `End attunement to ${row.name}` : `Attune to ${row.name}`;
  const formRef = useRef<HTMLFormElement>(null);
  useFocusFirst(formRef);
  const canConfirm = rested && (!prerequisite || ending || prerequisiteMet) && !command.locked;
  return (
    <form
      ref={formRef}
      noValidate
      className={styles.inlineForm}
      aria-label={label}
      onSubmit={async event => {
        event.preventDefault();
        if (!rested) return;
        const outcome = await command.submit(
          ending
            ? { kind: "endAttunement", rowId: row.rowId, completedRest: true, expected: { inventory: sheet.inventory.revision } }
            : {
              kind: "attune", rowId: row.rowId, completedRest: true, ...(prerequisiteMet ? { prerequisiteMet: true as const } : {}),
              expected: { build: sheet.revisions.build, inventory: sheet.inventory.revision },
            },
          {
            describe: next => (ending ? `Ended attunement to ${row.name}.` : `Attuned to ${row.name}.`)
              + ` ${next.calculated.attunement.used} of ${next.calculated.attunement.limit} attunement slots used.`,
            current: next => `${next.calculated.attunement.used} of ${next.calculated.attunement.limit} attunement slots used.`,
          },
        );
        if (outcome?.kind === "ok") onClose();
      }}
    >
      {!ending && optional && (
        <p className={styles.formHint}>Attunement is optional for this item.</p>
      )}
      {slotsFull && (
        <p className={styles.formHint}>
          All attunement slots are currently in use ({used} / {limit}). End another attunement first to free a slot.
        </p>
      )}
      <label className={styles.checkRow}>
        <input type="checkbox" checked={rested} onChange={event => setRested(event.target.checked)} />
        {ending ? "Finished a short rest to end this attunement" : "Finished a short rest focused on the item"}
      </label>
      {!ending && prerequisite && (
        <label className={styles.checkRow}>
          <input type="checkbox" checked={prerequisiteMet} onChange={event => setPrerequisiteMet(event.target.checked)} />
          Meets prerequisite ({prerequisite})
        </label>
      )}
      <Button size="sm" type="submit" variant="primary" disabled={!canConfirm} loading={command.pending}>
        {ending ? "Confirm ending attunement" : "Confirm attunement"}
      </Button>
      <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
    </form>
  );
}

/** Sets the current charges on one copy; opened from the row's menu. */
function SetChargesForm({ row, onClose }: { row: PcInventoryRow; onClose: () => void }) {
  const { sheet } = usePcSheetAdapter();
  const command = useCommand();
  const capacity = chargeCapacity(row);
  const current = row.copy?.charges?.current ?? capacity;
  const [amount, setAmount] = useState(String(current));
  const formRef = useRef<HTMLFormElement>(null);
  useFocusFirst(formRef);
  const isStack = !row.copy?.charges && row.quantity > 1;
  const newValue = Number(amount);
  const label = `${row.name} charges`;
  const describe = (next: PcSheet) => {
    const charges = rowState(next, row.rowId)?.copy?.charges;
    return charges ? `${label}: ${charges.current} of ${charges.max} left.` : `${row.name} is no longer in inventory.`;
  };
  return (
    <form ref={formRef} className={styles.inlineForm} aria-label={`Set charges for ${row.name}`} onSubmit={async event => {
      event.preventDefault();
      if (!amount.trim() || !Number.isInteger(newValue) || newValue < 0 || newValue > capacity) return;
      const result = await command.submit({ kind: "setCharges", rowId: row.rowId, current: newValue, expected: { inventory: sheet.inventory.revision } }, {
        describe: isStack ? () => `Set one copy of ${row.name} to ${newValue} of ${capacity} charges.` : describe,
        current: describe,
      });
      if (result?.kind === "ok") onClose();
    }}>
      <label className={styles.chargeField}>
        Current charges
        <input type="number" min={0} max={capacity} value={amount} onChange={event => setAmount(event.target.value)} />
      </label>
      <Button type="submit" size="sm" variant="primary" disabled={command.locked || newValue === current}>Apply</Button>
      <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
      <CommandNote command={command} />
    </form>
  );
}

/** Optional catalog-aligned metadata inputs for custom (unlinked) items. */
function CustomMetaFields({
  category,
  rarity,
  chargeCap,
  requiresAttunement,
  onCategoryChange,
  onRarityChange,
  onChargeCapChange,
  onRequiresAttunementChange,
}: {
  category: ItemCategory | "";
  rarity: ItemRarity | "";
  chargeCap: string;
  requiresAttunement: boolean;
  onCategoryChange: (value: ItemCategory | "") => void;
  onRarityChange: (value: ItemRarity | "") => void;
  onChargeCapChange: (value: string) => void;
  onRequiresAttunementChange: (value: boolean) => void;
}) {
  const ids = { category: useId(), rarity: useId(), charges: useId() };
  return (
    <div className={styles.customMetaFields}>
      <label className={styles.metaField} htmlFor={ids.category}>
        <span>Category</span>
        <select id={ids.category} value={category} onChange={event => onCategoryChange(event.target.value as ItemCategory | "")}>
          <option value="">Unclassified</option>
          {ITEM_CATEGORIES.map(entry => <option key={entry} value={entry}>{titleCase(entry)}</option>)}
        </select>
      </label>
      <label className={styles.metaField} htmlFor={ids.rarity}>
        <span>Rarity</span>
        <select id={ids.rarity} value={rarity} onChange={event => onRarityChange(event.target.value as ItemRarity | "")}>
          <option value="">Unclassified</option>
          {ITEM_RARITIES.map(entry => <option key={entry} value={entry}>{titleCase(entry)}</option>)}
        </select>
      </label>
      <label className={styles.metaFieldCharges} htmlFor={ids.charges}>
        <span>Max charges</span>
        <input
          id={ids.charges}
          type="number"
          min={1}
          max={INVENTORY_LIMITS.charges}
          step={1}
          placeholder="—"
          value={chargeCap}
          onChange={event => onChargeCapChange(event.target.value)}
        />
      </label>
      <label className={styles.checkRow}>
        <input type="checkbox" checked={requiresAttunement} onChange={event => onRequiresAttunementChange(event.target.checked)} />
        Requires attunement
      </label>
    </div>
  );
}

/** Inline Add Item panel: add from the catalog picker or create a custom inventory item. */
function AddItemPanel({
  inventoryEdit,
  onClose,
}: {
  inventoryEdit: GearInventoryEdit;
  onClose: () => void;
}) {
  const { sheet } = usePcSheetAdapter();
  const [mode, setMode] = useState<"catalog" | "custom">("catalog");
  const [name, setName] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [notes, setNotes] = useState("");
  const [category, setCategory] = useState<ItemCategory | "">("");
  const [rarity, setRarity] = useState<ItemRarity | "">("");
  const [requiresAttunement, setRequiresAttunement] = useState(false);
  const [chargeCap, setChargeCap] = useState("");
  const [error, setError] = useState<string>();
  const ids = { name: useId(), quantity: useId(), notes: useId() };
  const customRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (mode === "custom") {
      customRef.current?.querySelector<HTMLInputElement>(`[id="${ids.name}"]`)?.focus();
    }
  }, [mode, ids.name]);

  const appendRow = async (entry: {
    name: string;
    quantity: number;
    notes?: string;
    itemId?: number;
    category?: ItemCategory;
    rarity?: ItemRarity;
    requiresAttunement?: boolean;
    chargeCapacity?: number;
  }) => {
    setError(undefined);
    const nextItems = [...toInventoryItems(sheet.inventory.items), entry];
    try {
      await inventoryEdit.save({ items: nextItems, expectedRevision: sheet.inventory.revision });
      onClose();
    } catch (err) {
      setError(inventoryErrorMessage(err));
    }
  };

  return (
    <div className={styles.addPanel} role="region" aria-label="Add item">
      <div className={styles.addHeader}>
        <div className={styles.addTabs} role="tablist" aria-label="Add item mode">
          <button
            type="button"
            role="tab"
            className={styles.addTab}
            aria-selected={mode === "catalog"}
            onClick={() => { setMode("catalog"); setError(undefined); }}
          >
            From catalog
          </button>
          <button
            type="button"
            role="tab"
            className={styles.addTab}
            aria-selected={mode === "custom"}
            onClick={() => { setMode("custom"); setError(undefined); }}
          >
            Custom item
          </button>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose} disabled={inventoryEdit.pending}>Close</Button>
      </div>
      {mode === "catalog" ? (
        <ItemPicker
          viewer={inventoryEdit.viewer}
          label="Add an item from the catalog"
          onPick={picked => void appendRow({ name: picked.name, quantity: 1, itemId: picked.id })}
          onCancel={onClose}
        />
      ) : (
        <form
          ref={customRef}
          noValidate
          className={styles.editForm}
          aria-label="Add custom item"
          onSubmit={event => {
            event.preventDefault();
            const trimmedName = name.trim();
            const parsedQty = Number(quantity);
            if (!trimmedName) return setError("Enter an item name.");
            if (!quantity.trim() || !Number.isInteger(parsedQty) || parsedQty < 1) {
              return setError("Quantity must be a whole number of at least 1.");
            }
            const parsedCharges = parseChargeCap(chargeCap);
            if (typeof parsedCharges === "object") return setError(parsedCharges.error);
            void appendRow({
              name: trimmedName,
              quantity: parsedQty,
              ...(notes.trim() ? { notes: notes.trim() } : {}),
              ...(category ? { category } : {}),
              ...(rarity ? { rarity } : {}),
              ...(requiresAttunement ? { requiresAttunement: true } : {}),
              ...(parsedCharges !== undefined ? { chargeCapacity: parsedCharges } : {}),
            });
          }}
        >
          <div className={styles.editFields}>
            <label className={styles.editFieldName} htmlFor={ids.name}>
              <span>Name</span>
              <input id={ids.name} type="text" placeholder="Item name" value={name} onChange={event => setName(event.target.value)} />
            </label>
            <label className={styles.editFieldQty} htmlFor={ids.quantity}>
              <span>Qty</span>
              <input id={ids.quantity} type="number" min={1} step={1} value={quantity} onChange={event => setQuantity(event.target.value)} />
            </label>
            <label className={styles.editFieldNotes} htmlFor={ids.notes}>
              <span>Notes</span>
              <input id={ids.notes} type="text" placeholder="Optional notes" value={notes} onChange={event => setNotes(event.target.value)} />
            </label>
          </div>
          <CustomMetaFields
            category={category}
            rarity={rarity}
            chargeCap={chargeCap}
            requiresAttunement={requiresAttunement}
            onCategoryChange={setCategory}
            onRarityChange={setRarity}
            onChargeCapChange={setChargeCap}
            onRequiresAttunementChange={setRequiresAttunement}
          />
          <div className={styles.editFooter}>
            <span className={styles.editActions}>
              <Button size="sm" type="submit" variant="primary" disabled={inventoryEdit.pending} loading={inventoryEdit.pending}>Add item</Button>
              <Button size="sm" variant="ghost" onClick={onClose} disabled={inventoryEdit.pending}>Cancel</Button>
            </span>
          </div>
        </form>
      )}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
  );
}

type RowForm =
  | { kind: "attune" }
  | { kind: "endAttunement" }
  | { kind: "setCharges" }
  | { kind: "edit"; focus: EditFocus };

/** Charges on an item row: pips for small pools, a counter for large ones, one spend for a stack. */
function Charges({ row }: { row: PcInventoryRow }) {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const capacity = chargeCapacity(row);
  const current = row.copy?.charges?.current ?? capacity;
  const label = `${row.name} charges`;
  const binding = chargeCounter(row.rowId);
  const read = (next: PcSheet) => {
    const copy = rowState(next, row.rowId);
    if (!copy) return undefined;
    return binding.read(next) ?? (copy.chargeCapacity === undefined
      ? undefined : { current: copy.chargeCapacity, capacity: copy.chargeCapacity });
  };
  const describe = (next: PcSheet) => {
    const value = read(next);
    return value ? `${label}: ${value.current} of ${value.capacity} left.` : `${row.name} is no longer in inventory.`;
  };
  if (row.copy?.charges || row.quantity <= 1) return <PipCounter label={label} hideLabel {...binding} read={read} />;
  return (
    <div className={styles.rowActions}>
      <span className={styles.muted}>{current} / {capacity} charges per copy</span>
      {canRun(context, "spendCharge") && (
        <Button size="sm" disabled={command.locked} aria-label={`Spend one ${label} use`}
          onClick={() => void command.submit({ kind: "spendCharge", rowId: row.rowId, amount: 1, expected: { inventory: sheet.inventory.revision } }, {
            describe: () => `Spent one charge from a copy of ${row.name}.`, current: describe,
          })}
        >Spend one charge</Button>
      )}
      <CommandNote command={command} />
    </div>
  );
}

function InventoryRow({
  row,
  inventoryEdit,
  onGone,
  onInventoryError,
}: {
  row: PcInventoryRow;
  inventoryEdit?: GearInventoryEdit;
  onGone: () => void;
  onInventoryError: (message: string) => void;
}) {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const [form, setForm] = useState<RowForm | null>(null);
  const [saving, setSaving] = useState(false);
  const rowRef = useRef<HTMLLIElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const onGoneRef = useRef(onGone);
  useEffect(() => {
    onGoneRef.current = onGone;
  });

  // A closed inline form hands focus back to the row's menu trigger, which opened it.
  useEffect(() => {
    if (form !== null || !restoreFocus.current) return;
    restoreFocus.current = false;
    triggerRef.current?.focus();
  }, [form]);

  // A row that leaves the list while it holds focus asks the tab to put focus on a survivor.
  useLayoutEffect(() => {
    const element = rowRef.current;
    return () => {
      if (element?.contains(document.activeElement)) onGoneRef.current();
    };
  }, []);

  const closeForm = () => {
    restoreFocus.current = true;
    setForm(null);
  };
  const copy = row.copy ?? {};
  const tracked = isTrackedCopy(row);
  const attunable = isAttunable(row);
  const expectedInventory = { inventory: sheet.inventory.revision };
  const summary = (next: PcSheet) => {
    const current = rowState(next, row.rowId);
    if (!current) return `${row.name}: none left.`;
    return `${current.name}: ${current.quantity} in inventory${current.copy?.attuned ? ", attuned" : ""}.`;
  };
  const toggle = (next: RowForm) => setForm(current => (current?.kind === next.kind ? null : next));

  const editBusy = Boolean(inventoryEdit && (inventoryEdit.pending || saving));

  const adjustQuantity = async (delta: number) => {
    if (!inventoryEdit || tracked || editBusy) return;
    const nextQty = row.quantity + delta;
    if (nextQty < 1) return;
    setSaving(true);
    const nextItems = toInventoryItems(sheet.inventory.items).map(entry =>
      entry.rowId === row.rowId ? { ...entry, quantity: nextQty } : entry,
    );
    try {
      await inventoryEdit.save({ items: nextItems, expectedRevision: sheet.inventory.revision });
    } catch (err) {
      onInventoryError(inventoryErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const removeRow = async () => {
    if (!inventoryEdit || editBusy) return;
    setSaving(true);
    const nextItems = toInventoryItems(sheet.inventory.items.filter(entry => entry.rowId !== row.rowId));
    try {
      await inventoryEdit.save({ items: nextItems, expectedRevision: sheet.inventory.revision });
    } catch (err) {
      onInventoryError(inventoryErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const menu: ActionMenuItem[] = [];
  if (inventoryEdit) {
    menu.push({
      label: "Edit item",
      disabled: inventoryEdit.pending,
      onSelect: () => setForm(current => (current?.kind === "edit" ? null : { kind: "edit", focus: "name" })),
    });
  }
  if (!tracked && canRun(context, "consumeItem")) {
    menu.push({
      label: "Consume one",
      disabled: command.locked,
      onSelect: () => void command.submit({ kind: "consumeItem", rowId: row.rowId, amount: 1, expected: expectedInventory }, { describe: summary, current: summary }),
    });
  }
  if (copy.attuned && canRun(context, "endAttunement")) {
    menu.push({ label: "End attunement", disabled: command.locked, onSelect: () => toggle({ kind: "endAttunement" }) });
  } else if (!copy.attuned && attunable && canRun(context, "attune")) {
    menu.push({ label: "Attune", disabled: command.locked, onSelect: () => toggle({ kind: "attune" }) });
  }
  if (isCharged(row) && canRun(context, "setCharges")) {
    menu.push({ label: "Set charges", disabled: command.locked, onSelect: () => toggle({ kind: "setCharges" }) });
  }
  if (inventoryEdit) {
    menu.push({
      label: "Remove item",
      disabled: inventoryEdit.pending,
      onSelect: () => void removeRow(),
    });
  }

  const attunableTitle = row.attunement?.optional
    ? "Optional attunement"
    : row.attunement?.prerequisite
      ? `Requires attunement (${row.attunement.prerequisite})`
      : "Requires attunement";
  const qtyMode = inventoryEdit && !tracked ? quantityControlMode(row) : "none";
  const isEditing = form?.kind === "edit" && Boolean(inventoryEdit);

  return (
    <li
      ref={rowRef}
      className={styles.row}
      data-expanded={form !== null && !isEditing ? true : undefined}
      data-editing={isEditing || undefined}
    >
      {isEditing && inventoryEdit ? (
        <GearRowEditor
          key={form.focus}
          row={row}
          inventoryEdit={inventoryEdit}
          focusField={form.focus}
          errorMessage={inventoryErrorMessage}
          charges={isCharged(row) ? <Charges row={row} /> : undefined}
          onClose={closeForm}
        />
      ) : (
        <>
          <div className={styles.rowLine}>
            <span className={styles.rowName}><RowName row={row} /></span>
            {copy.attuned && <MicroBadge tone="accent">Attuned</MicroBadge>}
            {!copy.attuned && attunable && (
              <MicroBadge tone="neutral" title={attunableTitle}>
                {row.attunement?.optional ? "Attunable (opt.)" : "Attunable"}
              </MicroBadge>
            )}
            {row.item?.hidden && <MicroBadge tone="neutral">Hidden</MicroBadge>}
            <span className={styles.rowControls}>
              {qtyMode === "stepper" && inventoryEdit ? (
                <span className={styles.qtyStepper} role="group" aria-label={`Quantity for ${row.name}`}>
                  <button
                    type="button"
                    className={styles.qtyStep}
                    aria-label={`Decrease ${row.name} quantity`}
                    disabled={row.quantity <= 1 || editBusy}
                    onClick={() => void adjustQuantity(-1)}
                  >
                    <FiMinus aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className={styles.qtyValue}
                    aria-label={`Edit quantity for ${row.name} (currently ${row.quantity})`}
                    disabled={editBusy}
                    onClick={() => setForm({ kind: "edit", focus: "quantity" })}
                  >
                    {row.quantity}
                  </button>
                  <button
                    type="button"
                    className={styles.qtyStep}
                    aria-label={`Increase ${row.name} quantity`}
                    disabled={editBusy}
                    onClick={() => void adjustQuantity(1)}
                  >
                    <FiPlus aria-hidden="true" />
                  </button>
                </span>
              ) : qtyMode === "pill" && inventoryEdit ? (
                <button
                  type="button"
                  className={styles.qtyPill}
                  aria-label={`Edit quantity for ${row.name} (currently ${row.quantity})`}
                  disabled={editBusy}
                  onClick={() => setForm({ kind: "edit", focus: "quantity" })}
                >
                  ×{row.quantity}
                </button>
              ) : (
                row.quantity > 1 && <span className={styles.quantity}>×{row.quantity}</span>
              )}
              {menu.length > 0 && <ActionMenu floating label={`More actions for ${row.name}`} items={menu} triggerRef={triggerRef} />}
            </span>
          </div>
          {row.notes && (
            inventoryEdit ? (
              <button
                type="button"
                className={styles.notesButton}
                aria-label={`Edit notes for ${row.name}`}
                onClick={() => setForm({ kind: "edit", focus: "notes" })}
              >
                {row.notes}
              </button>
            ) : (
              <p className={styles.notes}>{row.notes}</p>
            )
          )}
          {isCharged(row) && <Charges row={row} />}
          {(form?.kind === "attune" || form?.kind === "endAttunement") && (
            <AttunementForm key={form.kind} row={row} command={command} ending={form.kind === "endAttunement"} onClose={closeForm} />
          )}
          {form?.kind === "setCharges" && <SetChargesForm row={row} onClose={closeForm} />}
        </>
      )}
      <CommandNote command={command} />
    </li>
  );
}

/** Attunement as slot boxes: filled slots name the attuned item, empty ones are dashed outlines. */
function Attunement() {
  const { sheet } = usePcSheetAdapter();
  const { attunement } = sheet.calculated;
  const attuned = sheet.inventory.items.filter(item => item.copy?.attuned);
  const count = Math.max(attunement.limit, attunement.used, attuned.length);
  const slots = Array.from({ length: count }, (_, index) => attuned[index]?.name ?? (index < attunement.used ? "Attuned item" : undefined));
  return (
    <SheetSection
      title="Attunement"
      className={styles.well}
      aside={<span className={styles.total}>{attunement.used} / {attunement.limit} slots</span>}
    >
      {count === 0 ? <p className={styles.muted}>No attunement slots.</p> : (
        <ol className={styles.slots} aria-label="Attunement slots">
          {slots.map((name, index) => (
            <li key={index} className={styles.slot} data-filled={name !== undefined} data-over={index >= attunement.limit || undefined}>
              {name ?? <span className={styles.slotEmpty}>Empty slot</span>}
            </li>
          ))}
        </ol>
      )}
    </SheetSection>
  );
}

/** Gear: purse, attunement and inventory with modular views and in-place edits. */
export function GearTab({ layout, inventoryEdit }: GearTabProps) {
  const { sheet } = usePcSheetAdapter();
  const [query, setQuery] = usePcSheetFrameState("gear.q", "");
  const [groupBy, setGroupBy] = usePcSheetFrameState<GearGroupBy>("gear.group", "type");
  const [sortBy, setSortBy] = usePcSheetFrameState<GearSortBy>("gear.sort", "name");
  const [filter, setFilter] = usePcSheetFrameState<GearFilter>("gear.filter", "all");
  const [adding, setAdding] = useState(false);
  const [inventoryError, setInventoryError] = useState<string>();
  const gearRef = useRef<HTMLDivElement>(null);

  // Close the add panel if editing capability disappears (scope switch / read-only).
  if (adding && !inventoryEdit) setAdding(false);

  // Called while a focused row is being removed: once the commit settles, focus moves to the
  // inventory search, then Add item, then any Gear button, unless something else took it.
  const focusSurvivor = useCallback(() => {
    queueMicrotask(() => {
      const root = gearRef.current;
      const active = document.activeElement;
      if (!root || (active && active !== document.body && active.isConnected)) return;
      const target = root.querySelector<HTMLElement>('input[type="search"]')
        ?? root.querySelector<HTMLElement>("[data-add-item]")
        ?? root.querySelector<HTMLElement>("button:not(:disabled)");
      target?.focus();
    });
  }, []);

  const { items } = sheet.inventory;
  const needle = query.trim().toLocaleLowerCase();
  const filtered = items.filter(row => matchesGearFilter(row, filter) && matchesGearSearch(row, needle));
  const groups = groupGearRows(filtered, groupBy, sortBy);

  const viewItems: ActionMenuItem[] = [
    ...GROUP_MODES.map((mode, index) => ({
      label: GEAR_GROUP_LABELS[mode],
      sectionLabel: index === 0 ? "Group by" : undefined,
      icon: selectedIcon(mode === groupBy),
      onSelect: () => setGroupBy(mode),
    })),
    ...SORT_MODES.map((mode, index) => ({
      label: GEAR_SORT_LABELS[mode],
      sectionLabel: index === 0 ? "Sort by" : undefined,
      icon: selectedIcon(mode === sortBy),
      onSelect: () => setSortBy(mode),
    })),
    ...FILTER_MODES.map((mode, index) => ({
      label: GEAR_FILTER_LABELS[mode],
      sectionLabel: index === 0 ? "Filter" : undefined,
      icon: selectedIcon(mode === filter),
      onSelect: () => setFilter(mode),
    })),
  ];

  return (
    <div ref={gearRef} className={styles.gear} data-layout={layout}>
      <div className={styles.top}>
        <Purse />
        <Attunement />
      </div>
      <SheetSection
        title="Inventory"
        className={styles.inventory}
        aside={items.length > 0 ? <span className={styles.total}>{items.length} {items.length === 1 ? "item" : "items"}</span> : undefined}
      >
        <div className={styles.toolbar} role="search" aria-label="Find inventory items">
          <div className={styles.searchField}>
            <FiSearch aria-hidden="true" />
            <input
              type="search"
              className={styles.search}
              aria-label="Search inventory"
              placeholder="Search items"
              value={query}
              onChange={event => setQuery(event.target.value)}
            />
          </div>
          {filter !== "all" && (
            <button
              type="button"
              className={styles.activeFilter}
              aria-label={`Clear ${GEAR_FILTER_LABELS[filter]} filter`}
              onClick={() => setFilter("all")}
            >
              <span>{GEAR_FILTER_LABELS[filter]}</span>
              <FiX aria-hidden="true" />
            </button>
          )}
          <ActionMenu
            floating
            label={`Gear view: ${GEAR_GROUP_LABELS[groupBy]}`}
            icon={<FiEye aria-hidden="true" />}
            triggerClassName={`btn btn-icon btn-ghost ${styles.viewTrigger}`}
            items={viewItems}
          />
          {inventoryEdit && (
            <Button
              size="sm"
              variant={adding ? "primary" : "secondary"}
              className={styles.addButton}
              data-add-item
              aria-expanded={adding}
              onClick={() => {
                setInventoryError(undefined);
                setAdding(open => !open);
              }}
            >
              <FiPlus aria-hidden="true" />
              Add item
            </Button>
          )}
        </div>
        {inventoryError && (
          <div className={styles.errorBanner} role="alert">
            <span>{inventoryError}</span>
            <Button size="sm" variant="ghost" onClick={() => setInventoryError(undefined)}>Dismiss</Button>
          </div>
        )}
        {adding && inventoryEdit && (
          <AddItemPanel inventoryEdit={inventoryEdit} onClose={() => setAdding(false)} />
        )}
        <div className={styles.listScroll}>
          {items.length === 0 ? (
            <div className={styles.emptyState}>
              <p className={styles.muted}>No items in inventory yet.</p>
            </div>
          ) : groups.length === 0 ? (
            <div className={styles.emptyState}>
              <p className={styles.muted}>No items match.</p>
              {filter !== "all" && (
                <Button size="sm" variant="ghost" onClick={() => setFilter("all")}>Show all items</Button>
              )}
            </div>
          ) : (
            <div className={styles.groups}>
              {groups.map(group => (
                <section key={group.key} className={styles.group} aria-label={group.label || undefined}>
                  {group.label && <h4 className={styles.groupHeading}>{group.label}</h4>}
                  <ul className={styles.rows}>
                    {group.items.map(row => (
                      <InventoryRow
                        key={row.rowId}
                        row={row}
                        inventoryEdit={inventoryEdit}
                        onGone={focusSurvivor}
                        onInventoryError={setInventoryError}
                      />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>
      </SheetSection>
    </div>
  );
}
