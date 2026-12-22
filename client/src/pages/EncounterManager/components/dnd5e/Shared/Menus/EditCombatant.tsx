import { IconPicker } from "src/pages/Compendium/components/entities/art/IconPicker.js";
import React from "react";
import { FiArrowLeft, FiUsers } from "react-icons/fi";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { moveInTie } from "shared/domain/encounters/dnd5e/combat/openingOrder.js";
import type { Affiliation } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { NpcDeathSavesToggle } from "../DnD5eEntityRow/NpcDeathSavesToggle.js";
import { PartyMemberToggle } from "../DnD5eEntityRow/PartyMemberToggle.js";
import { PcControllerSelect } from "../DnD5eEntityRow/PcControllerSelect.js";
import type { RosterContext } from "../GroupRow.js";
import { RowTrayItem, RowTrayRule } from "../RowTray/RowTray.js";
import { hasPublicName, planIdentity, previewIdentity, startingName, type IdentityBasis } from "./identityEdit.js";
import type { SharedTurnRequest } from "./sharedTurns.js";
import { SendFailure, useRosterSend } from "./useRosterSend.js";
import styles from "./Menus.module.css";

export type EditPageProps = {
  entity: DnD5eEntity;
  roster?: RosterContext;
  actions: DnD5eEncounterActions;
  openedVersion: number | undefined;
  /** Close the whole menu. */
  done: () => void;
  back: () => void;
};

const label = (member: DnD5eEntity) => member.privateLabel || member.displayName || member.name;

/** Moves focus to the first control of a page, since the tray only does so when it opens. */
function Page({ children }: { children: React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const page = ref.current;
    (page?.querySelector<HTMLElement>("input:not(:disabled), select:not(:disabled)") ??
      page?.querySelector<HTMLElement>("button:not(:disabled)"))?.focus();
  }, []);
  return <div ref={ref} className={styles.page}>{children}</div>;
}

function Title({ children, back }: { children: React.ReactNode; back: () => void }) {
  return <div className={styles.title}>
    <strong>{children}</strong>
    <button type="button" className={styles.link} onClick={back}><FiArrowLeft aria-hidden="true" /> Back</button>
  </div>;
}

/** What the GM has changed so far. A field left out is untouched and follows the latest board. */
export type EditDraft = { name?: string; keepName?: false; disguised?: boolean; icon?: string | null; label?: string; affiliation?: Affiliation };

/**
 * The draft without choices that no longer apply: a field that says what the board says, a public name given up
 * on a copy that has none, and a disguise choice whose switch is gone or which changes nothing. The form runs every
 * change through this, so no choice the GM cannot see waits for a later name to act on.
 */
export function settleDraft(draft: EditDraft, entity: DnD5eEntity): EditDraft {
  const keepName = draft.keepName === false && hasPublicName(entity) ? false : undefined;
  const name = keepName === false || draft.name === startingName(entity) ? undefined : draft.name;
  const { showDisguise, after } = planIdentity(entity, { name, keepName: keepName ?? true });
  return {
    name, keepName,
    icon: showDisguise && (draft.disguised ?? after) && draft.icon !== (entity.publicIdentity?.icon ?? null) ? draft.icon : undefined,
    disguised: showDisguise && draft.disguised !== after ? draft.disguised : undefined,
    label: draft.label === (entity.privateLabel ?? "") ? undefined : draft.label,
    affiliation: draft.affiliation === (entity.affiliation ?? "enemy") ? undefined : draft.affiliation,
  };
}

/** Leaves out fields that hold the value the board had when the form was opened or last brought up to date. */
export function withoutReverted(draft: EditDraft, opened: DnD5eEntity): EditDraft {
  const name = draft.name?.trim() === startingName(opened).trim() ? undefined : draft.name;
  const { after } = planIdentity(opened, { name, keepName: draft.keepName ?? true });
  return {
    ...draft,
    name,
    icon: draft.icon === (opened.publicIdentity?.icon ?? null) ? undefined : draft.icon,
    disguised: draft.disguised === after ? undefined : draft.disguised,
    label: draft.label?.trim() === (opened.privateLabel ?? "") ? undefined : draft.label,
    affiliation: draft.affiliation === (opened.affiliation ?? "enemy") ? undefined : draft.affiliation,
  };
}

/** Public identity, GM label and affiliation of one copy, in the study's order: name, disguise, preview, Save. */
export function EditPage({ entity, roster, actions, openedVersion, done, back, openMembership, draft, setDraft, onLatest, basis }: EditPageProps & {
  openMembership: () => void;
  draft: EditDraft;
  setDraft: (change: Partial<EditDraft>) => void;
  /** The GM chose to go on from the latest board. */
  onLatest: () => void;
  basis?: IdentityBasis;
}) {
  const send = useRosterSend(actions, openedVersion, roster?.version, done);
  // Another session may already have returned the copy to its creature name. Then there is nothing to give up.
  const keepName = draft.keepName !== false || !hasPublicName(entity);
  const plan = planIdentity(entity, { name: draft.name, keepName, icon: draft.icon, disguised: draft.disguised });
  const gmLabel = draft.label ?? entity.privateLabel ?? "";
  const affiliation = draft.affiliation ?? entity.affiliation ?? "enemy";
  // Only what was touched and differs from the latest board is sent, so another session's edit is not undone.
  const labelChanged = draft.label !== undefined && draft.label.trim() !== (entity.privateLabel ?? "");
  const affiliationChanged = draft.affiliation !== undefined && draft.affiliation !== (entity.affiliation ?? "enemy");
  const invalid = keepName && draft.name !== undefined && !draft.name.trim();
  const shown = plan.edit && basis ? previewIdentity(basis, entity, plan.edit) : undefined;
  const refused = shown === null;
  const changed = !!plan.edit || labelChanged || affiliationChanged;
  const editFields = {
    ...(affiliationChanged && { affiliation }),
    ...(labelChanged && { privateLabel: gmLabel.trim() || null }),
  };

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    if (invalid || !changed || refused) return;
    const commands: RosterRequest[] = [];
    if (Object.keys(editFields).length) commands.push({ type: "edit", instanceId: entity.instanceId, ...editFields });
    if (plan.edit) commands.push({ type: "identity", instanceId: entity.instanceId, ...plan.edit });
    void send.send(commands);
  };

  return <Page>
    <Title back={back}>Edit combatant</Title>
    <p className={styles.note}>Public name, GM-only label and affiliation for this encounter.</p>
    <form className={styles.form} onSubmit={save}>
      <div className={styles.field}>
        <div className={styles.fieldLine}>
          <label className={styles.label} htmlFor={`public-name-${entity.instanceId}`}>Public name</label>
          {plan.hasPublicName && <button type="button" className={styles.link} onClick={() => setDraft({ keepName: keepName ? false : undefined })}>
            {keepName ? "Use creature name" : "Keep public name"}
          </button>}
        </div>
        <input id={`public-name-${entity.instanceId}`} maxLength={PC_LIMITS.label} value={keepName ? draft.name ?? startingName(entity) : entity.name}
          disabled={!keepName} onChange={event => setDraft({ name: event.target.value })} />
      </div>

      {plan.showDisguise && <label className={styles.check}>
        <input type="checkbox" checked={plan.after} onChange={event => setDraft({ disguised: event.target.checked })} />
        <span><b>Disguise creature</b>
          <small>Hide the catalog icon and stat block at any HP setting.</small></span>
      </label>}
      {plan.after && <div className={styles.field}>
        <b>Player icon</b>
        <IconPicker compact value={draft.icon === undefined ? entity.publicIdentity?.icon : draft.icon ?? undefined}
          onChange={icon => setDraft({ icon })} />
      </div>}
      {plan.startsDisguised && <p className={styles.quiet} role="status">
        A custom public name starts this copy disguised. Players will see “{plan.publicName}”, not the creature.
        Switch the disguise off to show the creature under this name.
      </p>}
      {plan.revealing && <section className={styles.preview} aria-label="Player preview">
        <b>Player preview</b>
        {shown?.visible && <dl>
          <dt>Name</dt><dd>{shown.identity.name}</dd>
          <dt>Picture</dt><dd>{shown.identity.art.kind === "template" ? "The creature's own" : "A plain token"}</dd>
          <dt>Stat block</dt><dd>{shown.identity.disguised ? "Hidden" : "Players can open it where they see exact HP"}</dd>
        </dl>}
        {shown?.visible === false && <span>Players see nothing of this copy while it is {entity.inReserve ? "in reserve" : "hidden"}.
          This takes effect when it is shown to them.</span>}
        {shown === null && <span className={styles.warn}>This change would be refused.</span>}
        {(shown === undefined || shown?.visible) && <span className={styles.warn}>Saving reveals this creature to players.</span>}
        {plan.hasPublicName && keepName && <span className={styles.quiet}>Its public name stays. Use “Use creature name” to show the creature's own name instead.</span>}
      </section>}

      <div className={styles.field}>
        <label className={styles.label} htmlFor={`gm-label-${entity.instanceId}`}>GM label</label>
        <input id={`gm-label-${entity.instanceId}`} maxLength={PC_LIMITS.label} value={gmLabel}
          placeholder="Only you see this" onChange={event => setDraft({ label: event.target.value })} />
      </div>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={`affiliation-${entity.instanceId}`}>Affiliation</label>
        <select id={`affiliation-${entity.instanceId}`} value={affiliation} onChange={event => setDraft({ affiliation: event.target.value as Affiliation })}>
          {["party", "ally", "neutral", "enemy"].map(value => <option key={value}>{value}</option>)}
        </select>
      </div>

      <SendFailure send={send} onLatest={onLatest} />
      <div className={styles.actions}>
        <button type="submit" className={styles.primary} disabled={invalid || !changed || refused || send.busy || !send.ready}>Save</button>
        <button type="button" onClick={done}>Cancel</button>
      </div>
    </form>
    {roster && <>
      <RowTrayRule />
      <RowTrayItem icon={<FiUsers />} onClick={openMembership}>Group membership</RowTrayItem>
    </>}
    {(entity.role === "npc" || entity.role === "pc") && <>
      <RowTrayRule />
      <section className={styles.copies} aria-label={`All copies of ${entity.name}`}>
        <small className={styles.quiet}>All copies of {entity.name} · also changes other encounters</small>
        {entity.role === "npc" && <NpcDeathSavesToggle entity={entity} />}
        {entity.role === "pc" && <PcControllerSelect entity={entity} />}
        {entity.role === "pc" && <PartyMemberToggle entity={entity} />}
      </section>
    </>}
  </Page>;
}

/** Create, join, move and split groups, and the order among equal initiatives. */
export function MembershipPage({ entity, roster, actions, openedVersion, done, back }: EditPageProps & { roster: RosterContext }) {
  const send = useRosterSend(actions, openedVersion, roster.version, done);
  const { slots, index } = roster;
  const { group, members } = slots[index];
  const { instanceId } = entity;
  const [groupName, setGroupName] = React.useState("");
  const [partner, setPartner] = React.useState("");
  const others = slots.filter(slot => slot.group && slot.group !== group);
  // A tie is moved by whole positions, so a second turn keeps its own place beside its main turn or another.
  const board = roster.encounter && rosterState({ ...roster.encounter, entityStates: roster.encounter.entities });
  const ties = board ? ([-1, 1] as const).flatMap(delta => {
    const positions = moveInTie(board, group ? `group:${group.id}` : `actor:${instanceId}`, delta);
    return positions ? [{ delta, positions }] : [];
  }) : [];
  const { prep } = roster;
  // Preparation reviews the whole change first. A turn of one is no group to leave.
  const open = (request: SharedTurnRequest) => { done(); prep?.share(request); };

  return <Page>
    <Title back={back}>Group membership</Title>
    <p className={styles.note}>{prep ? "Review the change before it is saved. This affects the named combatant only." : group
      ? "Split this member or move just this combatant to another group."
      : "Create or join a group. This affects the named combatant only."}</p>
    <div className={styles.form}>
      {prep ? <>
        <p className={styles.quiet}>{group && members.length > 1 ? `In ${group.name} with ${members.length - 1} other ${members.length === 2 ? "member" : "members"}.` : "Takes its own turn."}</p>
        <div className={styles.actions}>
          {group && members.length > 1
            ? <button type="button" onClick={() => open({ kind: "move", groupId: group.id, memberIds: [instanceId] })}>Move to another turn</button>
            : <button type="button" onClick={() => open({ kind: "share", memberIds: [instanceId], pick: true })}>Share a turn</button>}
        </div>
      </> : group ? <p className={styles.quiet}>In {group.name} with {members.length - 1} other {members.length === 2 ? "member" : "members"}.</p> : <>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="group-name-new">Group name</label>
          <input id="group-name-new" maxLength={PC_LIMITS.label} value={groupName} onChange={event => setGroupName(event.target.value)} />
        </div>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="group-with">Group with</label>
          <select id="group-with" value={partner} onChange={event => setPartner(event.target.value)}>
            <option value="">Choose member</option>
            {slots.filter(slot => !slot.group && slot.members[0] !== entity).map(({ members: [member] }) =>
              <option key={member.instanceId} value={member.instanceId}>{label(member)}</option>)}
          </select>
        </div>
      </>}
      {!prep && <div className={styles.actions}>
        {!group && <button type="button" disabled={!groupName.trim() || !partner || send.busy} onClick={() => void send.send([{
          type: "group", name: groupName.trim(), memberIds: [instanceId, Number(partner)], rollerId: instanceId,
        }])}>Create group</button>}
        {group && <button type="button" disabled={send.busy} onClick={() => void send.send([{ type: "split", memberIds: [instanceId] }])}>
          Split this member
        </button>}
        {others.map(({ group: other }) => other && <React.Fragment key={other.id}>
          <button type="button" disabled={send.busy} onClick={() => void send.send([{ type: "join", groupId: other.id, memberIds: [instanceId] }])}>
            Join {other.name}
          </button>
          {group && <button type="button" disabled={send.busy} onClick={() => void send.send([{
            type: "join", groupId: other.id, memberIds: members.map(member => member.instanceId),
          }])}>Merge active group into {other.name}</button>}
        </React.Fragment>)}
      </div>}
      {ties.length > 0 && <>
        <small className={styles.quiet}>Equal initiative</small>
        <div className={styles.actions}>
          {ties.map(({ delta, positions }) => <button type="button" key={delta} disabled={send.busy} onClick={() => void send.send([{ type: "order", positions }])}>
            Move {group ? "group" : "member"} {delta < 0 ? "earlier" : "later"} in tie
          </button>)}
        </div>
      </>}
      <SendFailure send={send} />
    </div>
  </Page>;
}
