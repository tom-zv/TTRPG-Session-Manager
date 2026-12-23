import type { PcPoolView } from "shared/DTO/pcSheets/types.js";
import { createdLabel, recoveryLabel } from "../play/PlayTab.js";
import { poolCounter, ResourceCounter } from "../play/ResourceCounter.js";
import rows from "./playerRows.module.css";

/** "L2" or "Pact": enough to tell balances apart when two share a line. */
function shortLabel(pool: PcPoolView) {
  if (pool.kind === "pact") return "Pact";
  const level = /\d+/.exec(pool.label)?.[0];
  return level ? `L${level}` : pool.label;
}

/**
 * The player encounter sheet's flat slot balances (study 07-player-board): one row for one level, two to a row for
 * several so spells stay near the top.
 */
export function PlayerSlots({ pools }: { pools: PcPoolView[] }) {
  const paired = pools.length > 1;
  return (
    <ul className={rows.lines} data-paired={paired || undefined}>
      {pools.map(pool => (
        <li key={pool.id} className={`${rows.line} ${rows.slotLine}`}>
          {paired && <span aria-hidden="true">{shortLabel(pool)}</span>}
          <ResourceCounter label={pool.label} hideLabel={paired} {...poolCounter(pool.id)} />
        </li>
      ))}
    </ul>
  );
}

/** When the slots come back, said once where it is out of the way. */
export function PlayerSlotRecovery({ pools }: { pools: PcPoolView[] }) {
  const recoveries = [...new Set(pools.map(pool => recoveryLabel(pool.recovery)))];
  const created = pools.flatMap(pool => createdLabel(pool) ? [`${shortLabel(pool)}: ${createdLabel(pool)}`] : []);
  return (
    <p className={rows.recovery}>
      Spell slots: {recoveries.length === 1 ? recoveries[0] : pools.map(pool => `${shortLabel(pool)} ${recoveryLabel(pool.recovery)}`).join(" · ")}
      {created.length > 0 && ` · ${created.join(" · ")}`}
    </p>
  );
}
