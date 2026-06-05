import React, { useEffect, useId, useRef, useState } from "react";
import type { ItemCategory } from "shared/domain/dnd5e/item.js";
import { Popover } from "src/components/Popover/Popover.js";
import { capitalize } from "./itemFormat.js";
import browserStyles from "../browser/Browser.module.css";
import styles from "./CategoryPicker.module.css";

type Group = "Weapons" | "Armor" | "Magic" | "Gear";

/** Every category's group and its short name inside the group. A new category must be placed here. */
const CATEGORY_PLACES: Record<ItemCategory, { group: Group; short: string }> = {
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
const entries = Object.entries(CATEGORY_PLACES) as Array<[ItemCategory, { group: Group; short: string }]>;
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
        aria-label={value ? `Category: ${capitalize(value)}` : "Category"}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(current => !current)}
      >
        {value ? capitalize(value) : "Any category"}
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
            {CATEGORIES_BY_GROUP.map(({ group, categories }) => (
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
                      aria-label={capitalize(category)}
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
