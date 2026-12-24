import styles from "./PlayerActions.module.css";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { HpDisplay } from "shared/domain/encounters/dnd5e/view.js";
import { isEnded, playerLine } from "../../LiveEncounter/Console/usePlayerActivity.js";
import { usePlayerActivityState } from "../../LiveEncounter/Console/PlayerActivity.js";
import type { SentOperation } from "../../../../hooks/useGenericLiveEncounter.js";
import { memberLabel } from "../Effects/useEffectPicker.js";

const DISPLAY_MS = 6000;

/**
 * What an action did to one combatant, as plain facts. The wording is chosen when the notice is shown,
 * from the viewer's board at that moment, so a confirmation sent while HP was exact never outlives it.
 */
export type NoticeEntry = { id: number; kind: "damage" | "heal" | "hp" | "temp"; amount?: number; from?: number; to?: number };
/** `operation`: what the server made of it, which is all that its Undo is about. */
type Notice = { entries: readonly NoticeEntry[]; id: number; scope: string; operation?: SentOperation } | undefined;
type Announce = (entries: readonly NoticeEntry[], scope: string, operation?: SentOperation) => void;
type Held = { notice: Notice; epoch: number };
const NoticeContext = createContext<{ notice: Notice; announce: Announce; dismiss: () => void } | null>(null);

/** One quiet confirmation for the board: what was sent, never what remains of hidden HP. */
export function PlayerActionNoticeProvider({ children, epoch = 0 }: { children: ReactNode; epoch?: number }) {
  const [held, setHeld] = useState<Held>({ notice: undefined, epoch });
  // A result belongs to the board it was sent against. Reading the board again, as a rejoin does, retires it:
  // what the player may see of that combatant can have changed since.
  if (held.epoch !== epoch) setHeld({ notice: undefined, epoch });
  const notice = held.notice;
  const setNotice = useCallback((next: Notice) => setHeld(previous => ({ ...previous, notice: next })), []);
  const clearLine = usePlayerActivityState()?.dismiss;
  const announce = useCallback<Announce>((entries, scope, operation) => {
    clearLine?.();
    setHeld(previous => ({ ...previous, notice: { entries, scope, operation, id: (previous.notice?.id ?? 0) + 1 } }));
  }, [clearLine]);
  const dismiss = useCallback(() => setNotice(undefined), [setNotice]);
  const value = useMemo(() => ({ notice, announce, dismiss }), [notice, announce, dismiss]);
  return <NoticeContext value={value}>{children}</NoticeContext>;
}

export const useAnnounce = () => useContext(NoticeContext)?.announce;

function describe(entry: NoticeEntry, member: DnD5eEntity, display: HpDisplay): string {
  const name = memberLabel(member, false);
  const known = entry.from !== undefined && entry.to !== undefined;
  if (display === "exact" && known) {
    return entry.kind === "temp" ? `${name} temporary HP ${entry.from} → ${entry.to}` : `${name} ${entry.from} → ${entry.to} HP`;
  }
  if (entry.kind === "damage") return `Sent ${entry.amount} damage to ${name}.`;
  if (entry.kind === "heal") return `Sent ${entry.amount} healing to ${name}.`;
  return `Updated ${name}.`;
}

/** More than three are counted, not listed. */
function describeMany(entries: readonly NoticeEntry[]) {
  const [{ kind, amount }] = entries;
  return `Sent ${kind === "heal" ? `${amount} healing` : "damage"} to ${entries.length} targets.`;
}

/**
 * A name that stops being visible to this player leaves with it, and so do numbers they may no longer
 * read. A notice from another board is never shown. What became of a correction takes its place.
 */
export function PlayerActionNotice({ visible, hpDisplayFor, scope }: {
  visible: readonly DnD5eEntity[];
  hpDisplayFor: (entity: DnD5eEntity) => HpDisplay;
  scope: string;
}) {
  const held = useContext(NoticeContext), activity = usePlayerActivityState();
  const notice = held?.notice, dismissNotice = held?.dismiss;
  const line = activity && !activity.open ? activity.line : undefined;
  const members = notice?.scope === scope ? notice.entries.map(entry => visible.find(member => member.instanceId === entry.id)) : [];
  const told = notice && members.length && members.every(member => member !== undefined)
    ? notice.entries.length > 3 ? describeMany(notice.entries) : notice.entries.map((entry, index) => describe(entry, members[index]!, hpDisplayFor(members[index]!))).join(" · ") : "";
  const text = line ? playerLine(line, activity!.losses) : told;
  const operation = line?.status === "done" ? line.operation : line ? undefined : told ? notice?.operation : undefined;
  const kind = line?.kind === "undo" ? "redo" : "undo";
  // Somebody on their way to a button keeps it.
  const box = useRef<HTMLDivElement>(null);
  const passing = !line || isEnded(line), clearLine = activity?.dismiss;
  useEffect(() => {
    if (!text || !passing) return;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      timer = setTimeout(() => {
        if (box.current?.matches(":focus-within, :hover")) return wait();
        dismissNotice?.();
        clearLine?.();
      }, DISPLAY_MS);
    };
    wait();
    return () => clearTimeout(timer);
  }, [text, passing, notice, dismissNotice, clearLine]);
  const button = (name: string, run: () => void, off = false) => <button type="button" aria-disabled={off || undefined}
    onKeyDown={event => { if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault(); }}
    onClick={event => { if (!off && event.detail < 2) run(); }}>{name}</button>;
  return <div ref={box} className={styles.notice} data-empty={!text || undefined}>
    <p role="status">{text}</p>
    {text && activity && <>
      {operation && button(kind === "undo" ? "Undo" : "Redo", () => activity.correct(operation, kind), !activity.ready)}
      {line?.status === "unread" && button("Check again", activity.recheck)}
      {passing && <button type="button" aria-label="Dismiss" className={styles.dismiss} onClick={() => { dismissNotice?.(); clearLine?.(); }}>×</button>}
    </>}
  </div>;
}
