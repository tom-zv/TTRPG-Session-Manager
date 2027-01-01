import { useContext, useRef, useState, type ReactNode } from "react";
import { EffectBoard } from "./Effects/useEffectPicker.js";
import { statusEntries, StatusBadges } from "./Effects/StatusBadges.js";
import { GraveSlot } from "./DnD5eEntityRow/GraveSlot.js";
import { EntityReaction } from "./Reactions/NamedReactions.js";
import { getVitalStatus, isAwaitingBurial, VITAL_STATUS_LABEL } from "./DnD5eEntityRow/vitalStatus.js";
import { FiEyeOff, FiShield } from "react-icons/fi";
import { CreatureMark } from "./DnD5eEntityRow/CreatureMark.js";
import { EditableField } from "src/components/FormControls/index.js";
import { leavesContextMenu } from "src/pages/Compendium/components/ActionMenu/contextMenu.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { fullHpOf, type DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { SpendMark } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { TurnGroup } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { GroupSettingsButton, TileMenu } from "./Menus/MenuButtons.js";
import type { PrepFacts, SharedTurnRequest } from "./Menus/sharedTurns.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import { TargetToggle } from "./TargetBar.js";
import targetStyles from "./TargetBar.module.css";
import styles from "./GroupRow.module.css";
import { useBoardHeld } from "./BoardHold.js";

type Slot = { group?: TurnGroup; members: DnD5eEntity[] };
export type RosterContext = {
  version: number; slots: Slot[]; index: number;
  /** The board itself, for changes that move whole turns or show what they lead to. */
  encounter?: DnD5eEncounter;
  /** Opens the review of who shares a turn. Nothing about membership is sent without it. */
  share: (request: SharedTurnRequest) => void;
  /** Preparation, with the Dexterity it knows. */
  prep?: { facts: PrepFacts | undefined };
};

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
  onSelect?: Select;
  renderRow: (entity: DnD5eEntity, select: Select) => ReactNode;
  /** GM only: send a Down or Dead member to the Grave from its tile. */
  onMoveToGrave?: (id: number) => void;
  /** GM only: mark a reaction from a tile when the board has no targets to route it through. */
  onMarkReaction?: (mark: SpendMark) => Promise<boolean>;
  /** GM only: tiles carry their own − and + for HP. */
  hpControls?: boolean;
  /** GM only: with the roster's version, the menus of the group and of each tile. */
  menus?: { actions: DnD5eEncounterActions; roster: RosterContext };
  /** The shared score in the running fight, with its editor. */
  score?: ReactNode;
};

export function GroupRow({ group, members, active, targets, selectedId, onSelect, renderRow, onMoveToGrave, onMarkReaction, hpControls, menus, score }: Props) {
  const board = useContext(EffectBoard);
  const held = useBoardHeld();
  const [layout, setLayout] = useState<"Tiles" | "Rows">();
  const [folded, setFolded] = useState(false);
  // Tiles show copies of one creature by number, so a mixed group opens in named rows and its tiles carry the name.
  const sameTemplate = members.every(m => m.templateId === members[0].templateId);
  const view = layout ?? (sameTemplate && members.length >= 5 ? "Tiles" : "Rows");
  // One menu at a time: the group's settings, or a tile's actions by instance ID.
  const [menu, setMenu] = useState<"group" | number>();
  const headerRef = useRef<HTMLDivElement>(null);
  const pick = (id: number) => onSelect?.(id);
  const groupIds = members.map(m => m.instanceId);
  const count = groupIds.filter(id => targets?.ids.includes(id)).length;
  const checked = targets && groupIds.every(id => targets.ids.includes(id));
  const hp = members.reduce((total, member) => total + member.currentHp, 0);
  const max = members.reduce((total, member) => total + fullHpOf(member), 0);
  const down = members.filter(member => member.currentHp <= 0).length;
  const marking = targets?.reaction;
  const mark = (spend: SpendMark) => targets ? targets.mark(spend) : onMarkReaction?.(spend) ?? Promise.resolve(false);
  return (
    <section data-turn-group={group.id} aria-label={group.name} className={styles.group} data-active={active || undefined}>
      <div ref={headerRef} className={styles.header} onContextMenu={menus ? event => {
        if (targets?.draft || leavesContextMenu(event)) return;
        event.preventDefault();
        setMenu("group");
      } : undefined}>
        <span className={styles.initiative} aria-label="Group initiative" inert={!!targets?.draft}>
          {score ? score : menus ? <EditableField type="number" paused={held} value={group.initiative} min={-10} max={50} compact
            key={menus.roster.version} aria-label="Group initiative"
            displayClassName={styles.initiativeDisplay} inputClassName={styles.initiativeInput}
            onChange={initiative => void menus.actions.roster.apply(menus.roster.version, { type: "initiative", instanceId: members[0].instanceId, initiative })} />
            : group.initiative}
        </span>
        <button type="button" className={styles.disclosure} aria-expanded={!folded} onClick={() => setFolded(!folded)}>
          <span aria-hidden="true">{folded ? "▸" : "▾"}</span>
          {folded ? `Expand${count ? ` · ${count} selected` : ""}` : <span className="visually-hidden">Collapse</span>}
        </button>
        <CreatureMark iconKey={sameTemplate ? members[0].iconKey : undefined} affiliation={members[0].affiliation ?? members[0].role} />
        <strong title={group.name}>{group.name} ×{members.length}</strong>
        <span className={styles.summary}>{active && "Active · "}{hp} / {max} HP</span>
        {down > 0 && <span className={styles.down}>{down} down</span>}
        {count > 0 && <span className={styles.count}>{count} selected</span>}
        {targets && (
          <button type="button" aria-label={`${targets.draft ? "Target" : "Select"} group ${group.name}`}
            aria-pressed={checked} disabled={targets.draft?.pending}
            onClick={() => targets.replace(checked ? targets.ids.filter(id => !groupIds.includes(id)) : [...targets.ids, ...groupIds])}>
            <span aria-hidden="true">{checked ? "☑" : "☐"}</span>
          </button>
        )}
        <span className={styles.segmented}>
          {(["Tiles", "Rows"] as const).map(option => (
            <button key={option} type="button" aria-pressed={view === option} onClick={() => { setLayout(option); setFolded(false); }}>{option}</button>
          ))}
        </span>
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
            const label = [name, member.hidden && "Hidden", `${member.currentHp}/${fullHpOf(member)} HP`, conditions].filter(Boolean).join(" · ");
            const selected = targets?.ids.includes(member.instanceId);
            const inPlay = !member.inGrave && !member.inReserve;
            const vital = getVitalStatus(member);
            const level = member.currentHp / Math.max(1, fullHpOf(member)) <= 0.25 ? "low" : member.currentHp / Math.max(1, fullHpOf(member)) <= 0.5 ? "warn" : "ok";
            return (
              <div key={member.instanceId} data-roster-member={member.instanceId} className={targetStyles.tile}
                data-tile={member.instanceId} data-inspected={member.instanceId === selectedId || undefined}
                data-targeted={targets?.draft && selected || undefined} data-checked={!targets?.draft && selected || undefined}
                onContextMenu={menus ? event => {
                  // A right-click on a field keeps the browser's own menu; anywhere else on the tile opens the same menu as the ⋯.
                  if (targets?.draft || leavesContextMenu(event)) return;
                  event.preventDefault();
                  setMenu(member.instanceId);
                } : undefined}>
              <span className={styles.tileToggle}>{targets?.draft && <TargetToggle targets={targets} member={member} tile />}</span>
              <button type="button" data-roster-target={member.instanceId}
                aria-label={`Copy ${member.copyNumber} · ${name}`} aria-pressed={member.instanceId === selectedId}
                onClick={() => targets?.draft ? targets.toggle(member.instanceId) : pick(member.instanceId)}>
                #{member.copyNumber}
              </button>
              {!sameTemplate && <span className={styles.tileName} title={name}>{name}</span>}
              {/* On a GM board the HP is the action: it opens the reviewed Damage editor on this copy, and H opens Heal.
                  A press while an editor is open only chooses the target, so repeated presses open nothing twice. */}
              <button type="button" title={hpControls && targets ? (targets.draft ? `${selected ? "Remove" : "Add"} ${name} ${selected ? "from" : "as one of"} the targets` : `Damage ${name} · ${member.hidden ? "hidden, " : ""}${member.currentHp} of ${fullHpOf(member)} HP${member.tempHp > 0 ? `, ${member.tempHp} temporary` : ""} · H to heal`) : label}
                aria-label={hpControls && targets
                  ? `${targets.draft ? "Target" : "Damage"} copy ${member.copyNumber} · ${name} · ${member.hidden ? "hidden, " : ""}${member.currentHp} of ${fullHpOf(member)} HP${member.tempHp > 0 ? `, ${member.tempHp} temporary` : ""}`
                  : label}
                aria-pressed={hpControls && targets ? (targets.draft ? selected : undefined) : member.instanceId === selectedId}
                aria-keyshortcuts={hpControls && targets && !targets.draft ? "d h" : undefined}
                className={styles.tileHp} data-down={member.currentHp <= 0 || undefined}
                data-entity-instance-id={member.instanceId}
                onClick={event => {
                  // The second press of a double-click that opened the editor.
                  if (targets?.draft && event.detail > 1) return;
                  if (targets && (targets.draft || event.ctrlKey || event.metaKey || event.shiftKey)) {
                    targets.toggle(member.instanceId, event.shiftKey);
                  } else if (hpControls && targets) {
                    targets.begin("damage", member.instanceId, "", targets.seen);
                  } else pick(member.instanceId);
                }}>
                <span className={styles.tileHpText}>{member.hidden && <FiEyeOff className={styles.tileHidden} aria-hidden="true" />}{vital
                  ? <b data-vital={vital}>{VITAL_STATUS_LABEL[vital]}</b>
                  : <><b>{member.currentHp}</b><small>/ {fullHpOf(member)}</small></>}
                  {member.tempHp > 0 && <em><FiShield aria-hidden="true" />{member.tempHp}</em>}</span>
                <span className={styles.bar} aria-hidden="true"><span data-level={level} style={{ width: `${Math.min(100, 100 * member.currentHp / Math.max(1, fullHpOf(member)))}%` }} /></span>
              </button>
              {/* While an editor is open, pending or recovering, only choosing a target stays live, as on a row. */}
              <span className={styles.tileControls} inert={!!targets?.draft}>
              <StatusBadges member={member} slots={2} size={15} verb="Conditions of" add={false} className={styles.tileConditions} />
              {(targets || onMarkReaction) && inPlay && (
                <EntityReaction entity={member} name={name} controls onMark={mark} locked={!!marking}
                  recovery={marking?.id === member.instanceId && marking.reading
                    ? { reading: true, failed: marking.failed, retry: () => targets?.reread() } : undefined} />)}
              {hpControls && targets && (
                <span className={styles.tileActions}>
                  <button type="button" aria-label={`Heal copy ${member.copyNumber} · ${name}`} title="Heal"
                    onClick={event => { event.stopPropagation(); targets.begin("heal", member.instanceId, "", targets.seen); }}>
                    +
                  </button>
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
      </>}
      {!folded && view === "Rows" && members.map(member => renderRow(member, pick))}
    </section>
  );
}
