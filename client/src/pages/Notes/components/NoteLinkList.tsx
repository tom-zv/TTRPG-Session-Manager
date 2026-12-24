import { useEffect, useId, useRef, useState } from "react";
import { FiPlus } from "react-icons/fi";
import { Popover, type PopoverAnchor } from "src/components/Popover/Popover.js";
import { linkCount, useLinkRows, type LinkRows } from "../hooks/useLinkRows.js";
import { rowRefusal, type LinkRow } from "../services/linkCompletion.js";
import styles from "./NoteLinkList.module.css";

export const linkOptionId = (listId: string, row: LinkRow) => `${listId}-${encodeURIComponent(row.key)}`;

/** The rows of a link list. Focus stays in the field that controls it. */
export function LinkListbox({ id, links, onPick }: { id: string; links: LinkRows; onPick: (row: LinkRow) => void }) {
  const list = useRef<HTMLUListElement>(null);
  const { rows, active, message, more, truncated } = links;
  const activeId = active ? linkOptionId(id, active) : null;

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  return (
    <>
      <ul ref={list} id={id} role="listbox" aria-label="Links" className={styles.list}>
        {rows.map(row => {
          const refusal = rowRefusal(row);
          return (
            // The controlling field has the keys; the rows only need a pointer.
            // eslint-disable-next-line jsx-a11y/click-events-have-key-events
            <li
              key={row.key}
              id={linkOptionId(id, row)}
              role="option"
              aria-selected={row === active}
              aria-disabled={refusal !== null || undefined}
              className={styles.option}
              data-kind={row.kind}
              // A press must not take focus from the field.
              onMouseDown={event => event.preventDefault()}
              onClick={() => { if (!refusal) onPick(row); }}
              style={row.kind === "heading" ? { paddingInlineStart: `${row.level * 0.75}rem` } : undefined}
            >
              {row.kind === "note" && (
                <>
                  <span className={styles.name}>{row.title}</span>
                  <span className={styles.detail}>{row.folder}</span>
                </>
              )}
              {row.kind === "heading" && <span className={styles.name}>{row.label}</span>}
              {row.kind === "block" && (
                <>
                  <span className={styles.name}>^{row.id}</span>
                  <span className={styles.detail}>{row.excerpt}</span>
                </>
              )}
              {row.kind === "create" && (
                <span className={styles.name}><FiPlus aria-hidden="true" /> Create note “{row.name}”…</span>
              )}
              {refusal && <span className={styles.reason}>{refusal}</span>}
            </li>
          );
        })}
      </ul>
      {message && <p className={styles.message}>{message}</p>}
      {more && <p className={styles.message}>More notes match. Keep typing.</p>}
      {truncated && <p className={styles.message}>The vault list was cut, so some notes are missing.</p>}
    </>
  );
}

interface LinkPopoverProps {
  anchor: PopoverAnchor;
  fromPath: string;
  /** The text of the note being written, for its own headings and blocks. */
  content: string;
  /** What the field holds at first, such as the link being changed. */
  initialQuery?: string;
  embed?: boolean;
  onPick: (link: NonNullable<ReturnType<LinkRows["link"]>>) => void;
  /** Offers to create a note the typed name does not find. */
  onCreate?: (name: string) => void;
  /** `returnFocus` is true when it was closed from the keyboard. */
  onClose: (returnFocus: boolean) => void;
}

/** The link list with its own search field, for choosing a link without typing it into a note. */
export function LinkPopover({ anchor, fromPath, content, initialQuery = "", embed = false, onPick, onCreate, onClose }: LinkPopoverProps) {
  const [text, setText] = useState(initialQuery);
  const [composing, setComposing] = useState(false);
  const [target = "", fragment] = text.split(/#(.*)/, 2);
  const links = useLinkRows({ target: target.trim(), fragment: fragment ?? null, embed }, fromPath, content, onCreate !== undefined);
  const id = useId();
  const listId = `${id}-list`;
  const anchorRef = useRef<PopoverAnchor | null>(anchor);
  anchorRef.current = anchor;
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus({ preventScroll: true }), []);

  const pick = (row: LinkRow) => {
    if (row.kind === "create") return onCreate?.(row.name);
    const link = links.link(row);
    if (link) onPick(link);
  };

  return (
    <Popover id={id} label="Link to note" anchorRef={anchorRef} className={styles.popover} onClose={onClose}>
      <input
        ref={input}
        type="text"
        role="combobox"
        aria-label="Note, #heading or #^block"
        aria-expanded="true"
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={links.active ? linkOptionId(listId, links.active) : undefined}
        placeholder="Note, then # for a heading"
        spellCheck={false}
        autoComplete="off"
        className={styles.input}
        value={text}
        onChange={event => setText(event.target.value)}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
        onKeyDown={event => {
          if (composing || event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            links.move(event.key === "ArrowDown" ? 1 : -1);
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (links.active) pick(links.active);
          } else if (event.key === "#") {
            const name = links.completesTo();
            if (name === null) return;
            // The highlighted note is taken first, so `#` lists its headings.
            event.preventDefault();
            setText(`${name}#`);
          }
        }}
      />
      <LinkListbox id={listId} links={links} onPick={pick} />
      <span className="visually-hidden" role="status">{linkCount(links)}</span>
    </Popover>
  );
}
