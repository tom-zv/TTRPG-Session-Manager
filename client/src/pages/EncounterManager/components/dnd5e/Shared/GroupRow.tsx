import { useContext, useRef, useState, type ReactNode } from "react";
import { EffectBoard } from "./Effects/useEffectPicker.js";
import { statusEntries, StatusBadges } from "./Effects/StatusBadges.js";
import { GraveSlot } from "./DnD5eEntityRow/GraveSlot.js";
import { ReactionMark } from "./DnD5eEntityRow/ReactionMark.js";
import { getVitalStatus, isAwaitingBurial } from "./DnD5eEntityRow/vitalStatus.js";
import { CreatureMark } from "./DnD5eEntityRow/CreatureMark.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { TurnGroup } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { GroupSettingsButton, TileMenu } from "./Menus/MenuButtons.js";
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
  /** GM only: send a Down or Dead member to the Grave from its tile. */
  onMoveToGrave?: (id: number) => void;
  /** GM only: mark a reaction from a tile when the board has no targets to route it through. */
  onMarkReaction?: (id: number, used: boolean) => Promise<boolean>;
  /** GM only: tiles carry their own − and + for HP. */
  hpControls?: boolean;
  /** GM only: with the roster's version, the menus of the group and of each tile. */
  menus?: { actions: DnD5eEncounterActions; roster: RosterContext };
};

export function GroupRow({ group, members, active, targets, selectedId, pinned, onSelect, renderRow, onMoveToGrave, onMarkReaction, hpControls, menus }: Props) {
  const board = useContext(EffectBoard);
  const [layout, setLayout] = useState<"Tiles" | "Rows">();
  const [folded, setFolded] = useState(false);
  // Tiles show copies of one creature by number, so a mixed group stays in named rows whatever its history.
  const sameTemplate = members.every(m => m.templateId === members[0].templateId);
  const view = !sameTemplate ? "Rows" : layout ?? (members.length >= 5 ? "Tiles" : "Rows");
  const [picked, setPicked] = useState<number>();
  // One menu at a time: the group's settings, or a tile's actions by instance ID.
  const [menu, setMenu] = useState<"group" | number>();
  const headerRef = useRef<HTMLDivElement>(null);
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
  const down = members.filter(member => member.currentHp <= 0).length;
  const marking = targets?.reaction;
  const mark = (id: number, used: boolean) => targets ? targets.mark(id, used) : onMarkReaction?.(id, used) ?? Promise.resolve(false);
  return (
    <section data-turn-group={group.id} aria-label={group.name} className={styles.group} data-active={active || undefined}>
      <div ref={headerRef} className={styles.header}>
        <button type="button" className={styles.disclosure} aria-expanded={!folded} onClick={() => setFolded(!folded)}>
          <span aria-hidden="true">{folded ? "▸" : "▾"}</span>
          {folded ? `Expand${count ? ` · ${count} selected` : ""}` : <span className="visually-hidden">Collapse</span>}
        </button>
        <CreatureMark affiliation={members[0].affiliation ?? members[0].role} />
        <strong title={group.name}>{group.name} ×{members.length}</strong>
        <span className={styles.summary}>{active && "Active · "}{members.length} members · {hp}/{max} HP</span>
        {down > 0 && <span className={styles.down}>{down} down</span>}
        {count > 0 && <span className={styles.count}>{count} selected</span>}
        {targets && (
          <button type="button" aria-label={`${targets.draft ? "Target" : "Select"} group ${group.name}`}
            aria-pressed={checked} disabled={targets.draft?.pending}
            onClick={() => targets.replace(checked ? targets.ids.filter(id => !groupIds.includes(id)) : [...targets.ids, ...groupIds])}>
            {checked ? "✓ Group" : "○ Group"}
          </button>
        )}
        {sameTemplate && <span className={styles.segmented}>
          {(["Tiles", "Rows"] as const).map(option => (
            <button key={option} type="button" aria-pressed={view === option} onClick={() => { setLayout(option); setFolded(false); }}>{option}</button>
          ))}
        </span>}
        <span className={styles.groupMenuAnchor} data-group-menu-anchor={group.id}>
          {menus && <GroupSettingsButton group={group} members={members} roster={menus.roster} actions={menus.actions}
            open={menu === "group"} onOpen={() => setMenu("group")} onClose={() => setMenu(undefined)} anchorRef={headerRef}
            disabled={!!targets?.draft} />}
        </span>
      </div>
      {!folded && view === "Tiles" && <>
        <div className={styles.tiles}>
          {members.map(member => {
            const name = member.privateLabel || member.displayName || member.name;
            const conditions = statusEntries(member, board).map(entry => entry.name).join(", ");
            const label = [name, member.hidden && "Hidden", `${member.currentHp}/${member.maxHp} HP`, conditions].filter(Boolean).join(" · ");
            const selected = targets?.ids.includes(member.instanceId);
            const inPlay = !member.inGrave && !member.inReserve;
            const level = member.currentHp / Math.max(1, member.maxHp) <= 0.25 ? "low" : member.currentHp / Math.max(1, member.maxHp) <= 0.5 ? "warn" : "ok";
            return (
              <div key={member.instanceId} data-roster-member={member.instanceId} className={targetStyles.tile}
                data-tile={member.instanceId} data-inspected={member.instanceId === selectedId || undefined}
                data-targeted={targets?.draft && selected || undefined} data-checked={!targets?.draft && selected || undefined}
                onContextMenu={menus ? event => {
                  // A right-click on a field keeps the browser's own menu; anywhere else on the tile opens the same menu as the ⋯.
                  if (targets?.draft || (event.target instanceof Element && event.target.closest("input, select, textarea"))) return;
                  event.preventDefault();
                  setMenu(member.instanceId);
                } : undefined}>
              <span className={styles.tileToggle}>{targets?.draft && <TargetToggle targets={targets} member={member} tile />}</span>
              <button type="button" data-roster-target={member.instanceId}
                aria-label={`Copy ${member.copyNumber} · ${name}`} onClick={() => targets?.draft ? targets.toggle(member.instanceId) : pick(member.instanceId)}>
                #{member.copyNumber}
              </button>
              <button type="button" title={label} aria-label={label} className={styles.tileHp}
                data-entity-instance-id={member === target ? undefined : member.instanceId}
                aria-pressed={member.instanceId === selectedId} onClick={event => {
                  if (targets && (targets.draft || event.ctrlKey || event.metaKey || event.shiftKey)) {
                    targets.toggle(member.instanceId, event.shiftKey);
                  } else pick(member.instanceId);
                }}>
                <span>{member.hidden && "Hidden · "}{member.currentHp}<small>/{member.maxHp}</small>{member.tempHp > 0 && <em> +{member.tempHp}</em>}</span>
                <span className={styles.bar} aria-hidden="true"><span data-level={level} style={{ width: `${Math.min(100, 100 * member.currentHp / Math.max(1, member.maxHp))}%` }} /></span>
              </button>
              {/* While an editor is open, pending or recovering, only choosing a target stays live, as on a row. */}
              <span className={styles.tileControls} inert={!!targets?.draft}>
              <StatusBadges member={member} slots={2} size={15} verb="Conditions of" add={false} className={styles.tileConditions} />
              {(targets || onMarkReaction) && inPlay && (
                <ReactionMark used={!!member.reactionUsed} onMark={used => mark(member.instanceId, used)} locked={!!marking}
                  recovery={marking?.id === member.instanceId && marking.reading
                    ? { reading: true, failed: marking.failed, retry: () => targets?.reread() } : undefined} />)}
              {hpControls && targets && (
                <span className={styles.tileActions}>
                  {(["damage", "heal"] as const).map(action => (
                    <button key={action} type="button"
                      aria-label={`${action === "damage" ? "Damage" : "Heal"} copy ${member.copyNumber} · ${name}`}
                      title={action === "damage" ? "Damage" : "Heal"}
                      onClick={event => { event.stopPropagation(); targets.begin(action, member.instanceId, "", targets.version); }}>
                      {action === "damage" ? "−" : "+"}
                    </button>))}
                </span>)}
              {onMoveToGrave && (
                <GraveSlot tile entityName={name} offered={isAwaitingBurial(getVitalStatus(member))}
                  onMove={() => onMoveToGrave(member.instanceId)} />)}
              <span className={styles.tileMenuAnchor} data-tile-menu-anchor={member.instanceId}>
                {menus && <TileMenu member={member} name={name} open={menu === member.instanceId}
                  onOpen={() => setMenu(member.instanceId)} onClose={() => setMenu(undefined)}
                  actions={menus.actions} roster={menus.roster}
                  showMoveToGrave={!!onMoveToGrave && !isAwaitingBurial(getVitalStatus(member))} />}
              </span>
              </span>
              </div>
            );
          })}
        </div>
        {renderRow(target, pick)}
      </>}
      {!folded && view === "Rows" && members.map(member => renderRow(member, pick))}
    </section>
  );
}
