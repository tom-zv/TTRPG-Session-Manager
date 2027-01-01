import { useState } from "react";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { listedCounter, listedSpells } from "shared/domain/encounters/dnd5e/useAction/creatureSpells.js";
import { flipSpend, spendLabel, spendSeen, spendStatus, TURN_KINDS, usedCounters, type SpendMark } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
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
  // Only the GM's board has them. One tap gives one back, as after a rest or a recharge.
  const used = usedCounters(encounter, member);
  const counters = used.length ? listedSpells(member).map(listedCounter) : [];
  const locked = !mayMark || pending || !!marking || uses.locked || targets?.paused;
  const send = (mark: SpendMark) => {
    setPending(true);
    void (targets ? targets.mark(mark) : actions!.combat.setSpend(mark)).finally(() => setPending(false));
  };
  return <>
    <div role="group" aria-label="This turn" className={styles.marks}>
      {TURN_KINDS.map(kind => {
        const { count, allowance, spent } = spendStatus(encounter, member, kind);
        const blocked = kind === "reaction" ? restriction : undefined;
        const label = spendLabel(kind);
        const state = spent ? "used" : blocked ? "blocked" : "ready";
        return <button key={kind} type="button" className={styles.mark} data-state={state} aria-pressed={spent} title={blocked}
          aria-label={`${label} ${state}${allowance > 1 || count > allowance ? `, ${count} of ${allowance}` : ""}`}
          disabled={locked || (!!blocked && !spent)}
          onClick={event => {
            // The second press of a double-click would set the mark back.
            if (event.detail > 1 || !actions) return;
            send(flipSpend(encounter, member, kind));
          }}>
          {label}{allowance > 1 && count > 0 && <small> {count} of {allowance}</small>}
        </button>;
      })}
      {recovering && (marking.failed
        ? <button type="button" className={styles.mark} onClick={targets?.reread}>Read the board again</button>
        : <span role="status">No answer. Reading the board again…</span>)}
    </div>
    {used.length > 0 && <div role="group" aria-label="Used from the stat block" className={styles.marks}>
      {used.map(({ kind, count }) => {
        const total = counters.find(counter => counter?.kind === kind)?.capacity;
        const amount = total === undefined ? count : `${count} of ${total}`;
        return <button key={kind} type="button" className={styles.mark} disabled={locked}
          aria-label={`Give back ${spendLabel(kind)}, ${amount} used`} title="Give one back"
          onClick={event => { if (event.detail < 2 && actions) send({ targetId: member.instanceId, kind, used: false, seen: spendSeen(encounter, member, kind) }); }}>
          {spendLabel(kind)}<small> {amount} used</small></button>;
      })}
    </div>}
  </>;
}
