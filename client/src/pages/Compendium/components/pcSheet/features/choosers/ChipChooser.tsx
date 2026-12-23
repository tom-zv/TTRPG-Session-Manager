import { Fragment, isValidElement, useId, useState, type ReactNode } from "react";
import { PC_SKILL_ABILITIES } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { useItemLinks } from "../../../items/ItemLink.js";
import type { ItemTokenRenderer } from "../../../RichText/RichText.js";
import { pressPick, type Pick } from "./draft.js";
import styles from "./Choosers.module.css";

/**
 * One value of a chip chooser. `item` names a Compendium item the chip can preview without choosing it. `held`
 * says the character has it already ("Already proficient"): it cannot be pressed, so no pick is wasted on it (N9).
 */
export type Chip = { pick: Pick; hint?: string; item?: { name: string; source?: string }; held?: string };

const LONG_LIST = 24;

/** A skill's ability in capitals ("DEX"), from its value or label. */
export function skillAbility(value: string, label: string): string | undefined {
  const skills: Readonly<Record<string, string>> = PC_SKILL_ABILITIES;
  return (skills[value.trim().toLowerCase()] ?? skills[label.trim().toLowerCase()])?.toUpperCase();
}

/** Narrowing by pressing: a row of toggle chips. Pressing a pressed one lets it go. */
export function ToggleChips({ label, options, value, onChange }: {
  label: string;
  options: readonly { key: string; label: string }[];
  value: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}) {
  return (
    <div className={styles.toggleRow} role="group" aria-label={label}>
      {options.map(option => (
        <button
          key={option.key}
          type="button"
          className={styles.toggle}
          aria-pressed={value.has(option.key)}
          onClick={() => {
            const next = new Set(value);
            if (!next.delete(option.key)) next.add(option.key);
            onChange(next);
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const peekText = (item: NonNullable<Chip["item"]>) => `{@item ${item.name}|${item.source ?? ""}|About ${item.name}}`;

/** The item's Compendium preview, from a chip. Nothing shows when the viewer cannot read the item. */
function ItemPeek({ item, renderItem }: { item: NonNullable<Chip["item"]>; renderItem: ItemTokenRenderer }) {
  const link = renderItem({ type: "item", name: item.name, source: item.source, display: `About ${item.name}` }, "peek");
  // An item the viewer cannot see renders as plain text: say nothing then.
  if (!isValidElement(link) || link.type === Fragment) return null;
  return (
    <span className={styles.peek}>{link}</span>
  );
}

/** Resolves every chip's item in one lookup, however long the list, and hands the renderer to the list. Mounted only when a chip names an item. */
function WithItemLinks({ chips, children }: { chips: Chip[]; children: (renderItem: ItemTokenRenderer) => ReactNode }) {
  const renderItem = useItemLinks(chips.flatMap(chip => (chip.item ? [peekText(chip.item)] : [])));
  return <>{children(renderItem)}</>;
}

type ChipChooserProps = {
  /** Names the group of chips. */
  label: string;
  count: number;
  picks: Pick[];
  chips: Chip[];
  onChange: (picks: Pick[]) => void;
  disabled?: boolean;
  /** Lets a long list be narrowed by name. */
  noun?: string;
};

/**
 * A short list of values as chips that wrap: pressed to choose, "2 of 3 chosen", the rest off once
 * the count is reached (with one to choose, pressing another switches). Long lists get a filter box, scroll by themselves and name
 * what is chosen above them.
 */
export function ChipChooser({ label, count, picks, chips, onChange, disabled = false, noun = "values" }: ChipChooserProps): ReactNode {
  const filterId = useId();
  const [text, setText] = useState("");
  const needle = text.trim().toLowerCase();
  const shown = needle ? chips.filter(chip => chip.pick.label.toLowerCase().includes(needle)) : chips;
  const full = picks.length >= count;
  const long = chips.length > LONG_LIST;
  const list = (renderItem?: ItemTokenRenderer) => (
    <ul className={long ? `${styles.chips} ${styles.longChips}` : styles.chips} aria-label={label}>
      {shown.map(chip => {
        const chosen = picks.some(pick => pick.key === chip.pick.key);
        const held = chosen ? undefined : chip.held;
        return (
          <li key={chip.pick.key} className={styles.chipItem}>
            <button
              type="button"
              className={styles.chip}
              aria-pressed={chosen}
              disabled={disabled || held !== undefined || (!chosen && full && count > 1)}
              onClick={() => onChange(pressPick(picks, chip.pick, count))}
            >
              {chip.pick.label}
              {chip.hint && <>{" "}<span className={styles.chipHint}>· {chip.hint}</span></>}
              {held && <>{" "}<span className={styles.chipHint}>· {held}</span></>}
            </button>
            {chip.item && renderItem && <ItemPeek item={chip.item} renderItem={renderItem} />}
          </li>
        );
      })}
    </ul>
  );
  return (
    <div className={styles.chipChooser}>
      <span className={styles.pickCount} role="status">{picks.length} of {count} chosen{long && picks.length > 0 && `: ${picks.map(pick => pick.label).join(", ")}`}</span>
      {long && (
        <div className={styles.field}>
          <label htmlFor={filterId}>Filter {noun} by name</label>
          <input id={filterId} type="search" value={text} onChange={event => setText(event.target.value)} />
        </div>
      )}
      {chips.some(chip => chip.item) ? <WithItemLinks chips={chips}>{list}</WithItemLinks> : list()}
      {shown.length === 0 && <p className={styles.muted}>No {noun} match.</p>}
    </div>
  );
}
