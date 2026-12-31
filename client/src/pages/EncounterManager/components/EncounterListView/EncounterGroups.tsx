import { useId, useRef, type Ref } from "react";
import { GiCrossedSwords } from "react-icons/gi";
import { MdArrowForward, MdChevronRight, MdContentCopy, MdDelete, MdEditNote, MdHelpOutline, MdHistory, MdMoreHoriz } from "react-icons/md";
import type { AnySystemEncounterSummary, EncounterPhase } from "shared/domain/encounters/coreEncounter.js";
import { ActionMenu, type ActionMenuHandle, type ActionMenuItem } from "src/pages/Compendium/components/ActionMenu/ActionMenu.js";
import styles from "./EncounterListView.module.css";

/** `unknown` holds encounters whose stored phase is missing. Their status label does not say it. */
export type EncounterGroup = EncounterPhase | "unknown";

/** The `data-list-focus` of an encounter's open control, in its group or pinned as what players see. */
export const openFocus = (encounterId: number) => `open-${encounterId}`;

const GROUPS = [
  { group: "setup", label: "In prep", icon: <MdEditNote /> },
  { group: "running", label: "Running", besideSelected: "Also running", icon: <GiCrossedSwords /> },
  { group: "unknown", label: "Phase unknown", icon: <MdHelpOutline /> },
  { group: "ended", label: "Ended", besideSelected: "Other ended encounters", icon: <MdHistory /> },
] as const;

/** Newest created first, and the higher ID first within one moment. */
const newestFirst = (a: AnySystemEncounterSummary, b: AnySystemEncounterSummary) =>
  (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0) || b.id - a.id;

function formatDate(iso: string) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

type RowActions = {
  onOpen: (encounterId: number) => void;
  onDuplicate: (encounter: AnySystemEncounterSummary) => void;
  onDelete: (encounterId: number) => void;
  deletePending: boolean;
};

/** The encounter's "⋯". A right click on its row opens it through `ref`, with `openLabel` first. */
export function EncounterMenu({ encounter, openLabel, onOpen, onDuplicate, onDelete, deletePending, ref }: {
  encounter: AnySystemEncounterSummary;
  openLabel: string;
  ref: Ref<ActionMenuHandle>;
} & RowActions) {
  const remove: ActionMenuItem = {
    label: "Delete encounter…", icon: <MdDelete />, danger: true, disabled: deletePending, onSelect: () => onDelete(encounter.id),
  };
  // By the stored phase. A fight without one may still be running.
  const duplicate: ActionMenuItem[] = encounter.phase === "ended"
    ? [{ label: "Duplicate…", icon: <MdContentCopy />, onSelect: () => onDuplicate(encounter) }] : [];
  return (
    <ActionMenu
      ref={ref}
      floating
      icon={<MdMoreHoriz aria-hidden="true" />}
      triggerClassName={styles.more}
      label={`More actions for ${encounter.name}`}
      items={[...duplicate, { ...remove, ruleBefore: duplicate.length > 0 }]}
      itemsAtPointer={[
        { label: openLabel, icon: <MdArrowForward />, onSelect: () => onOpen(encounter.id) },
        ...duplicate,
        { ...remove, ruleBefore: true },
      ]}
    />
  );
}

/** The encounters in their phase groups. The one players see is pinned above them by the caller. */
export function EncounterGroups({ encounters, selectedPhase, closed, onToggle, ...actions }: {
  encounters: readonly AnySystemEncounterSummary[];
  selectedPhase: EncounterPhase | null;
  closed: readonly EncounterGroup[];
  onToggle: (group: EncounterGroup) => void;
} & RowActions) {
  const id = useId();
  return GROUPS.map(({ group, icon, ...names }) => {
    const rows = encounters.filter(row => (row.phase ?? "unknown") === group).sort(newestFirst);
    if (rows.length === 0) return null;
    const isClosed = closed.includes(group);
    const label = group === selectedPhase && "besideSelected" in names ? names.besideSelected : names.label;
    return (
      <section key={group} className={styles.group} aria-labelledby={`${id}-${group}-name`}>
        <h2 className={styles.groupHeading}>
          <button type="button" className={styles.groupToggle} data-group={group} data-list-focus={`group-${group}`}
            aria-expanded={!isClosed} aria-controls={`${id}-${group}`} onClick={() => onToggle(group)}>
            <span className={styles.groupIcon} aria-hidden="true">{icon}</span>
            <span id={`${id}-${group}-name`}>{label}</span>
            <span className={styles.groupCount}>{rows.length}</span>
            <MdChevronRight className={styles.groupArrow} aria-hidden="true" />
          </button>
        </h2>
        <ul id={`${id}-${group}`} className={styles.rows} hidden={isClosed}>
          {rows.map(row => <EncounterRow key={row.id} encounter={row} {...actions} />)}
        </ul>
      </section>
    );
  });
}

function EncounterRow({ encounter, ...actions }: { encounter: AnySystemEncounterSummary } & RowActions) {
  const id = useId();
  const action = encounter.phase === "setup" ? "Prepare" : "Open";
  const { entityCount } = encounter;
  const menu = useRef<ActionMenuHandle>(null);
  return (
    <li className={styles.row} data-list-item onContextMenu={event => menu.current?.openAt(event)}>
      <button type="button" className={styles.open} data-list-open data-list-focus={openFocus(encounter.id)}
        aria-label={`${action} ${encounter.name}`} aria-describedby={id} onClick={() => actions.onOpen(encounter.id)}>
        <span className={styles.encounterName}>{encounter.name}</span>
        <span id={id} className={styles.facts}>
          <span className={styles.count}>{entityCount === undefined ? "" : `${entityCount} combatant${entityCount === 1 ? "" : "s"}`}</span>{" "}
          <span className={styles.created}>Created {formatDate(encounter.createdAt)}</span>
        </span>
        <span className={styles.cta}>{action}<MdChevronRight aria-hidden="true" /></span>
      </button>
      <EncounterMenu ref={menu} encounter={encounter} openLabel={action} {...actions} />
    </li>
  );
}
