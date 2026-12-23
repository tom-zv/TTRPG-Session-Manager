import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";

/** What a draft says when its send never left: nothing reached the server, so it is no refusal either. */
export const NOT_SENT_NOTICE = "Not sent. The connection was down. Your draft is kept.";

/** The GM reads who left the board while a draft was for them. */
export const departedNotice = ({ departed }: CombatTargets, name: (member: DnD5eEntity) => string) =>
  `No longer eligible: ${departed.map(name).join(", ")}.`;

/**
 * The way on from a send that got no answer. The board is read again by itself; nothing is sent again.
 * A read that fails stays on screen with a retry, and the draft waits for a read that worked.
 * Once it has been read the person can look at Activity, which shows whether the action applied, and
 * then review the draft again against the current board. Another Apply stays a separate decision.
 */
export function DraftRecovery({ targets }: { targets: CombatTargets }) {
  if (!targets.draft?.unconfirmed) return null;
  if (!targets.checked) {
    // The read can fail while the connection holds. Reading again never sends the action again.
    return targets.readFailed
      ? <>
        <span role="alert">Could not read the board again. Your draft is kept and nothing was sent again.</span>
        <button type="button" onClick={targets.reread}>Read the board again</button>
      </>
      : <span role="status">Reading the board again…</span>;
  }
  return <>
    <span role="status">Board read again. Check Activity to see whether it applied.</span>
    {targets.showActivity && <button type="button" onClick={targets.showActivity}>Open Activity</button>}
    <button type="button" onClick={targets.review}>Review again</button>
  </>;
}
