import React from "react";
import { FiGitMerge, FiUsers } from "react-icons/fi";
import type { GroupCredit, TurnGroup } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { modifierOptions, modifiersDiffer } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import type { RosterContext } from "../GroupRow.js";
import { dexterityOf, modifierName, type SharedTurnRequest } from "./sharedTurns.js";
import { RowTray, RowTrayHeader, RowTrayItem, RowTrayRule } from "../RowTray/RowTray.js";
import { SendFailure, useRosterSend } from "./useRosterSend.js";
import styles from "./Menus.module.css";

type GroupMenuProps = {
  id: string;
  group: TurnGroup;
  members: DnD5eEntity[];
  roster: RosterContext;
  actions: DnD5eEncounterActions;
  anchorRef: React.RefObject<HTMLElement | null>;
  triggerRef: React.RefObject<HTMLElement | null>;
  onClose: (returnFocus: boolean) => void;
};

const label = (member: DnD5eEntity) => member.privateLabel || member.displayName || member.name;

/** Group settings: name, roller, statistics credit and, under Manage members, a review of who belongs to the group. */
export const GroupMenu: React.FC<GroupMenuProps> = ({ id, group, members, roster, actions, anchorRef, triggerRef, onClose }) => {
  const [openedVersion] = React.useState(roster.version);
  const finish = () => {
    onClose(true);
    triggerRef.current?.focus();
  };
  const send = useRosterSend(actions, openedVersion, roster.version, finish);
  // What the GM touched. The rest follows the latest board, and only what was touched is sent.
  const [draft, setDraft] = React.useState<{ name?: string; roller?: number; credit?: GroupCredit | "" }>({});
  // The group as the form was opened on it. A field put back to that is no change, whatever others did since.
  const [opened, setOpened] = React.useState(group);
  const continueOnLatest = () => {
    setDraft({
      name: draft.name?.trim() === opened.name ? undefined : draft.name,
      roller: draft.roller === opened.rollerId ? undefined : draft.roller,
      credit: draft.credit === (opened.credit ?? "") ? undefined : draft.credit,
    });
    setOpened(group);
  };
  const name = draft.name ?? group.name;
  const roller = draft.roller ?? group.rollerId;
  const credit = draft.credit ?? group.credit ?? "";
  const formRef = React.useRef<HTMLFormElement>(null);
  React.useEffect(() => {
    formRef.current?.querySelector<HTMLElement>("input")?.focus();
  }, []);

  // Statistics credit means something for creatures that share a template; a PC is always credited alone.
  const creditable = members.every(member => member.role !== "pc");
  const nameChanged = draft.name !== undefined && draft.name.trim() !== group.name;
  const rollerChanged = draft.roller !== undefined && draft.roller !== group.rollerId;
  const creditChanged = creditable && draft.credit !== undefined && (draft.credit || null) !== (group.credit ?? null);
  const changed = nameChanged || rollerChanged || creditChanged;
  // In preparation the GM picks whose bonus rolls, and only where the bonuses differ. A copy stands in for its creature.
  const { prep } = roster;
  const options = React.useMemo(() => prep ? modifierOptions({ entityStates: members }, group.memberIds,
    new Map(members.map(member => [member.templateId, { role: member.role, name: member.name, source: member.source, printedInitiative: prep.facts?.get(member.templateId)?.printedInitiative ?? member.printedDetails?.initiative, dexterity: dexterityOf(member, prep.facts) }]))) : [],
  [prep, members, group.memberIds]);
  const rollerTemplate = members.find(member => member.instanceId === roller)?.templateId;
  // Also asked while the turn stands on a creature that cannot roll, so one that can may take over.
  const asksModifier = modifiersDiffer(options) || (options.length > 0 && !options.some(option => option.templateId === rollerTemplate));
  const open = (request: SharedTurnRequest) => { onClose(false); triggerRef.current?.focus(); roster.share(request); };

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !changed) return;
    void send.send([{
      type: "editGroup", groupId: group.id,
      ...(nameChanged && { name: name.trim() }),
      ...(rollerChanged && { rollerId: roller }),
      ...(creditChanged && { credit: credit || null }),
    }]);
  };

  return (
    <RowTray id={id} label={`Group settings for ${group.name}`} anchorRef={anchorRef} triggerRef={triggerRef} onClose={onClose}
      size="wide" focusFirstControl={false}>
      <RowTrayHeader context="Whole group" title={group.name} />
      <RowTrayRule />
      <div className={styles.title}><strong>Group settings</strong></div>
      <p className={styles.note}>{prep ? "Group name, future initiative rolls and how statistics credit its members."
        : "Group name, who rolls its initiative and how statistics credit its members."}</p>
      <form ref={formRef} className={styles.form} onSubmit={save}>
        <div className={styles.field}>
          <label className={styles.label} htmlFor={`group-name-${group.id}`}>Name</label>
          <input id={`group-name-${group.id}`} maxLength={PC_LIMITS.label} value={name} onChange={event => setDraft(previous => ({ ...previous, name: event.target.value === group.name ? undefined : event.target.value }))} />
        </div>
        {prep ? asksModifier && <div className={styles.field}>
          <label className={styles.label} htmlFor={`group-roller-${group.id}`}>Initiative modifier</label>
          <select id={`group-roller-${group.id}`} value={rollerTemplate} onChange={event => {
            const option = options.find(item => item.templateId === Number(event.target.value));
            const kept = members.some(member => member.instanceId === group.rollerId && member.templateId === option?.templateId);
            setDraft(previous => ({ ...previous, roller: kept ? undefined : option?.rollerId }));
          }}>
            {!options.some(option => option.templateId === rollerTemplate) && <option value={rollerTemplate}>Entered at the table</option>}
            {options.map(option => <option key={option.templateId} value={option.templateId}>{modifierName(option)}</option>)}
          </select>
        </div> : <div className={styles.field}>
          <label className={styles.label} htmlFor={`group-roller-${group.id}`}>Roller</label>
          <select id={`group-roller-${group.id}`} value={roller} onChange={event => setDraft(previous => ({ ...previous, roller: Number(event.target.value) === group.rollerId ? undefined : Number(event.target.value) }))}>
            {!members.some(member => member.instanceId === roller) && <option value={roller}>Absent</option>}
            {members.map(member => <option key={member.instanceId} value={member.instanceId}>{label(member)}</option>)}
          </select>
        </div>}
        {creditable && <div className={styles.field}>
          <label className={styles.label} htmlFor={`group-credit-${group.id}`}>Statistics credit</label>
          <select id={`group-credit-${group.id}`} value={credit} onChange={event => setDraft(previous => ({ ...previous, credit: event.target.value === (group.credit ?? "") ? undefined : event.target.value as GroupCredit | "" }))}>
            <option value="">Default</option>
            <option value="pooled">Pooled for the group</option>
            <option value="individual">Each member alone</option>
          </select>
        </div>}
        <SendFailure send={send} onLatest={continueOnLatest} />
        <div className={styles.actions}>
          <button type="submit" className={styles.primary} disabled={!name.trim() || !changed || send.busy}>Save group</button>
          <button type="button" onClick={finish}>Cancel</button>
        </div>
      </form>
      <RowTrayRule />
      <RowTrayItem icon={<FiUsers />} onClick={() => open({ kind: "move", groupId: group.id, memberIds: [] })}>Manage members</RowTrayItem>
      {/* In play whole turns merge through Manage members, which shows the timing first. */}
      {prep && <RowTrayItem icon={<FiGitMerge />}
        onClick={() => open({ kind: "share", memberIds: members.map(member => member.instanceId), pick: true })}>Merge group</RowTrayItem>}
    </RowTray>
  );
};
