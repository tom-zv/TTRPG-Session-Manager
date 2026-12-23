import type { CombatEventSource } from "shared/DTO/combatStats.js";
import { sameValue } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useHistoryAction } from "../../../api/dnd5e/encounters/query/useHistory.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import type { HpAction } from "./HpEditor.js";
import styles from "./TargetBar.module.css";

export const reopenedNoun = (action: HpAction) => action === "damage" ? "hit" : action === "heal" ? "healing" : action === "setTempHp" ? "grant" : "change";
const counted = (count: number, noun: string) => noun === "hit" ? `${count === 2 ? "Both" : `All ${count}`} hits were` : `All ${count} results were`;

/** What a replacement has to know of the action it stands in for: that it is undone, and how it was counted. */
export function ReopenedNotes({ targets, noun, credited }: { targets: CombatTargets; noun: string; credited: boolean }) {
  const { draft, gm, sourceOption } = targets;
  const { currentUser } = useAuth();
  const { operationId, excluded, credits, source: recorded } = draft!.reopened!;
  const { data } = useHistoryAction({ userId: currentUser?.id ?? 0, campaignId: gm?.campaignId ?? 0, encounterId: gm?.encounterId ?? 0 }, gm ? operationId : undefined);
  // What was read before it was undone still shows it standing.
  const now = data && data.version >= draft!.seen.version ? data.entry : undefined;
  const restored = now?.isEffective;
  const corrected = recorded ? credits.filter(({ source }) => !sameValue(source, recorded)) : [];
  const [first] = corrected;
  // Only one credit that every result was given can be meant for the replacement too.
  const shared = first && corrected.length === credits.length && corrected.every(({ source }) => sameValue(source, first.source)) ? first : undefined;
  const option = shared && gm?.options.find(({ source }) => sameValue(source, shared.source));
  const taken = !!shared && sameValue(targets.actionSource, shared.source);
  const credit = sourceOption && (sourceOption.source.kind === "unknown" ? "stays unattributed" : `will credit ${sourceOption.label}`);
  const use = (source: CombatEventSource) => targets.restart({ source, guard: undefined });
  return <>
    {restored ? <p role="alert" className={styles.gold}>The original was restored. Applying this adds a second {noun}.</p>
      : <p className={styles.note}>Cancel leaves the {noun} undone. {now?.correction?.ok === false ? "Later changes keep it from being restored for now." : "Redo remains available in Activity."}</p>}
    {excluded && credited && <p className={styles.gold}>{excluded === "all" ? "The original was excluded." : "Part of the original was excluded."} This replacement will count in statistics.</p>}
    {credited && first && !taken && <div className={styles.creditNote}>
      <span>{!shared ? <>The previous credits differ.</> : credits.length > 1 ? <>{counted(credits.length, noun)} credited to <b>{shared.name}</b>.</>
        : <>Credit was changed to <b>{shared.name}</b>.</>}{credit && ` This replacement ${credit}${credits.length > 1 ? " for every target" : ""}.`}
        {shared && !option && ` ${shared.name} cannot be chosen now.`}</span>
      {option && <button type="button" disabled={draft!.pending} onClick={() => use(option.source)}>Use {option.label}</button>}
    </div>}
  </>;
}
