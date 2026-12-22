import type { ReactNode } from "react";
import { FiClock } from "react-icons/fi";
import type { ModifierOption, SharedScore } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { CreatureMark } from "../DnD5eEntityRow/CreatureMark.js";
import { alike, extraLabel, isShared, modifierName, showScore, turnName, type PrepTurn, type SharingBoard, type TurnTiming } from "./sharedTurns.js";
import styles from "./SharedTurnDialog.module.css";

export function Heading({ kicker, title, children }: { kicker: string; title: string; children: ReactNode }) {
  return <div className={styles.top}>
    <div><div className={styles.kicker}>{kicker}</div><h2 className={styles.title}>{title}</h2></div>
    <div className={styles.turns}>{children}</div>
  </div>;
}

/** When the moved members act, or why nothing can change now. */
export function Timing({ timing }: { timing: TurnTiming }) {
  return <div className={styles.forecast} data-blocked={timing.blocked || undefined} role="status">
    <FiClock aria-hidden="true" />
    <div><strong>{timing.title}</strong><p>{timing.reason}</p></div>
  </div>;
}

export function Person({ member, name, from }: { member: DnD5eEntity; name: string; from?: string }) {
  const label = extraLabel(member);
  return <span className={styles.person}>
    <CreatureMark iconKey={member.iconKey} affiliation={member.affiliation ?? member.role} />
    <span>{name}</span>
    {label && <em>{label}</em>}
    {from && <em>leaves {from}</em>}
  </span>;
}

/** One option per creature whose bonus differs. It decides future rolls and nothing about who attacks. */
export function ModifierChoice({ options, value, onChange }: { options: ModifierOption[]; value: number | undefined; onChange: (templateId: number) => void }) {
  return <fieldset className={styles.scores}>
    <legend>Initiative modifier</legend>
    <div className={styles.choices}>
      {options.map(option => <label key={option.templateId}>
        <input type="radio" name="modifier" checked={option.templateId === value} onChange={() => onChange(option.templateId)} />
        {modifierName(option)}
      </label>)}
    </div>
  </fieldset>;
}

/** Totals that disagree are never settled for the GM. Null is a deliberate blank, undefined no answer yet. */
export function ScoreChoice({ rule, value, onChange }: { rule: SharedScore; value: number | null | undefined; onChange: (total: number | null) => void }) {
  if (!rule.choices) return null;
  return <fieldset className={styles.scores}>
    <legend>Which initiative should the group keep?</legend>
    <div className={styles.choices}>
      {[...rule.choices, null].map(total => <label key={total ?? "blank"}>
        <input type="radio" name="keep" checked={value === total} onChange={() => onChange(total)} />
        {total ?? "Leave blank"}
      </label>)}
    </div>
  </fieldset>;
}

/** Every turn that results, each with its members and its one total. `pending` still waits for the GM's choice. */
export function Outcome({ board, turns, moving, pending }: { board: SharingBoard; turns: readonly PrepTurn[]; moving: readonly number[]; pending?: number }) {
  const { nameOf, numberOf } = board;
  return <div className={styles.outcome} role="table" aria-label="Resulting turns">
    <div className={`${styles.part} ${styles.head}`} role="row">
      <span role="columnheader">Resulting turns</span><span role="columnheader">Members</span><span role="columnheader">Initiative</span>
    </div>
    {turns.map(turn => <div key={turn.key} className={styles.part} role="row">
      <span role="cell">{isShared(turn) ? turnName(turn) : nameOf(turn.members[0])}</span>
      <span role="cell" className={styles.numbers}>
        {/* Numbers alone say nothing under a group name that is not the creature's. */}
        {isShared(turn) && alike(turn.members) && !turnName(turn).includes(turn.members[0].name) &&
          <span>{turn.members[0].name}</span>}
        {turn.members.map(member =>
        <span key={member.instanceId} data-moving={moving.includes(member.instanceId) || undefined}>
          {alike(turn.members) && numberOf(member) || nameOf(member)}</span>)}</span>
      <span role="cell">{turn.members.some(member => member.instanceId === pending) ? "?" : showScore(turn.score)}</span>
    </div>)}
  </div>;
}

export function Foot({ basis, detail, children }: { basis: string; detail: string; children: ReactNode }) {
  return <div className={styles.foot}>
    <div className={styles.basis} aria-live="polite"><strong>{basis}</strong><span>{detail}</span></div>
    <div className={styles.actions}>{children}</div>
  </div>;
}
