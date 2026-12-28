import { createRef, useEffect, useId, useRef, useState, type RefObject } from "react";
import type { PcCoin, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import { modalContainer } from "src/components/Popover/modalContainer.js";
import { Popover } from "src/components/Popover/Popover.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { SheetSection } from "../ui/SheetPrimitives.js";
import { useCommand } from "../useCommand.js";
import { useDraftSubmission } from "../useDraftSubmission.js";
import styles from "./GearTab.module.css";

const COINS: PcCoin[] = ["cp", "sp", "ep", "gp", "pp"];
const COIN_NAMES: Record<PcCoin, string> = {
  cp: "Copper", sp: "Silver", ep: "Electrum", gp: "Gold", pp: "Platinum",
};

/** "94.92 GP equivalent", from the sheet's integer copper total. */
const gpEquivalent = (copper: number) => `${(copper / 100).toFixed(2)} GP equivalent`;

/** A whole number from 1 up to the sheet's bound, or an error message. */
function parseCoinAmount(text: string): number | { error: string } {
  const value = Number(text);
  if (text.trim() === "" || !Number.isFinite(value)) return { error: "Enter a whole number of coins." };
  if (!Number.isInteger(value)) return { error: "Coins are whole numbers." };
  if (value < 1) return { error: "Enter at least 1 coin." };
  if (value > PC_LIMITS.amount) return { error: "That is more coins than the sheet can hold." };
  return value;
}

function CoinForm({ coin, onClose }: { coin: PcCoin; onClose: () => void }) {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const submission = useDraftSubmission();
  const inputId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string>();
  const balance = sheet.play.coins[coin];
  const label = coin.toUpperCase();

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const send = async (kind: "addCoin" | "spendCoin") => {
    if (command.blocked) return;
    const value = parseCoinAmount(amount);
    if (typeof value !== "number") {
      setError(value.error);
      return;
    }
    if (kind === "spendCoin" && value > balance) {
      setError(`Only ${balance} ${label} available.`);
      return;
    }
    setError(undefined);
    const summary = (next: typeof sheet) => `${COIN_NAMES[coin]}: ${next.play.coins[coin]} ${label}.`;
    const request = (from: PcSheet): PcSheetCommand => ({ kind, coin, amount: value, expected: { play: from.revisions.play } });
    const isCurrent = submission.begin();
    const outcome = await command.submit(request(sheet), { describe: summary, current: summary, rebuild: request });
    if (outcome?.kind === "ok" && isCurrent()) setAmount("");
  };

  return (
    <form
      noValidate
      className={styles.coinForm}
      aria-label={`${COIN_NAMES[coin]} pieces`}
      onSubmit={event => {
        event.preventDefault();
        void send("addCoin");
      }}
    >
      <div className={styles.coinFormHeader}>
        <span className={styles.coinDot} data-coin={coin} aria-hidden="true" />
        <span>{COIN_NAMES[coin]}</span>
        <span className={styles.muted}>{balance} {label} held</span>
      </div>
      <label htmlFor={inputId} className={styles.fieldLabel}>{label} amount</label>
      <input
        ref={inputRef}
        id={inputId}
        type="number"
        inputMode="numeric"
        min={1}
        step={1}
        value={amount}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        // Replacing a selection with the same number fires input but can skip React's change.
        onInput={submission.changed}
        onChange={event => setAmount(event.target.value)}
      />
      <div className={styles.formActions}>
        <Button size="sm" type="submit" variant="primary" disabled={!canRun(context, "addCoin") || command.blocked}>Add {label}</Button>
        <Button size="sm" disabled={!canRun(context, "spendCoin") || command.blocked} onClick={() => void send("spendCoin")}>Spend {label}</Button>
        <Button size="sm" variant="ghost" onClick={onClose}>Done</Button>
      </div>
      {error && <p id={errorId} className={styles.error} role="alert">{error}</p>}
      <CommandNote command={command} />
    </form>
  );
}

function CoinTile({ coin, open, popoverId, onToggle, anchorRef }: {
  coin: PcCoin; open: boolean; popoverId: string; onToggle: () => void; anchorRef?: RefObject<HTMLButtonElement | null>;
}) {
  const { sheet } = usePcSheetAdapter();
  const label = coin.toUpperCase();
  const body = (
    <>
      <span className={styles.coinLabel}><span className={styles.coinDot} data-coin={coin} aria-hidden="true" />{label}</span>
      <span className={styles.coinValue}>{sheet.play.coins[coin]}</span>
    </>
  );
  if (!anchorRef) return <span className={styles.coin} data-coin={coin}>{body}</span>;
  return (
    <button
      ref={anchorRef}
      type="button"
      className={styles.coin}
      data-coin={coin}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? popoverId : undefined}
      aria-label={`${COIN_NAMES[coin]}: ${sheet.play.coins[coin]} ${label}. Add or spend`}
      onClick={onToggle}
    >
      {body}
    </button>
  );
}

/**
 * Five denominations and their GP equivalent (surfaces U10). Choosing a coin opens add/spend for
 * that denomination in a popover anchored to its tile; amounts are whole numbers and a spend never
 * exceeds the balance.
 */
export function Purse() {
  const { sheet, context } = usePcSheetAdapter();
  const [open, setOpen] = useState<PcCoin | null>(null);
  // Inside the modal sheet the popover portals into it, or the sheet's overlay covers it.
  const [container, setContainer] = useState<HTMLElement>();
  const popoverId = useId();
  const [anchors] = useState(() => Object.fromEntries(COINS.map(coin => [coin, createRef<HTMLButtonElement>()])) as Record<PcCoin, RefObject<HTMLButtonElement | null>>);
  const editable = canRun(context, "addCoin") || canRun(context, "spendCoin");
  // Losing the commands (a host hiding the sheet while a new scope loads) removes the coin
  // triggers, so the popover closes with them and stays closed until a tile is chosen again.
  if (open && !editable) setOpen(null);
  // Escape inside the popover already returns focus to the tile; Done does it here.
  const close = (returnFocus: boolean) => {
    const coin = open;
    setOpen(null);
    if (returnFocus && coin) anchors[coin].current?.focus();
  };
  return (
    <SheetSection title="Purse" className={styles.well} aside={<span className={styles.total}>{gpEquivalent(sheet.calculated.copperValue)}</span>}>
      <ul className={styles.coins}>
        {COINS.map(coin => (
          <li key={coin}>
            <CoinTile
              coin={coin}
              open={open === coin}
              popoverId={popoverId}
              onToggle={() => {
                setContainer(modalContainer(anchors[coin].current));
                setOpen(open === coin ? null : coin);
              }}
              anchorRef={editable ? anchors[coin] : undefined}
            />
          </li>
        ))}
      </ul>
      {open && (
        <Popover
          key={open}
          id={popoverId}
          label={`${COIN_NAMES[open]} pieces`}
          anchorRef={anchors[open]}
          portalContainer={container}
          className={styles.coinPopover}
          onClose={() => setOpen(null)}
        >
          <CoinForm coin={open} onClose={() => close(true)} />
        </Popover>
      )}
    </SheetSection>
  );
}
