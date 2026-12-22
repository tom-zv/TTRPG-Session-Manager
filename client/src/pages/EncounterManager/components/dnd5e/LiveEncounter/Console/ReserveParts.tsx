import { useEffect, useRef, type ReactNode } from "react";
import { FiCheck, FiChevronDown, FiX } from "react-icons/fi";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { CreatureMark } from "../../Shared/DnD5eEntityRow/CreatureMark.js";
import { alike, extraLabel, type SharingBoard } from "../../Shared/Menus/sharedTurns.js";
import styles from "./Reserves.module.css";

/** One turn of a list, opened in place. */
export function TurnRow({ id, name, about, seen, score, members, open, toggle, children }: {
  id: string; name: string; about: string; seen: string; score: string; members: readonly DnD5eEntity[];
  open: boolean; toggle: () => void; children?: ReactNode;
}) {
  const [first] = members;
  const row = useRef<HTMLElement>(null);
  // A turn low in the list opens its controls below the edge of the popup.
  useEffect(() => { if (open) row.current?.scrollIntoView?.({ block: "nearest" }); }, [open]);
  return <section ref={row} className={styles.turn} data-open={open || undefined}>
    <button type="button" className={styles.entry} data-entry={id} aria-expanded={open} onClick={toggle}>
      <CreatureMark iconKey={alike(members) ? first.iconKey : undefined} affiliation={first.affiliation ?? first.role} />
      <span className={styles.who}><strong>{name}</strong> <small>{about}</small></span>{" "}
      <span className={styles.seen}>{seen}</span>{" "}
      <span className={styles.score}>{score}</span>
      <FiChevronDown aria-hidden="true" />
    </button>
    {children}
  </section>;
}

/** Who of a shared turn moves. Everyone is chosen until the GM leaves someone out. */
export function MemberPicks({ board, members, ids, label, state, toggle, disabled }: {
  board: SharingBoard; members: readonly DnD5eEntity[]; ids: readonly number[]; label: string; disabled: boolean;
  state: (member: DnD5eEntity, chosen: boolean) => ReactNode; toggle: (id: number) => void;
}) {
  if (members.length < 2) return null;
  const same = alike(members);
  return <div className={styles.members} role="group" aria-label={label}>
    {members.map(member => {
      const chosen = ids.includes(member.instanceId);
      return <button key={member.instanceId} type="button" className={styles.person} aria-pressed={chosen} disabled={disabled}
        onClick={() => toggle(member.instanceId)}>
        <span><b>{same && board.numberOf(member) || board.nameOf(member)}</b> <em>{extraLabel(member)}</em></span>{" "}
        <small>{state(member, chosen)}</small>
      </button>;
    })}
  </div>;
}

export const hpText = (member: DnD5eEntity) => member.role === "pc" ? "Sheet HP" : `${member.currentHp} HP`;

/** What a move did, read from the board after it. */
export function Moved({ title, text, dismiss }: { title: string; text: string; dismiss: () => void }) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => { row.current?.focus({ preventScroll: true }); }, []);
  return <div ref={row} className={styles.moved} role="status" tabIndex={-1}>
    <FiCheck aria-hidden="true" />
    <div><strong>{title}</strong><p>{text}</p></div>
    <button type="button" className={styles.quiet} aria-label="Dismiss confirmation" onClick={dismiss}><FiX aria-hidden="true" /></button>
  </div>;
}
