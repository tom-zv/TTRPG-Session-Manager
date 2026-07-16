import { useId, useState } from "react";
import type { PcCoin } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import styles from "./GearTab.module.css";

export const COINS: PcCoin[] = ["cp", "sp", "ep", "gp", "pp"];
export const COIN_NAMES: Record<PcCoin, string> = {
  cp: "Copper", sp: "Silver", ep: "Electrum", gp: "Gold", pp: "Platinum",
};

/** "94.92 GP equivalent", from the sheet's integer copper total. */
export const gpEquivalent = (copper: number) => `${(copper / 100).toFixed(2)} GP equivalent`;

/** A whole number from 1 up to the sheet's bound, or an error message. */
export function parseCoinAmount(text: string): number | { error: string } {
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
  const inputId = useId();
  const errorId = useId();
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string>();
  const balance = sheet.play.coins[coin];
  const label = coin.toUpperCase();

  const send = async (kind: "addCoin" | "spendCoin") => {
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
    const outcome = await command.submit(
      { kind, coin, amount: value, expected: { play: sheet.revisions.play } },
      { describe: summary, current: summary },
    );
    if (outcome?.kind === "ok") setAmount("");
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
      <label htmlFor={inputId}>{label} amount</label>
      <input
        id={inputId}
        type="number"
        inputMode="numeric"
        min={1}
        step={1}
        value={amount}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={event => setAmount(event.target.value)}
      />
      <Button size="sm" type="submit" variant="primary" disabled={!canRun(context, "addCoin") || command.locked}>Add {label}</Button>
      <Button size="sm" disabled={!canRun(context, "spendCoin") || command.locked} onClick={() => void send("spendCoin")}>Spend {label}</Button>
      <Button size="sm" variant="ghost" onClick={onClose}>Done</Button>
      {error && <p id={errorId} className={styles.error} role="alert">{error}</p>}
      <CommandNote command={command} />
    </form>
  );
}

/**
 * Five denominations and their GP equivalent (surfaces U10). Choosing a coin opens add/spend for
 * that denomination; amounts are whole numbers and a spend never exceeds the balance.
 */
export function Purse() {
  const { sheet, context } = usePcSheetAdapter();
  const [open, setOpen] = useState<PcCoin | null>(null);
  const editable = canRun(context, "addCoin") || canRun(context, "spendCoin");
  return (
    <section className={styles.purse} aria-label="Purse">
      <h3 className={styles.heading}>Purse <span className={styles.total}>{gpEquivalent(sheet.calculated.copperValue)}</span></h3>
      <ul className={styles.coins}>
        {COINS.map(coin => (
          <li key={coin}>
            {editable ? (
              <button
                type="button"
                className={styles.coin}
                aria-pressed={open === coin}
                aria-label={`${COIN_NAMES[coin]}: ${sheet.play.coins[coin]} ${coin.toUpperCase()}. Add or spend`}
                onClick={() => setOpen(open === coin ? null : coin)}
              >
                <span className={styles.coinLabel}>{coin.toUpperCase()}</span>
                <span className={styles.coinValue}>{sheet.play.coins[coin]}</span>
              </button>
            ) : (
              <span className={styles.coin}>
                <span className={styles.coinLabel}>{coin.toUpperCase()}</span>
                <span className={styles.coinValue}>{sheet.play.coins[coin]}</span>
              </span>
            )}
          </li>
        ))}
      </ul>
      {open && <CoinForm key={open} coin={open} onClose={() => setOpen(null)} />}
    </section>
  );
}
