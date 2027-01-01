import { useEffect, useRef, useState } from "react";
import { FiArrowRight } from "react-icons/fi";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { playerIconKey } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { usePlayerLayoutMode } from "src/hooks/usePlayerLayoutMode.js";
import { BoardHoldNotice, useBoardHeld } from "../../Shared/BoardHold.js";
import { CreatureMark } from "../../Shared/DnD5eEntityRow/CreatureMark.js";
import type { Board } from "../../Shared/Effects/useEffectPicker.js";
import { once } from "../../Shared/PlayerActions/PlayerDraftParts.js";
import type { LiveEncounterController } from "../useLiveEncounterController.js";
import type { PlayerSavesView, SaveMarks } from "../useTurnReview.js";
import { answerFor, isInvalid, OUTCOMES, rollable, rollTotal, type SaveOutcome } from "./saveAnswers.js";
import { cascadeOf, lineFor, outcomeOf, type SavesOutcome } from "./saveOutcome.js";
import { groupChecks, type SaveRow } from "./saveRows.js";
import styles from "./PlayerSaves.module.css";

const counted = (count: number) => `${count} pending ${count === 1 ? "save" : "saves"}`;

/** How many stored checks wait for this player, beside the round. Absent while there is none. */
export function SavesButton({ controller: { saves } }: { controller: LiveEncounterController }) {
  const count = saves.stored.length;
  if (!count || !saves.open) return null;
  return <button type="button" className={styles.launcher} data-saves aria-haspopup="dialog" aria-label={counted(count)} onClick={saves.open}>Saves <b>{count}</b></button>;
}

/** The same where an open form covers the header. */
export function SavesLine({ controller: { saves } }: { controller: LiveEncounterController }) {
  const count = saves.stored.length;
  if (!count || !saves.open) return null;
  return <button type="button" className={styles.line} aria-haspopup="dialog" onClick={saves.open}>
    <span role="status">{count === 1 ? "1 save waits for you." : `${count} saves wait for you.`}</span> <b>Answer</b></button>;
}

/** A player's saves over the board or the sheet: those the end of their turn asks for, or those that wait. */
export function PlayerSaves({ controller, board }: { controller: LiveEncounterController; board: Board }) {
  const { shown } = controller.saves;
  return shown ? <SavesDialog key={shown.mode} view={shown} controller={controller} board={board} /> : null;
}

function SavesDialog({ view, controller, board }: { view: PlayerSavesView; controller: LiveEncounterController; board: Board }) {
  const { rows, marks, busy, problem } = view;
  const { headingRef } = controller, close = controller.saves.close!;
  const turn = view.mode === "turn", held = useBoardHeld(), phone = usePlayerLayoutMode() === "mobile";
  const [expanded, setExpanded] = useState<string>();
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => () => {
    // Held here: the timers can outlast the page, and then there is no global document.
    const page = document;
    // Its launcher may have gone with the checks or the turn. The dialog returns the keyboard first.
    setTimeout(() => setTimeout(() => {
      const active = page.activeElement;
      if (active && active !== page.body) return;
      (page.querySelector<HTMLElement>("[data-saves]") ?? headingRef.current)?.focus({ preventScroll: true });
    }));
  }, [headingRef]);
  const outcome = outcomeOf(board, rows, marks.answers, view.board.settings.automation.concentrationLoss !== false, turn ? view.board : undefined);
  const { resolutions, later, open, gone, invalid } = outcome;
  const settled = resolutions.length, left = [...later, ...open].filter(({ key }) => !gone.has(key)).length;
  // A check that waits already is not sent again to wait.
  const chosen = settled + (turn ? 0 : later.filter(({ prompt }) => prompt.status === "due").length);
  const tooMany = chosen > PC_LIMITS.entries;
  const caption = invalid ? "Check the d20 roll before continuing."
    : tooMany ? `Choose at most ${PC_LIMITS.entries} saves.`
    : !turn ? `${chosen} of ${rows.length} selected · Turn stays put`
    : settled ? `${settled} to apply · ${left} for later` : left ? "Unanswered saves stay pending." : "Nothing left to answer.";
  const title = turn ? controller.activeMembers.length > 1 ? "End shared turn" : "End turn" : "Pending saves";
  return <Dialog isOpen title={title} className={`${styles.dialog}${phone ? ` ${styles.phone}` : ""}`} initialFocusRef={back} keepScrollOnReturn onClose={close}>
    {/* A key held down is one press, also where it lands on another control. */}
    <div className={styles.body} onKeyDown={event => { if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault(); }}>
      <div className={styles.top}>{turn ? <><strong>{controller.activeEntityName}</strong><FiArrowRight role="img" aria-label="to" />{controller.nextEntityName ?? "the next turn"}</>
        : "Resolve now or leave checks for later."}</div>
      <BoardHoldNotice />
      {problem && <div className={styles.update} role="alert">{problemText(view)}</div>}
      <div role="status" className={styles.update}>{view.changes.map(line => <p key={line}>{line}</p>)}</div>
      <div className={styles.checks} role="region" aria-label="Saves" tabIndex={0}>
        {[...groupChecks(rows)].map(([key, group]) => {
          const cascade = cascadeOf(board, group, marks.answers, outcome);
          return <div key={key}>
            {group.map(row => <Check key={row.key} row={row} marks={marks} outcome={outcome} board={board} busy={busy} open={expanded === row.key}
              toggle={() => setExpanded(expanded === row.key ? undefined : row.key)} />)}
            {cascade && <p role="status" className={styles.cascade}>{cascade}</p>}
          </div>;
        })}
      </div>
      <div className={styles.caption} role="status">{caption}</div>
      <div className={styles.footer}>
        <button type="button" ref={back} className={styles.back} onClick={close}>Back</button>
        <button type="button" className={styles.confirm} disabled={busy || held || invalid || tooMany || (!turn && !chosen)} onClick={once(view.submit)}>
          {!turn ? "Apply selected" : settled ? "Apply & end turn" : left ? `End turn · defer ${left}` : "End turn"}</button>
      </div>
    </div>
  </Dialog>;
}

/** Said once the request is over. Without an answer it claims no more than what a board read since then shows. */
function problemText({ mode, problem, kept, read, rows }: PlayerSavesView) {
  const answers = kept ? "Your answers are still here." : "Not every answer fits the board any more.";
  if (problem === "refused") return `${mode === "turn" ? "The turn was not ended" : "Not saved"}. ${answers} Check the board, then try again.`;
  if (!read) return "No answer came. It may have applied, and the board could not be read again yet.";
  if (mode === "turn") return `No answer came. The turn has not moved. ${answers}`;
  return rows.length ? `No answer came. These saves still wait. ${answers}` : "No answer came. None of these saves waits any more.";
}

function Check({ row, marks, outcome, board, busy, open, toggle }: {
  row: SaveRow; marks: SaveMarks; outcome: SavesOutcome; board: Board; busy: boolean; open: boolean; toggle: () => void;
}) {
  const { prompt, who, when, round, what, apart, modifier } = row, { save, status, reason } = prompt;
  const given = answerFor(marks.answers, row), total = rollTotal(row, given?.roll), rolls = rollable(row);
  const off = outcome.canceled.has(row.key), gone = outcome.gone.has(row.key), bad = !off && isInvalid(given);
  const input = useRef<HTMLInputElement>(null);
  const member = board.members.find(({ instanceId }) => instanceId === prompt.instanceId);
  const label = row.final ? "Total" : "d20";
  const note = bad ? row.final ? "Enter the final total." : "Enter a roll from 1 to 20."
    : off || gone ? lineFor(board, row, marks.answers, outcome)
    : given?.outcome === "dismiss" ? "Remove this check without a result."
    : given?.outcome === "later" ? "Keep in Saves for later."
    : [total, total !== undefined && given?.outcome && OUTCOMES[given.outcome], lineFor(board, row, marks.answers, outcome)].filter(part => part !== undefined && part !== false && part !== 0).join(" · ");
  const choice = (key: SaveOutcome) => <button type="button" data-result={key} disabled={busy || off} aria-pressed={!off && given?.outcome === key} aria-label={`${OUTCOMES[key]} · ${row.label}`}
    onClick={once(() => marks.choose([row], given?.outcome === key ? undefined : key))}>{OUTCOMES[key]}</button>;
  return <section className={styles.check} role="group" aria-label={row.label} data-save={row.key}>
    <div className={styles.title}>{member && <CreatureMark iconKey={playerIconKey(member)} />}<span>{who}</span>
      <small data-future={row.projected || undefined}>{row.projected ? "Turn end" : status === "deferred" ? "Deferred" : "Due now"}</small></div>
    <div className={styles.rule}><span>{what}<small> · {[when, round !== undefined && `Round ${round}`, apart].filter(Boolean).join(" · ")}</small></span>
      <b>{save.ability.toUpperCase()}{modifier && ` ${modifier}`} · {save.dc === null ? "manual DC" : `DC ${save.dc}`}</b></div>
    {row.guidance && <small>{row.guidance}</small>}
    <div className={styles.buttons}>
      {choice("success")}{choice("failure")}{status === "due" && choice("later")}
      <button type="button" className={styles.more} disabled={busy || off} aria-expanded={open} aria-label={`${rolls ? "Roll entry and more options" : "More options"} · ${row.label}`}
        onClick={once(() => {
          toggle();
          if (!open) setTimeout(() => input.current?.focus());
        })}>{open ? "Close" : rolls ? label : "More"}</button>
    </div>
    {open && !off && <div className={styles.extra}>
      {rolls && <label>{label} <input ref={input} type="text" inputMode={row.final ? "text" : "numeric"} maxLength={row.final ? undefined : 2} autoComplete="off" aria-label={`${label} for ${row.label}`} aria-invalid={bad || undefined}
        disabled={busy} value={given?.roll ?? ""} onChange={event => marks.roll(row, event.target.value)} /></label>}
      <output>{total !== undefined && `Total ${total}`}</output>
      {choice("dismiss")}
    </div>}
    <div className={styles.outcome} data-warn={bad || given?.outcome === "dismiss" || reason === "concentration" && given?.outcome === "failure" || undefined}>{note}</div>
  </section>;
}
