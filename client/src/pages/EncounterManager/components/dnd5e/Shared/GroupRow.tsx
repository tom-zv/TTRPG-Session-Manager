import { useState, type ReactNode } from "react";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { TurnGroup } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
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
  selectedId?: number;
  pinned?: boolean;
  onSelect?: Select;
  renderRow: (entity: DnD5eEntity, select: Select) => ReactNode;
};

export function GroupRow({ group, members, active, selectedId, pinned, onSelect, renderRow }: Props) {
  const [view, setView] = useState<"Tiles" | "Summary" | "Individuals">("Tiles");
  const [picked, setPicked] = useState<number>();
  const inspected = members.find(member => member.instanceId === selectedId);
  const target = (!pinned && inspected) || members.find(member => member.instanceId === picked) || inspected || members[0];
  const pick = (id: number) => {
    setPicked(id);
    if (!pinned) onSelect?.(id);
  };
  const hp = members.reduce((total, member) => total + member.currentHp, 0);
  const max = members.reduce((total, member) => total + member.maxHp, 0);
  return (
    <section data-turn-group={group.id} aria-label={group.name} className={styles.group}>
      <div className={styles.header}>
        <strong title={group.name}>{group.name}</strong>
        <span>{active && "Active · "}{members.length} members · {hp}/{max} HP</span>
        {(["Tiles", "Summary", "Individuals"] as const).map(option => (
          <button key={option} type="button" aria-pressed={view === option} onClick={() => setView(option)}>{option}</button>
        ))}
      </div>
      {view === "Tiles" && <>
        <div className={styles.tiles}>
          {members.map(member => {
            const name = member.privateLabel || member.displayName || member.name;
            const conditions = member.conditions?.map(condition => condition.name).join(", ");
            const label = [name, member.hidden && "Hidden", `${member.currentHp}/${member.maxHp} HP`, conditions].filter(Boolean).join(" · ");
            return (
              <button key={member.instanceId} type="button" title={label} aria-label={label}
                data-entity-instance-id={member === target ? undefined : member.instanceId}
                aria-pressed={member === target} onClick={() => pick(member.instanceId)}>
                <strong>{name}</strong>
                <span>{member.hidden && "Hidden · "}{member.currentHp}/{member.maxHp}{conditions && ` · ${conditions}`}</span>
              </button>
            );
          })}
        </div>
        {renderRow(target, pick)}
      </>}
      {view === "Individuals" && members.map(member => renderRow(member, pick))}
    </section>
  );
}
