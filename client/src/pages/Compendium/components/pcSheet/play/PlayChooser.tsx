import { useId, useRef, useState, type RefObject } from "react";
import { FiSliders } from "react-icons/fi";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { Popover } from "src/components/Popover/Popover.js";
import { usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { useBuildSave } from "../features/buildChanges.js";
import styles from "./PlayTab.module.css";

export type ChooserEntry = { key: string; label: string; hint?: string; suggested: boolean; shown: boolean };
export type ChooserGroup = { label: string; entries: ChooserEntry[] };

type PlayChooserProps = {
  /** What is chosen, in the accessible names: "features" → "Choose features for Play". */
  noun: string;
  note: string;
  empty: string;
  groups: ChooserGroup[];
  /** The build that shows exactly `shown` among the listed entries. */
  apply: (build: PcBuild, shown: ReadonlySet<string>) => PcBuild;
};

function ChooserPopover({ noun, note, empty, groups, apply, anchorRef, onClose }: PlayChooserProps & {
  anchorRef: RefObject<HTMLButtonElement | null>;
  onClose: (returnFocus: boolean) => void;
}) {
  const save = useBuildSave();
  const id = useId();
  const entries = groups.flatMap(group => group.entries);
  const keysOf = (keep: (entry: ChooserEntry) => boolean) => new Set(entries.filter(keep).map(entry => entry.key));
  const [draft, setDraft] = useState(() => keysOf(entry => entry.shown));
  const toggle = (key: string, on: boolean) => setDraft(current => {
    const next = new Set(current);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  });

  return (
    <Popover id={id} label={`Choose ${noun} for Play`} anchorRef={anchorRef} className={styles.choosePopover} onClose={returnFocus => onClose(returnFocus)}>
      <form
        className={styles.chooseForm}
        onSubmit={async event => {
          event.preventDefault();
          const outcome = await save.save(build => apply(build, draft), { describe: () => `Play ${noun} updated.` });
          if (outcome?.kind === "ok") onClose(true);
        }}
      >
        <header className={styles.chooseHeader}>
          <strong>Show on Play</strong>
          <span className={styles.muted}>{note}</span>
        </header>
        <div className={styles.chooseGroups}>
          {groups.filter(group => group.entries.length > 0).map(group => (
            <fieldset key={group.label} className={styles.chooseGroup}>
              <legend>{group.label}</legend>
              {group.entries.map(entry => (
                <label key={entry.key} className={styles.chooseOption}>
                  <input type="checkbox" checked={draft.has(entry.key)} onChange={event => toggle(entry.key, event.target.checked)} />
                  <span>{entry.label}</span>
                  {entry.hint && <span className={styles.chooseHint}>{entry.hint}</span>}
                </label>
              ))}
            </fieldset>
          ))}
          {entries.length === 0 && <p className={styles.muted}>{empty}</p>}
        </div>
        <div className={styles.chooseActions}>
          <Button size="sm" variant="ghost" onClick={() => setDraft(keysOf(entry => entry.suggested))}>Use suggestions</Button>
          <Button size="sm" variant="ghost" onClick={() => onClose(true)}>Cancel</Button>
          <Button size="sm" type="submit" variant="primary" disabled={save.command.locked} loading={save.command.pending}>Save</Button>
        </div>
        <CommandNote command={save.command} />
      </form>
    </Popover>
  );
}

/** A module heading's "what shows here" control. Hidden without permission to edit the build. */
export function PlayChooser(props: PlayChooserProps) {
  const { context } = usePcSheetAdapter();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  if (!context.capabilities.editBuild) return null;
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={styles.headingIconButton}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Choose ${props.noun} for Play`}
        title={`Choose ${props.noun}`}
        onClick={() => setOpen(current => !current)}
      >
        <FiSliders aria-hidden="true" />
      </button>
      {open && (
        <ChooserPopover
          {...props}
          anchorRef={anchorRef}
          onClose={returnFocus => {
            setOpen(false);
            if (returnFocus) anchorRef.current?.focus();
          }}
        />
      )}
    </>
  );
}
