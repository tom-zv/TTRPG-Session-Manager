import styles from "./PlayerActions.module.css";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { HpDisplay } from "shared/domain/encounters/dnd5e/view.js";
import { memberLabel } from "../Effects/useEffectPicker.js";

const DISPLAY_MS = 6000;

/**
 * What an action did to one combatant, as plain facts. The wording is chosen when the notice is shown,
 * from the viewer's board at that moment, so a confirmation sent while HP was exact never outlives it.
 */
export type NoticeEntry = { id: number; kind: "damage" | "heal" | "hp" | "temp"; amount?: number; from?: number; to?: number };
type Notice = { entries: readonly NoticeEntry[]; id: number; scope: string } | undefined;
type Held = { notice: Notice; epoch: number };
const NoticeContext = createContext<{ notice: Notice; announce: (entries: readonly NoticeEntry[], scope: string) => void } | null>(null);

/** One quiet confirmation for the board: what was sent, never what remains of hidden HP. */
export function PlayerActionNoticeProvider({ children, epoch = 0 }: { children: ReactNode; epoch?: number }) {
  const [held, setHeld] = useState<Held>({ notice: undefined, epoch });
  // A result belongs to the board it was sent against. Reading the board again, as a rejoin does, retires it:
  // what the player may see of that combatant can have changed since.
  if (held.epoch !== epoch) setHeld({ notice: undefined, epoch });
  const notice = held.notice;
  const setNotice = useCallback((next: Notice) => setHeld(previous => ({ ...previous, notice: next })), []);
  const announce = useCallback((entries: readonly NoticeEntry[], scope: string) =>
    setHeld(previous => ({ ...previous, notice: { entries, scope, id: (previous.notice?.id ?? 0) + 1 } })), []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), DISPLAY_MS);
    return () => clearTimeout(timer);
  }, [notice, setNotice]);
  const value = useMemo(() => ({ notice, announce }), [notice, announce]);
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
 * read. A notice from another board is never shown.
 */
export function PlayerActionNotice({ visible, hpDisplayFor, scope }: {
  visible: readonly DnD5eEntity[];
  hpDisplayFor: (entity: DnD5eEntity) => HpDisplay;
  scope: string;
}) {
  const notice = useContext(NoticeContext)?.notice;
  const members = notice?.scope === scope ? notice.entries.map(entry => visible.find(member => member.instanceId === entry.id)) : [];
  const text = notice && members.length && members.every(member => member !== undefined)
    ? notice.entries.length > 3 ? describeMany(notice.entries) : notice.entries.map((entry, index) => describe(entry, members[index]!, hpDisplayFor(members[index]!))).join(" · ") : "";
  return <p role="status" className={styles.notice}>{text}</p>;
}
