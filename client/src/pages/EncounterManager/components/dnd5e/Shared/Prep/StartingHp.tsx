import { useRef, useState } from "react";
import { FiCheckCircle, FiChevronDown, FiCornerUpLeft } from "react-icons/fi";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { Button } from "src/components/Button/Button.js";
import { CreatureMark } from "../DnD5eEntityRow/CreatureMark.js";
import { InlineConfirm } from "../DnD5eEntityRow/InlineConfirm.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { changedChoices } from "./openingChoices.js";
import type { useStartFlow } from "./useStartFlow.js";
import styles from "./StartingHp.module.css";

type Hp = ReturnType<typeof useStartFlow>["hp"];

/** Optional, folded until asked for. Nothing here reaches a sheet before Start. */
export function StartingHp({ encounter, hp, disabled }: { encounter: DnD5eEncounter; hp: Hp; disabled: boolean }) {
  const { open, toggle, review, reading, choices } = hp;
  const members = new Map(encounter.entities.map(member => [member.instanceId, member]));
  const nameOf = (id: number) => {
    const member = members.get(id);
    return member ? memberLabel(member, true) : `PC ${id}`;
  };
  const changed = changedChoices(choices);
  // Undo changes starts every row over, with whatever was typed or asked in it.
  const [resets, setResets] = useState(0);
  const setAll = useRef<HTMLButtonElement>(null);
  const summary = changed.length
    ? `${changed.length} changed: ${changed.map(id => {
      const choice = choices.byPc.get(id)!.hp;
      return `${nameOf(id)} → ${choice === "full" ? "full" : choice}`;
    }).join(", ")}`
    : "Carried HP";
  return <section aria-label="Starting HP" className={styles.panel}>
    <div className={styles.header}>
      <Button size="sm" className={styles.control} aria-expanded={open} onClick={toggle}>
        Starting HP <FiChevronDown aria-hidden="true" />
      </Button>
    </div>
    {!open && <p className={`${styles.group} ${styles.folded}`}>{summary}</p>}
    {open && <div className={styles.group}>
      {reading === "failed" && <p role="alert" className={styles.message}>Could not read the party. Your choices are kept. <Button size="sm" className={styles.control} onClick={hp.reread}>Retry</Button></p>}
      {hp.notes.map(note => <p key={note} role="status" className={styles.message}>{note}</p>)}
      {reading === "reading" && <p role="status" className={styles.message}>Reading the party…</p>}
      {review && <>
        <div className={styles.line}>
          <b>Opening PCs</b>
          <div className={styles.tools}>
            <Button size="sm" variant="ghost" className={styles.link} disabled={disabled || !changed.length} onClick={() => {
              hp.clear();
              setResets(count => count + 1);
              setAll.current?.focus();
            }}>Undo changes</Button>
            <Button ref={setAll} size="sm" className={`${styles.control} ${styles.all}`} disabled={disabled || !review.party.length} onClick={hp.setAll}>Set all to full HP</Button>
          </div>
        </div>
        {review.unavailable.length > 0 && <p role="status" className={styles.message}>
          {review.unavailable.map(nameOf).join(", ")} cannot take a choice: another fight holds them.
        </p>}
        {!review.party.length && <p className={styles.message}>No party PCs open this fight.</p>}
        {review.party.length > 0 && <div className={styles.columns} aria-hidden="true">
          <span>Character</span><span className={styles.old}>Carried</span><span>Start at</span><span />
        </div>}
        {review.party.map(({ instanceId, reviewed }) => {
          const member = members.get(instanceId);
          const choice = choices.byPc.get(instanceId)?.hp;
          return <PcChoice key={`${instanceId}/${resets}`} name={nameOf(instanceId)} iconKey={member?.iconKey} reviewed={reviewed} choice={choice} disabled={disabled}
            onFull={() => hp.pick(instanceId, "full")} onExact={value => hp.pick(instanceId, value)}
            onUndo={() => hp.pick(instanceId, undefined)} />;
        })}
        <p className={styles.scope}><FiCheckCircle aria-hidden="true" />Players keep their sheet's HP unless you choose. Start applies these once.</p>
      </>}
    </div>}
  </section>;
}

function PcChoice({ name, iconKey, reviewed, choice, disabled, onFull, onExact, onUndo }: {
  name: string; iconKey?: string; reviewed: { currentHp: number; fullHp: number; tempHp: number };
  choice: number | "full" | "keep" | undefined; disabled: boolean;
  onFull: () => void; onExact: (value: number) => void; onUndo: () => void;
}) {
  const [text, setText] = useState<string>();
  const [zero, setZero] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const drop = () => { setText(undefined); setZero(false); };
  const start = choice === "full" ? reviewed.fullHp : typeof choice === "number" ? choice : reviewed.currentHp;
  const typed = text ?? String(start);
  const value = /^\d+$/.test(typed.trim()) ? Number(typed) : null;
  const invalid = value === null || value > reviewed.fullHp;
  const changed = choice !== undefined && choice !== "keep";
  return <div className={styles.pc} data-changed={(!invalid && value !== reviewed.currentHp) || undefined}>
    <div className={styles.who}>
      <CreatureMark iconKey={iconKey} affiliation="party" />
      <div>
        <strong>{name}</strong>
        <small className={styles.from}>Was {reviewed.currentHp} / {reviewed.fullHp}</small>
        {reviewed.tempHp > 0 && <small>+{reviewed.tempHp} temp</small>}
      </div>
    </div>
    <span className={styles.old}>{reviewed.currentHp} / {reviewed.fullHp}</span>
    <div className={styles.cell}>
      <input ref={input} type="text" inputMode="numeric" autoComplete="off" aria-label={`Starting HP for ${name}`} value={typed} aria-invalid={invalid || undefined}
        disabled={disabled} onFocus={event => event.currentTarget.select()} onChange={event => {
          setText(event.target.value);
          // A new number replaces the zero that was asked about.
          setZero(false);
        }}
        onBlur={() => {
          if (text !== undefined && value !== null && !invalid && value !== start) {
            if (value === 0 && reviewed.currentHp > 0) setZero(true);
            else onExact(value);
          }
          setText(undefined);
        }}
        onKeyDown={event => {
          if (event.key !== "Enter") return;
          // Otherwise the same key press would reach the zero question's Cancel, which takes focus on the blur.
          event.preventDefault();
          event.currentTarget.blur();
        }} />
      <span>/ {reviewed.fullHp}</span>
    </div>
    <div className={styles.side}>
      <Button size="sm" className={`${styles.control} ${styles.full}`} disabled={disabled} onClick={() => { drop(); onFull(); }} aria-label={`Full HP for ${name}`}>Full</Button>
      <Button size="sm" variant="ghost" iconOnly icon={<FiCornerUpLeft aria-hidden="true" />} className={`${styles.link} ${styles.undo}`} disabled={disabled || !changed}
        onClick={() => { drop(); onUndo(); input.current?.focus(); }} title="Use carried HP" aria-label={`Undo starting HP for ${name}`} />
    </div>
    {zero && <div className={styles.zero}><InlineConfirm label="Start at 0 HP?" confirmLabel={`Confirm ${name} starts at 0 HP`} cancelLabel="Cancel"
      onConfirm={() => { setZero(false); onExact(0); }} onCancel={() => setZero(false)} /></div>}
  </div>;
}
