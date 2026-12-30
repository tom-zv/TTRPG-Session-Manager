import type { UseHitDice } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { ActionDraft } from "../../../../hooks/combatDraft.js";
import s from "./ActionReview.module.css";

/** How many dice to spend from each Hit Die pool that has some left. A pick that no longer fits stays listed, so it can be lowered. */
export function HitDicePicker({ resolution: { pools, most }, picks = {}, marked, locked, change }: {
  resolution: UseHitDice;
  picks: ActionDraft["hitDice"];
  marked: boolean;
  locked: boolean;
  change: (picks: ActionDraft["hitDice"]) => void;
}) {
  const shown = pools.filter(pool => pool.left || picks[pool.poolId]);
  if (!shown.length) return null;
  return <div className={s.cost} role="group" aria-label="Hit Dice to spend">
    <span>Hit Dice · up to {most}</span>
    {shown.map(({ poolId, label, left }) => {
      const picked = picks[poolId] ?? 0;
      const count = Math.max(picked, Math.min(most, left)) + 1;
      return locked ? <strong key={poolId}>{label} × {picked}</strong> : <label key={poolId}>
        {label}{marked ? "" : ` · ${left} left`} <select value={picked} onChange={event => change({ ...picks, [poolId]: Number(event.target.value) })}>
          {Array.from({ length: count }, (_, index) => <option key={index} value={index}>{index}</option>)}
        </select>
      </label>;
    })}
  </div>;
}
