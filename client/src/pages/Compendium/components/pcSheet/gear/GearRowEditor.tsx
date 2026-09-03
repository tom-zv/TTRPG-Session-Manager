import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { FiCheck, FiLink, FiX } from "react-icons/fi";
import {
  type ItemCategory,
  type ItemRarity,
  type ItemSummary,
} from "shared/domain/dnd5e/item.js";
import { INVENTORY_LIMITS, type DnD5eInventoryItem } from "shared/domain/encounters/dnd5e/inventory.js";
import type { PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { modalContainer } from "src/components/Popover/modalContainer.js";
import { Popover } from "src/components/Popover/Popover.js";
import { ItemPicker } from "../../items/ItemPicker.js";
import { MicroBadge } from "../ui/MicroBadge.js";
import { customRowOptions, isAttunable, isTrackedCopy } from "./gearGroups.js";
import type { InventoryWriter } from "./useInventoryWriter.js";
import styles from "./GearTab.module.css";

export type EditFocus = "name" | "quantity" | "notes";

type SelectOption = { value: string; label: string };
type InvalidField = "name" | "quantity" | "chargeCap";

const oneLine = (text: string): string => text.replace(/\s*\n\s*/g, " ");


function parseChargeCap(text: string): number | undefined | { error: string } {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1 || value > INVENTORY_LIMITS.charges) {
    return { error: `Max charges must be a whole number from 1 to ${INVENTORY_LIMITS.charges}.` };
  }
  return value;
}

/**
 * Auto-sizing inline live input modeled on Compendium entity editing (`LiveFields.module.css`):
 * a hidden mirror span sets the control width to match its text, with a faint accent underline
 * and zero outer box so edit mode sits directly over the row text without shifting geometry.
 */
function LiveInlineInput({
  inputRef,
  label,
  value,
  placeholder,
  type = "text",
  inputMode,
  min,
  max,
  step,
  invalid,
  className,
  onChange,
}: {
  inputRef?: RefObject<HTMLInputElement | null>;
  label: string;
  value: string;
  placeholder?: string;
  type?: "text" | "number";
  inputMode?: "text" | "numeric";
  min?: number;
  max?: number;
  step?: number;
  invalid?: boolean;
  className?: string;
  onChange: (value: string) => void;
}) {
  const mirrorText = oneLine(value || placeholder || " ");
  return (
    <span
      className={className ? `${styles.live} ${className}` : styles.live}
      data-invalid={invalid || undefined}
    >
      <span className={styles.liveMirror} aria-hidden="true">{mirrorText}</span>
      <input
        ref={inputRef}
        type={type}
        inputMode={inputMode}
        min={min}
        max={max}
        step={step}
        size={1}
        className={styles.liveInput}
        aria-label={label}
        aria-invalid={invalid || undefined}
        placeholder={placeholder}
        value={value}
        onChange={event => onChange(event.target.value)}
      />
    </span>
  );
}

/**
 * Auto-sizing inline live select modeled on Compendium `LiveSelect`: renders as underlined inline
 * text sized to the chosen option's label (or dimmed placeholder text when unset).
 */
function LiveInlineSelect({
  label,
  value,
  emptyLabel,
  options,
  onChange,
}: {
  label: string;
  value: string;
  emptyLabel: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
}) {
  // A stored value the vocabulary no longer lists stays selectable.
  const listed = value === "" || options.some(option => option.value === value);
  const shown = options.find(option => option.value === value)?.label ?? (value || emptyLabel);
  return (
    <span className={styles.live} data-empty={value === "" || undefined}>
      <span className={styles.liveMirror} aria-hidden="true">{shown}</span>
      <select
        className={`${styles.liveInput} ${styles.liveSelect}`}
        aria-label={label}
        value={value}
        onChange={event => onChange(event.target.value)}
      >
        <option value="">{emptyLabel}</option>
        {!listed && <option value={value}>{value}</option>}
        {options.map(option => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </span>
  );
}

/**
 * Fully in-place row editor drawn directly over the existing Gear inventory row:
 * - Stays in its grid column without expanding across columns.
 * - Name, Qty, Notes, and (for custom items) Category/Rarity/Max charges/Attunable turn into
 *   borderless live fields matching Compendium entity editing.
 * - Catalog link shows as a compact inline pill (click to open an anchored picker popover, `×` to detach).
 * - Enter saves, Escape cancels (while Escape inside the picker closes only the picker).
 */
export function GearRowEditor({
  row,
  inventoryEdit,
  focusField,
  errorMessage,
  charges,
  onClose,
}: {
  row: PcInventoryRow;
  inventoryEdit: InventoryWriter;
  focusField: EditFocus;
  errorMessage: (error: unknown) => string;
  charges?: ReactNode;
  onClose: () => void;
}) {
  const tracked = isTrackedCopy(row);
  const copy = row.copy ?? {};
  const attunable = isAttunable(row);

  const initialNotes = row.notes ?? "";
  const hadInitialNotes = initialNotes.trim() !== "";
  const initialCategory: ItemCategory | "" = row.itemId === undefined ? (row.category ?? "") : "";
  const initialRarity: ItemRarity | "" = row.itemId === undefined ? (row.rarity ?? "") : "";
  const initialRequiresAttunement = Boolean(row.itemId === undefined && row.requiresAttunement);
  const initialChargeCap = row.itemId === undefined && row.chargeCapacity !== undefined ? String(row.chargeCapacity) : "";

  const [name, setName] = useState(row.name);
  const [quantity, setQuantity] = useState(String(row.quantity));
  const [notes, setNotes] = useState(initialNotes);
  const [itemId, setItemId] = useState<number | undefined>(row.itemId);
  const [linkedItem, setLinkedItem] = useState<{ name: string; source: string } | undefined>(
    row.item ? { name: row.item.name, source: row.item.source } : undefined,
  );
  const [category, setCategory] = useState<ItemCategory | "">(initialCategory);
  const [rarity, setRarity] = useState<ItemRarity | "">(initialRarity);
  const [requiresAttunement, setRequiresAttunement] = useState(initialRequiresAttunement);
  const [chargeCap, setChargeCap] = useState(initialChargeCap);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string>();
  const [invalidField, setInvalidField] = useState<InvalidField>();

  const formRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const qtyRef = useRef<HTMLInputElement>(null);
  const notesRef = useRef<HTMLInputElement>(null);
  const chargeCapRef = useRef<HTMLInputElement>(null);
  const linkButtonRef = useRef<HTMLButtonElement>(null);
  const pickerPopoverId = useId();
  // Inside the modal sheet the picker portals into it, or the sheet's overlay covers it.
  const [pickerContainer, setPickerContainer] = useState<HTMLElement>();
  const togglePicker = () => {
    setPickerContainer(modalContainer(formRef.current));
    setPicking(open => !open);
  };
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const node = formRef.current;
    if (!node) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || picking) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    node.addEventListener("keydown", handleKeyDown);
    return () => node.removeEventListener("keydown", handleKeyDown);
  }, [picking]);

  useEffect(() => {
    const target = focusField === "quantity" && !tracked
      ? qtyRef.current
      : focusField === "notes"
        ? notesRef.current
        : nameRef.current;
    target?.focus();
    if (target) target.select();
  }, [focusField, tracked]);

  const clearError = () => {
    if (error !== undefined) setError(undefined);
    if (invalidField !== undefined) setInvalidField(undefined);
  };

  const detachLink = () => {
    setItemId(undefined);
    setLinkedItem(undefined);
    clearError();
    queueMicrotask(() => linkButtonRef.current?.focus());
  };

  const trimmedName = name.trim();
  const trimmedNotes = notes.trim();
  const isDirty = trimmedName !== row.name
    || (!tracked && quantity.trim() !== String(row.quantity))
    || trimmedNotes !== initialNotes.trim()
    || itemId !== row.itemId
    || (itemId === undefined && (
      category !== initialCategory
      || rarity !== initialRarity
      || requiresAttunement !== initialRequiresAttunement
      || chargeCap.trim() !== initialChargeCap
    ));

  const save = async () => {
    if (!isDirty) {
      onClose();
      return;
    }
    if (!trimmedName) {
      setError("Enter an item name.");
      setInvalidField("name");
      nameRef.current?.focus();
      return;
    }
    const parsedQty = Number(quantity);
    if (!tracked && (!quantity.trim() || !Number.isInteger(parsedQty) || parsedQty < 1)) {
      setError("Quantity must be a whole number of at least 1.");
      setInvalidField("quantity");
      qtyRef.current?.focus();
      return;
    }
    const parsedCharges = itemId === undefined ? parseChargeCap(chargeCap) : undefined;
    if (typeof parsedCharges === "object") {
      setError(parsedCharges.error);
      setInvalidField("chargeCap");
      chargeCapRef.current?.focus();
      return;
    }

    clearError();
    const edit = (entry: DnD5eInventoryItem): DnD5eInventoryItem => {
      if (entry.rowId !== row.rowId) return entry;
      return {
        rowId: row.rowId,
        name: trimmedName,
        quantity: tracked ? row.quantity : parsedQty,
        ...(trimmedNotes ? { notes: trimmedNotes } : {}),
        ...(itemId !== undefined ? { itemId } : {
          ...(category ? { category } : {}),
          ...(rarity ? { rarity } : {}),
          ...(requiresAttunement ? { requiresAttunement: true } : {}),
          ...(parsedCharges !== undefined ? { chargeCapacity: parsedCharges } : {}),
        }),
      };
    };
    try {
      await inventoryEdit.update(items => items.map(edit));
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const attunableTitle = row.attunement?.optional
    ? "Optional attunement"
    : row.attunement?.prerequisite
      ? `Requires attunement (${row.attunement.prerequisite})`
      : "Requires attunement";

  const linkFullLabel = linkedItem
    ? `${linkedItem.name} (${linkedItem.source})`
    : row.catalogOutOfScope && itemId === row.itemId
      ? "item in another campaign"
      : "catalog item";

  const linkChipText = linkedItem
    ? (linkedItem.name.trim().toLowerCase() === trimmedName.toLowerCase()
      ? `Linked · ${linkedItem.source}`
      : `${linkedItem.name} (${linkedItem.source})`)
    : row.catalogOutOfScope && itemId === row.itemId
      ? "Other campaign"
      : "Linked";

  const notesField = (
    <LiveInlineInput
      inputRef={notesRef}
      label="Notes"
      value={notes}
      placeholder="Add a note…"
      className={hadInitialNotes ? styles.liveNotesField : styles.liveNotesInline}
      onChange={value => { setNotes(value); clearError(); }}
    />
  );

  return (
    <form
      ref={formRef}
      noValidate
      className={styles.inlineEditForm}
      aria-label={`Edit ${row.name}`}
      onSubmit={event => {
        event.preventDefault();
        void save();
      }}
    >
      <div className={styles.rowLine}>
        <span className={styles.rowName}>
          <LiveInlineInput
            inputRef={nameRef}
            label="Name"
            value={name}
            placeholder="Item name"
            invalid={invalidField === "name"}
            onChange={value => { setName(value); clearError(); }}
          />
        </span>

        {copy.attuned && <MicroBadge tone="accent">Attuned</MicroBadge>}
        {!copy.attuned && itemId !== undefined && itemId === row.itemId && attunable && (
          <MicroBadge tone="neutral" title={attunableTitle}>
            {row.attunement?.optional ? "Attunable (opt.)" : "Attunable"}
          </MicroBadge>
        )}
        {itemId !== undefined && itemId === row.itemId && row.item?.hidden && (
          <MicroBadge tone="neutral">Hidden</MicroBadge>
        )}

        {tracked ? (
          itemId !== undefined && (
            <span
              className={styles.linkBadgeStatic}
              title="Catalog link and quantity stay fixed while attuned or charged"
            >
              <FiLink aria-hidden="true" />
              <span>{linkChipText}</span>
            </span>
          )
        ) : itemId !== undefined ? (
          <span className={styles.linkChip}>
            <button
              ref={linkButtonRef}
              type="button"
              className={styles.linkChipTrigger}
              aria-label={`Change catalog link (${linkFullLabel})`}
              aria-haspopup="dialog"
              aria-expanded={picking}
              aria-controls={picking ? pickerPopoverId : undefined}
              title={`Linked to ${linkFullLabel} — click to change`}
              onClick={togglePicker}
            >
              <FiLink aria-hidden="true" />
              <span className={styles.linkChipLabel}>{linkChipText}</span>
            </button>
            <button
              type="button"
              className={styles.linkChipDetach}
              aria-label="Detach catalog link"
              title="Detach catalog link"
              onClick={detachLink}
            >
              <FiX aria-hidden="true" />
            </button>
          </span>
        ) : (
          <button
            ref={linkButtonRef}
            type="button"
            className={styles.linkAdd}
            aria-label="Link catalog item"
            aria-haspopup="dialog"
            aria-expanded={picking}
            aria-controls={picking ? pickerPopoverId : undefined}
            title="Link to a catalog item"
            onClick={togglePicker}
          >
            <FiLink aria-hidden="true" />
            <span>Link</span>
          </button>
        )}

        {!hadInitialNotes && notesField}

        <span className={styles.rowControls}>
          {!tracked && (
            <span className={styles.liveQtyGroup}>
              <span className={styles.liveQtyPrefix} aria-hidden="true">×</span>
              <LiveInlineInput
                inputRef={qtyRef}
                label="Qty"
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                value={quantity}
                placeholder="1"
                invalid={invalidField === "quantity"}
                className={styles.liveQtyField}
                onChange={value => { setQuantity(value); clearError(); }}
              />
            </span>
          )}
          <button
            type="submit"
            className={styles.rowEditSave}
            data-dirty={isDirty || undefined}
            aria-label="Save"
            title={isDirty ? "Save changes (Enter)" : "Done editing (Enter)"}
            disabled={inventoryEdit.pending}
          >
            <FiCheck aria-hidden="true" />
          </button>
          <button
            type="button"
            className={styles.rowEditCancel}
            aria-label="Cancel"
            title="Cancel (Escape)"
            disabled={inventoryEdit.pending}
            onClick={onClose}
          >
            <FiX aria-hidden="true" />
          </button>
        </span>
      </div>

      {hadInitialNotes && (
        <div className={styles.notesEditRow}>
          {notesField}
        </div>
      )}

      {itemId === undefined && (
        <div className={styles.customMetaLine}>
          <LiveInlineSelect
            label="Category"
            value={category}
            emptyLabel="Category"
            options={customRowOptions("itemCategory")}
            onChange={value => { setCategory(value as ItemCategory | ""); clearError(); }}
          />
          <span className={styles.metaSep} aria-hidden="true">·</span>
          <LiveInlineSelect
            label="Rarity"
            value={rarity}
            emptyLabel="Rarity"
            options={customRowOptions("itemRarity")}
            onChange={value => { setRarity(value as ItemRarity | ""); clearError(); }}
          />
          <span className={styles.metaSep} aria-hidden="true">·</span>
          <span className={styles.liveChargesGroup}>
            <span className={styles.metaLabel}>Charges</span>
            <LiveInlineInput
              inputRef={chargeCapRef}
              label="Max charges"
              type="number"
              inputMode="numeric"
              min={1}
              max={INVENTORY_LIMITS.charges}
              step={1}
              value={chargeCap}
              placeholder="—"
              invalid={invalidField === "chargeCap"}
              className={styles.liveChargesField}
              onChange={value => { setChargeCap(value); clearError(); }}
            />
          </span>
          <span className={styles.metaSep} aria-hidden="true">·</span>
          <button
            type="button"
            className={styles.liveToggle}
            aria-label="Requires attunement"
            aria-pressed={requiresAttunement}
            title={requiresAttunement ? "Requires attunement (click to turn off)" : "Does not require attunement (click to turn on)"}
            onClick={() => { setRequiresAttunement(current => !current); clearError(); }}
          >
            Attunable
          </button>
        </div>
      )}

      {charges}
      {error && <p className={styles.error} role="alert">{error}</p>}

      {picking && !tracked && (
        <Popover
          id={pickerPopoverId}
          label={`Choose a catalog item for ${row.name}`}
          anchorRef={linkButtonRef}
          portalContainer={pickerContainer}
          className={styles.linkPickerPopover}
          onClose={() => setPicking(false)}
        >
          <ItemPicker
            viewer={inventoryEdit.viewer}
            label={`Choose a catalog item for ${row.name}`}
            onPick={(picked: ItemSummary) => {
              setItemId(picked.id);
              setLinkedItem({ name: picked.name, source: picked.source });
              if (!name.trim()) setName(picked.name);
              clearError();
              setPicking(false);
              linkButtonRef.current?.focus();
            }}
            onCancel={() => {
              setPicking(false);
              linkButtonRef.current?.focus();
            }}
          />
          {itemId !== undefined && (
            <div className={styles.linkPickerFooter}>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setPicking(false);
                  detachLink();
                }}
              >
                Detach catalog link
              </Button>
            </div>
          )}
        </Popover>
      )}
    </form>
  );
}
