import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { FiCheck, FiEye, FiMinus, FiPlus, FiSearch, FiX } from "react-icons/fi";
import type { ItemCategory, ItemRarity } from "shared/domain/dnd5e/item.js";
import { INVENTORY_LIMITS } from "shared/domain/encounters/dnd5e/inventory.js";
import { pcPickedRows } from "shared/domain/encounters/dnd5e/pcItemPicks.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { capitalize } from "src/utils/text.js";
import { parseChargeCap } from "./parseChargeCap.js";
import type { PcInventoryRow, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { UseItemInEncounter } from "../ui/UseInEncounter.js";
import { Button } from "src/components/Button/Button.js";
import { fixedDamageTypes, pcUpdatedWeaponCopy } from "shared/domain/encounters/dnd5e/pcItemEffects.js";
import { canConsume } from "shared/domain/encounters/dnd5e/bubblingCauldron.js";
import { CauldronButton } from "../spells/BubblingCauldron.js";
import { ArtificerButton } from "../artificer/Workshop.js";
import { canReadItems } from "../../../api/query/itemKeys.js";
import { currentTerms } from "../../../api/query/libraryVocabulary.js";
import { useVocabulary } from "../../../api/query/useLibrary.js";
import { itemDetailQuery } from "../../../api/query/useItemQueries.js";
import { useItemViewer } from "../../../hooks/useItemViewer.js";
import { formatRecharge } from "../../items/itemFormat.js";
import { LinkedText } from "../../RichText/LinkedText.js";
import { ActionMenu, type ActionMenuHandle, type ActionMenuItem } from "../../ActionMenu/ActionMenu.js";
import { useItemLinks } from "../../items/ItemLink.js";
import { ItemPicker } from "../../items/ItemPicker.js";
import { RichText } from "../../RichText/RichText.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { addMonkGearContribution } from "../monk/monkGearContribution.js";
import { usePcSheetFrameState } from "../PcSheetFrame.js";
import { chargeCounter } from "../play/ResourceCounter.js";
import { GmReaderContext, PlayerReaderContext } from "../ui/gmReader.js";
import { MicroBadge } from "../ui/MicroBadge.js";
import { PipCounter } from "../ui/PipCounter.js";
import { SheetSection } from "../ui/SheetPrimitives.js";
import { useCommand, type CommandState } from "../useCommand.js";
import { useSheetReread } from "../useSheetReread.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import {
  chargeCapacity,
  customRowOptions,
  gearContributions,
  GEAR_FILTER_LABELS,
  GEAR_GROUP_LABELS,
  GEAR_SORT_LABELS,
  groupGearRows,
  isAttunable,
  isCharged,
  isEquippable,
  isTrackedCopy,
  matchesGearFilter,
  matchesGearSearch,
  quantityControlMode,
  type GearFilter,
  type GearGroupBy,
  type GearSortBy,
} from "./gearGroups.js";
import { GearRowEditor, type EditFocus } from "./GearRowEditor.js";
import { RowItemSpells } from "./ItemSpells.js";
import { StartingGear } from "./StartingGear.js";
import { Purse } from "./Purse.js";
import { outdatedWeaponCopy } from "./weaponCopy.js";
import { inventoryErrorMessage, useInventoryWriter, type GearInventoryEdit, type InventoryWriter } from "./useInventoryWriter.js";
import { ArmorTrainingNotice } from "../ArmorTraining.js";
import styles from "./GearTab.module.css";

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
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  // The form outlives the menu that opened it, so it asks again before it sends.
  const allowed = canRun(context, "setCharges");
  const capacity = chargeCapacity(row);
  const current = row.copy?.charges?.current ?? capacity;
  const [amount, setAmount] = useState(row.chargeRoll && !row.copy?.charges ? "" : String(current));
  const [correct, setCorrect] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  useFocusFirst(formRef);
  const isStack = !row.copy?.charges && row.quantity > 1;
  const newValue = Number(amount);
  // What was rolled for this copy is its maximum, and can be entered again.
  const unset = !!row.chargeRoll && !row.copy?.charges, rolled = unset || correct;
  const most = rolled ? PC_LIMITS.charges : capacity;
  const label = `${row.name} charges`;
  const describe = (next: PcSheet) => {
    const charges = rowState(next, row.rowId)?.copy?.charges;
    return charges ? `${label}: ${charges.current} of ${charges.max} left.` : `${row.name} is no longer in inventory.`;
  };
  return (
    <form ref={formRef} className={styles.inlineForm} aria-label={`Set charges for ${row.name}`} onSubmit={async event => {
      event.preventDefault();
      if (!allowed || !amount.trim() || !Number.isInteger(newValue) || newValue < 0 || newValue > most) return;
      const result = await command.submit({ kind: "setCharges", rowId: row.rowId, current: newValue, ...(rolled && { rolled: true }), expected: { inventory: sheet.inventory.revision } }, {
        describe: isStack ? () => `Set one copy of ${row.name} to ${newValue} of ${rolled ? newValue : capacity} charges.` : describe,
        current: describe,
      });
      if (result?.kind === "ok") onClose();
    }}>
      <label className={styles.chargeField}>
        {rolled ? `Charges rolled (${row.chargeRoll})` : "Current charges"}
        <input type="number" min={0} max={most} value={amount} onChange={event => setAmount(event.target.value)} />
      </label>
      {row.chargeRoll && !unset && (
        <label className={styles.checkRow}>
          <input type="checkbox" checked={correct} onChange={event => setCorrect(event.target.checked)} />
          Correct what was rolled
        </label>
      )}
      <Button type="submit" size="sm" variant="primary" disabled={!allowed || command.locked || (rolled ? !amount.trim() || !unset && newValue === capacity && newValue === current : newValue === current)}>Apply</Button>
      <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
      <CommandNote command={command} />
    </form>
  );
}

/**
 * The one damage type of this copy, for an item whose copies each have their own. Nothing chosen: every hit asks for it.
 * A stored type that the item does not offer does nothing but still holds the copy, so it can always be cleared.
 */
function CopyDamageType({ row }: { row: PcInventoryRow }) {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const types = fixedDamageTypes(row), stored = row.copy?.damageType;
  const stale = stored !== undefined && !types.includes(stored);
  if ((!types.length && !stale) || !canRun(context, "setDamageType")) return null;
  const label = row.quantity > 1 ? `One copy of ${row.name}` : row.name;
  // Never queued behind another write: attuning or equipping out of a stack can move this choice to the other copy.
  const choose = (damageType: string) => void command.submit(
    { kind: "setDamageType", rowId: row.rowId, ...(damageType && { damageType }), expected: { inventory: sheet.inventory.revision } },
    { describe: () => `${label}: ${damageType ? `${capitalize(damageType)} damage.` : "no damage type chosen."}` },
  );
  return <div className={styles.copyType}>
    {types.length > 0 && <label className={styles.chargeField}>
      {row.quantity > 1 ? "Damage type of one copy" : "Damage type"}
      <select value={stale ? "" : stored ?? ""} disabled={command.locked} aria-label={`Damage type of ${row.name}`} onChange={event => choose(event.target.value)}>
        <option value="">ask at every hit</option>
        {types.map(type => <option key={type} value={type}>{capitalize(type)}</option>)}
      </select>
    </label>}
    {stale && <div className={styles.chargeField}>
      <span>{capitalize(stored)} damage was chosen, but is not offered now.</span>
      <Button size="sm" disabled={command.locked} aria-label={`Clear the damage type of ${row.name}`} onClick={() => choose("")}>Clear</Button>
    </div>}
    <CommandNote command={command} />
  </div>;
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
          {customRowOptions("itemCategory").map(entry => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
        </select>
      </label>
      <label className={styles.metaField} htmlFor={ids.rarity}>
        <span>Rarity</span>
        <select id={ids.rarity} value={rarity} onChange={event => onRarityChange(event.target.value as ItemRarity | "")}>
          <option value="">Unclassified</option>
          {customRowOptions("itemRarity").map(entry => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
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
  inventoryEdit: InventoryWriter;
  onClose: () => void;
}) {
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
    try {
      await inventoryEdit.update(items => [...items, entry]);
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
  | { kind: "edit"; focus: EditFocus; opened: PcInventoryRow };

/**
 * When a linked item's charges come back ("Recharges 1d6 + 1 at dawn"), from the item's page. Mounted
 * only for a row whose link the viewer sees (as its name's link is), so a hidden item shows nothing.
 */
function RechargeHint({ itemId, after = false }: { itemId: number; after?: boolean }) {
  const viewer = useItemViewer();
  const query = useQuery({
    ...itemDetailQuery(viewer ?? { userId: 0, isGm: false, campaignId: null }, itemId),
    enabled: viewer !== null && canReadItems(viewer),
  });
  const recharge = query.data ? formatRecharge(query.data.details) : null;
  return recharge ? <span className={styles.rechargeHint}>{after && " · "}Recharges {recharge}</span> : null;
}

/** Charges on an item row: pips for small pools, a counter for large ones, one spend for a stack; then when they come back. */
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
  const spend = (from: PcSheet): PcSheetCommand => ({ kind: "spendCharge", rowId: row.rowId, amount: 1, expected: { inventory: from.inventory.revision } });
  const gm = useContext(GmReaderContext);
  const player = useContext(PlayerReaderContext);
  const hint = !gm && !player && row.itemId !== undefined && row.item && !row.item.hidden && <RechargeHint itemId={row.itemId} />;
  if (row.chargeRoll && !row.copy?.charges) return <p className={styles.muted}>{row.chargeRoll} charges. Roll them, then set them from the row's menu.</p>;
  if (row.copy?.charges || row.quantity <= 1) {
    return (
      <div className={styles.chargeLine}>
        <PipCounter label={label} hideLabel {...binding} read={read} />
        {hint}
      </div>
    );
  }
  return (
    <div className={styles.rowActions}>
      <span className={styles.muted}>{current} / {capacity} charges per copy</span>
      {hint}
      {canRun(context, "spendCharge") && (
        <Button size="sm" disabled={command.blocked} aria-label={`Spend one ${label} use`}
          onClick={() => void command.submit(spend(sheet), {
            rebuild: spend,
            describe: () => `Spent one charge from a copy of ${row.name}.`, current: describe,
          })}
        >Spend one charge</Button>
      )}
      <CommandNote command={command} />
    </div>
  );
}

/**
 * What the row adds to the sheet now ("AC +1"), what waits for equipping or attuning, and
 * its weapon's suggested attack with "Add attack", which puts it into the build's attacks. A copy added
 * before attacks followed their item, or from the item the row was linked to before, says how it differs and can be brought up
 * to date.
 */
function RowRules({ row }: { row: PcInventoryRow }) {
  const adapter = usePcSheetAdapter();
  const { sheet, context } = adapter;
  const command = useCommand();
  const { active, waiting } = gearContributions(row, sheet);
  addMonkGearContribution(row, sheet, { active, waiting });
  const suggested = sheet.calculated.suggestedAttacks.find(attack => attack.rowId === row.rowId);
  const added = suggested !== undefined && sheet.build.attacks.some(attack => attack.id === suggested.id);
  const outdated = useMemo(() => suggested && outdatedWeaponCopy(sheet, suggested), [sheet, suggested]);
  const needs = (kind: "equipped" | "attuned") => waiting.filter(entry => entry.needs === kind).map(entry => entry.text);
  const whenEquipped = needs("equipped");
  const whenAttuned = needs("attuned");
  if (active.length === 0 && waiting.length === 0 && !suggested) return null;

  const addAttack = () => {
    if (!suggested) return;
    void command.submit(() => {
      const from = adapter.latest?.() ?? sheet;
      return adapter.saveBuild({ expectedRevision: from.revisions.build, build: { ...from.build, attacks: [...from.build.attacks, suggested.stored] } });
    }, { describe: () => `${suggested.name} added to Actions.` });
  };
  const updateAttack = () => {
    if (!suggested) return;
    void command.submit(() => {
      const from = adapter.latest?.() ?? sheet;
      const attacks = from.build.attacks.map(attack => attack.id === suggested.id ? pcUpdatedWeaponCopy(attack, suggested.stored) : attack);
      return adapter.saveBuild({ expectedRevision: from.revisions.build, build: { ...from.build, attacks } });
    }, { describe: () => `${suggested.name} updated in Actions.` });
  };

  return (
    <div className={styles.rowRules}>
      {active.length > 0 && (
        <p className={styles.contributes}>
          <span className={styles.rulesLabel}>Gives</span>{" "}
          {active.map((entry, index) => (
            <span key={index} className={styles.contribution} data-overruled={entry.overruled || undefined}>
              {index > 0 && " · "}
              {entry.text}
              {entry.overruled && <span className={styles.muted}> (not counted)</span>}
            </span>
          ))}
        </p>
      )}
      {whenEquipped.length > 0 && <p className={styles.waiting}>When equipped: {whenEquipped.join(" · ")}</p>}
      {whenAttuned.length > 0 && <p className={styles.waiting}>When attuned: {whenAttuned.join(" · ")}</p>}
      {suggested && (added ? (
        <>
          <p className={styles.waiting}>
            {!outdated ? "Its attack is in your Actions."
              : outdated.replaced ? `Its attack in your Actions is from the item linked before, with ${outdated.saved}. This weapon has ${outdated.current}.`
                : `Its attack is in your Actions with ${outdated.saved}. The weapon now has ${outdated.current}.`}
          </p>
          {outdated && context.capabilities.editBuild && (
            <span className={styles.rowActions}>
              <Button size="sm" variant="ghost" disabled={command.locked} loading={command.pending} aria-label={`Update attack: ${suggested.name}`} onClick={updateAttack}>
                Update attack
              </Button>
            </span>
          )}
        </>
      ) : context.capabilities.editBuild && (
        <span className={styles.rowActions}>
          <Button size="sm" variant="ghost" disabled={command.locked} loading={command.pending} aria-label={`Add attack: ${suggested.name}`} onClick={addAttack}>
            <FiPlus aria-hidden="true" />
            Add attack
          </Button>
        </span>
      ))}
      <CommandNote command={command} />
    </div>
  );
}

function InventoryRow({
  row,
  groupSaysEquipped,
  removed,
  pin,
  inventoryEdit,
  onGone,
  onInventoryError,
}: {
  row: PcInventoryRow;
  /** The row sits under an Equipped or Pack heading. */
  groupSaysEquipped: boolean;
  removed: boolean;
  pin: (row: PcInventoryRow) => () => void;
  inventoryEdit?: InventoryWriter;
  onGone: () => void;
  onInventoryError: (message: string) => void;
}) {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const [form, setForm] = useState<RowForm | null>(null);
  if (form?.kind === "edit" && !inventoryEdit) setForm(null);

  // Regrouping can unmount an ordinary row while leaving a charged editor in place.
  useLayoutEffect(() => {
    if (form?.kind === "edit") return pin(form.opened);
  }, [form, pin]);

  const rowRef = useRef<HTMLLIElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<ActionMenuHandle>(null);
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

  const edit = (focus: EditFocus) => setForm({ kind: "edit", focus, opened: row });
  const closeForm = () => {
    restoreFocus.current = true;
    setForm(null);
  };
  const copy = row.copy ?? {};
  const tracked = isTrackedCopy(row);
  const attunable = isAttunable(row);
  const summary = (next: PcSheet) => {
    const current = rowState(next, row.rowId);
    if (!current) return `${row.name}: none left.`;
    return `${current.name}: ${current.quantity} in inventory${current.copy?.attuned ? ", attuned" : ""}.`;
  };
  const toggle = (next: RowForm) => setForm(current => (current?.kind === next.kind ? null : next));

  const consume = (from: PcSheet): PcSheetCommand => ({ kind: "consumeItem", rowId: row.rowId, amount: 1, expected: { inventory: from.inventory.revision } });

  const toggleEquipped = async () => {
    try {
      await inventoryEdit?.update(items => items.map(entry => (entry.rowId === row.rowId ? { ...entry, equipped: !row.equipped } : entry)));
    } catch (err) {
      onInventoryError(inventoryErrorMessage(err));
    }
  };

  const removeRow = async () => {
    try {
      await inventoryEdit?.update(items => items.filter(entry => entry.rowId !== row.rowId));
    } catch (err) {
      onInventoryError(inventoryErrorMessage(err));
    }
  };

  const menu: ActionMenuItem[] = [];
  if (inventoryEdit) {
    menu.push({
      label: "Edit item",
      disabled: inventoryEdit.pending,
      onSelect: () => edit("name"),
    });
  }
  if (canConsume(row) && canRun(context, "consumeItem")) {
    menu.push({
      label: "Consume one",
      disabled: command.blocked,
      onSelect: () => void command.submit(consume(sheet), { describe: summary, current: summary, rebuild: consume }),
    });
  }
  if (copy.attuned && canRun(context, "endAttunement")) {
    menu.push({ label: "End attunement", disabled: command.blocked, onSelect: () => toggle({ kind: "endAttunement" }) });
  } else if (!copy.attuned && attunable && canRun(context, "attune")) {
    menu.push({ label: "Attune", disabled: command.blocked, onSelect: () => toggle({ kind: "attune" }) });
  }
  if (isCharged(row) && canRun(context, "setCharges")) {
    menu.push({ label: "Set charges", disabled: command.blocked, onSelect: () => toggle({ kind: "setCharges" }) });
  }
  if (inventoryEdit) {
    menu.push({
      label: "Remove item",
      danger: true,
      ruleBefore: true,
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
  const canEquip = Boolean(inventoryEdit) && (isEquippable(row) || pcPickedRows(sheet.build).has(row.rowId));
  const isEditing = form?.kind === "edit" && Boolean(inventoryEdit);
  // The GM reader writes a row's state as plain words, not badges: under a charged item's name, else at the row's end.
  const gm = useContext(GmReaderContext);
  const player = useContext(PlayerReaderContext);
  const plain = gm || player;
  const charged = isCharged(row);
  const gmState = plain ? [
    !charged && row.quantity > 1 && !inventoryEdit ? `× ${row.quantity}` : undefined,
    row.equipped && !inventoryEdit && !groupSaysEquipped ? "Equipped" : undefined,
    copy.attuned ? "Attuned" : attunable ? (row.attunement?.optional ? "Attunable (opt.)" : "Attunable") : undefined,
    row.item?.hidden ? "Hidden" : undefined,
  ].filter(Boolean).join(" · ") : "";
  // A charged item's line also says when its charges return, where the linked item records that.
  const gmRecharge = plain && charged && row.itemId !== undefined && row.item && !row.item.hidden
    ? <RechargeHint itemId={row.itemId} after={gmState !== ""} /> : null;
  const gmWords = (gmState || gmRecharge) && (
    <small className={styles.gmState} title={!copy.attuned && attunable ? attunableTitle : undefined}>{gmState}{gmRecharge}</small>
  );

  return (
    <li
      ref={rowRef}
      className={styles.row}
      onContextMenu={event => menuRef.current?.openAt(event)}
      data-expanded={form !== null && !isEditing ? true : undefined}
      data-editing={isEditing || undefined}
    >
      {isEditing && inventoryEdit ? (
        <GearRowEditor
          key={form.focus}
          row={row}
          inventoryEdit={inventoryEdit}
          focusField={form.focus}
          removed={removed}
          errorMessage={inventoryErrorMessage}
          charges={!removed && isCharged(row) ? <Charges row={row} /> : undefined}
          onClose={closeForm}
        />
      ) : (
        <>
          <div className={styles.rowLine}>
            {plain ? (
              <span className={styles.gmLead}>
                <span className={styles.rowName}><RowName row={row} /></span>
                {charged && gmWords}
              </span>
            ) : <span className={styles.rowName}><RowName row={row} /></span>}
            {!plain && copy.attuned && <MicroBadge tone="accent">Attuned</MicroBadge>}
            {!plain && !copy.attuned && attunable && (
              <MicroBadge tone="neutral" title={attunableTitle}>
                {row.attunement?.optional ? "Attunable (opt.)" : "Attunable"}
              </MicroBadge>
            )}
            {!plain && row.item?.hidden && <MicroBadge tone="neutral">Hidden</MicroBadge>}
            {!plain && row.equipped && !inventoryEdit && <MicroBadge tone="accent">Equipped</MicroBadge>}
            <span className={styles.rowControls}>
              {!charged && gmWords}
              {inventoryEdit && canEquip && (
                <button
                  type="button"
                  className={styles.equipToggle}
                  aria-pressed={row.equipped === true}
                  aria-label={`Equip ${row.name}`}
                  disabled={inventoryEdit.pending}
                  onClick={() => void toggleEquipped()}
                >
                  {row.equipped ? "Equipped" : "Equip"}
                </button>
              )}
              {qtyMode === "stepper" && inventoryEdit ? (
                <span className={styles.qtyStepper} role="group" aria-label={`Quantity for ${row.name}`}>
                  <button
                    type="button"
                    className={styles.qtyStep}
                    aria-label={`Decrease ${row.name} quantity`}
                    disabled={row.quantity <= 1}
                    onClick={() => inventoryEdit.setQuantity(row.rowId, row.quantity - 1)}
                  >
                    <FiMinus aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className={styles.qtyValue}
                    aria-label={`Edit quantity for ${row.name} (currently ${row.quantity})`}
                    onClick={() => edit("quantity")}
                  >
                    {row.quantity}
                  </button>
                  <button
                    type="button"
                    className={styles.qtyStep}
                    aria-label={`Increase ${row.name} quantity`}
                    onClick={() => inventoryEdit.setQuantity(row.rowId, row.quantity + 1)}
                  >
                    <FiPlus aria-hidden="true" />
                  </button>
                </span>
              ) : qtyMode === "pill" && inventoryEdit ? (
                <button
                  type="button"
                  className={styles.qtyPill}
                  aria-label={`Edit quantity for ${row.name} (currently ${row.quantity})`}
                  onClick={() => edit("quantity")}
                >
                  ×{row.quantity}
                </button>
              ) : (
                (!plain || charged) && row.quantity > 1 && <span className={styles.quantity}>×{row.quantity}</span>
              )}
              {menu.length > 0 && (
                <ActionMenu ref={menuRef} floating label={`More actions for ${row.name}`} items={menu} triggerRef={triggerRef}
                  itemsAtPointer={canEquip
                    ? [{ label: row.equipped ? "Unequip" : "Equip", disabled: inventoryEdit?.pending, onSelect: () => void toggleEquipped() }, ...menu]
                    : menu} />
              )}
            </span>
          </div>
          {row.notes && (
            // Notes with references render their links; they are edited from "Edit item".
            row.notes.includes("{@") ? (
              <div className={styles.notes}><LinkedText text={row.notes} /></div>
            ) : inventoryEdit ? (
              <button
                type="button"
                className={styles.notesButton}
                aria-label={`Edit notes for ${row.name}`}
                onClick={() => edit("notes")}
              >
                {row.notes}
              </button>
            ) : (
              <p className={styles.notes}>{row.notes}</p>
            )
          )}
          <RowRules row={row} />
          <CopyDamageType row={row} />
          <UseItemInEncounter row={row} />
          <RowItemSpells row={row} />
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
export function GearTab({ layout, inventoryEdit: editing }: GearTabProps) {
  const [query, setQuery] = usePcSheetFrameState("gear.q", "");
  const player = useContext(PlayerReaderContext);
  const [groupBy, setGroupBy] = usePcSheetFrameState<GearGroupBy>("gear.group", player ? "carried" : "type");
  const [sortBy, setSortBy] = usePcSheetFrameState<GearSortBy>("gear.sort", "name");
  const [filter, setFilter] = usePcSheetFrameState<GearFilter>("gear.filter", "all");
  const [adding, setAdding] = useState(false);
  const [inventoryError, setInventoryError] = useState<string>();
  const gearRef = useRef<HTMLDivElement>(null);
  const { items, writer: inventoryEdit } = useInventoryWriter(editing, error => setInventoryError(inventoryErrorMessage(error)));
  // Showing or hiding a carried item sends the sheet no signal; read it again when Gear opens and
  // when the page is looked at again. A player cannot tell a hidden link from a plain row, so any row counts.
  useSheetReread(items.length > 0);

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

  // Group and sort open editors by the row the user opened. A refresh can otherwise move
  // the form to a different React parent, filter it away, or remove its last group entirely.
  const [opened, setOpened] = useState(new Map<string, PcInventoryRow>());
  const pin = useCallback((row: PcInventoryRow) => {
    setOpened(previous => new Map(previous).set(row.rowId, row));
    return () => setOpened(previous => {
      const next = new Map(previous);
      next.delete(row.rowId);
      return next;
    });
  }, []);
  const live = new Map(items.map(row => [row.rowId, row]));
  const placed = items.map(row => opened.get(row.rowId) ?? row);
  for (const row of opened.values()) if (!live.has(row.rowId)) placed.push(row);
  const needle = query.trim().toLocaleLowerCase();
  const matching = items.filter(row => matchesGearFilter(row, filter) && matchesGearSearch(row, needle));
  const matches = new Set(matching.map(row => row.rowId));
  const filtered = placed.filter(row => opened.has(row.rowId) || matches.has(row.rowId));
  // The GM reader lists charged items first, in their own cards (study 05-pc-inspector). Search, filter and sort apply
  // to both lists, so the field sits above them and stays put while typing.
  const gm = useContext(GmReaderContext);
  const chargedTotal = gm ? items.filter(isCharged).length : 0;
  const chargedMatches = gm ? matching.filter(isCharged).length : 0;
  const chargedRows = gm ? groupGearRows(filtered.filter(isCharged), "flat", sortBy)[0]?.items ?? [] : [];
  const listed = gm ? filtered.filter(row => !isCharged(row)) : filtered;
  const listedTotal = items.length - chargedTotal;
  const narrowed = needle !== "" || filter !== "all";
  const counted = (shown: number, total: number) =>
    `${gm && narrowed ? `${shown} of ` : ""}${total} ${total === 1 ? "item" : "items"}`;
  // Read here so the groups and the custom item selects follow the GM's terms once they load.
  useVocabulary();
  const categories = currentTerms("itemCategory");
  const groups = groupGearRows(listed, groupBy, sortBy,
    category => categories.find(term => term.code.toLowerCase() === category.toLowerCase())?.label);

  const viewItems: ActionMenuItem[] = [
    ...(player ? ["carried" as const, ...GROUP_MODES] : GROUP_MODES).map((mode, index) => ({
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

  const holdings = (
    <div className={styles.top}>
      <Purse />
      <Attunement />
    </div>
  );
  const rowsOf = (rows: PcInventoryRow[]) => (
    <ul className={styles.rows}>
      {rows.map(row => (
        <InventoryRow
          key={row.rowId}
          row={live.get(row.rowId) ?? row}
          removed={!live.has(row.rowId)}
          pin={pin}
          groupSaysEquipped={groupBy === "carried"}
          inventoryEdit={inventoryEdit}
          onGone={focusSurvivor}
          onInventoryError={setInventoryError}
        />
      ))}
    </ul>
  );

  const finder = (
    <>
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
        <CauldronButton icon />
        <ArtificerButton start="plans" icon quick={gm || player} />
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
    </>
  );

  return (
    <div ref={gearRef} className={styles.gear} data-layout={layout}>
      <ArmorTrainingNotice />
      {!gm && !player && holdings}
      {!gm && !player && inventoryEdit && <StartingGear />}
      {(gm || player) && <div className={styles.finder}>{finder}</div>}
      {chargedRows.length > 0 && (
        <SheetSection
          title="Charged items"
          className={styles.chargedItems}
          aside={narrowed ? <span className={styles.total}>{counted(chargedMatches, chargedTotal)}</span> : undefined}
        >
          {rowsOf(chargedRows)}
        </SheetSection>
      )}
      <SheetSection
        title="Inventory"
        className={styles.inventory}
        aside={items.length > 0 ? (
          <span className={styles.total}>
            {counted(matching.length - chargedMatches, listedTotal)}{gm && !inventoryEdit ? " · Managed by player" : ""}
          </span>
        ) : undefined}
      >
        {!gm && !player && finder}
        <div className={styles.listScroll}>
          {placed.length === 0 ? (
            <div className={styles.emptyState}>
              <p className={styles.muted}>No items in inventory yet.</p>
            </div>
          ) : filtered.length === 0 ? (
            <div className={styles.emptyState}>
              <p className={styles.muted}>No items match.</p>
              {filter !== "all" && (
                <Button size="sm" variant="ghost" onClick={() => setFilter("all")}>Show all items</Button>
              )}
            </div>
          ) : listed.length === 0 ? (
            (needle || filter !== "all") && <p className={styles.muted}>Matches are under Charged items.</p>
          ) : (
            <div className={styles.groups}>
              {groups.map(group => (
                <section key={group.key} className={styles.group} aria-label={group.label || undefined}>
                  {group.label && <h4 className={styles.groupHeading}>{group.label}</h4>}
                  {rowsOf(group.items)}
                </section>
              ))}
            </div>
          )}
        </div>
      </SheetSection>
      {(gm || player) && holdings}
      {player && <p className={styles.playerHint}>Manage inventory in Compendium.</p>}
    </div>
  );
}
