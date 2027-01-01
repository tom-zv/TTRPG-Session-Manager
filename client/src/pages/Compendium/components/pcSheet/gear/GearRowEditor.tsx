import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { FiCheck, FiLink, FiX } from "react-icons/fi";
import {
  type ItemCategory,
  type ItemRarity,
  type ItemSummary,
} from "shared/domain/dnd5e/item.js";
import { INVENTORY_LIMITS } from "shared/domain/encounters/dnd5e/inventory.js";
import type { PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { changeGear, draftFields, emptyDraft, gearFields, GearConflict, mergeGear, type GearDraft, type GearFields } from "./gearDraft.js";
import { parseChargeCap } from "./parseChargeCap.js";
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
  readOnly,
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
  readOnly?: boolean;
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
        readOnly={readOnly}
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
  row: live,
  inventoryEdit,
  focusField,
  removed,
  errorMessage,
  charges,
  onClose,
}: {
  row: PcInventoryRow;
  inventoryEdit: InventoryWriter;
  focusField: EditFocus;
  removed: boolean;
  errorMessage: (error: unknown) => string;
  charges?: ReactNode;
  onClose: () => void;
}) {
  const [lastRow, setLastRow] = useState(live);
  if (!removed && live !== lastRow) setLastRow(live);
  const row = removed ? lastRow : live;
  const tracked = isTrackedCopy(row);
  const copy = row.copy ?? {};
  const attunable = isAttunable(row);

  // Keep the notes input on the same line (and focused) when a note arrives or disappears.
  const [hadInitialNotes] = useState(Boolean(row.notes?.trim()));
  const [draft, setDraft] = useState(emptyDraft);
  const [pickedItem, setPickedItem] = useState<ItemSummary>();
  const duringSave = useRef<GearDraft | null>(null);
  const current = gearFields(row);
  const { name, quantity, notes, itemId, category, rarity, requiresAttunement, chargeCapacity: chargeCap } = draftFields(draft, current);
  const linkedItem = itemId === row.itemId ? row.item : pickedItem;
  const change = (patch: Partial<GearFields>) => {
    const saving = duringSave.current !== null;
    if (duringSave.current) duringSave.current = changeGear(duringSave.current, current, patch, true);
    setDraft(previous => changeGear(previous, current, patch, saving));
    clearError();
  };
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
      if (!inventoryEdit.pending && !duringSave.current) onCloseRef.current();
    };
    node.addEventListener("keydown", handleKeyDown);
    return () => node.removeEventListener("keydown", handleKeyDown);
  }, [picking, inventoryEdit.pending]);

  useEffect(() => {
    const target = focusField === "quantity" && qtyRef.current
      ? qtyRef.current
      : focusField === "notes"
        ? notesRef.current
        : nameRef.current;
    target?.focus();
    if (target) target.select();
  }, [focusField]);

  const clearError = () => {
    if (error !== undefined) setError(undefined);
    if (invalidField !== undefined) setInvalidField(undefined);
  };

  const detachLink = () => {
    change({ itemId: null });
    queueMicrotask(() => linkButtonRef.current?.focus());
  };

  const trimmedName = name.trim();
  const isDirty = Object.keys(draft.started).length > 0;

  const save = async () => {
    if (inventoryEdit.pending || duringSave.current) return;
    if (removed) {
      setError("This item was removed.");
      return;
    }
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
    const parsedCharges = itemId === null ? parseChargeCap(chargeCap) : undefined;
    if (typeof parsedCharges === "object") {
      setError(parsedCharges.error);
      setInvalidField("chargeCap");
      chargeCapRef.current?.focus();
      return;
    }

    clearError();
    duringSave.current = emptyDraft;
    try {
      const saved = await inventoryEdit.update(items => {
        const edited = mergeGear(items.find(entry => entry.rowId === row.rowId), draft);
        return items.map(entry => entry.rowId === row.rowId ? edited : entry);
      });
      const answer = saved.items.find(entry => entry.rowId === row.rowId);
      const remaining = changeGear(emptyDraft, gearFields(answer ?? row), duringSave.current.values);
      if (Object.keys(remaining.started).length === 0) onClose();
      else setDraft(remaining);
    } catch (err) {
      const later = duringSave.current.values;
      setDraft(previous => {
        const confirmed = err instanceof GearConflict ? { ...previous.confirmed, ...err.shown } : previous.confirmed;
        return changeGear({ ...previous, confirmed }, current, later);
      });
      setError(errorMessage(err));
    } finally {
      duringSave.current = null;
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
      onChange={value => change({ notes: value })}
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
            onChange={value => change({ name: value })}
          />
        </span>

        {copy.attuned && <MicroBadge tone="accent">Attuned</MicroBadge>}
        {!copy.attuned && itemId !== null && itemId === row.itemId && attunable && (
          <MicroBadge tone="neutral" title={attunableTitle}>
            {row.attunement?.optional ? "Attunable (opt.)" : "Attunable"}
          </MicroBadge>
        )}
        {itemId !== null && itemId === row.itemId && row.item?.hidden && (
          <MicroBadge tone="neutral">Hidden</MicroBadge>
        )}

        {tracked ? (
          (itemId !== null || row.itemId !== undefined) && (
            <span
              className={styles.linkBadgeStatic}
              title="Catalog link and quantity stay fixed while attuned, charged or set to a damage type"
            >
              <FiLink aria-hidden="true" />
              <span>{itemId === null ? "Unlinked" : linkChipText}</span>
            </span>
          )
        ) : itemId !== null ? (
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
          {(!tracked || draft.started.quantity) && (
            <span className={styles.liveQtyGroup}>
              <span className={styles.liveQtyPrefix} aria-hidden="true">×</span>
              <LiveInlineInput
                inputRef={qtyRef}
                label="Qty"
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                readOnly={tracked}
                value={quantity}
                placeholder="1"
                invalid={invalidField === "quantity"}
                className={styles.liveQtyField}
                onChange={value => change({ quantity: value })}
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

      {itemId === null && (
        <div className={styles.customMetaLine}>
          <LiveInlineSelect
            label="Category"
            value={category}
            emptyLabel="Category"
            options={customRowOptions("itemCategory")}
            onChange={value => change({ category: value as ItemCategory | "" })}
          />
          <span className={styles.metaSep} aria-hidden="true">·</span>
          <LiveInlineSelect
            label="Rarity"
            value={rarity}
            emptyLabel="Rarity"
            options={customRowOptions("itemRarity")}
            onChange={value => change({ rarity: value as ItemRarity | "" })}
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
              onChange={value => change({ chargeCapacity: value })}
            />
          </span>
          <span className={styles.metaSep} aria-hidden="true">·</span>
          <button
            type="button"
            className={styles.liveToggle}
            aria-label="Requires attunement"
            aria-pressed={requiresAttunement}
            title={requiresAttunement ? "Requires attunement (click to turn off)" : "Does not require attunement (click to turn on)"}
            onClick={() => change({ requiresAttunement: !requiresAttunement })}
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
              setPickedItem(picked);
              change({ itemId: picked.id, ...(!name.trim() && { name: picked.name }) });
              setPicking(false);
              linkButtonRef.current?.focus();
            }}
            onCancel={() => {
              setPicking(false);
              linkButtonRef.current?.focus();
            }}
          />
          {itemId !== null && (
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
