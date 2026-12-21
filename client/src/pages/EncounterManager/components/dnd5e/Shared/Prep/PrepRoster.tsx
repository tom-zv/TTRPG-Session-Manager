import { useRef, useState } from "react";
import { FiEyeOff } from "react-icons/fi";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import type { Affiliation, RosterState, TurnGroup } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { InlineConfirm } from "../DnD5eEntityRow/InlineConfirm.js";
import { CombatantMenu } from "../Menus/CombatantMenu.js";
import { EntityHpStats } from "../DnD5eEntityRow/EntityHpStats.js";
import rowStyles from "../DnD5eEntityRow/DnD5eEntityRow.module.css";
import { rosterSlots } from "../GroupRow.js";
import groupStyles from "../GroupRow.module.css";
import { GroupSettingsButton } from "../Menus/MenuButtons.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { ScoreInput } from "./ScoreInput.js";
import type { useInitiativeEntry } from "./useInitiativeEntry.js";
import styles from "./PrepWorkspace.module.css";

export type Facts = ReadonlyMap<number, Pick<EncounterPrepTemplate, "cr" | "pcLevel" | "role" | "dexterity">>;
const SIDES: { side: Affiliation; title: string }[] = [
  { side: "party", title: "Party" }, { side: "ally", title: "Allies" },
  { side: "enemy", title: "Enemies" }, { side: "neutral", title: "Neutral" },
];

interface Props {
  encounter: DnD5eEncounter;
  facts: Facts | undefined;
  actions: DnD5eEncounterActions;
  inspectedId?: number;
  inspect: (id: number) => void;
  /** Without it the rows show the score quietly. With it each opening turn takes a score. */
  entry?: ReturnType<typeof useInitiativeEntry>;
  disabled: boolean;
}

/** Opening combatants by side, party first. Order inside a side stays put while scores arrive. */
export function PrepRoster({ encounter, facts, actions, inspectedId, inspect, entry, disabled }: Props) {
  const board = rosterState({ ...encounter, entityStates: encounter.entities });
  const opening = encounter.entities.filter(member => !member.inGrave && !member.inReserve);
  const slots = rosterSlots(opening, board.roster.groups);
  const rank = (slot: (typeof slots)[number]) =>
    Math.min(...slot.members.map(member => SIDES.findIndex(entry => entry.side === (member.affiliation ?? "enemy"))));
  const listRef = useRef<HTMLDivElement>(null);
  const goNext = (field: HTMLInputElement) => {
    const fields = [...(listRef.current?.querySelectorAll<HTMLInputElement>("input[data-score-input]") ?? [])];
    const at = fields.indexOf(field);
    const blank = [...fields.slice(at + 1), ...fields.slice(0, at)].find(other => other.value.trim() === "" && !other.disabled);
    if (blank) blank.focus();
  };
  if (!opening.length) return <p className={styles.empty}>No combatants on the opening board.</p>;
  return <div ref={listRef} className={styles.roster}>
    {SIDES.map(({ side, title }, index) => {
      const mine = slots.filter(slot => rank(slot) === index);
      if (!mine.length) return null;
      return <section key={side} aria-label={title} className={styles.side}>
        <h3>{title} · {mine.reduce((sum, slot) => sum + slot.members.length, 0)}</h3>
        {mine.map(slot => slot.group
          ? <div key={`group:${slot.group.id}`} className={styles.turn} role="group" aria-label={`Shared turn · ${slot.group.name}`}>
            <div className={styles.turnHeader}>
              <span>Shared turn · {slot.group.name}</span>
              <PrepGroupSettings group={slot.group} members={slot.members} encounter={encounter} slots={slots}
                index={slots.indexOf(slot)} actions={actions} disabled={disabled} />
              <Score label={`Initiative for ${slot.group.name}`} value={slot.group.initiativeEntered ? slot.group.initiative : null}
                instanceId={slot.group.memberIds[0]} fieldId={`group:${slot.group.id}`} entry={entry} disabled={disabled} next={goNext}
                roll={rollerOf(encounter, facts, slot.group.memberIds, slot.group)} entered={slot.group.initiativeEntered} />
            </div>
            {slot.members.map(member => <Row key={member.instanceId} {...{ member, board, slots, encounter, facts, actions, inspect, disabled }}
              selected={member.instanceId === inspectedId} shared />)}
          </div>
          : <Row key={slot.members[0].instanceId} {...{ member: slot.members[0], board, slots, encounter, facts, actions, inspect, entry, disabled, goNext }}
            selected={slot.members[0].instanceId === inspectedId} />)}
      </section>;
    })}
  </div>;
}

/** The group's name, roller and members, as on the live board. */
function PrepGroupSettings({ group, members, encounter, slots, index, actions, disabled }: {
  group: TurnGroup; members: DnD5eEntity[]; encounter: DnD5eEncounter; slots: ReturnType<typeof rosterSlots>; index: number;
  actions: DnD5eEncounterActions; disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  return <span ref={anchor} className={groupStyles.groupMenuAnchor}>
    <GroupSettingsButton group={group} members={members} roster={{ version: encounter.version, slots, index }} actions={actions}
      open={open} onOpen={() => setOpen(true)} onClose={() => setOpen(false)} anchorRef={anchor} disabled={disabled} />
  </span>;
}

/** The member whose Dexterity rolls this turn, when an NPC may roll it: no PC in the turn and a known Dexterity. */
function rollerOf(encounter: DnD5eEncounter, facts: Facts | undefined, memberIds: number[], group?: TurnGroup): number | undefined {
  const members = memberIds.map(id => encounter.entities.find(member => member.instanceId === id));
  if (members.some(member => !member || member.role === "pc")) return undefined;
  const rollerId = group?.rollerId ?? memberIds[0];
  const source = encounter.entities.find(member => member.instanceId === rollerId);
  return source && facts?.get(source.templateId)?.dexterity != null ? rollerId : undefined;
}

function Score({ label, value, instanceId, fieldId, entry, disabled, next, roll, entered }: {
  label: string; value: number | null; instanceId: number;
  /** Stable identity of the turn's field, since labels can repeat. */
  fieldId?: string;
  entry?: Props["entry"]; disabled: boolean; next: (field: HTMLInputElement) => void;
  /** The member whose roll an NPC turn takes. Without one the turn cannot be rolled. */
  roll?: number; entered: boolean;
}) {
  if (!entry) return <span className={styles.quiet} aria-label={`Initiative ${value ?? "blank"}`}>{value ?? "—"}</span>;
  const name = label.replace(/^Initiative for /, "");
  return <>
    <ScoreInput label={label} fieldId={fieldId ?? `member:${instanceId}`} value={value} disabled={disabled} next={next}
      save={score => entry.save(instanceId, score)} report={entry.report} />
    {roll !== undefined && <button type="button" className={styles.reroll} disabled={disabled || entry.busy}
      aria-label={`${entered ? "Reroll" : "Roll"} initiative for ${name}`} title={`${entered ? "Reroll" : "Roll"} ${name} with its Dexterity`}
      onClick={() => void entry.reroll(roll)}>⚄</button>}
  </>;
}

interface RowProps extends Pick<Props, "encounter" | "facts" | "actions" | "inspect" | "entry" | "disabled"> {
  member: DnD5eEntity;
  board: RosterState;
  slots: ReturnType<typeof rosterSlots>;
  selected: boolean;
  shared?: boolean;
  goNext?: (field: HTMLInputElement) => void;
}

function Row({ member, board, slots, encounter, facts, actions, inspect, entry, disabled, selected, shared, goNext }: RowProps) {
  const [tray, setTray] = useState(false);
  const [removing, setRemoving] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const name = memberLabel(member, true);
  const fact = facts?.get(member.templateId);
  const level = fact?.role === "pc" ? (fact.pcLevel === null ? "Level ?" : `Level ${fact.pcLevel}`)
    : fact ? (fact.cr === null ? "CR ?" : `CR ${fact.cr}`) : "";
  const copies = encounter.entities.filter(other => other.templateId === member.templateId).length;
  const slotIndex = slots.findIndex(slot => slot.members.some(other => other.instanceId === member.instanceId));
  const group: TurnGroup | undefined = board.roster.groups.find(entry => entry.memberIds.includes(member.instanceId));
  const side = member.affiliation ?? "enemy";
  return <div ref={rowRef} className={styles.row} data-selected={selected || undefined} data-roster-member={member.instanceId}>
    {!shared && <Score label={`Initiative for ${name}`} value={member.initiativeEntered === false ? null : member.initiative}
      instanceId={member.instanceId} entry={entry} disabled={disabled} next={goNext ?? (() => undefined)}
      roll={group ? undefined : rollerOf(encounter, facts, [member.instanceId])} entered={member.initiativeEntered !== false} />}
    <button type="button" className={styles.name} aria-pressed={selected} onClick={() => inspect(member.instanceId)}
      title={`Inspect ${name}`}>
      <span className={styles.side_} aria-hidden="true" title={side}>{side[0].toUpperCase()}</span>
      <strong>{name}</strong>
      {copies > 1 && member.copyNumber !== undefined && <span className={styles.tag}>Copy {member.copyNumber}</span>}
      {group && !shared && <span className={styles.tag}>Shared turn</span>}
      {member.hidden && <span className={styles.tag}><FiEyeOff aria-hidden="true" /> Hidden</span>}
    </button>
    <span className={styles.level}>{level}</span>
    <div className={styles.hp} inert={disabled}>
      <EntityHpStats entity={member} mode="edit" canMutate canControl onMaxHpChange={hp => actions.hp.setHp(member.instanceId, hp)}
        onCurrentHpChange={hp => actions.hp.setCurrentHp(member.instanceId, hp)}
        // A player character's temporary HP stays on its sheet.
        onPrepTempHpChange={member.role === "pc" ? undefined : tempHp => actions.hp.setPrepTempHp(member.instanceId, tempHp)} />
    </div>
    <div className={styles.more}>
      {removing
        ? <InlineConfirm label="Remove?" confirmLabel={`Confirm remove ${name}`} cancelLabel={`Cancel remove ${name}`}
          onConfirm={() => { actions.global.removeEntity(member.instanceId); setRemoving(false); }}
          onCancel={() => setRemoving(false)} />
        : <button type="button" className={rowStyles.entityRemoveButton} aria-label={`Remove ${name} from encounter`}
          title={`Remove ${name}`} onClick={() => setRemoving(true)} disabled={disabled}>✕</button>}
      <button ref={moreRef} type="button" className={rowStyles.secondaryToggleButton} aria-haspopup="dialog" aria-expanded={tray}
        aria-label={`More actions for ${name}`} title="More actions" disabled={disabled} onClick={() => setTray(open => !open)}>⋯</button>
    </div>
    {tray && <CombatantMenu id={`prep-actions-${member.instanceId}`} entity={member} actions={actions} showMoveToGrave={false}
      basis={{ entities: encounter.entities, lastCopyNumber: board.roster.lastCopyNumber }}
      roster={{ version: encounter.version, slots, index: slotIndex }} anchorRef={rowRef} triggerRef={moreRef}
      onClose={() => setTray(false)} />}
  </div>;
}
