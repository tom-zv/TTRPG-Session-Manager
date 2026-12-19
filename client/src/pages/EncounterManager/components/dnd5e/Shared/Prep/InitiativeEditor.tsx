import { useState } from "react";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { expandedOrder, turnSlots } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import styles from "./Prep.module.css";

interface Props {
  encounter: DnD5eEncounter;
  actions: DnD5eEncounterActions;
  disabled: boolean;
  /** Whether the last request got no answer, which a refusal does not mean. */
  unanswered?: () => boolean;
}

export function InitiativeEditor({ encounter, actions, disabled, unanswered }: Props) {
  const [open, setOpen] = useState(false);
  const [warning, setWarning] = useState<number>();
  const board = rosterState({ ...encounter, entityStates: encounter.entities });
  const slots = turnSlots(board);
  const members = new Map(board.entityStates.map(member => [member.instanceId, member]));
  const missing = slots.filter(slot => !members.get(slot.memberIds[0])?.initiativeEntered);
  const pcs = new Set(encounter.entities.filter(member => member.role === "pc").map(member => member.instanceId));
  const canRollMissing = board.entityStates.some(member => {
    if (member.inGrave || member.initiativeEntered) return false;
    const group = board.roster.groups.find(entry => entry.memberIds.includes(member.instanceId));
    return !(group?.memberIds ?? [member.instanceId]).some(id => pcs.has(id));
  });
  return <>
    <button type="button" className="btn btn-secondary" disabled={disabled || (!slots.length && !canRollMissing)}
      onClick={() => setOpen(true)}>Initiative{missing.length ? ` · ${missing.length} missing` : ""}</button>
    <Dialog isOpen={open} title="Initiative & ties" onClose={() => setOpen(false)}>
      <SlotList key={board.version} canRollMissing={canRollMissing} encounter={encounter} actions={actions} disabled={disabled}
        unanswered={unanswered} />
    </Dialog>
    <button type="button" className="btn btn-primary" disabled={disabled || !slots.length}
      title={slots.length ? "Begin round 1 with the current initiative order" : "Add at least one entity before starting combat"}
      onClick={() => missing.length ? setWarning(board.version) : actions.global.startCombat()}>Start combat</button>
    <ConfirmDialog isOpen={!disabled && warning === board.version} title="Missing initiative"
      message={`${missing.length} turn(s) still have no initiative. Start with the current order?`}
      confirmLabel="Start anyway" onCancel={() => setWarning(undefined)}
      onConfirm={() => { setWarning(undefined); actions.global.startCombat(); }} />
  </>;
}

function SlotList({ encounter, actions, disabled, canRollMissing, unanswered }: Props & { canRollMissing: boolean }) {
  const board = rosterState({ ...encounter, entityStates: encounter.entities });
  const slots = turnSlots(board);
  const members = new Map(encounter.entities.map(member => [member.instanceId, member]));
  const [drag, setDrag] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<"refused" | "unanswered">();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const send = async (apply: () => Promise<boolean>) => {
    if (disabled || busy) return;
    setBusy(true);
    setFailed(undefined);
    if (!await apply()) setFailed(unanswered?.() ? "unanswered" : "refused");
    setBusy(false);
  };
  const move = (from: number, to: number) => {
    if (from === to || slots[from]?.initiative !== slots[to]?.initiative) return;
    const ordered = [...slots];
    ordered.splice(from, 1);
    ordered.splice(to, 0, slots[from]);
    void send(() => actions.roster.apply(board.version, { type: "order", initiativeOrder: expandedOrder(ordered) }));
  };
  return <fieldset className={styles.stack} disabled={disabled || busy}>
    <div className={styles.row}>
      <button className="btn btn-secondary" type="button" onClick={() => send(() => actions.prep.rollMissing(board))}
        disabled={!canRollMissing}>Roll missing NPCs</button>
      <small>Includes reserves. Drag tied turns or use the arrows. Save one change at a time.</small>
    </div>
    {failed && <p role="alert">{failed === "unanswered" ? NO_ANSWER_NOTICE
      : "Change refused. Review your entry or enter initiative manually."}</p>}
    {slots.map((slot, i) => {
      const instanceId = slot.memberIds[0];
      const member = members.get(instanceId)!;
      const group = board.roster.groups.find(g => slot.id === `group:${g.id}`);
      const label = group?.name ?? member.privateLabel ?? member.displayName ?? member.name;
      const roller = members.get(group?.rollerId ?? instanceId);
      const original = (group ?? member).initiativeEntered ? String(slot.initiative) : "";
      const value = drafts[slot.id] ?? original;
      return <form className={styles.slot} key={slot.id}
        onDragOverCapture={e => { if (drag !== undefined && slots[drag]?.initiative === slot.initiative) e.preventDefault(); }}
        onDropCapture={e => { e.preventDefault(); if (drag !== undefined) move(drag, i); setDrag(undefined); }}
        onSubmit={e => {
          e.preventDefault();
          if (value !== original) void send(() => actions.roster.apply(board.version, {
            type: "initiative", instanceId, initiative: value === "" ? null : Number(value),
          }));
        }}>
        <span draggable onDragStartCapture={() => setDrag(i)} onDragEndCapture={() => setDrag(undefined)}
          title={label}>{label}</span>
        <input type="number" step="any" placeholder="Missing" aria-label={`Initiative for ${label}`}
          value={value} onChange={e => setDrafts({ ...drafts, [slot.id]: e.target.value })} />
        <button className="btn btn-primary" disabled={value === original}>Save</button>
        <button className="btn btn-secondary" type="button" disabled={!roller || roller.role === "pc"}
          onClick={() => send(() => actions.prep.reroll(board.version, instanceId))}>Reroll</button>
        {[-1, 1].map(delta => <button key={delta} type="button" className="btn btn-secondary"
          aria-label={`Move ${label} ${delta < 0 ? "earlier" : "later"} in tie`}
          disabled={slots[i + delta]?.initiative !== slot.initiative}
          onClick={() => move(i, i + delta)}>{delta < 0 ? "↑" : "↓"}</button>)}
      </form>;
    })}
  </fieldset>;
}
