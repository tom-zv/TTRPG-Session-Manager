import { useContext, useRef, useState } from "react";
import { isStandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import { projectEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { controlsEntity } from "shared/domain/encounters/dnd5e/view.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { ConditionIcon } from "src/components/CombatEffects/ConditionIcon.js";
import { CONDITION_REMINDERS } from "src/components/CombatEffects/conditionIcons.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { EffectIcon } from "src/pages/Compendium/components/effects/EffectEditor.js";
import { references, StatusDetails } from "./StatusDetails.js";
import details from "./StatusDetails.module.css";
import { memberLabel, shownEffectName, EffectBoard, type useEffectPicker } from "./useEffectPicker.js";
import styles from "./StatusPicker.module.css";

export const titleCase = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);
export function statusEntries(member: DnD5eEntity, board: ReturnType<typeof useEffectPicker> | null) {
  const effects = board?.effects;
  const projection = effects && projectEffects(effects, member.instanceId);
  const entries = new Map<string, {
    key: string; name: string; code?: string; glyph?: string; tint?: string; details: string[]; count: number;
  }>();
  // Group by the stored and the shown name together, so two sources the viewer tells apart stay two entries.
  const add = (name: string, details: string, code?: string, glyph?: string, tint?: string, stored = name) => {
    const key = code ?? `effect:${stored}|${name}`;
    const entry = entries.get(key) ?? { key, name, code, glyph, tint, details: [], count: 0 };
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
    const entry = entries.get(code);
    if (entry) entry.count = causes.length;
  }
  for (const { snapshot, recipientId, remaining, applicationId } of projection?.effects ?? []) {
    const app = effects?.applications.find(a => a.id === applicationId);
    const shown = app && board ? shownEffectName(board.viewer, board.members, app, snapshot.name) : snapshot.name;
    const detail = [snapshot.variant?.name, remaining !== null && `${remaining} remaining`,
      ...snapshot.reminders?.map(r => r.text) ?? [], snapshot.reference].filter(Boolean).join(" · ");
    const code = snapshot.name.toLowerCase();
    const active = projection?.badges.get(code)?.some(c => c !== "fall" && "recipientId" in c && c.recipientId === recipientId);
    if (snapshot.suppress.some(name => name === code) && !active) {
      add(shown + " (suppressed)", detail, undefined, snapshot.glyph, snapshot.tint, snapshot.name + " (suppressed)");
    } else if (active && entries.has(code)) {
      if (detail) entries.get(code)!.details.push(detail);
    } else add(shown, detail, undefined, snapshot.glyph, snapshot.tint, snapshot.name);
  }
  if (!entries.size && board?.viewer.isGm && effects?.applications.some(app => references(app, member.instanceId))) {
    add("Linked effects", "Review sources and turns before removing this combatant");
  }
  return [...entries.values()];
}

export function StatusBadges({ member, className, manage }: {
  member: DnD5eEntity; className?: string; manage?: string;
}) {
  const board = useContext(EffectBoard);
  // A late acknowledgement may close only the opening that sent the change.
  const [opened, setOpened] = useState<{ instanceId: number }>();
  const open = () => setOpened({ instanceId: member.instanceId });
  const close = () => setOpened(current => current === opened ? undefined : current);
  const trigger = useRef<HTMLButtonElement>(null);
  const entries = statusEntries(member, board);
  const name = memberLabel(member, !!board?.viewer.isGm);
  const available = board?.targets?.phase !== "ended" && board?.targets?.members.some(m => m.instanceId === member.instanceId);
  if (!entries.length && !available && !manage) return null;
  const summary = entries.map(e => e.name + (e.count > 1 ? " ×" + e.count : "")).join(", ");
  const first = entries[0];
  return <div className={className}>
    {manage ? <button type="button" ref={trigger} className="btn btn-sm btn-secondary"
      onClick={open}>{manage}</button> : first &&
    <button type="button" ref={trigger} className={styles.badges} aria-label={`Inspect ${name} · ${summary}`}
      title={entries.map(e => [e.name, isStandardCondition(e.code) && CONDITION_REMINDERS[e.code], ...e.details].filter(Boolean).join(" · ")).join("\n")}
      onClick={open}>
      {isStandardCondition(first.code) ? <ConditionIcon code={first.code} decorative />
        : <span className={styles.round}><EffectIcon glyph={first.glyph} tint={first.tint} /></span>}
      {entries.length > 1 ? "+" + (entries.length - 1) : first.count > 1 ? "×" + first.count : <span>{first.name}</span>}
    </button>}
    {!manage && available && <button type="button" className={styles.open} aria-label={`Conditions and effects for ${name}`}
      title="Conditions and effects" onKeyDown={e => { if (e.key === "Enter" && e.repeat) e.preventDefault(); }}
      onClick={() => board?.open(member.instanceId)}>＋</button>}
    {opened?.instanceId === member.instanceId && <Dialog isOpen title={name} onClose={close} returnFocusRef={trigger} className={details.dialog}>
      <div className={styles.details}>{entries.map(entry => <section key={entry.key}>
        <strong>{entry.name}{entry.count > 1 && " ×" + entry.count}</strong>
        {isStandardCondition(entry.code) && <p><ConditionIcon code={entry.code} size={40} decorative /> {CONDITION_REMINDERS[entry.code]}</p>}
      </section>)}
      {board && <StatusDetails key={board.targets?.scope} board={board} member={member} close={close} />}
      </div>
    </Dialog>}
  </div>;
}
