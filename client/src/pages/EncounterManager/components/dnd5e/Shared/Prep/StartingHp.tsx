import { useState } from "react";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { Button } from "src/components/Button/Button.js";
import { InlineConfirm } from "../DnD5eEntityRow/InlineConfirm.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { changedChoices } from "./openingChoices.js";
import type { useStartFlow } from "./useStartFlow.js";
import styles from "./PrepWorkspace.module.css";

type Hp = ReturnType<typeof useStartFlow>["hp"];

/** Optional, folded until asked for. Nothing here reaches a sheet before Start. */
export function StartingHp({ encounter, hp, disabled }: { encounter: DnD5eEncounter; hp: Hp; disabled: boolean }) {
  const { open, toggle, review, reading, choices } = hp;
  const names = new Map(encounter.entities.map(member => [member.instanceId, memberLabel(member, true)]));
  const changed = changedChoices(choices);
  const summary = changed.length
    ? `${changed.length} changed: ${changed.map(id => {
      const choice = choices.byPc.get(id)!.hp;
      return `${names.get(id) ?? id} → ${choice === "full" ? "full" : choice}`;
    }).join(", ")}`
    : "Carried HP";
  return <section aria-label="Starting HP" className={styles.hpPanel}>
    <div className={styles.hpHeader}>
      <Button size="sm" aria-expanded={open} onClick={toggle}>Starting HP</Button>
      {!open && <small>{summary}</small>}
    </div>
    {open && <>
      {reading === "failed" && <p role="alert">Could not read the party. Your choices are kept. <Button size="sm" onClick={hp.reread}>Retry</Button></p>}
      {hp.notes.map(note => <p key={note} role="status">{note}</p>)}
      {reading === "reading" && <p role="status">Reading the party…</p>}
      {review && <>
        <div className={styles.row}>
          <Button size="sm" disabled={disabled || !review.party.length} onClick={hp.setAll}>Set all to full HP</Button>
          <small>Players keep their sheet's HP unless you choose. Start applies these once.</small>
        </div>
        {review.unavailable.length > 0 && <p role="status">
          {review.unavailable.map(id => names.get(id) ?? `PC ${id}`).join(", ")} cannot take a choice: another fight holds them.
        </p>}
        {!review.party.length && <p>No party PCs open this fight.</p>}
        {review.party.map(({ instanceId, reviewed }) => {
          const name = names.get(instanceId) ?? `PC ${instanceId}`;
          const choice = choices.byPc.get(instanceId)?.hp;
          return <PcChoice key={instanceId} name={name} reviewed={reviewed} choice={choice} disabled={disabled}
            onFull={() => hp.pick(instanceId, "full")} onExact={value => hp.pick(instanceId, value)}
            onUndo={() => hp.pick(instanceId, undefined)} />;
        })}
      </>}
    </>}
  </section>;
}

function PcChoice({ name, reviewed, choice, disabled, onFull, onExact, onUndo }: {
  name: string; reviewed: { currentHp: number; maxHp: number; tempHp: number };
  choice: number | "full" | "keep" | undefined; disabled: boolean;
  onFull: () => void; onExact: (value: number) => void; onUndo: () => void;
}) {
  const [text, setText] = useState<string>();
  const [zero, setZero] = useState(false);
  const start = choice === "full" ? reviewed.maxHp : typeof choice === "number" ? choice : reviewed.currentHp;
  const typed = text ?? String(start);
  const value = /^\d+$/.test(typed.trim()) ? Number(typed) : null;
  const invalid = value === null || value > reviewed.maxHp;
  const changed = choice !== undefined && choice !== "keep";
  return <div className={styles.pc}>
    <strong>{name}</strong>
    <span>{reviewed.currentHp}/{reviewed.maxHp}{reviewed.tempHp > 0 && ` +${reviewed.tempHp} temp`}</span>
    <Button size="sm" disabled={disabled} onClick={() => { setText(undefined); onFull(); }} aria-label={`Full HP for ${name}`}>Full</Button>
    <input type="text" inputMode="numeric" aria-label={`Starting HP for ${name}`} value={typed} aria-invalid={invalid || undefined}
      disabled={disabled} onChange={event => setText(event.target.value)}
      onBlur={() => {
        if (text !== undefined && value !== null && !invalid && value !== start) {
          if (value === 0 && reviewed.currentHp > 0) setZero(true);
          else onExact(value);
        }
        setText(undefined);
      }}
      onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} />
    {zero && <InlineConfirm label="Start at 0 HP?" confirmLabel={`Confirm ${name} starts at 0 HP`} cancelLabel="Cancel"
      onConfirm={() => { setZero(false); onExact(0); }} onCancel={() => setZero(false)} />}
    {changed && <Button size="sm" disabled={disabled} onClick={() => { setText(undefined); onUndo(); }}
      aria-label={`Undo starting HP for ${name}`}>Undo</Button>}
  </div>;
}
