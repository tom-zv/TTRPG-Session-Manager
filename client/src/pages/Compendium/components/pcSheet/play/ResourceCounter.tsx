import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { FiMinus, FiPlus } from "react-icons/fi";
import type { PcInventoryRowId, PcPoolId, PcPoolView, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { pcRelentless } from "shared/domain/encounters/dnd5e/pcFighterResources.js";
import { pcPactRecovery, type PcPactRecovery } from "shared/domain/encounters/dnd5e/pcPactRecovery.js";
import { exchangeAmount, exchangePayers, pcExchange, type PcExchange } from "shared/domain/encounters/dnd5e/pcUseRestore.js";
import { Button } from "src/components/Button/Button.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { swallowOrphanedTyping } from "../ui/gmReader.js";
import { useCommand } from "../useCommand.js";
import { useTrade } from "./useTrade.js";
import { counterText, usesLeft } from "./counterText.js";
import { Tireless } from "./Tireless.js";
import castStyles from "./CastPopover.module.css";
import styles from "./PlayTab.module.css";

/** Up to this many uses are pressed one at a time. A larger counter also takes a typed amount. */
export const MAX_PIPS = 8;

/** `unlimited`: the uses have no limit now, so the count below is not shown and nothing is spent. */
export type CounterValue = { current: number; capacity: number; unlimited?: true };

/** How a counter reads its value and builds its commands from the current canonical sheet. */
export type CounterBinding = {
  read: (sheet: PcSheet) => CounterValue | undefined;
  spend?: (sheet: PcSheet) => PcSheetCommand;
  restore?: (sheet: PcSheet) => PcSheetCommand;
};

export type ResourceCounterProps = CounterBinding & {
  /** The resource's name, used in button names and announcements ("Spend one Magical Cunning use"). */
  label: string;
  /** Shown under the name, e.g. the recovery rule. */
  detail?: ReactNode;
  /** Hides the visible name when the surrounding row already shows it. */
  hideLabel?: boolean;
};

/** A spell slot, Pact Magic, Hit Dice or feature pool, by its stable pool ID. */
export function poolCounter(poolId: PcPoolId): CounterBinding {
  const expected = (sheet: PcSheet) => ({ build: sheet.revisions.build, play: sheet.revisions.play });
  return {
    read: sheet => sheet.calculated.pools.find(pool => pool.id === poolId),
    spend: sheet => ({ kind: "spendPool", poolId, amount: 1, expected: expected(sheet) }),
    restore: sheet => ({ kind: "restorePool", poolId, amount: 1, expected: expected(sheet) }),
  };
}

/** Charges on one carried copy, by its stable row ID. */
export function chargeCounter(rowId: PcInventoryRowId): CounterBinding {
  const read = (sheet: PcSheet) => {
    const charges = sheet.inventory.items.find(item => item.rowId === rowId)?.copy?.charges;
    return charges ? { current: charges.current, capacity: charges.max } : undefined;
  };
  return {
    read,
    spend: sheet => ({ kind: "spendCharge", rowId, amount: 1, expected: { inventory: sheet.inventory.revision } }),
    restore: sheet => ({
      kind: "setCharges", rowId, current: Math.min((read(sheet)?.current ?? 0) + 1, read(sheet)?.capacity ?? 0),
      expected: { inventory: sheet.inventory.revision },
    }),
  };
}

export const describeCounter = (label: string, value: CounterValue | undefined) =>
  value ? `${label}: ${usesLeft(value)}.` : `${label} is no longer available.`;

/**
 * The same spend or restore for a typed amount, or nothing when the counter cannot take exactly that amount any
 * more. Never a smaller change and never a one-unit fallback.
 */
function sizedCommand(command: PcSheetCommand | undefined, amount: number, value: CounterValue | undefined, direction: "spend" | "restore"): PcSheetCommand | undefined {
  if (!command || !value || amount < 1) return undefined;
  if (direction === "spend" ? amount > value.current : amount > value.capacity - value.current) return undefined;
  if (command.kind === "spendPool" || command.kind === "restorePool" || command.kind === "spendCharge") return { ...command, amount };
  if (command.kind === "setCharges") return { ...command, current: value.current + (direction === "restore" ? amount : -amount) };
  return undefined;
}

/** A typed amount: choose how many to spend or restore and see what is left before sending. */
function AmountEntry({ label, value, canSpend, canRestore, notice, onSend, onClose }: {
  label: string; value: CounterValue; canSpend: boolean; canRestore: boolean; notice?: string;
  onSend: (which: "spend" | "restore", amount: number) => void; onClose: () => void;
}) {
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const leaving = useRef(false);
  // Replaced while focused (the turn moved on): the keys typed next are not for the board.
  useLayoutEffect(() => () => {
    const field = input.current;
    if (!leaving.current && field && field.ownerDocument.activeElement === field) swallowOrphanedTyping();
  }, []);
  const hintId = useId();
  const amount = /^\d+$/.test(text.trim()) ? Number(text.trim()) : 0;
  const spendOk = canSpend && amount >= 1 && amount <= value.current;
  const restoreOk = canRestore && amount >= 1 && amount <= value.capacity - value.current;
  const hint = notice && text.trim() === "" ? notice : text.trim() === "" ? `${value.current} / ${value.capacity} left`
    : amount < 1 ? "Enter a whole number of 1 or more."
    : spendOk || restoreOk
      ? `${spendOk ? `Spend: ${value.current - amount}` : ""}${spendOk && restoreOk ? " · " : ""}${restoreOk ? `Restore: ${value.current + amount}` : ""} of ${value.capacity} left`
      : `Only ${value.current} to spend or ${value.capacity - value.current} to restore.`;
  return (
    <form className={styles.amountEntry} onSubmit={event => event.preventDefault()} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); leaving.current = true; onClose(); } }}>
      <input
        ref={input} type="text" inputMode="numeric" autoFocus value={text} onChange={event => setText(event.target.value)}
        aria-label={`${label} amount`} aria-describedby={hintId} aria-invalid={text.trim() !== "" && !spendOk && !restoreOk}
        className={styles.amountInput}
      />
      <button type="button" className={styles.amountButton} disabled={!spendOk} onClick={() => { leaving.current = true; onSend("spend", amount); }}>Spend</button>
      <button type="button" className={styles.amountButton} disabled={!restoreOk} onClick={() => { leaving.current = true; onSend("restore", amount); }}>Restore</button>
      <output id={hintId} className={styles.amountHint}>{hint}</output>
    </form>
  );
}

/**
 * Current/capacity with −/+ (surfaces U11). The displayed value always comes from the canonical
 * sheet; buttons are disabled at bounds, while pending and without the capability.
 */
export function ResourceCounter({ label, detail, hideLabel, read, spend: spendOne, restore: restoreOne }: ResourceCounterProps) {
  const { sheet, context } = usePcSheetAdapter();
  // Without a limit there is nothing to count: the word stands alone.
  const [spend, restore] = read(sheet)?.unlimited ? [] : [spendOne, restoreOne];
  const command = useCommand();
  const spendRef = useRef<HTMLButtonElement>(null);
  const restoreRef = useRef<HTMLButtonElement>(null);
  const amountRef = useRef<HTMLButtonElement>(null);
  const intended = useRef<{ which: "spend" | "restore"; playRevision: number } | null>(null);
  const value = read(sheet);
  const [typing, setTyping] = useState(false);

  const spendCommand = spend?.(sheet);
  const restoreCommand = restore?.(sheet);
  const canSpend = !!value && !!spendCommand && canRun(context, spendCommand.kind) && value.current > 0 && !command.blocked;
  const canRestore = !!value && !!restoreCommand && canRun(context, restoreCommand.kind) && value.current < value.capacity && !command.blocked;

  // Keep focus on the counter when the pressed button becomes disabled (prototype behaviour).
  // Retain intent until the canonical play revision (or an error note) actually arrives in render,
  // so a button that disables one tick after `pending` clears still hands focus to its sibling.
  useEffect(() => {
    if (command.pending || !intended.current) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== spendRef.current && active !== restoreRef.current) {
      intended.current = null;
      return;
    }
    const order = intended.current.which === "spend" ? [spendRef, restoreRef] : [restoreRef, spendRef];
    order.find(ref => ref.current && !ref.current.disabled)?.current?.focus();
    if (sheet.revisions.play !== intended.current.playRevision || command.note !== null) {
      intended.current = null;
    }
  }, [command.pending, command.note, canSpend, canRestore, sheet.revisions.play]);

  const send = (which: "spend" | "restore", build: CounterBinding["spend"]) => {
    if (!build) return;
    intended.current = { which, playRevision: sheet.revisions.play };
    const summary = (next: PcSheet) => describeCounter(label, read(next));
    void command.submit(build(sheet), { describe: summary, current: summary, rebuild: build, optimistic: true });
  };

  const [refused, setRefused] = useState<string>();
  // The form disappears with its focused control, so focus goes back to the value that opened it.
  const closeAmount = () => {
    amountRef.current?.focus();
    setTyping(false);
    setRefused(undefined);
  };
  const sendAmount = (which: "spend" | "restore", amount: number) => {
    const build = which === "spend" ? spend : restore;
    if (!build || !value) return;
    const sized = (from: PcSheet) => sizedCommand(build(from), amount, read(from), which);
    const first = sized(sheet);
    if (!first) return;
    const summary = (next: PcSheet) => describeCounter(label, read(next));
    let dropped = false;
    closeAmount();
    // Queued behind another write, the amount is checked again against what that write left. If it no longer fits
    // nothing is sent and a new amount is asked for.
    void command.submit(first, {
      describe: summary, current: summary, optimistic: true,
      rebuild: from => {
        const rebuilt = sized(from);
        if (!rebuilt) dropped = true;
        return rebuilt;
      },
    }).then(outcome => {
      if (outcome === undefined && dropped) {
        setRefused(`${label} changed, so ${which === "spend" ? "spending" : "restoring"} ${amount} no longer fits. Nothing was sent. Enter a new amount.`);
        setTyping(true);
      }
    });
  };

  return (
    <div className={styles.counterRow}>
      {!hideLabel && (
        <div className={styles.counterLabel}>
          <span>{label}</span>
          {detail && <span className={styles.muted}>{detail}</span>}
        </div>
      )}
      <div className={styles.counter} aria-busy={command.pending || undefined}>
        {spend && (
          <button
            ref={spendRef}
            type="button"
            className={styles.counterButton}
            aria-label={`Spend one ${label} use`}
            disabled={!canSpend}
            onClick={() => send("spend", spend)}
          >
            <FiMinus aria-hidden="true" />
          </button>
        )}
        {value && value.capacity > MAX_PIPS && (spend || restore) ? (
          <button ref={amountRef} type="button" className={styles.counterValueButton} aria-expanded={typing} aria-label={`${label} remaining: ${value.current} of ${value.capacity}. Enter an amount`}
            disabled={command.blocked} onClick={() => setTyping(open => !open)}>
            {value.current} / {value.capacity}
          </button>
        ) : (
          <output className={styles.counterValue} aria-label={`${label} remaining`}>
            {value ? counterText(value) : "—"}
          </output>
        )}
        {restore && (
          <button
            ref={restoreRef}
            type="button"
            className={styles.counterButton}
            aria-label={`Restore one ${label} use`}
            disabled={!canRestore}
            onClick={() => send("restore", restore)}
          >
            <FiPlus aria-hidden="true" />
          </button>
        )}
      </div>
      {spendCommand?.kind === "spendPool" && <PoolActions poolId={spendCommand.poolId} />}
      {typing && value && (spend || restore) && <AmountEntry label={label} value={value} canSpend={!!spend && canSpend} canRestore={!!restore && canRestore} notice={refused} onSend={sendAmount} onClose={closeAmount} />}
      <CommandNote command={command} />
    </div>
  );
}

/** The same alternatives beside a held use in Actions, Limited uses and the feature reader. */
export function PoolActions({ poolId }: { poolId: PcPoolId }) {
  const { sheet, context, inGrave, rollDie } = usePcSheetAdapter();
  const [roll, setRoll] = useState<number>();
  if (!inGrave && sheet.ranger?.tireless.includes(poolId)) return <Tireless poolId={poolId} />;
  if (!inGrave && canRun(context, "recoverPactSlots")) {
    const recovery = pcPactRecovery(sheet.build, sheet.calculated.pools, poolId);
    if (recovery) return <RecoverPactSlots poolId={poolId} recovery={recovery} />;
  }
  if (inGrave || !canRun(context, "exchangePool")) return null;
  if (pcRelentless(sheet.build, poolId)) return (
    <span className={styles.actionPills}>
      <Button size="sm" variant="ghost" className={castStyles.convert} onClick={() => setRoll(rollDie?.(8) ?? 1 + Math.floor(Math.random() * 8))}>Roll d8 free</Button>
      <span className={styles.muted}>Once per turn</span>
      {roll !== undefined && <output aria-label="Relentless roll">{roll}</output>}
    </span>
  );
  const exchange = pcExchange(sheet.build, poolId);
  return exchange && <ExchangeUse poolId={poolId} exchange={exchange} />;
}

function RecoverPactSlots({ poolId, recovery }: { poolId: PcPoolId; recovery: PcPactRecovery }) {
  const { sheet } = usePcSheetAdapter();
  const command = useCommand();
  const pool = sheet.calculated.pools.find(row => row.id === poolId);
  if (!pool) return null;
  const count = recovery.restores || recovery.maximum;
  const label = `Restore ${count} Pact Magic ${count === 1 ? "slot" : "slots"}`;
  const build = (from: PcSheet): PcSheetCommand => ({
    kind: "recoverPactSlots", poolId, expected: { build: from.revisions.build, play: from.revisions.play },
  });
  const describe = (next: PcSheet) => {
    const pact = next.calculated.pools.find(row => row.id === recovery.pactPool.id);
    return pact ? `${pact.label}: ${usesLeft(pact)}.` : describeCounter(pool.label, next.calculated.pools.find(row => row.id === poolId));
  };
  return (
    <div>
      <Button size="sm" variant="ghost" className={castStyles.convert}
        disabled={command.blocked || pool.current < 1 || recovery.restores < 1}
        onClick={() => void command.submit(build(sheet), { describe, current: describe, rebuild: build, optimistic: true })}>
        {label}
      </Button>
      <CommandNote command={command} />
    </div>
  );
}

const slotName = ({ kind, slotLevel }: PcPoolView) => kind === "pact" ? "Pact Magic slot" : `level ${slotLevel} slot`;

function ExchangeUse({ poolId, exchange }: { poolId: PcPoolId; exchange: PcExchange }) {
  const { sheet, trade: desk } = usePcSheetAdapter();
  const command = useCommand();
  const [picked, pick] = useState<PcPoolId>();
  const amount = exchangeAmount(exchange);
  const pool = sheet.calculated.pools.find(row => row.id === poolId);
  const payers = exchangePayers(exchange, sheet.calculated.pools);
  const able = payers.filter(row => row.current >= amount);
  // What was sent without an answer stays chosen, also once the sheet has it paid: the same press asks for that answer.
  const unanswered = desk?.unanswered(poolId)?.command;
  const sent = unanswered?.kind === "exchangePool" ? payers.find(row => row.id === unanswered.payerId) : undefined;
  const payer = sent ?? able.find(row => row.id === picked) ?? able[0] ?? payers[0];
  const { build, play } = sheet.revisions;
  const request = payer && { kind: "exchangePool", poolId, payerId: payer.id, expected: { build, play } } as const;
  const trade = useTrade(command, request);
  // Nothing closes here. Once the use is back, paying for it is another trade.
  const isBack = pool?.spent === 0, forget = desk?.forget;
  useEffect(() => { if (isBack) forget?.(poolId); }, [isBack, forget, poolId]);
  if (!pool || !request) return null;
  const { price } = exchange;
  const choices = sent && !able.includes(sent) ? [sent, ...able] : able;
  return (
    <div>
      <Button size="sm" variant="ghost" className={castStyles.convert} disabled={command.locked || !pool.spent || !sent && payer.current < amount}
        onClick={() => void trade.submit(request)}>
        {exchange.repeat ? "Use for" : "Restore for"} {"payerId" in price ? `${price.amount} ${price.label}` : `a ${slotName(payer)}`}
      </Button>
      {pool.spent > 0 && choices.length > 1 && (
        <label className={castStyles.takes}>Pay with
          <select aria-label={`${pool.label} pay with`} value={payer.id} disabled={command.pending}
            onChange={event => {
              desk?.forget(poolId);
              pick(choices.find(row => row.id === event.target.value)?.id);
            }}>
            {choices.map(row => <option key={row.id} value={row.id}>{`${row.kind === "pact" ? "Pact Magic" : `Level ${row.slotLevel}`}, ${row.current} left`}</option>)}
          </select>
        </label>
      )}
      {exchange.during && <span className={castStyles.takes}>Only during {exchange.during}</span>}
      {trade.control}
      <CommandNote command={command} />
    </div>
  );
}
