import { useEffect, useRef, useState } from "react";
import { FiChevronRight, FiEyeOff } from "react-icons/fi";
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
import { rosterSlots, type RosterContext } from "../GroupRow.js";
import { CreatureMark } from "../DnD5eEntityRow/CreatureMark.js";
import groupStyles from "../GroupRow.module.css";
import { GroupSettingsButton } from "../Menus/MenuButtons.js";
import { SharedTurnDialog } from "../Menus/SharedTurnDialog.js";
import { alike, dexterityOf, selectedNames, type SharedTurnRequest } from "../Menus/sharedTurns.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { ScoreInput } from "./ScoreInput.js";
import type { useInitiativeEntry } from "./useInitiativeEntry.js";
import { usePrepSelection } from "./PrepRosterSelection.js";
import styles from "./PrepWorkspace.module.css";
import roster from "./PrepRoster.module.css";

export type Facts = ReadonlyMap<number, Pick<EncounterPrepTemplate, "cr" | "pcLevel" | "role" | "dexterity">>;
const SIDES: { side: Affiliation; title: string }[] = [
  { side: "party", title: "Party" }, { side: "ally", title: "Allies" },
  { side: "enemy", title: "Enemies" }, { side: "neutral", title: "Neutral" },
];

const SIDE_NAMES: Record<Affiliation, string> = { party: "Party", ally: "Ally", enemy: "Enemy", neutral: "Neutral" };
const NONE: readonly number[] = [];

/** A turn as the setup board names it: a shared one by its group, a turn of one by its combatant. */
export function turnLabel(groups: readonly TurnGroup[], entities: readonly DnD5eEntity[], slotId: string, memberIds: readonly number[]) {
  const group = memberIds.length > 1 ? groups.find(entry => `group:${entry.id}` === slotId) : undefined;
  const member = entities.find(entry => entry.instanceId === memberIds[0]);
  return group?.name ?? (member ? memberLabel(member, true) : slotId);
}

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
  const [folded, setFolded] = useState<ReadonlySet<number>>(new Set());
  const [review, setReview] = useState<{ request: SharedTurnRequest; opened: number }>();
  // Where focus goes once an accepted change has rebuilt the row it came from.
  const [refocus, setRefocus] = useState<number>();
  const rank = (slot: (typeof slots)[number]) =>
    Math.min(...slot.members.map(member => SIDES.findIndex(entry => entry.side === (member.affiliation ?? "enemy"))));
  const listRef = useRef<HTMLDivElement>(null);
  const goNext = (field: HTMLInputElement) => {
    const fields = [...(listRef.current?.querySelectorAll<HTMLInputElement>("input[data-score-input]") ?? [])];
    const at = fields.indexOf(field);
    const blank = [...fields.slice(at + 1), ...fields.slice(0, at)].find(other => other.value.trim() === "" && !other.disabled);
    if (blank) blank.focus();
  };
  const sides = SIDES.map((entry, index) => ({ ...entry, slots: slots.filter(slot => rank(slot) === index) })).filter(entry => entry.slots.length);
  const isShared = (slot: (typeof slots)[number]) => !!slot.group && slot.members.length > 1;
  const visible = sides.flatMap(entry => entry.slots).flatMap(slot =>
    isShared(slot) && folded.has(slot.group!.id) ? [] : slot.members.map(member => member.instanceId));
  // Scores and choices about turns are never made in one view.
  const selection = usePrepSelection(entry || disabled ? NONE : visible);
  const picks = entry || disabled ? undefined : selection;
  const oneTurn = slots.some(slot => isShared(slot) && slot.members.length === selection.ids.length &&
    slot.members.every(member => selection.ids.includes(member.instanceId)));
  const share = (request: SharedTurnRequest) => setReview({ request, opened: Date.now() });
  const prep = { facts, share };
  useEffect(() => {
    if (refocus === undefined || review) return;
    const timer = setTimeout(() => {
      const row = listRef.current?.querySelector<HTMLElement>(`[data-roster-member="${refocus}"] button[aria-pressed]`);
      if (!row) return;
      if (document.activeElement === document.body || !document.activeElement) row.focus();
      setRefocus(undefined);
    }, 0);
    return () => clearTimeout(timer);
  }, [refocus, review, encounter.version]);
  const common = { board, slots, encounter, facts, actions, inspect, disabled, prep, picks };
  // The review keeps its text and version while others change the board, even when they empty it.
  const dialog = review && <SharedTurnDialog key={review.opened} request={review.request} encounter={encounter} facts={facts} actions={actions}
    cancel={() => setReview(undefined)} applied={() => {
      setRefocus(review.request.memberIds[0] ?? board.roster.groups.find(group => group.id === review.request.groupId)?.memberIds[0]);
      setReview(undefined);
      selection.clear();
    }} />;
  if (!opening.length) return <><p className={styles.empty}>No combatants on the opening board.</p>{dialog}</>;
  return <><div ref={listRef} className={roster.roster} data-entry={entry ? true : undefined} onKeyDown={event => {
    // The first Escape drops the selection. The next one is the host's.
    if (event.key !== "Escape" || !picks?.ids.length || event.defaultPrevented || !listRef.current?.contains(event.target as Node)) return;
    event.preventDefault();
    picks.clear();
  }}>
    {sides.map(({ side, title, slots: mine }) =>
      <section key={side} aria-label={title} className={roster.side}>
        <h3 className={roster.section}><span>{title} · {mine.reduce((sum, slot) => sum + slot.members.length, 0)}</span>
          {mine.some(isShared) && <small>{mine.length} {mine.length === 1 ? "turn" : "turns"}</small>}</h3>
        {mine.map(slot => {
          const { group, members } = slot;
          if (!group || !isShared(slot)) {
            return <Row key={members[0].instanceId} {...common} member={members[0]} entry={entry} goNext={goNext} section={side}
              selected={members[0].instanceId === inspectedId} />;
          }
          const open = !folded.has(group.id);
          const same = alike(members);
          return <div key={`group:${group.id}`} className={roster.group} role="group" aria-label={`Shared turn · ${group.name}`}>
            <div className={`${roster.gridrow} ${roster.groupRow}`}>
              <span className={roster.score}><Score label={`Initiative for ${group.name}`} value={group.initiativeEntered ? group.initiative : null}
                instanceId={group.memberIds[0]} fieldId={`group:${group.id}`} entry={entry} disabled={disabled} next={goNext}
                roll={rollerOf(encounter, facts, group.memberIds, group)} entered={group.initiativeEntered} /></span>
              <button type="button" className={roster.item} aria-expanded={open} title={`${group.name} · ${open ? "hide" : "show"} the members`}
                onClick={() => setFolded(current => {
                  const next = new Set(current);
                  if (!next.delete(group.id)) next.add(group.id);
                  return next;
                })}>
                <FiChevronRight className={roster.chevron} aria-hidden="true" />
                <CreatureMark iconKey={same ? members[0].iconKey : undefined} affiliation={side} />
                <strong>{group.name}</strong><span className={roster.count}>×{members.length}</span>
                <span className={`${roster.quiet} ${roster.kind}`}>Shared turn</span>
              </button>
              <span className={`${roster.quiet} ${roster.pool}`}>{members.reduce((sum, member) => sum + member.currentHp, 0)} / {members.reduce((sum, member) => sum + member.maxHp, 0)} HP</span>
              <PrepGroupSettings group={group} members={members} encounter={encounter} slots={slots}
                index={slots.indexOf(slot)} actions={actions} disabled={disabled} prep={prep} />
            </div>
            {open && members.map(member => <Row key={member.instanceId} {...common} member={member} section={side}
              selected={member.instanceId === inspectedId} shared />)}
          </div>;
        })}
      </section>)}
    {!!picks?.ids.length && <div className={roster.selbar} role="group" aria-label="Selected combatants">
      <span aria-live="polite"><strong>{picks.ids.length} selected</strong> · {selectedNames(picks.ids, encounter.entities)}</span>
      {oneTurn && <small>These already share a turn.</small>}
      <button type="button" onClick={picks.clear}>Clear</button>
      <button type="button" className={roster.primary} disabled={picks.ids.length < 2 || oneTurn}
        title={picks.ids.length < 2 ? "Ctrl-click or Shift-click another combatant" : undefined}
        onClick={() => share({ kind: "share", memberIds: picks.ids })}>Share a turn</button>
    </div>}
  </div>{dialog}</>;
}

/** The group's name, roller and members, as on the live board. */
function PrepGroupSettings({ group, members, encounter, slots, index, actions, disabled, prep }: {
  group: TurnGroup; members: DnD5eEntity[]; encounter: DnD5eEncounter; slots: ReturnType<typeof rosterSlots>; index: number;
  actions: DnD5eEncounterActions; disabled: boolean; prep: RosterContext["prep"];
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  return <span ref={anchor} className={groupStyles.groupMenuAnchor}>
    <GroupSettingsButton group={group} members={members} roster={{ version: encounter.version, slots, index, prep }} actions={actions}
      open={open} onOpen={() => setOpen(true)} onClose={() => setOpen(false)} anchorRef={anchor} disabled={disabled} />
  </span>;
}

/** The member whose Dexterity rolls this turn, when an NPC may roll it: no PC in the turn and a known Dexterity. */
function rollerOf(encounter: DnD5eEncounter, facts: Facts | undefined, memberIds: number[], group?: TurnGroup): number | undefined {
  const members = memberIds.map(id => encounter.entities.find(member => member.instanceId === id));
  if (members.some(member => !member || member.role === "pc")) return undefined;
  const rollerId = group?.rollerId ?? memberIds[0];
  const source = encounter.entities.find(member => member.instanceId === rollerId);
  return source && dexterityOf(source, facts) !== null ? rollerId : undefined;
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
  /** The side this row is listed under. A shared turn can hold members of another. */
  section: Affiliation;
  prep: RosterContext["prep"];
  /** Absent where combatants cannot be selected. */
  picks?: ReturnType<typeof usePrepSelection>;
  goNext?: (field: HTMLInputElement) => void;
}

function Row({ member, board, slots, encounter, facts, actions, inspect, entry, disabled, selected, shared, goNext, section, prep, picks }: RowProps) {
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
  const checked = !!picks?.ids.includes(member.instanceId);
  return <div ref={rowRef} className={`${roster.gridrow} ${shared ? roster.child : ""}`} data-selected={selected || undefined}
    data-checked={checked || undefined} data-roster-member={member.instanceId}>
    <span className={roster.score}>{!shared && <Score label={`Initiative for ${name}`} value={member.initiativeEntered === false ? null : member.initiative}
      instanceId={member.instanceId} entry={entry} disabled={disabled} next={goNext ?? (() => undefined)}
      roll={rollerOf(encounter, facts, group?.memberIds ?? [member.instanceId], group)} entered={member.initiativeEntered !== false} />}</span>
    <button type="button" className={roster.item} aria-pressed={selected} title={picks ? `Inspect ${name} · Ctrl-click or Shift-click to select` : `Inspect ${name}`}
      aria-keyshortcuts={picks ? "Control+Enter Shift+Enter" : undefined}
      onClick={event => { if (!picks?.press(member.instanceId, event)) inspect(member.instanceId); }}
      onKeyDown={event => {
        // Browsers disagree on whether a modified Enter or Space presses a button.
        if ((event.key === "Enter" || event.key === " ") && picks?.press(member.instanceId, event)) event.preventDefault();
      }}>
      <CreatureMark iconKey={member.iconKey} affiliation={side} />
      <strong>{name}</strong>
      {checked && <span className="visually-hidden"> selected</span>}
      {copies > 1 && member.copyNumber !== undefined && <span className={styles.tag}>Copy {member.copyNumber}</span>}
      {side !== section && <span className={styles.tag}>{SIDE_NAMES[side]}</span>}
      {member.hidden && <span className={styles.tag}><FiEyeOff aria-hidden="true" /> Hidden</span>}
    </button>
    <span className={roster.level}>{level}</span>
    <div className={roster.hp} inert={disabled}>
      <EntityHpStats entity={member} mode="edit" canMutate canControl onMaxHpChange={hp => actions.hp.setHp(member.instanceId, hp)}
        onCurrentHpChange={hp => actions.hp.setCurrentHp(member.instanceId, hp)}
        // A player character's temporary HP stays on its sheet.
        onPrepTempHpChange={member.role === "pc" ? undefined : tempHp => actions.hp.setPrepTempHp(member.instanceId, tempHp)} />
    </div>
    <div className={roster.more}>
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
      roster={{ version: encounter.version, slots, index: slotIndex, prep }} anchorRef={rowRef} triggerRef={moreRef}
      onClose={() => setTray(false)} />}
  </div>;
}
