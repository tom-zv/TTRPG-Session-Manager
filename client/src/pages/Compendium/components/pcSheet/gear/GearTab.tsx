import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { PcCoin, PcInventoryRow, PcSheet } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { useItemLinks } from "../../items/ItemLink.js";
import { ActionMenu, type ActionMenuItem } from "../../ActionMenu/ActionMenu.js";
import { RichText } from "../../RichText/RichText.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { chargeCounter } from "../play/ResourceCounter.js";
import { MicroBadge } from "../ui/MicroBadge.js";
import { PipCounter } from "../ui/PipCounter.js";
import { SheetSection } from "../ui/SheetPrimitives.js";
import { useCommand, type CommandState } from "../useCommand.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { COINS, parseCoinAmount, Purse } from "./Purse.js";
import styles from "./GearTab.module.css";

export type GearTabProps = {
  layout: PcSheetLayout;
  /** Host inventory editor (step 10 passes `InventorySection`); absent means no Edit inventory. */
  inventoryEditor?: ReactNode;
};

const rowState = (sheet: PcSheet, rowId: string) => sheet.inventory.items.find(item => item.rowId === rowId);

/** A linked row's name as the catalog `ItemLink` (with its preview) when the viewer can see the item. */
function LinkedRowName({ row, item }: { row: PcInventoryRow; item: NonNullable<PcInventoryRow["item"]> }) {
  const text = `{@item ${item.name}|${item.source}|${row.name}}`;
  const renderItem = useItemLinks([text]);
  return <RichText inline text={text} renderItem={renderItem} />;
}

/** Moves focus into an inline form opened from a row's menu, so keyboard users land on it. */
function useFocusFirst(ref: RefObject<HTMLFormElement | null>) {
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("input:not(:disabled), select:not(:disabled), button:not(:disabled)")?.focus();
  }, [ref]);
}

const RowName = ({ row }: { row: PcInventoryRow }) => (row.item ? <LinkedRowName row={row} item={row.item} /> : <>{row.name}</>);

/** Moves coins carried as an item into the purse: one atomic command over both revisions. */
function TransferForm({ row, command, onClose }: { row: PcInventoryRow; command: CommandState; onClose: () => void }) {
  const { sheet } = usePcSheetAdapter();
  const fixed = row.coinTransfer?.denomination;
  const [coin, setCoin] = useState<PcCoin>(fixed ?? "gp");
  const [amount, setAmount] = useState(String(row.quantity));
  const [error, setError] = useState<string>();
  const ids = { coin: useId(), amount: useId() };
  const formRef = useRef<HTMLFormElement>(null);
  useFocusFirst(formRef);
  return (
    <form
      ref={formRef}
      noValidate
      className={styles.inlineForm}
      aria-label={`Transfer ${row.name} to purse`}
      onSubmit={async event => {
        event.preventDefault();
        const value = parseCoinAmount(amount);
        if (typeof value !== "number") return setError(value.error);
        if (value > row.quantity) return setError(`Only ${row.quantity} carried.`);
        setError(undefined);
        const outcome = await command.submit(
          { kind: "transferCoin", rowId: row.rowId, coin, amount: value, expected: { play: sheet.revisions.play, inventory: sheet.inventory.revision } },
          {
            describe: next => `Moved ${value} ${coin.toUpperCase()} to the purse (${next.play.coins[coin]} ${coin.toUpperCase()}).`,
            current: next => `${coin.toUpperCase()}: ${next.play.coins[coin]}.`,
          },
        );
        if (outcome?.kind === "ok") onClose();
      }}
    >
      <label htmlFor={ids.coin}>Denomination</label>
      <select id={ids.coin} value={coin} disabled={fixed !== undefined} onChange={event => setCoin(event.target.value as PcCoin)}>
        {COINS.map(entry => <option key={entry} value={entry}>{entry.toUpperCase()}</option>)}
      </select>
      <label htmlFor={ids.amount}>Coins to move</label>
      <input id={ids.amount} type="number" min={1} step={1} value={amount} onChange={event => setAmount(event.target.value)} />
      <Button size="sm" type="submit" variant="primary" disabled={command.locked} loading={command.pending}>Move to purse</Button>
      <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </form>
  );
}

/**
 * Attuning and ending attunement each record a qualifying rest (step 01 refuses either without
 * one), so the user confirms that the rest happened before anything is sent. A prerequisite is
 * adjudicated by the player or GM.
 */
function AttunementForm({ row, command, ending, onClose }: { row: PcInventoryRow; command: CommandState; ending: boolean; onClose: () => void }) {
  const { sheet } = usePcSheetAdapter();
  const [rested, setRested] = useState(false);
  const [prerequisiteMet, setPrerequisiteMet] = useState(false);
  const label = ending ? `End attunement to ${row.name}` : `Attune to ${row.name}`;
  const formRef = useRef<HTMLFormElement>(null);
  useFocusFirst(formRef);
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
      <label className={styles.checkRow}>
        <input type="checkbox" checked={rested} onChange={event => setRested(event.target.checked)} />
        {ending ? "Finished a short rest to end this attunement" : "Finished a short rest focused on the item"}
      </label>
      {!ending && (
        <label className={styles.checkRow}>
          <input type="checkbox" checked={prerequisiteMet} onChange={event => setPrerequisiteMet(event.target.checked)} />
          Meets the item&apos;s prerequisite, if any
        </label>
      )}
      <Button size="sm" type="submit" variant="primary" disabled={!rested || command.locked} loading={command.pending}>
        {ending ? "Confirm ending attunement" : "Confirm attunement"}
      </Button>
      <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
    </form>
  );
}

type RowForm = "transfer" | "attune" | "endAttunement" | "setCharges";

const isCharged = (row: PcInventoryRow) => !!(row.copy?.charges || row.chargeCapacity);
const chargeCapacity = (row: PcInventoryRow) => row.copy?.charges?.max ?? row.chargeCapacity ?? 0;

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
    return charges ? `${label}: ${charges.current} of ${charges.max} left.` : `${row.name} is no longer carried.`;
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

/** Charges on a carried row: pips for small pools, a counter for large ones, one spend for a stack. */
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
    return value ? `${label}: ${value.current} of ${value.capacity} left.` : `${row.name} is no longer carried.`;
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

function CarriedRow({ row, onGone }: { row: PcInventoryRow; onGone: () => void }) {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const [form, setForm] = useState<RowForm | null>(null);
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

  // A row that leaves the list (its last coins moved, or a filter now excludes it) while it holds
  // focus asks the tab to put focus on a control that survives. Layout cleanup runs before the
  // row's DOM is removed, so the check still sees where focus is.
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
  const expectedInventory = { inventory: sheet.inventory.revision };
  const summary = (next: PcSheet) => {
    const current = rowState(next, row.rowId);
    if (!current) return `${row.name}: none left.`;
    const flags = [current.copy?.equipped ? "equipped" : undefined, current.copy?.attuned ? "attuned" : undefined].filter(Boolean);
    return `${current.name}: ${current.quantity} carried${flags.length ? `, ${flags.join(" and ")}` : ""}.`;
  };
  const toggle = (next: RowForm) => setForm(form === next ? null : next);
  const menu: ActionMenuItem[] = [];
  if (canRun(context, "consumeItem")) {
    menu.push({
      label: "Consume one",
      disabled: command.locked,
      onSelect: () => void command.submit({ kind: "consumeItem", rowId: row.rowId, amount: 1, expected: expectedInventory }, { describe: summary, current: summary }),
    });
  }
  if (copy.attuned ? canRun(context, "endAttunement") : canRun(context, "attune")) {
    menu.push({ label: copy.attuned ? "End attunement" : "Attune", disabled: command.locked, onSelect: () => toggle(copy.attuned ? "endAttunement" : "attune") });
  }
  if (row.coinTransfer && canRun(context, "transferCoin")) {
    menu.push({ label: "Transfer to purse", disabled: command.locked, onSelect: () => toggle("transfer") });
  }
  if (isCharged(row) && canRun(context, "setCharges")) {
    menu.push({ label: "Set charges", disabled: command.locked, onSelect: () => toggle("setCharges") });
  }
  return (
    <li ref={rowRef} className={styles.row} data-equipped={copy.equipped || undefined}>
      <div className={styles.rowLine}>
        <span className={styles.rowName}><RowName row={row} /></span>
        {row.quantity !== 1 && <span className={styles.quantity}>×{row.quantity}</span>}
        {copy.equipped && <MicroBadge tone="info">Equipped</MicroBadge>}
        {copy.attuned && <MicroBadge tone="accent">Attuned</MicroBadge>}
        <span className={styles.rowControls}>
          {canRun(context, "equip") && (
            <Button
              size="sm"
              variant={copy.equipped ? "ghost" : "secondary"}
              aria-label={`${copy.equipped ? "Unequip" : "Equip"} ${row.name}`}
              disabled={command.locked}
              onClick={() => void command.submit({ kind: "equip", rowId: row.rowId, equipped: !copy.equipped, expected: expectedInventory }, { describe: summary, current: summary })}
            >
              {copy.equipped ? "Unequip" : "Equip"}
            </Button>
          )}
          {menu.length > 0 && <ActionMenu label={`More actions for ${row.name}`} items={menu} triggerRef={triggerRef} />}
        </span>
      </div>
      {row.notes && <p className={styles.notes}>{row.notes}</p>}
      {isCharged(row) && <Charges row={row} />}
      {form === "transfer" && <TransferForm row={row} command={command} onClose={closeForm} />}
      {(form === "attune" || form === "endAttunement") && (
        <AttunementForm key={form} row={row} command={command} ending={form === "endAttunement"} onClose={closeForm} />
      )}
      {form === "setCharges" && <SetChargesForm row={row} onClose={closeForm} />}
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

const FILTERS = {
  all: { label: "All", test: () => true },
  equipped: { label: "Equipped", test: (row: PcInventoryRow) => !!row.copy?.equipped },
  attuned: { label: "Attuned", test: (row: PcInventoryRow) => !!row.copy?.attuned },
  charged: { label: "Charged", test: isCharged },
} satisfies Record<string, { label: string; test: (row: PcInventoryRow) => boolean }>;
type CarriedFilter = keyof typeof FILTERS;

function CarriedList({ onRowGone }: { onRowGone: () => void }) {
  const { sheet } = usePcSheetAdapter();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CarriedFilter>("all");
  const { items } = sheet.inventory;
  if (items.length === 0) return <p className={styles.muted}>Nothing carried.</p>;
  const needle = query.trim().toLocaleLowerCase();
  const shown = items.filter(row => FILTERS[filter].test(row) && (!needle || row.name.toLocaleLowerCase().includes(needle)));
  return (
    <>
      <div className={styles.toolbar}>
        <input
          type="search"
          className={styles.search}
          aria-label="Search carried items"
          placeholder="Search items"
          value={query}
          onChange={event => setQuery(event.target.value)}
        />
        <div className={styles.chips} role="group" aria-label="Filter carried items">
          {(Object.keys(FILTERS) as CarriedFilter[]).map(key => (
            <button key={key} type="button" className={styles.chip} aria-pressed={filter === key} onClick={() => setFilter(key)}>
              {FILTERS[key].label}
            </button>
          ))}
        </div>
      </div>
      {shown.length === 0 ? <p className={styles.muted}>No carried items match.</p> : (
        <ul className={styles.rows}>
          {shown.map(row => <CarriedRow key={row.rowId} row={row} onGone={onRowGone} />)}
        </ul>
      )}
    </>
  );
}

/** Gear: purse, attunement and carried copies with their per-row actions (surfaces U10). */
export function GearTab({ layout, inventoryEditor }: GearTabProps) {
  const [editing, setEditing] = useState(false);
  const gearRef = useRef<HTMLDivElement>(null);
  // Called while a focused row is being removed: once the commit settles, focus moves to the
  // carried search, then Edit inventory, then any Gear button, unless something else took it.
  const focusSurvivor = useCallback(() => {
    queueMicrotask(() => {
      const root = gearRef.current;
      const active = document.activeElement;
      if (!root || (active && active !== document.body && active.isConnected)) return;
      const target = root.querySelector<HTMLElement>('input[type="search"]')
        ?? root.querySelector<HTMLElement>("[data-edit-inventory]")
        ?? root.querySelector<HTMLElement>("button:not(:disabled)");
      target?.focus();
    });
  }, []);
  return (
    <div ref={gearRef} className={styles.gear} data-layout={layout}>
      <div className={styles.top}>
        <Purse />
        <Attunement />
      </div>
      <SheetSection
        title="Carried"
        className={styles.carried}
        aside={inventoryEditor && (
          <Button
            size="sm"
            variant={editing ? "primary" : "ghost"}
            className={styles.editToggle}
            data-edit-inventory
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            {editing ? "Done editing" : "Edit inventory"}
          </Button>
        )}
      >
        {editing && inventoryEditor ? inventoryEditor : <CarriedList onRowGone={focusSurvivor} />}
      </SheetSection>
    </div>
  );
}
