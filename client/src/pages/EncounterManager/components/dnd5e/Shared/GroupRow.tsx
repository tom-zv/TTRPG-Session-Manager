import { useContext, useState, type ReactNode } from "react";
import { EffectBoard } from "./Effects/useEffectPicker.js";
import { statusEntries } from "./Effects/StatusBadges.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { TurnGroup } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import { TargetToggle } from "./TargetBar.js";
import targetStyles from "./TargetBar.module.css";
import styles from "./GroupRow.module.css";

type Slot = { group?: TurnGroup; members: DnD5eEntity[] };
export type RosterContext = { version: number; slots: Slot[]; index: number };

export function rosterSlots(ordered: DnD5eEntity[], groups: TurnGroup[] = []): Slot[] {
  const byMember = new Map<number, Slot>();
  for (const group of groups) {
    const slot = { group, members: [] };
    for (const id of group.memberIds) byMember.set(id, slot);
  }
  const slots: Slot[] = [];
  for (const member of ordered) {
    const slot = byMember.get(member.instanceId) ?? { members: [] };
    if (!slot.members.length) slots.push(slot);
    slot.members.push(member);
  }
  return slots;
}

type Select = (id: number) => void;
type Props = {
  group: TurnGroup;
  members: DnD5eEntity[];
  active: boolean;
  targets?: CombatTargets;
  selectedId?: number;
  pinned?: boolean;
  onSelect?: Select;
  renderRow: (entity: DnD5eEntity, select: Select) => ReactNode;
};

export function GroupRow({ group, members, active, targets, selectedId, pinned, onSelect, renderRow }: Props) {
  const board = useContext(EffectBoard);
  const [layout, setLayout] = useState<"Tiles" | "Individuals">();
  const [folded, setFolded] = useState(false);
  const view = layout ?? (members.length >= 5 && members.every(m => m.templateId === members[0].templateId)
    ? "Tiles" : "Individuals");
  const [picked, setPicked] = useState<number>();
  const inspected = members.find(member => member.instanceId === selectedId);
  const target = (!pinned && inspected) || members.find(member => member.instanceId === picked) || inspected || members[0];
  const pick = (id: number) => {
    setPicked(id);
    onSelect?.(id);
  };
  const groupIds = members.map(m => m.instanceId);
  const count = groupIds.filter(id => targets?.ids.includes(id)).length;
  const checked = targets && groupIds.every(id => targets.ids.includes(id));
  const hp = members.reduce((total, member) => total + member.currentHp, 0);
  const max = members.reduce((total, member) => total + member.maxHp, 0);
  return (
    <section data-turn-group={group.id} aria-label={group.name} className={styles.group}>
      <div className={styles.header}>
        {targets && (
          <button type="button" aria-label={`${targets.draft ? "Target" : "Select"} group ${group.name}`}
            aria-pressed={checked} disabled={targets.draft?.pending}
            onClick={() => targets.replace(checked ? targets.ids.filter(id => !groupIds.includes(id)) : [...targets.ids, ...groupIds])}>
            {checked ? "✓ Group" : "○ Group"}
          </button>
        )}
        <strong title={group.name}>{group.name}</strong>
        <span>{active && "Active · "}{members.length} members · {hp}/{max} HP</span>
        <button type="button" aria-expanded={!folded} onClick={() => setFolded(!folded)}>
          {folded ? `Expand${count ? ` · ${count} selected` : ""}` : "Collapse"}
        </button>
        {(["Tiles", "Individuals"] as const).map(option => (
          <button key={option} type="button" aria-pressed={view === option} onClick={() => { setLayout(option); setFolded(false); }}>{option}</button>
        ))}
      </div>
      {!folded && view === "Tiles" && <>
        <div className={styles.tiles}>
          {members.map(member => {
            const name = member.privateLabel || member.displayName || member.name;
            const conditions = statusEntries(member, board).map(entry => entry.name).join(", ");
            const label = [name, member.hidden && "Hidden", `${member.currentHp}/${member.maxHp} HP`, conditions].filter(Boolean).join(" · ");
            const selected = targets?.ids.includes(member.instanceId);
            return (
              <div key={member.instanceId} data-roster-member={member.instanceId} className={targetStyles.tile}
                data-targeted={targets?.draft && selected || undefined} data-checked={!targets?.draft && selected || undefined}>
              {targets?.draft && <TargetToggle targets={targets} member={member} tile />}
              <button type="button" data-roster-target={member.instanceId}
                aria-label={`Copy ${member.copyNumber} · ${name}`} onClick={() => targets?.draft ? targets.toggle(member.instanceId) : pick(member.instanceId)}>
                #{member.copyNumber}
              </button>
              <button type="button" title={label} aria-label={label}
                data-entity-instance-id={member === target ? undefined : member.instanceId}
                aria-pressed={member === target} onClick={event => {
                  if (targets && (targets.draft || event.ctrlKey || event.metaKey || event.shiftKey)) {
                    targets.toggle(member.instanceId, event.shiftKey);
                  } else pick(member.instanceId);
                }}>
                <strong>{name}</strong>
                <span>{member.hidden && "Hidden · "}{member.currentHp}/{member.maxHp}{conditions && ` · ${conditions}`}</span>
              </button>
              </div>
            );
          })}
        </div>
        {renderRow(target, pick)}
      </>}
      {!folded && view === "Individuals" && members.map(member => renderRow(member, pick))}
    </section>
  );
}
