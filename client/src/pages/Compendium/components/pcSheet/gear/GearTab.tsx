import { useId, useState, type ReactNode } from "react";
import type { PcCoin, PcInventoryRow, PcSheet } from "shared/DTO/pcSheets/types.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { useItemLinks } from "../../items/ItemLink.js";
import { RichText } from "../../RichText/RichText.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { chargeCounter, ResourceCounter } from "../play/ResourceCounter.js";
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

const RowName = ({ row }: { row: PcInventoryRow }) => (row.item ? <LinkedRowName row={row} item={row.item} /> : <>{row.name}</>);

/** Moves coins carried as an item into the purse: one atomic command over both revisions. */
function TransferForm({ row, command, onClose }: { row: PcInventoryRow; command: CommandState; onClose: () => void }) {
  const { sheet } = usePcSheetAdapter();
  const fixed = row.coinTransfer?.denomination;
  const [coin, setCoin] = useState<PcCoin>(fixed ?? "gp");
  const [amount, setAmount] = useState(String(row.quantity));
  const [error, setError] = useState<string>();
  const ids = { coin: useId(), amount: useId() };
  return (
    <form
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
  return (
    <form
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

function Charges({ row }: { row: PcInventoryRow }) {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const [setting, setSetting] = useState(false);
  const [amount, setAmount] = useState("");
  const capacity = row.copy?.charges?.max ?? row.chargeCapacity ?? 0;
  const current = row.copy?.charges?.current ?? capacity;
  const expected = { inventory: sheet.inventory.revision };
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
  const isStack = !row.copy?.charges && row.quantity > 1;
  const newValue = Number(amount);
  const canSet = canRun(context, "setCharges");
  return (
    <div className={styles.charges}>
      {isStack ? (
        <div className={styles.rowActions}>
          <span>{current} / {capacity} charges per copy</span>
          {canRun(context, "spendCharge") && (
            <Button size="sm" disabled={command.locked} aria-label={`Spend one ${label} use`}
              onClick={() => void command.submit({ kind: "spendCharge", rowId: row.rowId, amount: 1, expected }, {
                describe: () => `Spent one charge from a copy of ${row.name}.`, current: describe,
              })}
            >Spend one charge</Button>
          )}
        </div>
      ) : <ResourceCounter label={label} {...binding} read={read} />}
      {canSet && (
        <>
          <Button size="sm" aria-expanded={setting} aria-label={`Set charges for ${row.name}`} disabled={command.locked}
            onClick={() => { setAmount(String(current)); setSetting(!setting); }}
          >Set charges</Button>
          {setting && (
            <form className={styles.rowActions} aria-label={`Set charges for ${row.name}`} onSubmit={async event => {
              event.preventDefault();
              if (!amount.trim() || !Number.isInteger(newValue) || newValue < 0 || newValue > capacity) return;
              const result = await command.submit({ kind: "setCharges", rowId: row.rowId, current: newValue, expected }, {
                describe: isStack ? () => `Set one copy of ${row.name} to ${newValue} of ${capacity} charges.` : describe,
                current: describe,
              });
              if (result?.kind === "ok") setSetting(false);
            }}>
              <label className={styles.chargeField}>
                Current charges
                <input type="number" min={0} max={capacity} value={amount} onChange={event => setAmount(event.target.value)} />
              </label>
              <Button type="submit" size="sm" disabled={command.locked || newValue === current}>Apply</Button>
            </form>
          )}
        </>
      )}
      <CommandNote command={command} />
    </div>
  );
}

function CarriedRow({ row }: { row: PcInventoryRow }) {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const [form, setForm] = useState<"transfer" | "attune" | "endAttunement" | null>(null);
  const copy = row.copy ?? {};
  const expectedInventory = { inventory: sheet.inventory.revision };
  const summary = (next: PcSheet) => {
    const current = rowState(next, row.rowId);
    if (!current) return `${row.name}: none left.`;
    const flags = [current.copy?.equipped ? "equipped" : undefined, current.copy?.attuned ? "attuned" : undefined].filter(Boolean);
    return `${current.name}: ${current.quantity} carried${flags.length ? `, ${flags.join(" and ")}` : ""}.`;
  };
  return (
    <li className={styles.row}>
      <div className={styles.rowLine}>
        <span className={styles.rowName}><RowName row={row} /></span>
        <span className={styles.muted}>×{row.quantity}</span>
        {copy.equipped && <Badge tone="info" appearance="soft">Equipped</Badge>}
        {copy.attuned && <Badge tone="accent" appearance="soft">Attuned</Badge>}
      </div>
      {row.notes && <p className={styles.muted}>{row.notes}</p>}
      {(copy.charges || row.chargeCapacity) && <Charges row={row} />}
      <div className={styles.rowActions}>
        {canRun(context, "consumeItem") && (
          <Button
            size="sm"
            aria-label={`Consume one ${row.name}`}
            disabled={command.locked}
            onClick={() => void command.submit({ kind: "consumeItem", rowId: row.rowId, amount: 1, expected: expectedInventory }, { describe: summary, current: summary })}
          >
            Consume one
          </Button>
        )}
        {canRun(context, "equip") && (
          <Button
            size="sm"
            aria-label={`${copy.equipped ? "Unequip" : "Equip"} ${row.name}`}
            disabled={command.locked}
            onClick={() => void command.submit({ kind: "equip", rowId: row.rowId, equipped: !copy.equipped, expected: expectedInventory }, { describe: summary, current: summary })}
          >
            {copy.equipped ? "Unequip" : "Equip"}
          </Button>
        )}
        {copy.attuned ? canRun(context, "endAttunement") && (
          <Button
            size="sm"
            aria-label={`End attunement to ${row.name}`}
            aria-expanded={form === "endAttunement"}
            disabled={command.locked}
            onClick={() => setForm(form === "endAttunement" ? null : "endAttunement")}
          >
            End attunement
          </Button>
        ) : canRun(context, "attune") && (
          <Button size="sm" aria-label={`Attune ${row.name}`} aria-expanded={form === "attune"} disabled={command.locked} onClick={() => setForm(form === "attune" ? null : "attune")}>
            Attune
          </Button>
        )}
        {row.coinTransfer && canRun(context, "transferCoin") && (
          <Button size="sm" aria-label={`Transfer ${row.name} to purse`} aria-expanded={form === "transfer"} disabled={command.locked} onClick={() => setForm(form === "transfer" ? null : "transfer")}>
            Transfer
          </Button>
        )}
      </div>
      {form === "transfer" && <TransferForm row={row} command={command} onClose={() => setForm(null)} />}
      {(form === "attune" || form === "endAttunement") && (
        <AttunementForm key={form} row={row} command={command} ending={form === "endAttunement"} onClose={() => setForm(null)} />
      )}
      <CommandNote command={command} />
    </li>
  );
}

/** Gear: purse, attunement and carried copies with their per-row actions (surfaces U10). */
export function GearTab({ layout, inventoryEditor }: GearTabProps) {
  const { sheet } = usePcSheetAdapter();
  const [editing, setEditing] = useState(false);
  const { attunement } = sheet.calculated;
  const attuned = sheet.inventory.items.filter(item => item.copy?.attuned);
  return (
    <div className={styles.gear} data-layout={layout}>
      <Purse />
      <section className={styles.section} aria-label="Attunement">
        <h3 className={styles.heading}>
          Attunement <span className={styles.total}>{attunement.used} / {attunement.limit} slots</span>
        </h3>
        {attuned.length === 0 ? <p className={styles.muted}>No attuned items.</p> : (
          <ul className={styles.inlineList}>{attuned.map(item => <li key={item.rowId}>{item.name}</li>)}</ul>
        )}
      </section>
      <section className={styles.section} aria-label="Carried items">
        <div className={styles.sectionHeader}>
          <h3 className={styles.heading}>Carried</h3>
          {inventoryEditor && (
            <Button size="sm" aria-expanded={editing} onClick={() => setEditing(!editing)}>
              {editing ? "Close inventory editor" : "Edit inventory"}
            </Button>
          )}
        </div>
        {editing && inventoryEditor}
        {sheet.inventory.items.length === 0 ? <p className={styles.muted}>Nothing carried.</p> : (
          <ul className={styles.rows}>
            {sheet.inventory.items.map(row => <CarriedRow key={row.rowId} row={row} />)}
          </ul>
        )}
      </section>
    </div>
  );
}
