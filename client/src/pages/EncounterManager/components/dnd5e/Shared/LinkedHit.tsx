import { portionShare } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import type { Hit } from "./damageDraft.js";
import { parseAmount } from "./amount.js";
import { outcomeText } from "./Effects/effectText.js";
import styles from "./TargetBar.module.css";

/** What a hit was opened for, and what its turn has recorded already. */
export function HitOrigin({ targets: { draft, linked, gm, missing, sourceOption } }: { targets: CombatTargets }) {
  const { link } = draft!;
  if (!link || !gm) return null;
  const done = draft!.unconfirmed ? [] : linked?.settled.filter(row => !missing.includes(row.instanceId)) ?? [];
  const buried = gm.graves.find(option => option.key === sourceOption?.key);
  return <>
    <p className={styles.note}>{[link.name, link.when].filter(Boolean).join(" · ")}</p>
    {buried && <p className={styles.note}>{buried.label} is in the Grave. {link.name} still credits them.</p>}
    {done.length > 0 && <p className={styles.done}>{done.map(row => `${gm.nameOf(row.instanceId)} · ${outcomeText(row)}`).join(" · ")} already recorded</p>}
  </>;
}

/** Why this hit can no longer be applied. The effect may come back with Undo, and the draft is as it was then. */
export function linkEnded({ draft, linked }: CombatTargets) {
  if (!draft?.link || draft.pending || !linked || linked.now) return undefined;
  const { name, dueId } = draft.link;
  return dueId === null ? `${name} has ended or has a damage timing now, so this hit cannot be applied from it.`
    : `${name} has ended or its turn was taken back, so this hit cannot be applied from it.`;
}

/**
 * What became of everyone this hit was for, once a reply was lost and the board was read again. The turn itself tells,
 * so nobody has to look for the action. It is asked about those the hit was sent for, whoever is chosen since.
 * Who took nothing has no record, so one record is enough to know that it landed.
 */
export function recordedHit({ draft, linked, checked, gm }: CombatTargets) {
  const ids = draft?.sentTo;
  if (!ids || !draft.link || draft.link.dueId === null || !draft.unconfirmed || !checked || !linked || !gm) return undefined;
  const rows = linked.settled.filter(row => ids.includes(row.instanceId));
  const rest = ids.filter(id => !rows.some(row => row.instanceId === id));
  const owed = (id: number) => !!linked.now?.open.some(row => row.instanceId === id);
  const names = (some: number[]) => some.map(gm.nameOf).join(", ");
  return {
    text: rows.map(row => `${gm.nameOf(row.instanceId)} · ${outcomeText(row)}`).join(" · "),
    /** Nobody is left to enter anything for. */
    whole: rows.length > 0 && !rest.length,
    due: names(rest.filter(owed)), gone: names(rest.filter(id => !owed(id))),
  };
}

/** Whom a hit leaves owed, or, when it would reach nobody at all, who can be recorded without damage. */
export function effectSkips({ draft, linked, ids, gm }: CombatTargets, hit: Hit | undefined, input: string) {
  if (!draft?.link || draft.link.dueId === null || !linked?.now || !gm) return undefined;
  const { open } = linked.now;
  const nothing = parseAmount(input, true) === 0;
  if (!nothing && (!hit?.valid || hit.rows.some(({ result }) => result.status === "pending"))) return undefined;
  const none = (id: number) => nothing || hit?.rows.find(row => row.id === id)?.result.status === "zero";
  const chosen = open.filter(({ instanceId }) => ids.includes(instanceId));
  if (chosen.length && chosen.every(({ instanceId }) => none(instanceId))) return { nobody: chosen };
  const owed = open.filter(({ instanceId }) => {
    const row = hit?.rows.find(({ id }) => id === instanceId);
    // Damage that defenses took in full counts as answered.
    const prevented = row?.result.status === "zero" && row.share !== "zero" && row.review.finalAmount === undefined && row.review.hit.mode === "rolled"
      && row.review.hit.portions.some(({ amount }) => portionShare(amount, row.share) > 0);
    return !ids.includes(instanceId) || none(instanceId) && !prevented;
  });
  return owed.length ? { text: `Still due after Apply · ${owed.map(({ instanceId }) => gm.nameOf(instanceId)).join(", ")}` } : undefined;
}
