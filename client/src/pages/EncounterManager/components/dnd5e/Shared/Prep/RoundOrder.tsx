import { useState } from "react";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { openingTurns, slotDexterity, tieRuns } from "shared/domain/encounters/dnd5e/combat/openingOrder.js";
import { Button } from "src/components/Button/Button.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import type { Facts } from "./PrepRoster.js";
import type { useInitiativeEntry } from "./useInitiativeEntry.js";
import styles from "./PrepWorkspace.module.css";

interface Props {
  encounter: DnD5eEncounter;
  facts: Facts | undefined;
  entry: ReturnType<typeof useInitiativeEntry>;
  disabled: boolean;
}

/** Round 1 as Start would deal it. Only turns tied on an entered total can move. */
export function RoundOrder({ encounter, facts, entry, disabled }: Props) {
  const board = rosterState({ ...encounter, entityStates: encounter.entities });
  const turns = openingTurns(board);
  const runs = tieRuns(turns);
  const [dragged, setDragged] = useState<string>();
  const label = (slotId: string, memberIds: number[]) => {
    const group = board.roster.groups.find(entry => `group:${entry.id}` === slotId);
    const member = encounter.entities.find(item => item.instanceId === memberIds[0]);
    return group?.name ?? (member ? memberLabel(member, true) : slotId);
  };
  if (!turns.length) return <p className={styles.empty}>No opening turns yet.</p>;
  return <ol className={styles.order} aria-label="Round 1 order">
    {turns.map(({ slot, entered }, position) => {
      const run = runs.find(items => items.some(turn => turn.slot.id === slot.id));
      const at = run?.findIndex(turn => turn.slot.id === slot.id) ?? -1;
      const dex = facts ? slotDexterity(board, slot, facts) : null;
      const name = label(slot.id, slot.memberIds);
      return <li key={slot.id} data-tied={run ? true : undefined}
        onDragOver={event => { if (dragged && run?.some(turn => turn.slot.id === dragged)) event.preventDefault(); }}
        onDrop={event => {
          event.preventDefault();
          const from = run?.findIndex(turn => turn.slot.id === dragged) ?? -1;
          if (dragged && from >= 0 && from !== at) void entry.move(dragged, at - from);
          setDragged(undefined);
        }}>
        <span className={styles.position}>{entered ? position + 1 : "—"}</span>
        <strong title={name}>{name}</strong>
        <span className={styles.quiet}>{entered ? slot.initiative : "—"}{dex !== null && ` · DEX ${dex}`}</span>
        {run && <span className={styles.grip}>
          <span draggable aria-hidden="true" title="Drag within this tie" onDragStart={() => setDragged(slot.id)}
            onDragEnd={() => setDragged(undefined)}>⠿</span>
          {([-1, 1] as const).map(delta => <button key={delta} type="button" disabled={disabled || at + delta < 0 || at + delta >= run.length}
            aria-label={`Move ${name} ${delta < 0 ? "earlier" : "later"} in the tie`}
            onClick={() => void entry.move(slot.id, delta)}>{delta < 0 ? "↑" : "↓"}</button>)}
          {at === 0 && <Button size="sm" disabled={disabled} onClick={() => void entry.useDexterity(slot.id)}
            title="Order this tie by Dexterity again">Use DEX</Button>}
        </span>}
      </li>;
    })}
  </ol>;
}
