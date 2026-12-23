import { useRef, useState } from "react";
import { FiEyeOff } from "react-icons/fi";
import { reserveEntries, type ReserveEntry } from "shared/domain/encounters/dnd5e/combat/reserves.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { SharingBoard } from "../../Shared/Menus/sharedTurns.js";
import { countOf, shownScore } from "../../Shared/turnText.js";
import { DraftDoubt, useBoardDraft, type Doubt } from "../../Shared/useBoardDraft.js";
import {
  labelIn, methodOf, methodsFor, openingDraft, placement, placementHolds, readArrival, sameSource, sourceChange, sourceOf, staysHidden, type Deploy, type Method, type Placement, type Visibility,
} from "./placement.js";
import { hpText, MemberPicks } from "./ReserveParts.js";
import styles from "./Reserves.module.css";

/** What went out, in the words of the board it was sent from. */
export interface Sent { command: Deploy; who: string }

/** `answered` is false when only the board tells that it was saved. */
type Arrived = (sent: Sent, answered: boolean) => void;

interface Props {
  board: SharingBoard;
  /** The waiting turn as it was opened. */
  entry: ReserveEntry;
  /** Who was chosen in the draft this one replaces. */
  picks?: readonly number[];
  name: string;
  offline: boolean;
  told?: string;
  apply: (version: number, command: Deploy) => Promise<boolean>;
  arrived: Arrived;
  startOver: (doubt: Doubt, picks: number[], change?: string) => void;
  cancel: () => void;
}

/** Who of one waiting turn arrives, how players see them and when they first act. Sent once, as one move. */
export function ArrivalEditor({ board, entry: opened, picks, name, offline, told, apply, arrived, startOver, cancel }: Props) {
  const [draft, setDraft] = useState(() => openingDraft(opened, picks));
  // The board moved on and took the chosen priority with it, so the timing has to be looked at again.
  const [cleared, setCleared] = useState(false);
  const live = board.state.phase === "running";
  const entryOn = ({ state }: SharingBoard) => reserveEntries(state).find(other => other.id === opened.id);
  const found = entryOn(board);
  const entry = found ?? opened;
  const [source] = useState(() => sourceOf(board.state, opened));
  const current = readArrival(board, entry, draft);
  const sent = useRef<Sent>(undefined);
  // The board can show the arrival before the answer comes. Until then the text is what was sent.
  const [awaited, setAwaited] = useState(current);
  // A priority belongs to the turn being taken and the last one queued behind it, whatever they are called.
  const queue = ({ state: { roster: { schedule }, turnGeneration } }: SharingBoard) =>
    [schedule.occurrence?.id ?? turnGeneration, schedule.actNext.at(-1)];
  const send = useBoardDraft<SharingBoard, Placement & { command: Deploy }>({
    board, offline, holds: placementHolds, apply: (version, [{ command }]) => apply(version, command),
    outcome: at => [readArrival(at, entryOn(at) ?? opened, draft), draft.insert && queue(at), cleared && at.version],
    moved: !sameSource(source, found && sourceOf(board.state, found)),
    startOver: doubt => startOver(doubt, draft.ids, found && sourceChange(source, sourceOf(board.state, found), draft.ids)),
    done: answered => { if (sent.current) arrived(sent.current, answered); },
  });
  if (send.changed && draft.insert) {
    setDraft({ ...draft, insert: false });
    setCleared(true);
  }
  const reading = send.out ? awaited : current;
  // Who stays behind is counted on the board shown, also while the answer is out.
  const stays = reading.stays === undefined ? 0 : found?.members.filter(row => !draft.ids.includes(row.instanceId)).length ?? 0;
  const edit = (change: Partial<typeof draft>) => {
    setDraft({ ...draft, ...change });
    send.edited();
  };
  const methods = methodsFor(board, entry, draft.ids);
  const method = methodOf(board, entry, draft);
  const members = opened.members.flatMap(row => board.members.get(row.instanceId) ?? []);
  const count = draft.ids.length;
  const several = members.length > 1;
  const rolls = method === "roll";
  const two = entry.scores.length > 1;
  const acting = currentSlot(board.state);
  const busy = send.out || send.offline;
  const accept = () => {
    setCleared(false);
    send.accept();
  };
  return <form className={styles.panel} onSubmit={event => {
    event.preventDefault();
    if (send.changed) return accept();
    if (!reading.command || send.held) return;
    const request = placement(board, reading.command);
    if (!request) return;
    const numbers = members.filter(member => draft.ids.includes(member.instanceId)).map(member => board.numberOf(member) || board.nameOf(member)).join(", ");
    sent.current = { command: reading.command, who: count < members.length && !name.endsWith(numbers) ? `${name} ${numbers}` : name };
    setAwaited(reading);
    void send.send([{ ...request, command: reading.command }]);
  }}>
    <MemberPicks board={board} members={members} ids={draft.ids} label="Choose which members arrive" disabled={busy}
      state={(member, chosen) => {
        const hidden = chosen ? staysHidden(draft.visibility, member) : false;
        return <>{hpText(member)} {!chosen ? "· Stays" : hidden ? <><FiEyeOff aria-hidden="true" /> Hidden</> : "· Visible"}</>;
      }}
      // An insert was meant for the members it was chosen with.
      toggle={id => edit({ insert: false, ids: draft.ids.includes(id) ? draft.ids.filter(other => other !== id) : [...draft.ids, id] })} />
    <div className={styles.bar}>
      {methods.length ? <div className={styles.field}>
        <label htmlFor={`method-${entry.id}`}>Initiative</label>
        <span className={styles.choice}>
          {two && <strong className={styles.fixed}>{entry.scores.map(shownScore).join(" and ")}</strong>}
          <select id={`method-${entry.id}`} value={method} disabled={busy} onChange={event => edit({ method: event.target.value as Method })}>
            {methods.map(method => <option key={method} value={method}>{method === "enter" ? "Total" : method === "blank" ? "Leave blank" : live ? "Roll on deploy" : "Roll now"}</option>)}
          </select>
          {method === "enter" && <input type="text" inputMode="decimal" autoComplete="off" aria-label="Initiative total" value={draft.text} disabled={busy}
            aria-invalid={!reading.command && reading.title === "Enter an initiative total" || undefined}
            onChange={event => edit({ text: event.target.value })} />}
        </span>
      </div> : <div className={styles.field}><span>Initiative</span><strong className={styles.fixed}>{entry.scores.map(shownScore).join(" and ")}</strong></div>}
      <label className={styles.field}>{live ? "Player board" : "Visibility at start"}
        <select value={draft.visibility} disabled={busy} onChange={event => edit({ visibility: event.target.value as Visibility })}>
          <option value="keep">As prepared</option>
          <option value="show">{several ? "Show selected" : "Visible"}</option>
          <option value="hide">{several ? "Hide selected" : "Hidden"}</option>
        </select>
      </label>
    </div>
    <div className={styles.preview}>
      <div aria-live="polite"><strong>{reading.title}</strong><small>{reading.why}</small></div>
      {reading.after && !send.changed && <label className={styles.toggle}>
        <input type="checkbox" checked={draft.insert} disabled={busy} onChange={event => edit({ insert: event.target.checked })} />
        {board.state.roster.schedule.actNext.length ? `Act after ${reading.after}` : "Act next"}
      </label>}
    </div>
    {send.changed && <p role="alert" className={styles.stale}>
      {live && acting ? `The board changed. ${labelIn(board, board.state, acting)} is acting at ${countOf(board.state, acting)}. Check the new timing.` : "The board changed. Check what arrives."}
      {cleared && " Act next was turned off. Choose it again if you still want it."}
    </p>}
    <DraftDoubt draft={{ ...send, changed: false }} told={told} />
    <div className={styles.summary}>
      <div aria-live="polite"><strong>{reading.shown}</strong><small>{[stays > 0 && `${stays} ${stays === 1 ? "stays" : "stay"} in reserve`, reading.rest].filter(Boolean).join(" · ")}</small></div>
      <button type="button" className={styles.quiet} onClick={cancel}>Cancel</button>
      <button type="submit" className={styles.primary} disabled={busy || send.paused || !send.changed && !reading.command}>
        {send.changed ? "Review timing" : live ? `${rolls ? "Roll & deploy" : "Deploy"} ${count || ""}` : `${rolls ? "Roll & add" : "Add"} ${count || ""} to opening`}
      </button>
    </div>
  </form>;
}
