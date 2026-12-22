import type { ReactNode } from "react";
import { FiChevronDown } from "react-icons/fi";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { PcSheetTab } from "src/pages/Compendium/components/pcSheet/adapter.js";
import { PersonList, type Person } from "../PersonList.js";
import styles from "../PersonList.module.css";

const TAB_NAMES: Record<PcSheetTab, string> = { play: "Play", spells: "Spells", features: "Features", gear: "Gear", story: "Story" };
const nameOf = (entity: DnD5eEntity) => entity.displayName ?? entity.name;
/** Switcher labels; copies of one name are told apart by their order on the board. */
export function switcherLabels(openable: readonly DnD5eEntity[]): Map<number, string> {
  const counts = new Map<string, number>();
  for (const entity of openable) counts.set(nameOf(entity), (counts.get(nameOf(entity)) ?? 0) + 1);
  const seen = new Map<string, number>();
  return new Map(openable.map(entity => {
    const name = nameOf(entity);
    if ((counts.get(name) ?? 0) < 2) return [entity.instanceId, name];
    const copy = (seen.get(name) ?? 0) + 1;
    seen.set(name, copy);
    return [entity.instanceId, `${name} (copy ${copy})`];
  }));
}

export const initiativeNote = (entity: DnD5eEntity) =>
  entity.inGrave ? "Grave" : entity.initiativeEntered === false ? "No initiative" : `Initiative ${entity.initiative}`;

type SheetSwitcherProps = {
  openable: readonly DnD5eEntity[];
  open: DnD5eEntity;
  activeIds: readonly number[];
  /** The tab each eligible PC was last reading. */
  tabOf: (instanceId: number) => PcSheetTab | undefined;
  disabled: boolean;
  onSwitch: (instanceId: number) => void;
  phone?: boolean;
  children: ReactNode;
};

/** The open sheet's name and vitals become the switch when the player may open more than one character. */
export function SheetSwitcher({ openable, open, activeIds, tabOf, disabled, onSwitch, phone, children }: SheetSwitcherProps) {
  if (openable.length < 2) return <div className={styles.identity}>{children}</div>;
  const labels = switcherLabels(openable);
  const people: Person[] = openable.map(entity => ({
    id: entity.instanceId,
    name: labels.get(entity.instanceId) ?? nameOf(entity),
    note: `${initiativeNote(entity)} · ${TAB_NAMES[tabOf(entity.instanceId) ?? "play"]}`,
    acting: activeIds.includes(entity.instanceId),
    current: entity.instanceId === open.instanceId,
  }));
  return (
    <PersonList label="Switch sheet" people={people} icon="switch" onChoose={onSwitch} phone={phone}
      trigger={({ ref, open: expanded, id, toggle }) => (
        <div className={styles.switch}>
          <div className={styles.identity}>{children}</div>
          <button ref={ref} type="button" className={styles.switchButton} disabled={disabled} aria-haspopup="dialog"
            aria-expanded={expanded} aria-controls={id} aria-label={`Switch sheet · ${nameOf(open)}`} onClick={toggle}>
            <FiChevronDown aria-hidden="true" />
          </button>
        </div>
      )} />
  );
}
