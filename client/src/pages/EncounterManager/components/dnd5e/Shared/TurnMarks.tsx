import { useState } from "react";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { flipSpend, spendLabel, spendStatus, TURN_KINDS } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { LiveEncounterController } from "../LiveEncounter/useLiveEncounterController.js";
import { reactionRestriction } from "./Reactions/reactionRestriction.js";
import styles from "./TurnMarks.module.css";

/** What a combatant's turn gives, inside its sheet: one tap marks it spent or ready again. Nothing outside a running fight. */
export function TurnMarks({ controller, member }: { controller: LiveEncounterController; member: DnD5eEntity }) {
  const [pending, setPending] = useState(false);
  const { encounter, targets, actions, uses } = controller;
  if (!controller.isRunning || !encounter || member.inGrave || member.inReserve) return null;
  const marking = targets?.reaction;
  const recovering = marking?.id === member.instanceId && marking.reading;
  const mayMark = !!actions && controller.canControlEntity(member);
  const restriction = reactionRestriction(encounter.effects, member.instanceId);
  return (
    <div role="group" aria-label="This turn" className={styles.marks}>
      {TURN_KINDS.map(kind => {
        const { count, allowance, spent } = spendStatus(encounter, member, kind);
        const blocked = kind === "reaction" ? restriction : undefined;
        const label = spendLabel(kind);
        const state = spent ? "used" : blocked ? "blocked" : "ready";
        return <button key={kind} type="button" className={styles.mark} data-state={state} aria-pressed={spent} title={blocked}
          aria-label={`${label} ${state}${allowance > 1 || count > allowance ? `, ${count} of ${allowance}` : ""}`}
          disabled={!mayMark || pending || !!marking || uses.locked || targets?.paused || (!!blocked && !spent)}
          onClick={event => {
            // The second press of a double-click would set the mark back.
            if (event.detail > 1 || !actions) return;
            const mark = flipSpend(encounter, member, kind);
            setPending(true);
            void (targets ? targets.mark(mark) : actions.combat.setSpend(mark)).finally(() => setPending(false));
          }}>
          {label}{allowance > 1 && count > 0 && <small> {count} of {allowance}</small>}
        </button>;
      })}
      {recovering && (marking.failed
        ? <button type="button" className={styles.mark} onClick={targets?.reread}>Read the board again</button>
        : <span role="status">No answer. Reading the board again…</span>)}
    </div>
  );
}
