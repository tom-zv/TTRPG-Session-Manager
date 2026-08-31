import React from "react";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import { Button } from "src/components/Button/Button.js";
import browserStyles from "../browser/Browser.module.css";

/** The record a save or reset renamed, and what the server repaired for it. */
export type Repaired = { name: string; renamed: RenameResult };

/** What to show after a write: null unless it repaired a reference. */
export const repairedBy = (name: string, renamed: RenameResult | undefined): Repaired | null =>
  (renamed && renamed.total > 0 ? { name, renamed } : null);

const FAMILIES = [
  ["entities", "creature"], ["items", "item"], ["spells", "spell"], ["options", "option"], ["characters", "character"],
] as const;

/** "Saving Fireball repaired 3 references: 2 creatures, 1 character." */
export const RenameNotice: React.FC<{ repaired: Repaired | null; onDismiss: () => void }> = ({ repaired, onDismiss }) => {
  if (!repaired) return null;
  const { name, renamed } = repaired;
  const parts = FAMILIES.flatMap(([key, noun]) => (renamed[key] > 0 ? [`${renamed[key]} ${noun}${renamed[key] === 1 ? "" : "s"}`] : []));
  return (
    <p className={browserStyles.status} role="status">
      Saving {name} repaired {renamed.total} reference{renamed.total === 1 ? "" : "s"}{parts.length > 0 && `: ${parts.join(", ")}`}.{" "}
      <Button size="sm" variant="ghost" onClick={onDismiss}>Dismiss</Button>
    </p>
  );
};
