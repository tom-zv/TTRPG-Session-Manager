import { useState } from "react";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { SlotId } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { sharedTurn } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { rosterSlots } from "../../Shared/GroupRow.js";
import type { SharingBoard } from "../../Shared/Menus/sharedTurns.js";
import { memberDetails, scoresOf, tellApart } from "../../Shared/turnText.js";
import { DraftDoubt, useBoardDraft, type Doubt } from "../../Shared/useBoardDraft.js";
import { memberLabel } from "../../Shared/Effects/useEffectPicker.js";
import { doubtText, placement, placementHolds, sameSource, sourceChange, sourceOf, type Placement, type Source } from "./placement.js";
import { hpText, MemberPicks, TurnRow } from "./ReserveParts.js";
import styles from "./Reserves.module.css";

type Apply = (version: number, command: RosterRequest) => Promise<boolean>;
/** The turn being moved, as it was opened. */
interface Editing { source: Source; members: DnD5eEntity[]; name: string; index: number; attempt: number; picks: number[]; told?: string }

/** Preparation only: takes turns, or some members of one, off the opening roster. */
export function MoveToReserves({ board, disabled, apply, moved }: {
  board: SharingBoard;
  disabled: boolean;
  apply: Apply;
  moved: (memberIds: number[], title: string) => void;
}) {
  const [editing, setEditing] = useState<Editing>();
  const [told, setTold] = useState<string>();
  const slots = rosterSlots(board.encounter.entities.filter(member => !member.inGrave && !member.inReserve), board.state.roster.groups)
    .map(slot => ({ ...slot, id: (slot.group ? `group:${slot.group.id}` : `actor:${slot.members[0].instanceId}`) as SlotId }));
  const names = tellApart(slots, ({ id, members }) => sharedTurn(board.state.roster.groups, id)?.name ?? memberLabel(members[0], true),
    ...memberDetails<(typeof slots)[number]>(slot => slot.members));
  const rows = slots.map(slot => ({ id: slot.id, name: names.get(slot)!, members: slot.members, source: openingSource(board, slot.id, slot.members) }));
  // A turn that left while its answer is out keeps its row until the answer is in.
  const listed = editing && !rows.some(row => row.id === editing.source.id) ? rows.toSpliced(editing.index, 0, { ...editing, id: editing.source.id }) : rows;
  return <>
    {told && <p role="alert" className={styles.note}>{told}</p>}
    {!listed.length && <p className={styles.empty}>The opening roster is empty.</p>}
    {listed.map(({ id, name, members, source }, index) => {
      const [first] = members;
      const scores = scoresOf(board.state, first.instanceId);
      const mine = editing?.source.id === id ? editing : undefined;
      return <TurnRow key={id} id={id} name={name} members={members} open={!!mine} toggle={() => {
        setTold(undefined);
        setEditing(mine ? undefined : { source, members, name, index, attempt: 0, picks: members.map(member => member.instanceId) });
      }}
        about={sharedTurn(board.state.roster.groups, id) ? `${members.length} ${members.length === 1 ? "creature" : "creatures"} · Shared turn` : [first.role === "pc" && "PC", hpText(first), first.hidden && "Hidden"].filter(Boolean).join(" · ")}
        seen="Opening" score={scores.some(score => score !== "—") ? `Initiative ${scores.join(" and ")}` : "—"}>
        {mine && <MoveEditor key={mine.attempt} board={board} opened={mine} offline={disabled} apply={apply} moved={moved}
          now={rows.find(row => row.id === id)?.source} cancel={() => setEditing(undefined)}
          startOver={(doubt, picks) => {
            const left = rows.find(row => row.id === id);
            const text = doubtText(board, doubt, picks, left && sourceChange(mine.source, left.source, picks));
            setEditing(left && { ...mine, ...left, attempt: mine.attempt + 1, told: text,
              picks: picks.filter(pick => left.members.some(member => member.instanceId === pick)) });
            if (!left) setTold(`${name}: ${text}`);
          }} />}
      </TurnRow>;
    })}
    <div className={styles.tail}>
      <span>HP, initiative and visibility are kept.</span>
    </div>
  </>;
}

function openingSource({ state }: SharingBoard, id: SlotId, members: readonly DnD5eEntity[]): Source {
  const rows = state.entityStates.filter(row => members.some(member => member.instanceId === row.instanceId));
  const second = state.roster.extraTurns?.find(turn => turn.instanceId === rows[0]?.instanceId);
  return sourceOf(state, { id, members: rows, scores: [rows[0], second].flatMap(turn => turn ? [turn.initiativeEntered ? turn.initiative : null] : []) });
}

/** Who of one turn leaves the opening roster. Only those chosen here ever move. */
function MoveEditor({ board, opened, now, offline, apply, moved, startOver, cancel }: {
  board: SharingBoard; opened: Editing; now: Source | undefined; offline: boolean; apply: Apply;
  moved: (memberIds: number[], title: string) => void; startOver: (doubt: Doubt, picks: number[]) => void; cancel: () => void;
}) {
  const { members, name, source } = opened;
  const [picks, setPicks] = useState(opened.picks);
  const stay = members.length - picks.length;
  const numbers = stay ? ` ${members.filter(member => picks.includes(member.instanceId)).map(member => board.numberOf(member) || board.nameOf(member)).join(", ")}` : "";
  const send = useBoardDraft<SharingBoard, Placement>({
    board, offline, holds: placementHolds, moved: !sameSource(source, now), apply: (version, [{ command }]) => apply(version, command),
    // Everything it depends on is in the source.
    outcome: () => null, startOver: doubt => startOver(doubt, picks), done: () => moved(picks, name + numbers),
  });
  const busy = send.out || send.offline;
  return <form className={styles.panel} onSubmit={event => {
    event.preventDefault();
    const request = picks.length ? placement(board, { type: "park", memberIds: picks }) : null;
    if (request && !send.held) void send.send([request]);
  }}>
    <MemberPicks board={board} members={members} ids={picks} label="Move from the opening roster" disabled={busy}
      state={(member, chosen) => [hpText(member), member.hidden && "Hidden", !chosen && "Stays"].filter(Boolean).join(" · ")}
      toggle={id => {
        setPicks(picks.includes(id) ? picks.filter(other => other !== id) : [...picks, id]);
        send.edited();
      }} />
    <DraftDoubt draft={send} told={opened.told} />
    <div className={styles.summary}>
      <div aria-live="polite"><small>{picks.length ? `${picks.length} moving${stay ? ` · ${stay} staying` : ""}` : "Choose who moves."}</small></div>
      <button type="button" className={styles.quiet} onClick={event => {
        const row = event.currentTarget.closest("section")?.querySelector("button");
        cancel();
        row?.focus({ preventScroll: true });
      }}>Cancel</button>
      <button type="submit" className={styles.primary} disabled={!picks.length || busy || send.paused}>{picks.length > 1 ? `Move ${picks.length} to reserves` : "Move to reserves"}</button>
    </div>
  </form>;
}
