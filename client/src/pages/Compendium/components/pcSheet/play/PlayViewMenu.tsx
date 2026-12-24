import { createContext, useContext, useEffect, useId, useRef, useState, type RefObject } from "react";
import { FiSliders } from "react-icons/fi";
import type { ActionEntry } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { isPositionalPlayKey } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { playChoice } from "shared/domain/users/playViews.js";
import type { PlayViewControl } from "src/api/query/usePlayViews.js";
import { Popover } from "src/components/Popover/Popover.js";
import { usePcSheetAdapter } from "../adapter.js";
import styles from "./PlayTab.module.css";

/**
 * The GM's own choices for this character's Play, given only by the GM's reader on the board. The Compendium and
 * every player's sheet leave it out, so they always show what the player chose.
 */
export const PlayViewContext = createContext<PlayViewControl | undefined>(undefined);

const TIMING = { action: "Action", "bonus action": "Bonus action", reaction: "Reaction", other: "Other" } as const;

/** Two sources can give the same action: each then says where it comes from, or which one it is. */
function useDetails(entries: readonly ActionEntry[]): ReadonlyMap<string, string> {
  const { sheet } = usePcSheetAdapter();
  const twins = Map.groupBy(entries, entry => entry.label.trim().toLowerCase());
  return new Map(entries.map(entry => {
    const same = twins.get(entry.label.trim().toLowerCase()) ?? [];
    if (same.length < 2) return [entry.key, TIMING[entry.timing]];
    const source = entry.kind === "spell" ? sheet.build.spellSources.find(({ id }) => id === entry.spell.sourceId)?.origin.name : undefined;
    return [entry.key, [TIMING[entry.timing], source, `${same.indexOf(entry) + 1} of ${same.length}`].filter(Boolean).join(" · ")];
  }));
}

/** `entries` as the player has them. `onChange` ends any temporary look, so the choice is seen at once. */
export function PlayViewMenu({ entries, onChange }: { entries: readonly ActionEntry[]; onChange: () => void }) {
  const control = useContext(PlayViewContext);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  if (!control) return null;
  return (
    <>
      <button ref={anchorRef} type="button" className={styles.headingIconButton} aria-haspopup="dialog" aria-expanded={open}
        data-problem={control.problem && ""} aria-label={control.problem ? "Customize my actions. Check your last change" : "Customize my actions"}
        title="Customize my actions" onClick={() => setOpen(current => !current)}>
        <FiSliders aria-hidden="true" />
      </button>
      {open && <Menu control={control} entries={entries} onChange={onChange} anchorRef={anchorRef} onClose={() => setOpen(false)} />}
    </>
  );
}

function Menu({ control, entries, onChange, anchorRef, onClose }: {
  control: PlayViewControl; entries: readonly ActionEntry[]; onChange: () => void;
  anchorRef: RefObject<HTMLButtonElement | null>; onClose: () => void;
}) {
  const { sheet } = usePcSheetAdapter();
  const id = useId();
  const titleRef = useRef<HTMLElement>(null);
  const details = useDetails(entries);
  const { view, open, reread } = control;
  // Another tab may have chosen since. What is on its way from here is kept on top.
  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true });
    reread();
  }, [reread]);
  const change = (send: () => void) => {
    if (!open) return;
    send();
    onChange();
  };
  return (
    <Popover id={id} label={`My actions · ${sheet.entity.name}`} anchorRef={anchorRef} align="end" maxHeight={560} className={styles.playViewMenu} onClose={onClose}>
      <header className={styles.playViewTitle}>
        <strong ref={titleRef} tabIndex={-1}>My actions · {sheet.entity.name}</strong>
        <button type="button" className={styles.headingIconButton} aria-label="Close my actions"
          onClick={() => { onClose(); anchorRef.current?.focus(); }}>×</button>
      </header>
      <p className={styles.playViewNote}>Changes affect only your Play tab. All named reactions remain in the full list.</p>
      <Status control={control} />
      {entries.map(entry => {
        const choice = playChoice(view, entry.key);
        const player = `Player · ${entry.shown ? "Shown" : "Hidden"}`;
        const detail = details.get(entry.key);
        return (
          <label key={entry.key} className={styles.playViewSetting}>
            <span>{entry.label}<small>{detail}</small></span>
            {isPositionalPlayKey(entry.key) ? <span className={styles.playViewFixed}>{player}</span> : (
              <select data-changed={choice !== undefined || undefined} aria-label={`${entry.label} on my Play tab${detail?.includes("·") ? ` (${detail})` : ""}`}
                aria-disabled={!open || undefined} value={choice === undefined ? "player" : choice ? "show" : "hide"}
                onChange={event => {
                  const { value } = event.target;
                  change(() => control.choose(entry.key, value === "player" ? null : value === "show"));
                }}>
                <option value="player">{player}</option>
                <option value="show">Show</option>
                <option value="hide">Hide</option>
              </select>
            )}
          </label>
        );
      })}
      {entries.length === 0 && <p className={styles.muted}>No attacks, spells or timed features yet.</p>}
      <button type="button" className={styles.playViewReset} aria-disabled={!open || undefined} onClick={() => change(control.followPlayer)}>Follow player for all</button>
    </Popover>
  );
}

function Status({ control: { loaded, loadFailed, saving, problem, reread } }: { control: PlayViewControl }) {
  const retry = <button type="button" className={styles.playViewReset} onClick={reread}>Read again</button>;
  if (problem?.read === "failed") {
    return <p role="alert" className={styles.playViewStatus}>
      {problem.kind === "refused" ? "Your last change was not saved." : "No answer came, so your last change may or may not be saved."} Your choices could not be read again. {retry}</p>;
  }
  if (problem) {
    return <p role="alert" className={styles.playViewStatus}>
      {problem.kind === "refused" ? `Your last change was not saved: ${problem.message}.` : "No answer came to your last change."}
      {problem.read === "reading" ? " Reading your saved choices…" : " These are your saved choices now."}</p>;
  }
  if (loadFailed) return <p role="alert" className={styles.playViewStatus}>Could not read your choices. {retry}</p>;
  if (!loaded) return <p role="status" className={styles.playViewStatus}>Reading your choices…</p>;
  return <p role="status" className="visually-hidden">{saving ? "Saving…" : ""}</p>;
}
