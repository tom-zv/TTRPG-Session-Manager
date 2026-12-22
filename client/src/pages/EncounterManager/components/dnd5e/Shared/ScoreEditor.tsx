import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { RosterState, SlotId, TurnSlot } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { ScoreRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { sharedTurn } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import { moveInTie, slotDexterity } from "shared/domain/encounters/dnd5e/combat/openingOrder.js";
import { clockForecast, clockMoved, firstTurn, forecastChange, positionForecast, type ClockEnd } from "shared/domain/encounters/dnd5e/combat/turnForecast.js";
import { extraSlotId, isExtraTurn, slotEntered, turnSlots } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { Popover } from "src/components/Popover/Popover.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { memberLabel } from "./Effects/useEffectPicker.js";
import { boardFacts, secondTurnCommands } from "./Menus/sharedTurns.js";
import { parseScore } from "./Prep/ScoreInput.js";
import { DraftDoubt, useBoardDraft } from "./useBoardDraft.js";
import { countOf, scoresOf, shownScore, startText, turnLabel } from "./turnText.js";
import styles from "./ScoreEditor.module.css";

type Command = ScoreRequest | { type: "split"; memberIds: number[] } | { type: "removeTurn"; instanceId: number } | { type: "order"; positions: SlotId[] };
type Page = "score" | "second" | "remove";

interface Props {
  encounter: DnD5eEncounter;
  slotId: SlotId;
  /** The row the score is on. A shared turn is edited from its header or from any of its members. */
  member?: DnD5eEntity;
  actions: DnD5eEncounterActions;
  /** The board cannot be changed now: the connection is down or the board is still being read. */
  held?: boolean;
}

/** The score of a turn in the running fight. Pressing it opens the one editor for that turn. */
export function ScoreButton({ encounter, slotId, member, actions, held }: Props) {
  const [open, setOpen] = useState(false);
  // A draft the board no longer answers for is thrown away whole: the next editor starts from the board shown.
  const [draft, setDraft] = useState<{ id: number; notice?: string }>({ id: 0 });
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const board = useMemo(() => rosterState({ ...encounter, entityStates: encounter.entities }), [encounter]);
  const slot = turnSlots(board).find(entry => entry.id === slotId);
  if (!slot) return <span className={styles.score}>—</span>;
  const label = turnLabel(board.roster.groups, encounter.entities, slotId, slot.memberIds);
  const score = slotEntered(board, slot) ? slot.initiative : null;
  const close = (returnFocus = true) => {
    setOpen(false);
    if (returnFocus) anchor.current?.focus({ preventScroll: true });
  };
  return <>
    <button ref={anchor} type="button" className={styles.score} data-score={slotId} disabled={held && !open} title="Edit initiative"
      aria-label={`Edit initiative for ${label}, ${score === null ? "no score" : shownScore(score)}`}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={event => { event.stopPropagation(); setDraft({ id: 0 }); setOpen(!open); }}>{shownScore(score)}</button>
    {open && <Popover id={id} label={`Initiative for ${label}`} anchorRef={anchor} className={styles.box} onClose={() => close(false)}>
      <ScoreEditor key={draft.id} encounter={encounter} board={board} slotId={slotId} member={member} actions={actions} held={held}
        notice={draft.notice} startOver={notice => setDraft({ id: draft.id + 1, notice })} close={close} />
    </Popover>}
  </>;
}

/** "22 next round", from the round the board is in. `named` tells the two turns of one combatant apart. */
const when = (board: RosterState, { slot, round }: ClockEnd, named: boolean) =>
  `${countOf(board, slot)}${named ? ` (${isExtraTurn(slot.id) ? "extra" : "main"} turn)` : ""} ${round === board.currentRound ? "this round" : round === board.currentRound + 1 ? "next round" : `in round ${round}`}`;

/** Effects whose end a change moves, each by name. `still` also names the ones it leaves alone. */
function clockLines(before: RosterState, after: RosterState, instanceId: number, still: boolean) {
  return clockForecast(before, after, instanceId).flatMap(clock => {
    const { name, before: old, after: end } = clock;
    const [main, second] = scoresOf(after, instanceId);
    const named = main === second || (!!old && !!end && old.slot.id !== end.slot.id && countOf(before, old.slot) === countOf(after, end.slot));
    const stays = end && `${name} still ends ${end.boundary === "end" ? "after" : "at the start of"} the turn at ${when(after, end, named)}`;
    if (!clockMoved(clock)) return still && stays ? [`${stays}.`] : [];
    if (!end) return [`${name} no longer ends by next round.`];
    if (old && old.slot.id === end.slot.id && old.round === end.round && countOf(before, old.slot) === countOf(after, end.slot)) {
      return [`${stays}, now ${end.turns < old.turns ? "earlier" : "later"} in the tie.`];
    }
    return [`${name} ends at the ${end.boundary} of the turn at ${when(after, end, named)}${old ? ` instead of ${when(before, old, named)}` : ""}.`];
  });
}

/** When the turn that stays acts after the other is removed, and among whom it ties. */
function mainTurn(board: RosterState, id: SlotId, name: string, labelOf: (slot: TurnSlot) => string) {
  const slots = turnSlots(board);
  const index = slots.findIndex(slot => slot.id === id);
  const place = positionForecast(board, id);
  if (!place) return `${name} keeps the main turn.`;
  const slot = slots[index];
  const entered = slotEntered(board, slot);
  const at = entered ? `at ${countOf(board, slot)}` : "after every score";
  const equal = (other: TurnSlot | undefined) => other && place.tied && other.initiative === slot.initiative && slotEntered(board, other);
  const beside = equal(slots[index - 1]) ? `, after ${labelOf(slots[index - 1])}` : equal(slots[index + 1]) ? `, before ${labelOf(slots[index + 1])}` : "";
  const { status } = place.thisRound;
  if (status === "after" || status === "next") return `The main turn of ${name} is still ahead: it acts ${at} this round${beside}.`;
  const now = status === "current" ? `is acting ${entered ? `${at} now` : "now, without a score"}` : "already acted this round";
  return `${name} ${now}. Its next turn ${entered ? "is" : "comes"} ${at} in round ${board.currentRound + 1}${beside}.`;
}

/** Whether the board already holds what a request asked for. */
function holds(board: RosterState, commands: readonly Command[]) {
  return commands.every(command => {
    const second = "instanceId" in command ? board.roster.extraTurns?.find(turn => turn.instanceId === command.instanceId) : undefined;
    switch (command.type) {
      case "order": return sameOrder(command.positions, orderOf(board));
      case "removeTurn": return !second;
      case "split": return !board.roster.groups.some(group => group.memberIds.some(id => command.memberIds.includes(id)));
      default: {
        const turn = command.type === "addTurn" || command.extra ? second : board.entityStates.find(row => row.instanceId === command.instanceId);
        return !!turn && (turn.initiativeEntered ? turn.initiative : null) === command.initiative;
      }
    }
  });
}

const orderOf = (board: RosterState) => turnSlots(board).map(slot => slot.id);
const sameOrder = (left: readonly SlotId[], right: readonly SlotId[]) => left.length === right.length && left.every((id, index) => id === right[index]);

interface Reading {
  /** One request. Null while the change would do nothing or the board refuses it. */
  commands: Command[] | null;
  lines: { lead?: string; rows?: [string, string][]; text: string[]; why?: string };
}

/**
 * One score, its second turn or its removal, with what the change does to this round, the next one and
 * named effects before anything is sent. Everything shown comes from the transition the server runs.
 */
function ScoreEditor({ encounter, board, slotId, member, actions, held: offline, notice, startOver, close }: Props & {
  board: RosterState; notice?: string; startOver: (notice?: string) => void; close: (returnFocus?: boolean) => void;
}) {
  const slot = turnSlots(board).find(entry => entry.id === slotId)!;
  const instanceId = slot.memberIds[0];
  const extra = isExtraTurn(slotId);
  const saved = slotEntered(board, slot) ? slot.initiative : null;
  const second = board.roster.extraTurns?.find(turn => turn.instanceId === instanceId);
  const [page, setPage] = useState<Page>("score");
  const [text, setText] = useState(saved === null ? "" : String(saved));
  // The score a typed total replaces. A removal or a second turn overwrites none.
  const [source, setSource] = useState(saved);
  // A tie order the GM is trying, applied like a score. It ends with a typed total. It names every turn, so
  // it holds only while the board keeps the order it was made from.
  const [order, setOrder] = useState<{ positions: SlotId[]; from: SlotId[] }>();
  const [told, setTold] = useState(notice);
  const [asked, setAsked] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const hintId = useId();
  useEffect(() => {
    // The removal has no number to type, and the button that opened it is gone.
    (input.current ?? back.current)?.focus({ preventScroll: true });
    input.current?.select();
  }, [page]);
  const facts = useMemo(() => boardFacts(encounter.entities), [encounter.entities]);

  const names = new Map(encounter.entities.map(row => [row.instanceId, memberLabel(row, true)]));
  const name = names.get(instanceId) ?? String(instanceId);
  const parsed = parseScore(text);
  const labelIn = (state: RosterState, id: SlotId, memberIds: readonly number[]) => turnLabel(state.roster.groups, encounter.entities, id, memberIds);

  const read = (state: RosterState): Reading => {
    const nothing: Reading = { commands: null, lines: { text: [] } };
    const now = turnSlots(state).find(entry => entry.id === slotId);
    if (!now) return { commands: null, lines: { text: ["This turn is no longer on the board."] } };
    if (page === "remove") {
      const command: Command = { type: "removeTurn", instanceId };
      if (positionForecast(state, slotId)?.thisRound.status === "current") return { commands: null, lines: {
        lead: "Finish this turn first",
        text: [`Resolve the end-of-turn saves and effects of ${name}. You can remove this turn once it ends.`],
      } };
      const after = forecastChange(state, command, facts);
      if (!after) return nothing;
      return { commands: [command], lines: { lead: `Remove ${countOf(state, now)} for the rest of combat?`,
        text: [mainTurn(after, `actor:${instanceId}`, name, ({ id, memberIds }) => labelIn(after, id, memberIds)), ...clockLines(state, after, instanceId, false)],
        why: "A turn already taken is not given again." } };
    }
    if (!parsed.ok) return { commands: null, lines: { text: ["Enter a number or clear the score."] } };
    if (page === "second") {
      const commands = text.trim() === "" ? null : secondTurnCommands(state.roster.groups, instanceId, parsed.value);
      const left = commands && state.roster.groups.find(entry => entry.memberIds.includes(instanceId));
      const after = commands?.reduce<RosterState | null>((next, command) => next && forecastChange(next, command, facts), state);
      const first = after && firstTurn(state, after, [extraSlotId(instanceId)]);
      if (!commands || !after || !first) return { commands: null, lines: { text: ["Enter the score of the second turn."] } };
      return { commands, lines: { lead: startText(after, first, "First extra turn"), text: clockLines(state, after, instanceId, true),
        why: `${left ? `${name} leaves ${left.name}, where nobody else is left. ` : ""}The reaction refreshes when the turn starts. Round durations still count at ${countOf(state, now)}.` } };
    }
    const current = slotEntered(state, now) ? now.initiative : null;
    const command: Command | null = order ? { type: "order", positions: order.positions }
      : parsed.value === current ? null : { type: "initiative", instanceId, initiative: parsed.value, ...(extra && { extra: true as const }) };
    const after = command ? forecastChange(state, command, facts) : state;
    const place = after && positionForecast(after, slotId);
    const commands = command && [command];
    if (!after || !place) return { commands, lines: { text: ["No turn is running. This sets the place in the next order."] } };
    const { thisRound, nextRound, tied } = place;
    const dex = tied ? ` · DEX ${slotDexterity(after, now, facts) ?? "—"}` : "";
    const placed = turnSlots(after).find(entry => entry.id === slotId)!;
    return { commands, lines: {
      rows: [
        ["This round", thisRound.status === "after" ? `After ${labelIn(after, thisRound.slot.id, thisRound.slot.memberIds)}`
          : { current: "Finishes this turn", spent: "Already acted", next: "Still acts next" }[thisRound.status]],
        ["Next round", (nextRound.place === "before" ? `Before ${labelIn(after, nextRound.slot.id, nextRound.slot.memberIds)}`
          : nextRound.place === "first" ? "First" : "Last") + dex],
      ],
      text: command ? placed.memberIds.flatMap(id => clockLines(state, after, id, false)) : [],
    } };
  };

  const reading = read(board);
  const draft = useBoardDraft<RosterState, Command>({
    board, offline: !!offline, outcome: read, holds, done: leave,
    moved: page === "score" && saved !== source || !!order && !sameOrder(order.from, orderOf(board)),
    apply: (version, commands) => commands.length === 1 ? actions.roster.apply(version, commands[0]) : actions.applyRosterBatch(version, commands),
    startOver: doubt => {
      const dirty = page !== "score" || order || text !== (source === null ? "" : String(source));
      startOver(doubt === "unanswered" ? `No answer came, so the change could not be confirmed. The board now shows ${scoresOf(board, instanceId).join(" and ")}.`
        : !dirty ? undefined : doubt === "disconnected" ? "The board may have changed while it was disconnected. Start again from what it shows now."
        : order ? "The order changed on the board. Move this turn again." : "This score changed on the board. Enter it again.");
    },
  });

  function leave() {
    // The removed row goes with its score, so focus moves to the turn that stays.
    const main = page === "remove" ? document.querySelector<HTMLElement>(`[data-score="actor:${instanceId}"]`) : null;
    close(!main);
    main?.focus({ preventScroll: true });
  }

  const tie = (delta: number) => {
    const state = order ? forecastChange(board, { type: "order", positions: order.positions }, facts) : board;
    return state && parsed.ok && parsed.value === saved ? moveInTie(state, slotId, delta) : null;
  };
  const owner = sharedTurn(board.roster.groups, slotId);
  const kind = page === "second" ? "This encounter only" : owner ? "Shared turn" : extra ? "Extra turn" : second ? "Main turn" : "";
  const clear = () => {
    setOrder(undefined);
    setTold(undefined);
    draft.edited();
  };
  const go = (next: Page) => {
    setPage(next);
    setSource(saved);
    setText(next === "score" && saved !== null ? String(saved) : "");
    clear();
  };
  const field = (label: string) => <>
    <label htmlFor={`${hintId}-total`}>{label}</label>
    <input ref={input} id={`${hintId}-total`} type="text" inputMode="decimal" autoComplete="off" value={text} aria-describedby={hintId}
      aria-invalid={!parsed.ok || undefined} onChange={event => { setText(event.target.value); clear(); }} />
  </>;
  const hint = <div id={hintId} className={styles.hint} aria-live="polite">
    {reading.lines.rows?.map(([round, place]) => <div key={round}><strong>{round}</strong> · {place}</div>)}
    {reading.lines.lead && <p className={styles.lead}>{reading.lines.lead}</p>}
    {reading.lines.text.map((line, index) => <Line key={`${index}/${line}`} plain={!reading.lines.rows && !reading.lines.lead}>{line}</Line>)}
    {reading.lines.why && <p className={styles.why}>{reading.lines.why}</p>}
  </div>;
  const held = !reading.commands || draft.held;

  return <form onSubmit={event => { event.preventDefault(); void draft.send(reading.commands); }}>
    <header><b>{owner?.name ?? (page === "second" ? `Second turn for ${name}` : name)}</b>{kind && <small>{kind}</small>}</header>
    {page === "score" && <>
      <div className={styles.total}>
        {field("Initiative")}
        <button type="button" onClick={() => close()}>Cancel</button>
        <button type="submit" className={styles.apply} disabled={held}>Apply</button>
      </div>
      {hint}
    </>}
    {page === "second" && <>
      <div className={styles.total}>
        <span>Main turn</span> <span className={styles.main}>{shownScore(saved)}</span>
        <span className={styles.second} />
        {field("Second turn")}
      </div>
      {hint}
      <div className={styles.buttons}>
        <button type="button" onClick={() => go("score")}>Back</button>
        <button type="submit" className={styles.apply} disabled={held}>Add second turn</button>
      </div>
    </>}
    {page === "remove" && <>
      {hint}
      <div className={styles.buttons}>
        <button ref={back} type="button" onClick={() => go("score")}>Back</button>
        {reading.commands && <button type="submit" className={styles.danger} disabled={held}>Remove extra turn</button>}
      </div>
    </>}
    <DraftDoubt draft={draft} told={told} />
    {page === "score" && <More>
      {([-1, 1] as const).map(delta => {
        const positions = tie(delta);
        return positions && <button key={delta} type="button" disabled={draft.offline || draft.out} onClick={() => {
          clear();
          setOrder({ positions, from: orderOf(board) });
        }}>{delta < 0 ? "Move earlier" : "Move later"}</button>;
      })}
      {extra ? <button type="button" className={styles.push} onClick={() => go("remove")}>Remove extra turn</button>
        : owner ? member && (asked
          ? <p role="alert" className={styles.warning}>{names.get(member.instanceId)} shares a turn with {owner.name}. Split {names.get(member.instanceId)} from {owner.name} before adding a second turn.</p>
          : <button type="button" className={styles.push} onClick={() => setAsked(true)}>Add second turn</button>)
          : !second && <button type="button" className={styles.push} onClick={() => go("second")}>Add second turn</button>}
    </More>}
  </form>;
}

const Line = ({ plain, children }: { plain: boolean; children: ReactNode }) => plain ? <div>{children}</div> : <p>{children}</p>;

/** Nothing at all when there is no rarer choice to offer. */
const More = ({ children }: { children: ReactNode[] }) =>
  children.flat().some(Boolean) ? <div className={styles.more}>{children}</div> : null;
