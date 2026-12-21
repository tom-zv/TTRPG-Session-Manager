import { useContext, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { isStandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import { projectEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { controlsEntity } from "shared/domain/encounters/dnd5e/view.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { ConditionIcon } from "src/components/CombatEffects/ConditionIcon.js";
import { CONDITION_REMINDERS } from "src/components/CombatEffects/conditionIcons.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { EffectIcon } from "src/pages/Compendium/components/effects/EffectEditor.js";
import { describe, references, StatusDetails } from "./StatusDetails.js";
import details from "./StatusDetails.module.css";
import { memberLabel, shownEffectName, EffectBoard, type useEffectPicker } from "./useEffectPicker.js";
import styles from "./StatusPicker.module.css";
import slotStyles from "./StatusBadges.module.css";

export const titleCase = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);
export function statusEntries(member: DnD5eEntity, board: ReturnType<typeof useEffectPicker> | null) {
  const effects = board?.effects;
  const projection = effects && projectEffects(effects, member.instanceId);
  const entries = new Map<string, {
    key: string; name: string; code?: string; glyph?: string; tint?: string; details: string[]; count: number;
    /** The effects behind a standard condition with who caused each, as the viewer is allowed to name them. */
    causes: string[];
  }>();
  // Group by the stored and the shown name together, so two sources the viewer tells apart stay two entries.
  const add = (name: string, details: string, code?: string, glyph?: string, tint?: string, stored = name) => {
    const key = code ?? `effect:${stored}|${name}`;
    const entry = entries.get(key) ?? { key, name, code, glyph, tint, details: [], count: 0, causes: [] };
    entry.count++;
    if (details) entry.details.push(details);
    entries.set(key, entry);
  };
  if (board && controlsEntity(board.viewer, member) && effects?.pending.some(p => p.instanceId === member.instanceId)) {
    add("Pending save", "", undefined, "hourglass");
  }
  if (member.isConcentrating) add("Concentrating", "", undefined, "eye");
  if (member.exhaustion) add("Exhaustion " + member.exhaustion, "", "exhaustion");
  for (const condition of member.conditions ?? []) {
    const code = condition.name.toLowerCase();
    add(isStandardCondition(code) ? titleCase(code) : condition.name, "", code);
  }
  for (const [code, causes] of projection?.badges ?? []) {
    // An effect's own condition shows even before the sheet's list has caught up with it.
    if (!entries.has(code) && isStandardCondition(code)) add(titleCase(code), "", code);
    const entry = entries.get(code);
    if (entry) entry.count = causes.length;
  }
  for (const { snapshot, recipientId, remaining, applicationId } of projection?.effects ?? []) {
    const app = effects?.applications.find(a => a.id === applicationId);
    const shown = app && board ? shownEffectName(board.viewer, board.members, app, snapshot.name) : snapshot.name;
    const source = app && board && (typeof app.source === "number" ? describe(board, app.source)
      : app.source === "environment" ? "Environment" : "Manual");
    const detail = [snapshot.variant?.name, remaining !== null && `${remaining} remaining`,
      ...snapshot.reminders?.map(r => r.text) ?? [], snapshot.reference].filter(Boolean).join(" · ");
    const code = snapshot.name.toLowerCase();
    const active = projection?.badges.get(code)?.some(c => c !== "fall" && "recipientId" in c && c.recipientId === recipientId);
    // The conditions this one application holds on this recipient, implied ones included.
    const held = [...projection?.badges ?? []].filter(([key, causes]) => entries.has(key) &&
      causes.some(c => c !== "fall" && "applicationId" in c && c.applicationId === applicationId && c.recipientId === recipientId))
      .map(([key]) => key);
    if (snapshot.suppress.some(name => name === code) && !active) {
      add(shown + " (suppressed)", detail, undefined, snapshot.glyph, snapshot.tint, snapshot.name + " (suppressed)");
    } else if (held.length) {
      // The effect is the cause of those icons, so it is named there and not shown as a second, unrelated entry.
      for (const key of held) {
        const entry = entries.get(key)!;
        if (detail) entry.details.push(detail);
        entry.causes.push(source ? `${shown} (${source})` : shown);
      }
    } else add(shown, detail, undefined, snapshot.glyph, snapshot.tint, snapshot.name);
  }
  if (!entries.size && board?.viewer.isGm && effects?.applications.some(app => references(app, member.instanceId))) {
    add("Linked effects", "Review sources and turns before removing this combatant");
  }
  return [...entries.values()];
}

const focusVisible = (element: Element) => {
  try { return element.matches(":focus-visible"); } catch { return true; }
};

type Entry = ReturnType<typeof statusEntries>[number];
const causeNames = (entry: Entry) => [...new Set(entry.causes)].join(", ");
const entryLabel = (entry: Entry) =>
  entry.name + (entry.count > 1 ? " ×" + entry.count : "") + (entry.causes.length ? " from " + causeNames(entry) : "");
const entryTitle = (e: Entry) =>
  [e.name, e.causes.length && "From " + causeNames(e), isStandardCondition(e.code) && CONDITION_REMINDERS[e.code], ...e.details]
    .filter(Boolean).join(" · ");

/**
 * Effects as separate icons. `slots` is how many fit: when there are more, the last slot becomes +N for the rest.
 * A number on an icon counts the causes of that one condition and is not the overflow count.
 */
export function StatusBadges({ member, className, manage, slots = 4, size = 19, verb = "Inspect", add = true, row }: {
  member: DnD5eEntity; className?: string; manage?: string; slots?: number; size?: number;
  /** Starts the accessible label. A tile says "Conditions of" so it never repeats its row's "Inspect". */
  verb?: string;
  /** The ＋ that opens the picker. A tile leaves it to its row and the menu. */
  add?: boolean;
  /** A GM roster row: the study's 28×33 slots. */
  row?: boolean;
}) {
  const board = useContext(EffectBoard);
  // A late acknowledgement may close only the opening that sent the change.
  const [opened, setOpened] = useState<{ instanceId: number }>();
  const trigger = useRef<HTMLElement | null>(null);
  // Hover has the native title. A keyboard user gets the same lines as a visible hint.
  const [hint, setHint] = useState<DOMRect>();
  const open = (event: { currentTarget: HTMLElement }) => {
    trigger.current = event.currentTarget;
    setOpened({ instanceId: member.instanceId });
  };
  const close = () => setOpened(current => current === opened ? undefined : current);
  const entries = statusEntries(member, board);
  const name = memberLabel(member, !!board?.viewer.isGm);
  const available = add && board?.targets?.phase !== "ended" && board?.targets?.members.some(m => m.instanceId === member.instanceId);
  if (!entries.length && !available && !manage && !opened) return null;
  const visible = entries.length > slots ? entries.slice(0, slots - 1) : entries;
  const rest = entries.slice(visible.length);
  const summary = entries.map(entryLabel).join(", ");
  return <div className={`${className ?? ""} ${slotStyles.slots}`} data-row={row || undefined} style={{ "--slot-size": `${size}px` } as CSSProperties}>
    {manage ? <button type="button" className="btn btn-sm btn-secondary" onClick={open}>{manage}</button>
      : entries.length > 0 && <button type="button" className={slotStyles.trigger} aria-label={`${verb} ${name} · ${summary}`}
        title={entries.map(entryTitle).join("\n")} onClick={open}
        onFocus={event => setHint(focusVisible(event.currentTarget) ? event.currentTarget.getBoundingClientRect() : undefined)}
        onBlur={() => setHint(undefined)}>
        {visible.map(entry => <span key={entry.key} className={slotStyles.slot} title={entryTitle(entry)}>
          {isStandardCondition(entry.code) ? <ConditionIcon code={entry.code} size={size} tone="ivory" decorative />
            : <span className={styles.round}><EffectIcon glyph={entry.glyph} tint={entry.tint} /></span>}
          {entry.count > 1 && <span className={slotStyles.causes} aria-hidden="true">{entry.count}</span>}
        </span>)}
        {rest.length > 0 && <span className={`${slotStyles.slot} ${slotStyles.more}`} title={rest.map(entryTitle).join("\n")}>+{rest.length}</span>}
      </button>}
    {hint && createPortal(<div role="presentation" aria-hidden="true" className={slotStyles.hint}
      style={{ insetInlineStart: Math.max(8, hint.right - 280), ...(hint.bottom > window.innerHeight * 0.6
        ? { insetBlockEnd: window.innerHeight - hint.top + 4 } : { insetBlockStart: hint.bottom + 4 }) }}>
      {entries.map(entry => <p key={entry.key}>{entryTitle(entry)}</p>)}
    </div>, document.body)}
    {!manage && available && <button type="button" className={`${styles.open} ${slotStyles.add}`} aria-label={`Conditions and effects for ${name}`}
      title="Conditions and effects" onKeyDown={e => { if (e.key === "Enter" && e.repeat) e.preventDefault(); }}
      onClick={() => board?.open(member.instanceId)}>＋</button>}
    {opened?.instanceId === member.instanceId && <Dialog isOpen title={name} onClose={close} returnFocusRef={trigger} className={board?.viewer.isGm ? `${details.dialog} ${details.causes}` : details.dialog}>
      <div className={styles.details}>{entries.map(entry => <section key={entry.key}>
        <strong>{entry.name}{entry.count > 1 && " ×" + entry.count}</strong>
        {entry.causes.length > 0 && <p>From {causeNames(entry)}</p>}
        {isStandardCondition(entry.code) && <p><ConditionIcon code={entry.code} size={40} tone="ivory" decorative /> {CONDITION_REMINDERS[entry.code]}</p>}
      </section>)}
      {board && <StatusDetails key={board.targets?.scope} board={board} member={member} close={close} />}
      </div>
    </Dialog>}
  </div>;
}
