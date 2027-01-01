import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { FiChevronRight, FiEye, FiEyeOff, FiLink, FiPlus, FiUsers } from "react-icons/fi";
import { GiCrossedSwords, GiDiceTwentyFacesTwenty } from "react-icons/gi";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { fullHpOf, type DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import type { Affiliation, RosterState, TurnGroup } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { leavesContextMenu } from "src/pages/Compendium/components/ActionMenu/contextMenu.js";
import { CombatantMenu } from "../Menus/CombatantMenu.js";
import { rosterSlots, type RosterContext } from "../GroupRow.js";
import { CreatureMark } from "../DnD5eEntityRow/CreatureMark.js";
import groupStyles from "../GroupRow.module.css";
import { GroupSettingsButton } from "../Menus/MenuButtons.js";
import { useTurnReview } from "../Menus/useTurnReview.js";
import { alike, initiativeOf, selectedNames } from "../Menus/sharedTurns.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { extraSlotId } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { copyTag } from "../turnText.js";
import { ScoreInput } from "./ScoreInput.js";
import type { useInitiativeEntry } from "./useInitiativeEntry.js";
import { usePrepSelection } from "./PrepRosterSelection.js";
import styles from "./PrepWorkspace.module.css";
import roster from "./PrepRoster.module.css";
import { useBoardHeld } from "../BoardHold.js";

export type Facts = ReadonlyMap<number, Pick<EncounterPrepTemplate, "cr" | "pcLevel" | "role" | "dexterity">>;
const SIDES: { side: Affiliation; title: string }[] = [
  { side: "party", title: "Party" }, { side: "ally", title: "Allies" },
  { side: "enemy", title: "Enemies" }, { side: "neutral", title: "Neutral" },
];

const SIDE_NAMES: Record<Affiliation, string> = { party: "Party", ally: "Ally", enemy: "Enemy", neutral: "Neutral" };
const NONE: readonly number[] = [];

interface Props {
  encounter: DnD5eEncounter;
  facts: Facts | undefined;
  actions: DnD5eEncounterActions;
  inspectedId?: number;
  inspect: (id: number) => void;
  /** Opens setup HP editing for one combatant. */
  editHp: (id: number) => void;
  /** Without it the rows show the score quietly. With it each opening turn takes a score. */
  entry?: ReturnType<typeof useInitiativeEntry>;
  disabled: boolean;
  add: () => void;
  canAdd: boolean;
  /** Where the host puts its library button: the strip, or the empty board's starting point. */
  librarySlot?: (node: HTMLSpanElement | null) => void;
  /** Party arrival, recovery and refused changes, above the columns. */
  banner?: ReactNode;
  /** The board players see now, for the empty board's last line. */
  playersSee: { id: number; name: string } | null;
  openReserves: () => void;
}

/** Opening combatants by side, party first. Order inside a side stays put while scores arrive. */
export function PrepRoster({ encounter, facts, actions, inspectedId, inspect, editHp, entry, disabled, add, canAdd, librarySlot, banner, playersSee, openReserves }: Props) {
  const board = rosterState({ ...encounter, entityStates: encounter.entities });
  const opening = encounter.entities.filter(member => !member.inGrave && !member.inReserve);
  const reserves = encounter.entities.some(member => !member.inGrave && member.inReserve);
  const slots = rosterSlots(opening, board.roster.groups);
  const [folded, setFolded] = useState<ReadonlySet<number>>(new Set());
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
  const extrasIn = (list: typeof slots) => list.flatMap(slot => slot.members).filter(member => extraOf(board, member.instanceId)).length;
  const isShared = (slot: (typeof slots)[number]) => !!slot.group && slot.members.length > 1;
  const visible = sides.flatMap(entry => entry.slots).flatMap(slot =>
    isShared(slot) && folded.has(slot.group!.id) ? [] : slot.members.map(member => member.instanceId));
  // Scores and choices about turns are never made in one view.
  const selection = usePrepSelection(entry || disabled ? NONE : visible);
  const picks = entry || disabled ? undefined : selection;
  const oneTurn = slots.some(slot => isShared(slot) && slot.members.length === selection.ids.length &&
    slot.members.every(member => selection.ids.includes(member.instanceId)));
  // The review keeps its text and version while others change the board, even when they empty it.
  const { share, dialog } = useTurnReview({ encounter, facts, actions, applied: selection.clear,
    rowOf: id => listRef.current?.querySelector<HTMLElement>(`[data-roster-member="${id}"] button[aria-pressed]`) });
  const prep = { facts };
  const common = { board, slots, encounter, facts, actions, inspect, editHp, disabled, prep, share, picks };
  // The selection bar takes room from the rows, so the focused one is brought back into view.
  const gathered = !!picks?.ids.length;
  useEffect(() => {
    if (gathered && listRef.current?.contains(document.activeElement)) document.activeElement?.scrollIntoView?.({ block: "nearest" });
  }, [gathered]);
  const count = opening.length;
  const turnCount = slots.length + opening.filter(member => extraOf(board, member.instanceId)).length;
  const addButton = <button type="button" className={roster.add} aria-keyshortcuts="a" title="Add combatants (a)"
    disabled={!canAdd} onClick={add}><FiPlus aria-hidden="true" /> Add combatants <kbd aria-hidden="true">A</kbd></button>;
  const library = <span ref={librarySlot} className={roster.slot} data-slot={count || reserves ? "strip" : "empty"} />;
  const strip = <div className={roster.strip}>
    <h2>Opening roster</h2>
    {count > 0 && <span className={roster.counts}>{count} {count === 1 ? "combatant" : "combatants"} · {turnCount} {turnCount === 1 ? "turn" : "turns"}</span>}
    <span className={roster.stripActions}>{library}{addButton}</span>
  </div>;
  const notice = banner && <div className={roster.banner}>{banner}</div>;
  let content;
  if (!count && !reserves) {
    content = <>
      {notice}
      <div className={roster.scroll}><div className={roster.empty}>
        <span className={roster.emptyMark}><GiCrossedSwords aria-hidden="true" /></span>
        <h2>Build the opening roster</h2>
        <p>Choose individual creatures or assemble a group from scratch.</p>
        {addButton}
        {library}
        <span className={roster.remain}><FiEye aria-hidden="true" />{playersSee && playersSee.id !== encounter.id
          ? `Players stay on ${playersSee.name} until combat starts.` : "Players see this fight only once combat starts."}</span>
      </div></div>
    </>;
  } else if (!count) {
    content = <>
      {strip}
      {notice}
      <div className={roster.scroll}><div className={roster.empty}>
        <span className={roster.emptyMark}><FiUsers aria-hidden="true" /></span>
        <h2>Only reserves are waiting</h2>
        <p>Move a reserve to the opening roster or add a combatant.</p>
        <button type="button" className={roster.secondary} onClick={openReserves}>Open Reserves</button>
      </div></div>
    </>;
  } else {
    content = <>
      {strip}
      {notice}
      <div className={roster.head} aria-hidden="true">
        <span>Init</span><span>Combatant</span><span>Level / CR</span><span>AC</span><span>HP</span><span>Visibility</span>
      </div>
      <div ref={listRef} className={roster.scroll}>
    {sides.map(({ side, title, slots: mine }) =>
      <section key={side} aria-label={title} className={roster.side}>
        <h3 className={roster.section}><span>{title} <span className={roster.tally}>· {mine.reduce((sum, slot) => sum + slot.members.length, 0)}</span></span>
          {(mine.some(isShared) || extrasIn(mine) > 0) && <small>{mine.length + extrasIn(mine)} {mine.length + extrasIn(mine) === 1 ? "turn" : "turns"}</small>}</h3>
        {mine.map(slot => {
          const { group, members } = slot;
          if (!group || !isShared(slot)) {
            return <Row key={members[0].instanceId} {...common} member={members[0]} entry={entry} goNext={goNext} section={side}
              selected={members[0].instanceId === inspectedId} />;
          }
          const open = !folded.has(group.id);
          const same = alike(members);
          const hidden = members.filter(member => member.hidden).length;
          const levels = shared(members.map(member => levelText(facts?.get(member.templateId))));
          return <div key={`group:${group.id}`} className={roster.group} data-turn-group={group.id} role="group" aria-label={`Shared turn · ${group.name}`}>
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
                <span className={roster.kind}>Shared turn</span>
              </button>
              <span className={roster.level}>{levels}</span>
              <span className={roster.ac}>{shared(members.map(member => member.ac))}</span>
              <span className={roster.pool}>{members.reduce((sum, member) => sum + member.currentHp, 0)}<small> / {members.reduce((sum, member) => sum + fullHpOf(member), 0)}</small></span>
              <span className={roster.reveal}>{hidden > 0 && <><FiEyeOff aria-hidden="true" />
                {hidden === members.length ? <span>Hidden</span>
                  // The narrow pane drops the word but keeps the count, which is what says only some are hidden.
                  : <><b>{hidden}</b><span> hidden</span></>}</>}</span>
              <PrepGroupSettings group={group} members={members} encounter={encounter} slots={slots}
                index={slots.indexOf(slot)} actions={actions} disabled={disabled} prep={prep} share={share} />
            </div>
            {open && members.map(member => <Row key={member.instanceId} {...common} member={member} entry={entry} section={side}
              selected={member.instanceId === inspectedId} shared />)}
          </div>;
        })}
      </section>)}
      </div>
    {!!picks?.ids.length && <div className={roster.selbar} role="group" aria-label="Selected combatants">
      <span aria-live="polite"><strong>{picks.ids.length} selected</strong> · {selectedNames(picks.ids, encounter.entities)}</span>
      {oneTurn && <small>These already share a turn.</small>}
      <button type="button" onClick={picks.clear}>Clear</button>
      <button type="button" className={roster.primary} disabled={picks.ids.length < 2 || oneTurn}
        title={picks.ids.length < 2 ? "Ctrl-click or Shift-click another combatant" : undefined}
        onClick={() => share({ kind: "share", memberIds: picks.ids })}>Share a turn</button>
    </div>}
    </>;
  }
  // The review keeps its place in the tree whatever the board becomes under it.
  return <><section aria-label="Opening roster" className={roster.roster} data-entry={entry ? true : undefined} onKeyDown={event => {
    // The first Escape drops the selection. The next one is the host's.
    if (event.key !== "Escape" || !picks?.ids.length || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault();
    picks.clear();
  }}>{content}</section>{dialog}</>;
}

/** The group's name, roller and members, as on the live board. */
function PrepGroupSettings({ group, members, encounter, slots, index, actions, disabled, prep, share }: {
  group: TurnGroup; members: DnD5eEntity[]; encounter: DnD5eEncounter; slots: ReturnType<typeof rosterSlots>; index: number;
  actions: DnD5eEncounterActions; disabled: boolean; prep: RosterContext["prep"]; share: RosterContext["share"];
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  // A right click anywhere on the group's row, which is this one's parent.
  useEffect(() => {
    const row = anchor.current?.parentElement;
    if (!row || disabled) return undefined;
    const openAt = (event: MouseEvent) => {
      if (leavesContextMenu(event)) return;
      event.preventDefault();
      setOpen(true);
    };
    row.addEventListener("contextmenu", openAt);
    return () => row.removeEventListener("contextmenu", openAt);
  }, [disabled]);
  return <span ref={anchor} className={groupStyles.groupMenuAnchor}>
    <GroupSettingsButton group={group} members={members} roster={{ version: encounter.version, slots, index, encounter, prep, share }} actions={actions}
      open={open} onOpen={() => setOpen(true)} onClose={() => setOpen(false)} anchorRef={anchor} disabled={disabled} glyph="•••" />
  </span>;
}

/** The member whose Dexterity rolls this turn, when an NPC may roll it: no PC in the turn and a known Dexterity. */
function rollerOf(encounter: DnD5eEncounter, facts: Facts | undefined, memberIds: number[], group?: TurnGroup): number | undefined {
  const members = memberIds.map(id => encounter.entities.find(member => member.instanceId === id));
  if (members.some(member => !member || member.role === "pc")) return undefined;
  const rollerId = group?.rollerId ?? memberIds[0];
  const source = encounter.entities.find(member => member.instanceId === rollerId);
  return source && initiativeOf(source, facts) !== undefined ? rollerId : undefined;
}

/** The second turn of this combatant, if it has one. */
const extraOf = (board: RosterState, instanceId: number) => board.roster.extraTurns?.find(turn => turn.instanceId === instanceId);

function Score({ label, value, instanceId, fieldId, entry, disabled, next, roll, entered, extra }: {
  label: string; value: number | null; instanceId: number;
  /** Stable identity of the turn's field, since labels can repeat. */
  fieldId?: string;
  entry?: Props["entry"]; disabled: boolean; next: (field: HTMLInputElement) => void;
  /** The member whose roll an NPC turn takes. Without one the turn cannot be rolled. */
  roll?: number; entered: boolean;
  /** This is the combatant's second turn. */
  extra?: true;
}) {
  const held = useBoardHeld();
  if (!entry) return <span className={styles.quiet} aria-label={`Initiative ${value ?? "blank"}`}>{value ?? "—"}</span>;
  const name = label.replace(/^Initiative for /, "");
  return <>
    <ScoreInput label={label} extra={extra} fieldId={fieldId ?? `member:${instanceId}`} value={value} disabled={disabled} next={next}
      save={score => entry.save(instanceId, score, extra)} report={entry.report} />
    {roll !== undefined && <button type="button" className={styles.reroll} disabled={disabled || held || entry.busy}
      aria-label={`${entered ? "Reroll" : "Roll"} initiative for ${name}`} title={`${entered ? "Reroll" : "Roll"} ${name} with its initiative bonus`}
      onClick={() => void entry.reroll(roll, extra)}><GiDiceTwentyFacesTwenty aria-hidden="true" /></button>}
  </>;
}

interface RowProps extends Pick<Props, "encounter" | "facts" | "actions" | "inspect" | "editHp" | "entry" | "disabled"> {
  member: DnD5eEntity;
  board: RosterState;
  slots: ReturnType<typeof rosterSlots>;
  selected: boolean;
  shared?: boolean;
  /** The side this row is listed under. A shared turn can hold members of another. */
  section: Affiliation;
  prep: RosterContext["prep"];
  share: RosterContext["share"];
  /** Absent where combatants cannot be selected. */
  picks?: ReturnType<typeof usePrepSelection>;
  goNext?: (field: HTMLInputElement) => void;
}

function Row({ member, board, slots, encounter, facts, actions, inspect, editHp, entry, disabled, selected, shared: child, goNext, section, prep, share, picks }: RowProps) {
  const [tray, setTray] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const extraRef = useRef<HTMLDivElement>(null);
  const name = memberLabel(member, true);
  const copy = copyTag(member, encounter.entities);
  const extra = child ? undefined : extraOf(board, member.instanceId);
  const slotIndex = slots.findIndex(slot => slot.members.some(other => other.instanceId === member.instanceId));
  const group: TurnGroup | undefined = board.roster.groups.find(entry => entry.memberIds.includes(member.instanceId));
  const side = member.affiliation ?? "enemy";
  const checked = !!picks?.ids.includes(member.instanceId);
  const roll = rollerOf(encounter, facts, group?.memberIds ?? [member.instanceId], group);
  // The new field appears with an accepted change, and the GM asked for it to type a score.
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    if (!adding || !extra) return;
    setAdding(false);
    extraRef.current?.querySelector("input")?.focus();
  }, [adding, extra]);
  const secondTurn = entry && {
    has: !!extra, busy: entry.busy,
    set: (second: boolean) => {
      setAdding(second);
      void entry.setSecondTurn(member.instanceId, second);
    },
  };
  const openTray = (event: ReactMouseEvent) => {
    if (disabled || leavesContextMenu(event)) return;
    event.preventDefault();
    setTray(true);
  };
  return <><div ref={rowRef} onContextMenu={openTray} className={`${roster.gridrow} ${child ? roster.child : ""}`} data-selected={selected || undefined}
    data-checked={checked || undefined} data-roster-member={member.instanceId}>
    <span className={roster.score}>{!child && <Score label={`Initiative for ${name}`} value={member.initiativeEntered === false ? null : member.initiative}
      instanceId={member.instanceId} entry={entry} disabled={disabled} next={goNext ?? (() => undefined)}
      roll={roll} entered={member.initiativeEntered !== false} />}</span>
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
      {copy && <span className={styles.tag}>{copy}</span>}
      {side !== section && <span className={styles.tag}>{SIDE_NAMES[side]}</span>}
    </button>
    <span className={roster.level}>{levelText(facts?.get(member.templateId))}</span>
    <span className={roster.ac}>{member.ac}</span>
    <span className={roster.hpCell}>
      <button type="button" className={roster.hp} data-hp disabled={disabled} title="Edit starting HP"
        aria-label={`${name} · Edit starting HP · ${member.currentHp} of ${fullHpOf(member)}${member.tempHp > 0 ? `, ${member.tempHp} temporary` : ""}`}
        onClick={() => editHp(member.instanceId)}>{member.currentHp}<small> / {fullHpOf(member)}</small></button>
      {member.tempHp > 0 && <span className={roster.temp}>+{member.tempHp}<span className="visually-hidden"> temporary HP</span></span>}
    </span>
    <span className={roster.reveal}>{member.hidden && <><FiEyeOff aria-hidden="true" /><span>Hidden</span></>}</span>
    <button ref={moreRef} type="button" className={roster.more} aria-haspopup="dialog" aria-expanded={tray}
      aria-label={`More actions for ${name}`} title="More actions" disabled={disabled} onClick={() => setTray(open => !open)}>•••</button>
    {tray && <CombatantMenu id={`prep-actions-${member.instanceId}`} entity={member} actions={actions} showMoveToGrave={false}
      basis={{ entities: encounter.entities, lastCopyNumber: board.roster.lastCopyNumber }}
      roster={{ version: encounter.version, slots, index: slotIndex, encounter, prep, share }} anchorRef={rowRef} triggerRef={moreRef}
      onRemove={() => actions.global.removeEntity(member.instanceId)} secondTurn={secondTurn}
      onClose={() => setTray(false)} />}
  </div>
  {extra && <div ref={extraRef} onContextMenu={openTray} className={`${roster.gridrow} ${roster.extra}`} data-extra-turn={member.instanceId}>
    <span className={roster.score}><Score label={`Initiative for ${name} (extra turn)`} value={extra.initiativeEntered ? extra.initiative : null}
      instanceId={member.instanceId} fieldId={extraSlotId(member.instanceId)} entry={entry} disabled={disabled} next={goNext ?? (() => undefined)}
      roll={roll} entered={extra.initiativeEntered} extra /></span>
    <button type="button" className={roster.link} title={`Show ${name}`} onClick={() => {
      const main = rowRef.current?.querySelector<HTMLElement>("button[aria-pressed]");
      main?.scrollIntoView?.({ block: "nearest" });
      main?.focus({ preventScroll: true });
    }}><FiLink aria-hidden="true" /><strong>{name}</strong><small>Extra turn</small></button>
  </div>}</>;
}

/** Level for a player character, challenge for anything else, and nothing until the template is read. */
function levelText(fact: ReturnType<Facts["get"]>): string {
  if (!fact) return "";
  if (fact.role === "pc") return fact.pcLevel === null ? "Level ?" : `Level ${fact.pcLevel}`;
  return fact.cr === null ? "CR ?" : `CR ${fact.cr}`;
}

/** The value every member of a shared turn has, or nothing when they differ. */
const shared = <T,>(values: T[]) => values.every(value => value === values[0]) ? values[0] : null;
