import { useEffect, useRef, useState } from "react";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { SlotId } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { openingTurns, resetTie, slotDexterity, tieRuns } from "shared/domain/encounters/dnd5e/combat/openingOrder.js";
import { turnSlots } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { useOutsidePress } from "src/hooks/useOutsidePress.js";
import type { Facts } from "./PrepRoster.js";
import type { useInitiativeEntry } from "./useInitiativeEntry.js";
import { shownScore, turnLabel, turnParts } from "../turnText.js";
import styles from "./RoundOrder.module.css";
import { useBoardHeld } from "../BoardHold.js";

interface Props {
  encounter: DnD5eEncounter;
  facts: Facts | undefined;
  entry: ReturnType<typeof useInitiativeEntry>;
  disabled: boolean;
}

/** The six dots of the study's grip. */
const Grip = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5h.1M16 5h.1M8 12h.1M16 12h.1M8 19h.1M16 19h.1" /></svg>;

/** Round 1 as Start would deal it. Only turns tied on an entered total can move, each as a whole position:
 * by dragging, with the arrow keys on the grip, or from the two choices the grip opens. */
export function RoundOrder({ encounter, facts, entry, disabled }: Props) {
  const board = rosterState({ ...encounter, entityStates: encounter.entities });
  const turns = openingTurns(board);
  const runs = tieRuns(turns);
  const [dragged, setDragged] = useState<SlotId>();
  const [over, setOver] = useState<SlotId>();
  const [open, setOpen] = useState<SlotId>();
  const list = useRef<HTMLOListElement>(null);
  const options = useRef<HTMLLIElement>(null);
  // The grip that moved keeps focus where the accepted order puts it, so a second press moves the same turn.
  const [moved, setMoved] = useState<SlotId>();
  const grip = (id: SlotId) => list.current?.querySelector<HTMLElement>(`[data-grip="${id}"]`);
  useEffect(() => {
    if (!moved) return;
    grip(moved)?.focus({ preventScroll: true });
    setMoved(undefined);
  }, [moved, encounter.version]);
  useOutsidePress([options], target => {
    // A press on a grip is that grip's own choice to open or close.
    if (!(target instanceof Element && target.closest("[data-grip]"))) setOpen(undefined);
  }, open !== undefined);
  const held = useBoardHeld();
  const locked = disabled || held || entry.busy;
  const move = (id: SlotId, delta: number) => {
    if (locked || !delta) return;
    setOpen(undefined);
    void entry.move(id, delta).then(() => setMoved(id));
  };
  if (!turns.length) return <p className={styles.note}>Reserves enter the order on deployment.</p>;

  const stored = turnSlots(board).map(slot => slot.id);
  const manual = facts ? runs.filter(run => resetTie(board, run[0].slot.id, facts)?.some((id, index) => id !== stored[index])) : [];
  return <>
    <ol ref={list} className={styles.order} aria-label="Round 1 order">
      {turns.flatMap(({ slot, entered }) => {
        const run = runs.find(items => items.some(turn => turn.slot.id === slot.id));
        const at = run?.findIndex(turn => turn.slot.id === slot.id) ?? -1;
        const label = turnLabel(board.roster.groups, encounter.entities, slot.id, slot.memberIds);
        const { name, tag } = turnParts(board.roster.groups, encounter.entities, slot.id, slot.memberIds);
        const tied = !!run && !!dragged && dragged !== slot.id && run.some(turn => turn.slot.id === dragged);
        const row = <li key={slot.id} className={styles.slot} data-blank={!entered || undefined} data-tied={run ? true : undefined}
          data-first={at === 0 || undefined} data-last={(run && at === run.length - 1) || undefined} data-over={over === slot.id || undefined}
          draggable={!!run && !locked}
          onDragStart={event => {
            event.dataTransfer.setData("text/plain", label);
            event.dataTransfer.effectAllowed = "move";
            setOpen(undefined);
            setDragged(slot.id);
          }}
          onDragEnd={() => { setDragged(undefined); setOver(undefined); }}
          onDragOver={event => { if (tied) { event.preventDefault(); setOver(slot.id); } }}
          onDragLeave={() => setOver(current => current === slot.id ? undefined : current)}
          onDrop={event => {
            if (!tied) return;
            event.preventDefault();
            move(dragged, at - run.findIndex(turn => turn.slot.id === dragged));
            setDragged(undefined);
            setOver(undefined);
          }}>
          <span className={styles.value}>{entered ? shownScore(slot.initiative) : "—"}</span>
          <span className={styles.name}>{name}{tag && <small>{tag}</small>}</span>
          {run && <>
            <span className={styles.dex}>DEX {(facts && slotDexterity(board, slot, facts)) ?? "—"}</span>
            <button type="button" className={styles.grip} data-grip={slot.id} disabled={disabled} aria-expanded={open === slot.id}
              aria-label={`Reorder ${label} within initiative ${shownScore(slot.initiative)}`} aria-keyshortcuts="ArrowUp ArrowDown"
              title="Drag within the tie, use ↑ or ↓, or click for options"
              onClick={() => setOpen(open === slot.id ? undefined : slot.id)}
              onKeyDown={event => {
                if (event.key === "Escape" && open === slot.id) {
                  event.preventDefault();
                  event.stopPropagation();
                  setOpen(undefined);
                }
                if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                event.preventDefault();
                const delta = event.key === "ArrowUp" ? -1 : 1;
                if (run[at + delta]) move(slot.id, delta);
              }}><Grip /></button>
          </>}
        </li>;
        return open !== slot.id || !run ? [row] : [row, <li key={`${slot.id}/options`} ref={options} className={styles.options}
          onKeyDown={event => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(undefined);
            grip(slot.id)?.focus();
          }}>
          {([-1, 1] as const).filter(delta => run[at + delta]).map(delta => <button key={delta} type="button" disabled={locked}
            onClick={() => move(slot.id, delta)}>{delta < 0 ? "Move earlier" : "Move later"}</button>)}
        </li>];
      })}
    </ol>
    <div className={styles.note}>
      {manual.map(run => <span key={run[0].slot.id}>Manual order at {shownScore(run[0].slot.initiative)}
        <button type="button" disabled={locked} aria-label={`Restore Dexterity order at ${shownScore(run[0].slot.initiative)}`}
          onClick={() => void entry.useDexterity(run[0].slot.id).then(() => setMoved(run[0].slot.id))}>Use DEX</button></span>)}
      {runs.length > 0 && <span><b>Higher DEX first</b> · Drag within a tie.</span>}
      {turns.some(turn => !turn.entered) && <span>Blanks go after all entered scores.</span>}
    </div>
  </>;
}
