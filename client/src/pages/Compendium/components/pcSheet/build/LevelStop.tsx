import { useEffect, useId, useState } from "react";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { usePcSheetAdapter } from "../adapter.js";
import { initialLevelUp, LevelUpBody, type LevelUpState } from "../host/LevelUpBody.js";
import styles from "./BuildView.module.css";

/**
 * A Level stop's answers while it is open, by entity id (design §4.1). They outlive the view, so closing
 * Build or following a link keeps them without a leave question. Confirm and Clear answers drop them, and
 * so does a build whose level moved since they were given.
 */
const levelAnswers = new Map<number, LevelUpState>();

function keptAnswers(entityId: number, build: PcBuild): LevelUpState | null {
  const kept = levelAnswers.get(entityId);
  // The total, not characterLevelOf: that says 1 both before and after a first level.
  if (kept && kept.startLevel === pcTotalLevel(build)) return kept;
  levelAnswers.delete(entityId);
  return null;
}

/**
 * Characters just created by name: their first Level stop opens once on the class picker (J1 step 2).
 * Opening Build on a character without a class later (a GM's legacy character, or after leaving the
 * picker) shows the stop with "Choose a class…" instead, so Details and Origin stay reachable.
 */
const justCreated = new Set<number>();
export function openOnClassPicker(entityId: number) {
  justCreated.add(entityId);
}

type LevelStopProps = {
  level: number;
  /** Why Confirm waits (Details holds unsaved changes). */
  blocked?: string;
  onPendingChange?: (pending: boolean) => void;
};

/**
 * The open Level stop: the level-up decisions, confirmed with one build save that records the level. On a
 * build without a class it is Level 1 (creation, design §9): the class first, and the maximum set, not added.
 */
export function LevelStop({ level, blocked, onPendingChange }: LevelStopProps) {
  const { sheet, latest } = usePcSheetAdapter();
  const entityId = sheet.entity.templateId;
  const headingId = useId();
  // The level the answers started from stays with them, so a save whose answer was lost is caught.
  const [state, setState] = useState(() => keptAnswers(entityId, sheet.build) ?? initialLevelUp(sheet.build, sheet.entity.hp));
  const [startWithClassPicker] = useState(() => justCreated.has(entityId) && sheet.build.classes.length === 0);
  useEffect(() => {
    justCreated.delete(entityId);
  }, [entityId]);
  const update = (next: LevelUpState) => {
    levelAnswers.set(entityId, next);
    setState(next);
  };
  // After a Confirm the newest sheet may not be rendered yet: start the next stop from it.
  const drop = () => {
    levelAnswers.delete(entityId);
    const current = latest?.() ?? sheet;
    setState(initialLevelUp(current.build, current.entity.hp));
  };
  return (
    <section className={styles.stop} aria-labelledby={headingId}>
      <h3 id={headingId} className={styles.stopHeading}>Level {level}</h3>
      <LevelUpBody state={state} onState={update} onDone={drop} onCancel={drop} blocked={blocked} onPendingChange={onPendingChange} startWithClassPicker={startWithClassPicker} />
    </section>
  );
}
