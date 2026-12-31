import { createPortal } from "react-dom";
import { FiCheck, FiChevronRight, FiCrosshair, FiUser } from "react-icons/fi";
import type { LiveEncounterController } from "./useLiveEncounterController.js";
import React, { useId, useRef, useState } from "react";
import { FiChevronDown } from "react-icons/fi";
import type { CombatEventSource } from "shared/DTO/combatStats.js";
import { KeyHint } from "src/components/KeyboardShortcuts/KeyHint.js";
import { Popover } from "src/components/Popover/Popover.js";
import { WatchingLabel } from "./WatchingLabel.js";
import { handOnFocus } from "src/services/keyboard/handOnFocus.js";
import { PersonList } from "./PersonList.js";
import { initiativeNote } from "./QuickSheet/SheetSwitcher.js";
import styles from "./TurnDock.module.css";

type TurnDockProps = {
  toolbar?: HTMLElement | null;
  player?: LiveEncounterController;
  currentRound: number;
  activeEntityName: string;
  nextEntityName?: string;
  correction?: React.ReactNode;
  /** Absent on a read-only board: no turn control is shown. */
  onNextTurn?: () => void;
  retry?: () => void;
  disabled: boolean;
  canMutate: boolean;
  sourceSelector?: SourceSelectorProps & { scope: string };
  /** The phone's open sheet: End Turn sits beside its profile instead of under the turn labels. */
  endSlot?: HTMLElement | null;
  /** The GM's turn bar: labels over names, Acting as and one solid Next turn. Players keep the compact dock. */
  bar?: boolean;
};

export const TurnDock: React.FC<TurnDockProps> = ({
  player,
  toolbar,
  currentRound,
  activeEntityName,
  nextEntityName,
  correction,
  onNextTurn,
  retry,
  disabled,
  canMutate,
  sourceSelector,
  bar = false,
  endSlot,
}) => {
  const dock = useRef<HTMLDivElement>(null);
  // With several controlled characters the button names the one whose turn it ends.
  const actor = player && player.sourceCombatants.length > 1
    ? player.activeMembers.filter(member => player.sourceCombatants.some(pc => pc.instanceId === member.instanceId)) : [];
  // Told by the members this player is shown, never by the size of the turn.
  const shared = !!player && player.activeMembers.length > 1, named = !shared && actor.length === 1 ? actor[0].displayName ?? actor[0].name : undefined;
  const endLabel = shared ? "End shared turn" : named !== undefined ? `End ${named}'s turn` : "End My Turn";
  /** Beside the open sheet's profile and Use there is little room, so there the name gives way. */
  const ending = endSlot && !retry && !canMutate ? named : undefined;
  const reviews = !!player && !retry && player.handleNextTurn.reviews;
  const nextButton = onNextTurn && (
    <button
      className={styles.nextTurnButton}
      data-slotted={endSlot ? true : undefined}
      data-next-turn={canMutate || undefined}
      aria-label={reviews ? `${endLabel} · Review saves` : ending === undefined ? undefined : endLabel}
      onKeyDown={event => { if (event.repeat && event.key === "Enter") event.preventDefault(); }}
      onClick={event => {
        // The first click may have advanced to a new grant already.
        if (event.detail > 1) return;
        // A player's End Turn leaves with the turn. Next Turn only turns off for a moment, and a key press (no click
        // count) would leave the focus on the page.
        if (!canMutate) handOnFocus(event.currentTarget, () => dock.current);
        else if (event.detail === 0) handOnFocus(event.currentTarget, () => document.querySelector<HTMLElement>("[data-next-turn]"));
        (retry ?? onNextTurn)();
      }}
      disabled={disabled && !retry}
      aria-keyshortcuts={canMutate ? "t" : undefined}
      title={retry ? "Reload turn information" : canMutate ? "Advance to the next turn (t)" : endLabel}
    >
      {ending !== undefined ? <span className={styles.endName}>End <TurnName name={ending} /><span className={styles.nameTail}>'s turn</span></span>
        : <span>{retry ? "Retry loading turn" : canMutate ? "Next Turn" : endLabel}</span>}
      {reviews && <FiChevronRight aria-hidden="true" />}
      {canMutate && !disabled && <KeyHint keys={["T"]} variant="button" />}
    </button>
  );
  if (bar) {
    return (
      <div className={`${styles.turnDock} ${styles.turnBar}`}>
        <div className={styles.turnInfoColumn}>
          <span className={styles.roundBadge}>
            <span className="visually-hidden">Round {currentRound}</span>
            <small aria-hidden="true">Round</small>
            <b aria-hidden="true">{currentRound}</b>
          </span>
          <span className={`${styles.turnContext} ${styles.currentTurn}`} title={nextEntityName ? `${activeEntityName} · Up next: ${nextEntityName}` : activeEntityName}>
            <span className="visually-hidden">Current turn: {activeEntityName}</span>
            <small aria-hidden="true">Current turn</small>
            <b aria-hidden="true"><TurnName name={activeEntityName} /></b>
          </span>
          {nextEntityName && <>
            <span className={styles.turnArrow} aria-hidden="true">→</span>
            <span className={`${styles.turnContext} ${styles.nextTurn}`} title={nextEntityName}>
              <span className="visually-hidden">Next: {nextEntityName}</span>
              <small aria-hidden="true">Up next</small>
              <b aria-hidden="true"><TurnName name={nextEntityName} /></b>
            </span>
          </>}
          {sourceSelector && <SourceSelector key={sourceSelector.scope} {...sourceSelector} bar />}
        </div>
        {correction}
        {nextButton}
      </div>
    );
  }
  return (
    <div ref={dock} className={styles.turnDock} data-player={player ? true : undefined}
      {...player && { role: "region", "aria-label": "Turn", tabIndex: -1 }}>
      {player ? <PlayerTurns controller={player} toolbar={toolbar} nextButton={nextButton} slotted={!!endSlot} /> : (
      <div className={styles.turnInfoColumn}>
        <span className={styles.roundBadge}>Round {currentRound}</span>
        <span className={styles.turnContext} title={activeEntityName}>Current turn: {activeEntityName}</span>
        {nextEntityName && <span className={styles.turnContext} title={nextEntityName}>Next: {nextEntityName}</span>}
        {sourceSelector && <SourceSelector key={sourceSelector.scope} {...sourceSelector} />}
      </div>
      )}
      {correction}
      {!toolbar && (endSlot ? createPortal(nextButton, endSlot) : !player && nextButton)}
    </div>
  );
};
export type SourceOption = { key: string; label: string; source: CombatEventSource };

type SourceSelectorProps = {
  bar?: boolean;
  label: string;
  options: SourceOption[];
  selectedKey: string;
  onSelect: (key: string) => void;
};

/** Once, when the list opens. A redraw behind it leaves the keyboard on the option it is on. */
const focusChosen = (list: HTMLElement | null) => list?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();

const SourceSelector = ({ label, options, selectedKey, onSelect, bar }: SourceSelectorProps) => {
  const id = useId();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  const trigger = (
    <button
      type="button"
      ref={anchorRef}
      className={`${styles.sourcePill}${bar ? ` ${styles.sourceBar}` : ""}`}
      aria-label={bar ? `Acting as: ${label}` : undefined}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? id : undefined}
      title={`Acting as: ${label} until the turn changes`}
      onClick={() => setOpen(!open)}
    >
      <span>{bar ? <TurnName name={label} /> : `Acting as: ${label}`}</span>
      <FiChevronDown aria-hidden="true" />
    </button>
  );
  return (
    <>
      {bar ? <span className={styles.sourceGroup}>
        <span className={styles.actingLabel} aria-hidden="true">Acting as</span>{trigger}
      </span> : trigger}
      {open && (
        <Popover id={id} label="Choose acting combatant" anchorRef={anchorRef} onClose={() => setOpen(false)}>
          <div ref={focusChosen} className={styles.sourceOptions} role="group" aria-label="Action source">
            {options.map((option) => (
              <button
                key={option.key}
                type="button"
                className={styles.sourceOption}
                aria-pressed={option.key === selectedKey}
                onClick={() => {
                  onSelect(option.key);
                  setOpen(false);
                  anchorRef.current?.focus();
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
};

/** A name whose end is a copy number or a parenthesised role: the stem shortens first and the end always shows. */
function TurnName({ name }: { name: string }) {
  const tail = /^(.*?)(\s+(?:\d+|\([^)]*\)|\d+\s+\([^)]*\)))$/.exec(name);
  // Every name is a stem that can end in an ellipsis; a numeric or role tail stays whole.
  if (!tail) return <span className={styles.nameStem}>{name}</span>;
  return <><span className={styles.nameStem}>{tail[1]}</span><span className={styles.nameTail}>{tail[2]}</span></>;
}

function PlayerTurns({ controller, toolbar, nextButton, slotted }: {
  controller: LiveEncounterController; toolbar?: HTMLElement | null; nextButton: React.ReactNode; slotted?: boolean;
}) {
  const { playerRows: rows, activeMembers, nextMembers, sourceCombatants, quickSheetShown, sourceScope } = controller;
  const [following, setFollowing] = useState(true);
  const expected = useRef<number | undefined>(undefined);
  const { activeIds, activeTurn, nextTurn } = controller;
  const visibleTurn = `${activeTurn?.slotId}/${activeIds.join(",")}`;
  const own = sourceCombatants.length === 1 ? sourceCombatants[0] : undefined;
  const jump = React.useCallback((ids: readonly number[], turn?: { slotId: string; extra: boolean }) => {
    if (!rows || !ids.length) return;
    // A second turn stands in the order as its own link.
    const link = turn?.extra ? rows.querySelector<HTMLElement>(`[data-turn-slot="${turn.slotId}"]`) : null;
    const bounds = link ? [link.getBoundingClientRect()] : ids.flatMap(id =>
      rows.querySelector<HTMLElement>(`[data-entity-instance-id="${id}"]`)?.getBoundingClientRect() ?? []);
    if (!bounds.length) return;
    const box = rows.getBoundingClientRect();
    const top = Math.min(...bounds.map(row => row.top));
    const bottom = Math.max(...bounds.map(row => row.bottom));
    // Keep the entire visible turn in view when possible, otherwise follow its first member.
    const item = bottom - top <= box.height ? { top, bottom } : bounds[0];
    const delta = Math.min(0, item.top - box.top) || Math.max(0, item.bottom - box.bottom);
    if (delta) {
      rows.scrollTop += delta > 0 ? Math.ceil(delta) : Math.floor(delta);
      expected.current = rows.scrollTop;
    }
  }, [rows]);
  React.useLayoutEffect(() => {
    if (!rows) return;
    // Scroll events also fire when a resize or a shorter roster clamps scrollTop.
    // Only a scroll following input in this list can switch off tracking.
    const events = new AbortController();
    const options = { signal: events.signal, passive: true };
    let until = 0;
    let dragging = false;
    const arm = () => { until = performance.now() + 350; };
    rows.addEventListener("wheel", arm, options);
    rows.addEventListener("touchmove", arm, options);
    rows.addEventListener("pointerdown", event => {
      if (event.target === rows && event.pointerType !== "touch") {
        dragging = true;
        arm();
      }
    }, options);
    const release = () => { dragging = false; };
    window.addEventListener("pointerup", release, options);
    window.addEventListener("pointercancel", release, options);
    window.addEventListener("blur", release, options);
    rows.addEventListener("keydown", event => {
      if (!event.defaultPrevented && ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) arm();
    }, options);
    rows.addEventListener("scroll", () => {
      if ((dragging || performance.now() < until) && rows.scrollTop !== expected.current) setFollowing(false);
      expected.current = undefined;
      until = 0;
    }, options);
    return () => events.abort();
  }, [rows]);
  // The phone's sheet covers the roster; the desktop sheet sits beside it, so its controls and tracking stay.
  const covered = quickSheetShown && !toolbar;
  // A missed advance during an inspection or a covering sheet is not replayed on dismissal.
  const advance = React.useEffectEvent(() => {
    if (!following || covered || !activeIds.length || !controller.sheetRoute.boardActive ||
        rows?.querySelector("[data-targeted]") || document.querySelector('[role="dialog"]:not([data-quick-sheet])')) return;
    jump(activeIds, activeTurn);
  });
  React.useLayoutEffect(() => { advance(); }, [visibleTurn, sourceScope, rows]);
  // A chosen name on the phone's sheet returns to Board first; the row is located once the roster shows again.
  const pending = useRef<{ id: number; turn?: { slotId: string; extra: boolean } } | undefined>(undefined);
  React.useLayoutEffect(() => {
    const target = pending.current;
    if (covered || !target) return;
    pending.current = undefined;
    jump([target.id], target.turn);
    rows?.querySelector<HTMLElement>(target.turn?.extra ? `[data-turn-slot="${target.turn.slotId}"]` : `[data-entity-instance-id="${target.id}"]`)?.focus({ preventScroll: true });
  }, [covered, rows, jump]);
  const locate = (id: number, turn?: { slotId: string; extra: boolean }) => {
    setFollowing(false);
    if (covered) {
      pending.current = { id, turn };
      controller.sheetRoute.close();
    } else jump([id], turn);
  };
  const mine = (member: typeof activeMembers[number]) => sourceCombatants.some(pc => pc.instanceId === member.instanceId);
  // The phone's sheet has no board to orient: with End Turn beside its profile, the band would be empty.
  const controls = covered && (slotted || !nextButton) ? null : <div className={styles.orientation}>
      {controller.observer && <WatchingLabel />}
      {!nextButton && !controller.observer && <strong className={styles.desktopRound}>Initiative</strong>}
      {(toolbar || !slotted) && nextButton}
      {!covered && own && <button type="button" onClick={() => locate(own.instanceId)}><FiUser aria-hidden="true" /> Find me</button>}
      {!covered && !own && sourceCombatants.length > 1 && <PersonList label="Find on board" icon="locate" onChoose={id => locate(id)} phone={!toolbar}
        people={sourceCombatants.map(entity => ({
          id: entity.instanceId, name: entity.displayName ?? entity.name, note: initiativeNote(entity), acting: activeIds.includes(entity.instanceId),
        }))}
        trigger={({ ref, open, id, toggle }) => <button type="button" ref={ref} aria-haspopup="dialog" aria-expanded={open} aria-controls={id} onClick={toggle}>
          <FiUser aria-hidden="true" /> Find me</button>} />}
      {!covered && <button type="button" aria-pressed={following} onClick={() => {
        setFollowing(!following);
        if (!following) jump(activeIds, activeTurn);
      }}>{following ? <><FiCheck aria-hidden="true" /> Following</> : <><FiCrosshair aria-hidden="true" /> Follow turn</>}</button>}
    </div>;
  return <>
    {toolbar ? createPortal(controls, toolbar) : controls}
    {!controller.hasActiveSlot ? <span className={styles.turnLabel}><small>{controller.activeEntityName}</small></span>
      : <TurnLabel {...currentHeading(controller)} members={activeMembers} locate={id => locate(id, activeTurn)} />}
    {controller.nextEntityName && <TurnLabel label={nextTurn?.extra ? "Up next · Extra turn" : "Up next"}
      cue={nextMembers.some(mine) ? `You're next${nextTurn?.extra ? " · Extra turn" : ""}` : undefined} members={nextMembers} locate={id => locate(id, nextTurn)} />}
  </>;
}

/** Who a turn label names. A board that shows nobody of a turn says only that. Copies are told by the names on
 * their rows alone, so one that only passes for a copy does not stand out. */
function turnName(members: LiveEncounterController["activeMembers"]) {
  const [first, ...others] = members.map(member => member.displayName ?? member.name);
  if (first === undefined) return "Hidden combatant";
  if (!others.length) return first;
  const unnumbered = (name: string) => name.replace(/ \d+$/, "");
  const creature = unnumbered(first);
  return others.every(name => unnumbered(name) === creature) ? `${creature} ×${members.length}` : `${first} + ${others.length}`;
}

/** The heading of the Current label, with the words for a turn of this player's own. */
function currentHeading({ activeMembers, activeTurn, sourceCombatants }: LiveEncounterController) {
  const own = activeMembers.some(member => sourceCombatants.some(pc => pc.instanceId === member.instanceId));
  return {
    label: activeTurn?.extra ? "Current · Extra turn" : "Current turn",
    cue: own ? `Your turn${activeTurn?.extra ? " · Extra turn" : ""}` : undefined,
  };
}

/** Says a player's Current label once for each new turn, and nothing that label does not say. */
export function TurnAnnouncement({ controller }: { controller: LiveEncounterController }) {
  const { board, isPlayerBoard, isHistory, isBootstrapping, hasActiveSlot, activeMembers } = controller;
  const turn = isPlayerBoard && !isHistory && !isBootstrapping && hasActiveSlot ? board?.roster.schedule.occurrence?.id : undefined;
  const { label, cue } = currentHeading(controller);
  const words = turn === undefined ? "" : `${cue ?? label} · ${turnName(activeMembers)}`;
  const [said, setSaid] = useState<{ turn?: number; words: string; turns: readonly number[] }>({ words: "", turns: [] });
  if (turn !== undefined && turn !== said.turn) {
    // The turn the board opens on is not news, and one said before stays said.
    const silent = said.turn === undefined || said.turns.includes(turn);
    setSaid({ turn, words: silent ? "" : words, turns: [...said.turns, turn] });
  } else if (said.words && said.words !== words) {
    setSaid({ ...said, words: "" });
  }
  return <p role="status" aria-live="polite" className="visually-hidden">{said.words}</p>;
}

function TurnLabel({ label, members, locate, cue }: {
  cue?: string;
  label: string;
  members: LiveEncounterController["activeMembers"];
  locate: (id: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  if (open && members.length < 2) setOpen(false);
  const text = turnName(members);
  if (!members.length) return <span className={styles.turnLabel}><small>{label}</small><b>{text}</b></span>;
  const first = members[0];
  const shared = members.length > 1;
  return <>
    <button type="button" ref={anchor}
      aria-label={`${cue ?? label} · ${text}${shared ? " · Show members" : " · Find in roster"}`} data-own={cue ? true : undefined} className={styles.turnLabel}
      aria-haspopup={shared ? "dialog" : undefined} aria-controls={shared && open ? id : undefined}
      aria-expanded={shared ? open : undefined}
      onClick={() => shared ? setOpen(!open) : locate(first.instanceId)}>
      <span><small>{cue ?? label}</small><b>{text}</b></span>
      {shared ? <FiChevronDown aria-hidden="true" /> : <FiCrosshair aria-hidden="true" />}
    </button>
    {shared && open && <Popover id={id} label={label} anchorRef={anchor} onClose={() => setOpen(false)}>
      <div className={styles.sourceOptions}>
        {members.map(member => <button type="button" className={styles.sourceOption} key={member.instanceId}
          onClick={() => {
            setOpen(false);
            locate(member.instanceId);
            anchor.current?.focus();
          }}>{member.displayName ?? member.name}</button>)}
      </div>
    </Popover>}
  </>;
}
