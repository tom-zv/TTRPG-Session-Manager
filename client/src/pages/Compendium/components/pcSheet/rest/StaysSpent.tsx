import { useState } from "react";
import type { PcPoolView, PcRestKind, PcSheet } from "shared/DTO/pcSheets/types.js";
import { INNERVATE_SLOT } from "shared/domain/encounters/dnd5e/pcDruid/innervate.js";
import { usePcSheetAdapter } from "../adapter.js";
import { createdLabel, recoveryLabel } from "../play/PlayTab.js";
import { counterText } from "../play/counterText.js";
import styles from "./RestDialog.module.css";

/** What gives the uses back next: a choice this rest still offers, then the pool's other recovery rules. */
function recoveryNote(sheet: PcSheet, pool: PcPoolView, kind: PcRestKind, offered: string[]): string {
  if (pool.id === INNERVATE_SLOT) return "A spent Innervate slot does not come back";
  if (pool.created && pool.created === pool.capacity) return createdLabel(pool)!;
  const above = offered.length ? [`Available above: ${offered.join(", ")}`] : [];
  const { recovery } = pool;
  const described = recovery.flatMap(rule => rule.on === "manual" && rule.description ? [rule.description] : []);
  if (recovery.every(rule => rule.on === "manual")) {
    // A rule its class level does not reach yet is left out of the calculated pool.
    const locked = recovery.length ? [] : sheet.build.pools.find(entry => entry.id === pool.id)?.recovery ?? [];
    if (locked.length) return recoveryLabel(locked);
    return described.length ? ["No automatic recovery", ...described].join(" · ") : "Tracked by hand · no automatic recovery";
  }
  // Refilled, then paid out again, such as Focus for a Mystic Focus slot: the count only looks untouched.
  if (recovery.some(rule => rule.on === kind && (rule.kind === "all" || (rule.kind === "fixed" && !rule.condition)))) {
    return "Recovers on this rest, then pays for a choice above";
  }
  // The other rules of this rest are the choices above.
  const later = recovery.flatMap(rule => {
    if (rule.on === kind || rule.on === "manual" || (rule.on === "dawn" && kind === "long")) return [];
    return [rule.on === "dawn" ? "All on a long rest that lasts past dawn" : recoveryLabel([rule])];
  });
  // Created slots end with the long rest that restores the others.
  const ends = createdLabel(pool);
  return [...above, ...later, ...described, ...(ends ? [ends] : [])].join(" · ") || recoveryLabel(recovery);
}

/**
 * The spent counters the previewed rest leaves alone, each with what brings it back. Read only: it follows the
 * preview and never changes the rest. `offers` names the choices above that would restore the pool now.
 */
export function StaysSpent({ pools, kind, offers }: { pools: PcPoolView[]; kind: PcRestKind; offers: (pool: PcPoolView) => string[] }) {
  const { sheet } = usePcSheetAdapter();
  const [open, setOpen] = useState(false);
  if (pools.length === 0) return null;
  const charges = sheet.inventory.items.some(({ copy }) => copy?.charges && copy.charges.current < copy.charges.max);
  return (
    <details className={`${styles.preview} ${styles.stays}`} open={open}>
      {/* Not `onToggle`: it arrives later, and the list can be away by then. */}
      <summary onClick={event => { event.preventDefault(); setOpen(!open); }}>Stays spent · {pools.length}</summary>
      {open && <>
        <ul className={styles.changes} aria-label="Stays spent">
          {pools.map(pool => (
            <li key={pool.id} className={styles.change}>
              <span className={styles.changeLabel}>
                {pool.label}
                <span className={styles.staysNote}>{recoveryNote(sheet, pool, kind, offers(pool))}</span>
              </span>{" "}
              <span className={styles.changeValue}>{counterText(pool)}</span>
            </li>
          ))}
        </ul>
        {charges && <p className={styles.muted}>Item charges are not listed. Gear shows how each item recharges.</p>}
      </>}
    </details>
  );
}
