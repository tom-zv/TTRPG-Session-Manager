import { useEffect, useRef, type ComponentProps } from "react";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import { outcomeText } from "./Effects/effectText.js";
import { recordedHit } from "./LinkedHit.js";

/** What a draft says when its send never left: nothing reached the server, so it is no refusal either. */
export const NOT_SENT_NOTICE = "Not sent. The connection was down. Your draft is kept.";

/** The GM reads who left the board while a draft was for them. */
export const departedNotice = ({ departed, missing, gm }: CombatTargets, name: (member: DnD5eEntity) => string) =>
  // Whoever had left before an undone action was opened again was never among those to choose from.
  `No longer eligible: ${[...departed.map(name), ...missing.filter(id => !departed.some(member => member.instanceId === id)).map(id => gm?.nameOf(id) ?? "Unavailable combatant")].join(", ")}.`;

/** What became of the recipients of a hit that answers a turn: what was recorded for them meanwhile, or that they left. */
export function lostNotice(targets: CombatTargets, name: (member: DnD5eEntity) => string) {
  const { draft, linked, missing, departed, gm } = targets;
  if (!draft?.link) return departedNotice(targets, name);
  const recorded = linked?.settled.filter(row => missing.includes(row.instanceId)) ?? [];
  const done = new Set(recorded.map(row => row.instanceId));
  const back = missing.filter(id => !done.has(id) && linked?.now?.open.some(row => row.instanceId === id));
  const gone = departed.filter(({ instanceId: id }) => !done.has(id) && !back.includes(id));
  return [
    ...recorded.map(row => `${gm?.nameOf(row.instanceId)} · ${outcomeText(row)} already recorded.`),
    back.length && `Due again: ${back.map(id => gm?.nameOf(id)).join(", ")}.`,
    gone.length && `No longer eligible: ${gone.map(name).join(", ")}.`,
    draft.ids.length ? "Review the remaining targets before applying." : "",
  ].filter(Boolean).join(" ");
}

/** A way on that goes with what it settles. The keyboard then stays in the draft: on its first field, or its first control. */
export function RecoveryButton({ onClick, ...props }: ComponentProps<"button">) {
  const draft = useRef<Element>(null);
  useEffect(() => () => {
    const { activeElement } = document, form = draft.current;
    if (!form?.isConnected || activeElement && activeElement !== document.body) return;
    (form.querySelector<HTMLElement>("input:enabled") ?? form.querySelector<HTMLElement>("button:enabled, select:enabled"))?.focus({ preventScroll: true });
  }, []);
  return <button type="button" {...props} onClick={event => {
    draft.current = event.currentTarget.closest("form, fieldset, [role=region], [role=dialog]");
    onClick?.(event);
  }} />;
}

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
  const hit = recordedHit(targets);
  return <>
    <span role="status">{!hit ? "Board read again. Check Activity to see whether it applied."
      : !hit.text ? "Board read again. This hit is not recorded."
      : [`Already recorded: ${hit.text}.`, hit.due && `Still due: ${hit.due}.`, hit.gone && `No longer due: ${hit.gone}.`].filter(Boolean).join(" ")}</span>
    {targets.showActivity && <button type="button" onClick={targets.showActivity}>Open Activity</button>}
    <RecoveryButton onClick={targets.review}>Review again</RecoveryButton>
  </>;
}
