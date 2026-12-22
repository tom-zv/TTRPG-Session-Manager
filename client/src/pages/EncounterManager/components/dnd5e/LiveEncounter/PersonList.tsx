import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { FiCheck, FiChevronRight, FiCrosshair, FiX } from "react-icons/fi";
import Dialog from "src/components/Dialog/Dialog.js";
import { Popover } from "src/components/Popover/Popover.js";
import styles from "./PersonList.module.css";

export type Person = {
  id: number;
  name: string;
  /** A second line: initiative and the remembered tab for a sheet switch, initiative for Find me. */
  note: string;
  acting: boolean;
  /** The open sheet: a check instead of the next arrow. */
  current?: boolean;
};

type PersonListProps = {
  /** The dialog's name: "Switch sheet" or "Find on board". */
  label: string;
  people: readonly Person[];
  trigger: (props: {
    ref: React.RefObject<HTMLButtonElement | null>; open: boolean; id: string | undefined; toggle: () => void;
  }) => ReactNode;
  icon: "locate" | "switch";
  onChoose: (id: number) => void;
  /** A phone shows the list as a bottom sheet; a desktop board anchors it to its trigger. */
  phone?: boolean;
};

/** The study's people list: one row per eligible character with the acting mark, in a dialog anchored to its trigger. */
export function PersonList({ label, people, trigger, icon, onChoose, phone = false }: PersonListProps) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const shown = open && people.length > 0;
  if (open && !people.length) setOpen(false);
  const close = () => setOpen(false);
  // Focus the current (or first) row once when the list opens; a later render leaves focus where the player put it.
  const focused = useRef(false);
  if (!shown) focused.current = false;
  // The row the player last had focus on: if it leaves the list, the nearest remaining row takes focus.
  const listRef = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<{ id: number; index: number } | null>(null);
  useEffect(() => {
    const last = lastFocus.current;
    const list = listRef.current;
    if (!shown || !last || !list || people.some(person => person.id === last.id)) return;
    const buttons = list.querySelectorAll<HTMLButtonElement>("button");
    if (list.contains(document.activeElement)) return;
    lastFocus.current = null;
    buttons[Math.min(last.index, buttons.length - 1)]?.focus();
  }, [people, shown]);
  const focusOnOpen = (button: HTMLButtonElement | null) => {
    if (!button || focused.current) return;
    focused.current = true;
    button.focus();
  };
  const rows = (
    <div className={styles.list} role="group" aria-label={label} ref={listRef}>
      {people.map((person, index) => (
        <button key={person.id} type="button" className={styles.person} aria-current={person.current ? "true" : undefined}
          ref={person.current || (index === 0 && !people.some(entry => entry.current)) ? focusOnOpen : undefined}
          onFocus={() => { lastFocus.current = { id: person.id, index }; }}
          onClick={() => {
            close();
            onChoose(person.id);
            anchor.current?.focus({ preventScroll: true });
          }}>
          <span className={styles.name}>{person.name}<small>{person.note}</small></span>
          {person.acting && <span className={styles.acting}>Acting</span>}
          {icon === "locate" ? <FiCrosshair aria-hidden="true" /> : person.current ? <FiCheck aria-hidden="true" /> : <FiChevronRight aria-hidden="true" />}
        </button>
      ))}
    </div>
  );
  return <>
    {trigger({ ref: anchor, open: shown, id: shown ? id : undefined, toggle: () => setOpen(!open) })}
    {shown && (phone
      ? <Dialog isOpen title={label} className={styles.sheet} returnFocusRef={anchor} keepScrollOnReturn onClose={close}>{rows}</Dialog>
      : <Popover id={id} label={label} anchorRef={anchor} onClose={close} className={styles.popover}>
        <div className={styles.heading}>
          <h2>{label}</h2>
          <button type="button" aria-label="Close" onClick={() => { close(); anchor.current?.focus(); }}><FiX aria-hidden="true" /></button>
        </div>
        {rows}
      </Popover>)}
  </>;
}
