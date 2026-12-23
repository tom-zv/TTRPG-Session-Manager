import { useState } from "react";
import type { DamageLink } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import type { DamageSettlement, EffectApplication } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { useBoardHeld } from "../BoardHold.js";
import { damageTurns, describe, lastFreeHit, turnText, type DamageTurn } from "./causes.js";
import { damageTimingText, outcomeText } from "./effectText.js";
import type { Board } from "./useEffectPicker.js";
import styles from "./EffectDamage.module.css";

/** Who a recorded hit is credited to, as it was recorded. */
function creditText(board: Board, { outcome }: DamageSettlement) {
  if (outcome.kind !== "hit") return "No hit recorded";
  const { source } = outcome;
  return `Credit · ${source.kind === "combatant" ? describe(board, source.instanceId) : source.kind === "environment" ? "Environment" : source.kind === "group"
    ? board.effects && board.targets?.gm?.options.find(option => option.source.kind === "group" && option.source.groupId === source.groupId)?.label || "Group" : "No source"}`;
}

export const DueTag = () => <span className={styles.tag}>Damage due</span>;

/**
 * The GM's way from an effect to its damage: the turns that asked for it, what each target took, and a hit for whoever
 * is still owed one. Nothing here deals damage by itself.
 */
export function EffectDamage({ board, app, begin, skip }: {
  board: Board; app: EffectApplication; begin: (link: DamageLink, when?: string) => void; skip: (turn: DamageTurn) => void;
}) {
  const held = useBoardHeld();
  const [picked, setPicked] = useState<number>();
  const [results, setResults] = useState<number>();
  const turns = damageTurns(board, app);
  const turn = turns.find(({ due }) => due.id === picked) ?? turns.find(({ open }) => open.length) ?? turns[0];
  const waiting = turns.filter(({ open }) => open.length).length;
  const timing = app.snapshot.damageTiming;
  const caster = typeof app.source === "number" ? describe(board, app.source) : undefined;
  const last = timing ? [] : lastFreeHit(board, app);
  /** The button that opens the hit, or says why it cannot. */
  const apply = (link: DamageLink, label: string, when?: string) => {
    const begun = !!board.targets?.begun(link);
    return <button type="button" className={styles.primary} disabled={held || !begun && board.full}
      onClick={event => { if (event.detail < 2) begin(link, when); }}>{begun ? "Resume damage" : label}</button>;
  };
  const full = (link: DamageLink) => board.full && !board.targets?.begun(link) && <p className={styles.warm}>Two drafts have changes. Finish or cancel one of them first.</p>;
  const listed = (rows: DamageSettlement[]) => rows.map(row => <div key={row.id} className={styles.line}><b>{describe(board, row.instanceId)}</b>
    <span className={styles.good}>{outcomeText(row)}</span></div>);
  const names = (rows: { instanceId: number }[]) => rows.map(({ instanceId }) => describe(board, instanceId)).join(" and ");
  const link = turn && { applicationId: app.id, dueId: turn.due.id };
  const free = { applicationId: app.id, dueId: null };
  return <section className={styles.root} aria-label={`Damage from ${app.snapshot.name}`}>
    {timing && <p className={styles.time}>Damage timing · {damageTimingText(timing, caster)}{waiting > 1 && <small>{waiting} hits due</small>}</p>}
    {turns.length > 1 && turn && <label className={styles.which}>Select hit<select value={turn.due.id} onChange={event => setPicked(Number(event.target.value))}>
      {turns.map(({ due, open }) => <option key={due.id} value={due.id}>{turnText(board, due)} · {open.length ? "Due" : "Done"}</option>)}
    </select></label>}
    {turn && link && <div className={styles.box}>
      <div className={styles.line}><b>{turnText(board, turn.due)}</b>{turn.open.length ? <DueTag /> : <span className={styles.good}>Resolved</span>}</div>
      <div className={styles.list}>
        {listed(turn.settled)}
        {turn.open.map(({ id, instanceId }) => <div key={id} className={styles.line}><b>{describe(board, instanceId)}</b><span className={styles.warm}>Due</span></div>)}
      </div>
      <div className={styles.actions}>
        {turn.open.length > 0 && <>
          {apply(link, turn.settled.length ? `Apply to ${names(turn.open)}` : "Apply damage from this effect…", turnText(board, turn.due))}
          {!board.targets?.begun(link) && <button type="button" className={styles.link} disabled={held} onClick={() => skip(turn)}>No damage this time</button>}
        </>}
        {turn.settled.length > 0 && <button type="button" className={styles.link} aria-expanded={results === turn.due.id}
          onClick={() => setResults(results === turn.due.id ? undefined : turn.due.id)}>{results === turn.due.id ? "Hide result" : "View result"}</button>}
      </div>
      {turn.open.length > 0 && full(link)}
      {results === turn.due.id && turn.settled.map(row => <p key={row.id}>{describe(board, row.instanceId)} · {creditText(board, row)}</p>)}
    </div>}
    {timing && !turn && <p>No damage due yet.</p>}
    {!timing && <p className={styles.time}>No timing</p>}
    {!timing && <div className={styles.box}>
      <b>Manual damage</b>
      <p>Each new hit is entered separately.</p>
      {last.length > 0 && <div className={styles.list}><div className={styles.line}><b>Last hit</b><small>Round {last[0].round}</small></div>
        {last.map(row => <div key={row.id} className={styles.line}><span>{describe(board, row.instanceId)}</span>
          <span><span className={styles.good}>{outcomeText(row)}</span> <small>{creditText(board, row)}</small></span></div>)}</div>}
      <div className={styles.actions}>{apply(free, "Apply damage from this effect…")}</div>
      {full(free)}
    </div>}
  </section>;
}
