import React, { useEffect, useId, useRef, useState } from "react";
import type { ItemCategory } from "shared/domain/dnd5e/item.js";
import { Popover } from "src/components/Popover/Popover.js";
import { useVocabulary } from "../../api/query/useLibrary.js";
import { termsOfKind } from "../../api/query/libraryVocabulary.js";
import { capitalize } from "src/utils/text.js";
import browserStyles from "../browser/Browser.module.css";
import styles from "./CategoryPicker.module.css";

type Group = "Weapons" | "Armor" | "Magic" | "Gear";

/** Every built-in category's group and its short name inside the group. A custom category (added in Sources & lists) joins a "Custom" group under its own label. */
const CATEGORY_PLACES: Record<string, { group: Group; short: string }> = {
  "melee weapon": { group: "Weapons", short: "Melee" },
  "ranged weapon": { group: "Weapons", short: "Ranged" },
  ammunition: { group: "Weapons", short: "Ammunition" },
  "light armor": { group: "Armor", short: "Light" },
  "medium armor": { group: "Armor", short: "Medium" },
  "heavy armor": { group: "Armor", short: "Heavy" },
  shield: { group: "Armor", short: "Shield" },
  potion: { group: "Magic", short: "Potion" },
  scroll: { group: "Magic", short: "Scroll" },
  ring: { group: "Magic", short: "Ring" },
  rod: { group: "Magic", short: "Rod" },
  staff: { group: "Magic", short: "Staff" },
  wand: { group: "Magic", short: "Wand" },
  "wondrous item": { group: "Magic", short: "Wondrous" },
  gear: { group: "Gear", short: "Gear" },
  tool: { group: "Gear", short: "Tool" },
  mount: { group: "Gear", short: "Mount" },
  vehicle: { group: "Gear", short: "Vehicle" },
  treasure: { group: "Gear", short: "Treasure" },
  other: { group: "Gear", short: "Other" },
};

const GROUPS: readonly Group[] = ["Weapons", "Armor", "Magic", "Gear"];
const entries = Object.entries(CATEGORY_PLACES);
const CATEGORIES_BY_GROUP = GROUPS.map(group => ({
  group,
  categories: entries.filter(([, place]) => place.group === group).map(([category, place]) => ({ category, short: place.short })),
}));

type CategoryPickerProps = {
  value: ItemCategory | "";
  /** Categories that match the other filters; the rest stay in place but cannot be chosen. */
  available?: readonly ItemCategory[];
  onChange: (category: ItemCategory | "") => void;
};

/**
 * The item category filter: a button that opens every category at once, grouped, so one click picks
 * any of them. Categories keep their places whatever the other filters leave available.
 */
export const CategoryPicker: React.FC<CategoryPickerProps> = ({ value, available, onChange }) => {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const firstFocusRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) firstFocusRef.current?.focus();
  }, [open]);

  const vocabulary = useVocabulary();
  const custom = termsOfKind(vocabulary.data ?? [], "itemCategory").filter(term => !term.builtIn);
  const groups = custom.length === 0
    ? CATEGORIES_BY_GROUP
    : [...CATEGORIES_BY_GROUP, { group: "Custom", categories: custom.map(term => ({ category: term.code, short: term.label })) }];
  const labelOf = (category: ItemCategory) => custom.find(term => term.code === category)?.label ?? capitalize(category);

  const choose = (category: ItemCategory | "") => {
    onChange(category);
    setOpen(false);
    anchorRef.current?.focus();
  };
  const isAvailable = (category: ItemCategory) => !available || available.includes(category) || category === value;

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={`${browserStyles.select} ${value ? browserStyles.selectSet : ""}`}
        aria-label={value ? `Category: ${labelOf(value)}` : "Category"}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(current => !current)}
      >
        {value ? labelOf(value) : "Any category"}
      </button>
      {open && (
        <Popover id={panelId} label="Item category" anchorRef={anchorRef} className={styles.panel} onClose={() => setOpen(false)}>
          <button
            ref={value === "" ? firstFocusRef : undefined}
            type="button"
            className={`${styles.option} ${styles.any} ${value === "" ? styles.optionActive : ""}`}
            aria-pressed={value === ""}
            onClick={() => choose("")}
          >
            Any category
          </button>
          <div className={styles.groups}>
            {groups.map(({ group, categories }) => (
              <div key={group} className={styles.group} role="group" aria-label={group}>
                <span className={styles.groupName} aria-hidden="true">{group}</span>
                {categories.map(({ category, short }) => {
                  const active = value === category;
                  return (
                    <button
                      key={category}
                      ref={active ? firstFocusRef : undefined}
                      type="button"
                      className={`${styles.option} ${active ? styles.optionActive : ""}`}
                      aria-pressed={active}
                      aria-label={labelOf(category)}
                      disabled={!isAvailable(category)}
                      onClick={() => choose(category)}
                    >
                      {short}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
};
