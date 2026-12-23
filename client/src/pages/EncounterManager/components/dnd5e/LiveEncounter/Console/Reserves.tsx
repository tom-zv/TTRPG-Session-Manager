import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { FiChevronLeft, FiX } from "react-icons/fi";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { SlotId } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { reserveEntries, type ReserveEntry } from "shared/domain/encounters/dnd5e/combat/reserves.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { sharedTurn } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import { readBoard, type PrepFacts, type SharingBoard } from "../../Shared/Menus/sharedTurns.js";
import { ToolClose } from "../../Shared/toolClose.js";
import { countOf, reserveNames, shownScore } from "../../Shared/turnText.js";
import { ArrivalEditor } from "./ArrivalEditor.js";
import { MoveToReserves } from "./MoveToReserves.js";
import { arrivedText, doubtText, labelIn, visibilityText } from "./placement.js";
import { hpText, Moved, TurnRow } from "./ReserveParts.js";
import { ReserveLinkContext } from "./reserveLink.js";
import styles from "./Reserves.module.css";

export interface PlacementProps {
  encounter: DnD5eEncounter;
  apply: (version: number, command: RosterRequest) => Promise<boolean>;
  /** The Dexterity preparation knows. In play the board’s own is used. */
  facts?: PrepFacts;
  /** The board cannot be changed now. */
  disabled?: boolean;
}

/** The entry being edited, as it was opened, so its editor outlives the entry until the answer is in. */
interface Editing { entry: ReserveEntry; index: number; name: string; attempt: number; picks?: number[]; told?: string }
/** A move the board accepted. Its text is read once, from the board that first shows it. `rolled` only when the
 * answer came: without one another GM may have entered the total. */
interface Finished { ids: number[]; title: string; reserve: boolean; from?: SlotId; rolled: boolean; text?: string }

/** Everyone outside the turn order, one entry per turn, and the one way into it. In preparation also the way back. */
export function Reserves({ encounter, apply, facts, disabled = false }: PlacementProps) {
  const close = useContext(ToolClose);
  const board = useMemo(() => readBoard(encounter, facts), [encounter, facts]);
  const { state } = board;
  const live = state.phase === "running";
  // A reminder opens the entry it names, on whoever of it still waits.
  const link = useContext(ReserveLinkContext)?.opened;
  const [editing, setEditing] = useState<Editing | undefined>(() => {
    const index = link ? reserveEntries(state).findIndex(entry => entry.members.some(row => link.memberIds.includes(row.instanceId))) : -1;
    const entry = reserveEntries(state)[index];
    return link && entry && { entry, index, name: "", attempt: 0, picks: link.memberIds };
  });
  const [finished, setFinished] = useState<Finished>();
  const [told, setTold] = useState<string>();
  const [returning, setReturning] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const focusOn = useRef<string | undefined>(editing && `[data-entry="${editing.entry.id}"]`);
  useEffect(() => {
    if (!focusOn.current) return;
    root.current?.querySelector<HTMLElement>(focusOn.current)?.focus({ preventScroll: true });
    focusOn.current = undefined;
  });
  if (finished && finished.text === undefined &&
    finished.ids.every(id => state.entityStates.some(row => row.instanceId === id && !!row.inReserve === finished.reserve))) {
    setFinished({ ...finished, text: finished.reserve ? "Opening roster updated." : outcomeText(board, finished) });
  }
  if (returning && live) setReturning(false);

  const entries = reserveEntries(state);
  const names = reserveNames(state, encounter.entities);
  const listed = editing && !entries.some(entry => entry.id === editing.entry.id)
    ? entries.toSpliced(editing.index, 0, editing.entry) : entries;
  const current = currentSlot(state);
  const entryButton = (id: SlotId) => `[data-entry="${id}"]`;

  function open(entry: ReserveEntry, index: number) {
    setFinished(undefined);
    setTold(undefined);
    setEditing(editing?.entry.id === entry.id ? undefined : { entry, index, name: names.get(entry.id) ?? "", attempt: 0 });
  }

  return <div ref={root} className={styles.reserves}>
    <header>
      {returning && <button type="button" className={styles.back} aria-label="Back to reserves" onClick={leaveMove}><FiChevronLeft aria-hidden="true" /></button>}
      <h2>{returning ? "Move to reserves" : "Reserves"}</h2>
      <span>{entries.reduce((sum, entry) => sum + entry.members.length, 0)} waiting</span>
      <span className={styles.current}>{!live ? "Preparation" : current
        ? <>Round {state.currentRound} · <b>{labelIn(board, state, current)} at {countOf(state, current)}</b></> : `Round ${state.currentRound} · Nobody is acting`}</span>
      {close && <button type="button" className={styles.quiet} aria-label="Close reserves" onClick={close}><FiX aria-hidden="true" /></button>}
    </header>
    {finished?.text !== undefined && <Moved key={finished.title + finished.text} title={finished.title} text={finished.text} dismiss={() => {
      setFinished(undefined);
      focusOn.current = "[data-entry], [data-move], header button";
    }} />}
    {told && <p role="alert" className={styles.note}>{told}</p>}
    {returning ? <MoveToReserves board={board} disabled={disabled} apply={apply} moved={(ids, title) => {
      setReturning(false);
      setFinished({ ids, title: `${title} moved to reserves`, reserve: true, rolled: false });
    }} /> : <>
      {!listed.length && <p className={styles.empty}>No reserves waiting.</p>}
      {listed.map((entry, index) => {
        const members = entry.members.flatMap(row => encounter.entities.find(member => member.instanceId === row.instanceId) ?? []);
        if (!members.length) return null;
        const mine = editing?.entry.id === entry.id ? editing : undefined;
        const name = names.get(entry.id) ?? mine?.name ?? "";
        const hidden = members.filter(member => member.hidden).length;
        const scores = entry.scores.every(score => score === null) ? [] : entry.scores.map(shownScore);
        return <TurnRow key={entry.id} id={entry.id} name={name} members={members} open={!!mine} toggle={() => open(entry, index)}
          about={sharedTurn(state.roster.groups, entry.id) ? `${members.length} ${members.length === 1 ? "creature" : "creatures"} · Shared turn` : [members[0].role === "pc" && "PC", hpText(members[0]), entry.scores.length > 1 && "Two turns"].filter(Boolean).join(" · ")}
          seen={mine ? "" : !hidden ? "Visible" : hidden === members.length ? "Hidden" : `${hidden} hidden`}
          score={mine ? "" : scores.length ? `Initiative ${scores.join(" and ")}` : "Unrolled"}>
          {mine && <ArrivalEditor key={mine.attempt} board={board} entry={mine.entry} picks={mine.picks} name={name} offline={disabled} told={mine.told} apply={apply}
            cancel={() => {
              setEditing(undefined);
              focusOn.current = entryButton(entry.id);
            }}
            startOver={(doubt, picks, change) => {
              const left = entries.find(other => other.id === entry.id);
              focusOn.current = root.current?.contains(document.activeElement) && left ? entryButton(entry.id) : undefined;
              setEditing(left && { ...mine, entry: left, attempt: mine.attempt + 1, picks, told: doubtText(board, doubt, picks, change) });
              if (!left) setTold(`${name}: ${doubtText(board, doubt, picks)}`);
            }}
            arrived={({ command, who }, answered) => {
              setEditing(undefined);
              setFinished({ ids: command.memberIds, reserve: false, from: entry.id, rolled: answered && command.initiative === "roll",
                title: `${who} ${live ? "deployed" : "added to opening"}` });
            }} />}
        </TurnRow>;
      })}
      <div className={styles.tail}>
        {!live && <button type="button" data-move disabled={disabled} onClick={() => {
          setEditing(undefined);
          setFinished(undefined);
          setTold(undefined);
          setReturning(true);
          focusOn.current = "header button";
        }}>Move to reserves…</button>}
        <span>{link ? "The reminder and the turn stay as they are." : live ? "Outside the turn order" : "Off the opening roster"}</span>
        {link && <button type="button" onClick={close}>{link.back}</button>}
      </div>
    </>}
  </div>;

  function leaveMove() {
    setReturning(false);
    focusOn.current = "[data-move]";
  }
}

function outcomeText(board: SharingBoard, { ids, from, rolled }: Finished) {
  const members = ids.flatMap(id => board.members.get(id) ?? []);
  const stays = reserveEntries(board.state).find(entry => entry.id === from)?.members.length ?? 0;
  return [visibilityText(members.length, members.filter(member => member.hidden).length), arrivedText(board, ids, rolled),
    stays > 0 && `${stays} still in reserve`].filter(Boolean).join(" · ");
}
