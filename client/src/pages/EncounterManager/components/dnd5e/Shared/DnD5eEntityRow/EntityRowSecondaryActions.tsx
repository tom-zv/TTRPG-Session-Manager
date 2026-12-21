import { EffectBoard } from "../Effects/useEffectPicker.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { Affiliation } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import type { RosterContext } from "../GroupRow.js";
import styles from "../GroupRow.module.css";
import React from "react";
import { FiEye, FiEyeOff, FiTag } from "react-icons/fi";
import { GiTombstone } from "react-icons/gi";
import { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { RowTray, RowTrayItem, RowTraySection } from "../RowTray/RowTray.js";
import { NpcDeathSavesToggle } from "./NpcDeathSavesToggle.js";
import { PcControllerSelect } from "./PcControllerSelect.js";
import { PartyMemberToggle } from "./PartyMemberToggle.js";

type EntityRowSecondaryActionsProps = {
  id: string;
  roster?: RosterContext;
  entity: DnD5eEntity;
  actions: DnD5eEncounterActions;
  /** Hide "Move to grave" when the row already offers it, or outside combat. */
  showMoveToGrave: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  triggerRef: React.RefObject<HTMLElement | null>;
  onClose: (returnFocus: boolean) => void;
};

/**
 * Less frequent GM actions, opened from the row's ⋯ button in a tray beside the row.
 * Actions on this copy come first; options that change the entity everywhere are grouped
 * under its template name.
 */
export const EntityRowSecondaryActions: React.FC<EntityRowSecondaryActionsProps> = ({
  id,
  roster,
  entity,
  actions,
  showMoveToGrave,
  anchorRef,
  triggerRef,
  onClose,
}) => {
  const board = React.useContext(EffectBoard);
  const entityName = entity.privateLabel || entity.displayName || entity.name;
  const [openedVersion] = React.useState(roster?.version);
  const hasTemplateOptions = entity.role === "npc" || entity.role === "pc";

  // Actions on this copy close the tray; template options stay open for further changes.
  const runAndClose = (action: () => void) => {
    action();
    onClose(true);
    triggerRef.current?.focus();
  };

  return (
    <RowTray id={id} label={`Actions for ${entityName}`} anchorRef={anchorRef} triggerRef={triggerRef} onClose={onClose}>
      <RowTraySection title={entityName}>
        {board?.targets && !board.targets.draft && (
          <RowTrayItem icon={<FiTag />} onClick={() => runAndClose(() => board.targets?.toggle(entity.instanceId))}>
            {board.targets.selected.includes(entity.instanceId) ? "Deselect" : "Select"}
          </RowTrayItem>
        )}
        {showMoveToGrave && (
          <RowTrayItem
            icon={<GiTombstone />}
            tone="danger"
            onClick={() => runAndClose(() => actions.combat.moveToGrave(entity.instanceId))}
          >
            Move to grave
          </RowTrayItem>
        )}
        <RowTrayItem
          icon={entity.hidden ? <FiEye /> : <FiEyeOff />}
          onClick={() => runAndClose(() => {
            if (openedVersion !== undefined) {
              void actions.roster.apply(openedVersion, { type: "edit", instanceId: entity.instanceId, hidden: !entity.hidden });
            } else actions.combat.setHidden(entity.instanceId, !entity.hidden);
          })}
          title={entity.hidden ? "Show this entity to players" : "Stop showing this entity to players"}
        >
          {entity.hidden ? "Reveal to players" : "Hide from players"}
        </RowTrayItem>
        <RowTrayItem icon={<FiTag />} disabled={!board?.targets || !!board.targets.draft}
          onClick={() => runAndClose(() => board?.open(entity.instanceId))}>
          Conditions
        </RowTrayItem>
      </RowTraySection>

      {roster && openedVersion !== undefined && (
        <RosterEditor entity={entity} roster={roster} submit={command => runAndClose(() => {
          void actions.roster.apply(openedVersion, command);
        })} />
      )}

      {hasTemplateOptions && (
        <RowTraySection title={`All copies of ${entity.name}`}>
          {entity.role === "npc" && <NpcDeathSavesToggle entity={entity} />}
          {entity.role === "pc" && <PcControllerSelect entity={entity} />}
          {entity.role === "pc" && <PartyMemberToggle entity={entity} />}
        </RowTraySection>
      )}
    </RowTray>
  );
};

function RosterEditor({ entity, roster, submit }: {
  entity: DnD5eEntity;
  roster: RosterContext;
  submit: (command: RosterRequest) => void;
}) {
  const { slots, index } = roster;
  const { group, members } = slots[index];
  const { instanceId } = entity;
  const [name, setName] = React.useState(entity.displayName ?? entity.name);
  const [label, setLabel] = React.useState(entity.privateLabel ?? "");
  const [affiliation, setAffiliation] = React.useState<Affiliation>(entity.affiliation ?? "enemy");
  const [groupName, setGroupName] = React.useState(group?.name ?? "");
  const [roller, setRoller] = React.useState(group?.rollerId ?? instanceId);
  const [partner, setPartner] = React.useState("");
  const others = slots.filter(slot => slot.group && slot.group !== group);
  const move = (destination: number) => {
    const ordered = [...slots];
    ordered.splice(index, 1);
    ordered.splice(destination, 0, slots[index]);
    submit({ type: "order", initiativeOrder: ordered.flatMap(slot => slot.members.map(member => member.instanceId)) });
  };

  return (
    <div className={styles.editor}>
      <label>Public name<input maxLength={PC_LIMITS.label} value={name} onChange={e => setName(e.target.value)} /></label>
      <label>GM label<input maxLength={PC_LIMITS.label} value={label} onChange={e => setLabel(e.target.value)} /></label>
      <label>Affiliation<select value={affiliation} onChange={e => setAffiliation(e.target.value as Affiliation)}>
        {["party", "ally", "neutral", "enemy"].map(value => <option key={value}>{value}</option>)}
      </select></label>
      <button type="button" disabled={!name.trim()} onClick={() => submit({
        type: "edit", instanceId, affiliation, privateLabel: label.trim() || null,
        ...(name !== (entity.displayName ?? entity.name) && { displayName: name.trim() }),
      })}>Save member</button>
      {[-1, 1].map(delta => slots[index + delta]?.members[0].initiative === entity.initiative && (
        <button type="button" key={delta} onClick={() => move(index + delta)}>
          Move {group ? "group" : "member"} {delta < 0 ? "earlier" : "later"} in tie
        </button>
      ))}
      <label>Group name<input maxLength={PC_LIMITS.label} value={groupName} onChange={e => setGroupName(e.target.value)} /></label>
      {group ? <>
        <label>Roller<select value={roller} onChange={e => setRoller(Number(e.target.value))}>
          {!members.some(member => member.instanceId === roller) && <option value={roller}>Absent</option>}
          {members.map(member => <option key={member.instanceId} value={member.instanceId}>
            {member.privateLabel || member.displayName || member.name}
          </option>)}
        </select></label>
        <button type="button" disabled={!groupName.trim()} onClick={() => submit({
          type: "editGroup", groupId: group.id, name: groupName.trim(), rollerId: roller,
        })}>Save group</button>
        <button type="button" onClick={() => submit({ type: "split", memberIds: [instanceId] })}>Split this member</button>
      </> : <>
        <label>Group with<select value={partner} onChange={e => setPartner(e.target.value)}>
          <option value="">Choose member</option>
          {slots.filter(slot => !slot.group && slot.members[0] !== entity).map(({ members: [member] }) =>
            <option key={member.instanceId} value={member.instanceId}>{member.privateLabel || member.displayName || member.name}</option>)}
        </select></label>
        <button type="button" disabled={!groupName.trim() || !partner} onClick={() => submit({
          type: "group", name: groupName.trim(), memberIds: [instanceId, Number(partner)], rollerId: instanceId,
        })}>Create group</button>
      </>}
      {others.map(({ group: other }) => other && (
        <React.Fragment key={other.id}>
          <button type="button" onClick={() => submit({ type: "join", groupId: other.id, memberIds: [instanceId] })}>
            Join {other.name}
          </button>
          {group && <button type="button" onClick={() => submit({
            type: "join", groupId: other.id, memberIds: members.map(member => member.instanceId),
          })}>Merge active group into {other.name}</button>}
        </React.Fragment>
      ))}
    </div>
  );
}
