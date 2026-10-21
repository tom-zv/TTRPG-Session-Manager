import { useId, useState } from "react";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import { characterLevelOf } from "../features/acquireDraft.js";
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
  if (kept && kept.startLevel === characterLevelOf(build)) return kept;
  levelAnswers.delete(entityId);
  return null;
}

type LevelStopProps = {
  level: number;
  /** Why Confirm waits (Details holds unsaved changes). */
  blocked?: string;
  onPendingChange?: (pending: boolean) => void;
};

/** The open Level stop: the level-up decisions, confirmed with one build save that records the level. */
export function LevelStop({ level, blocked, onPendingChange }: LevelStopProps) {
  const { sheet, latest } = usePcSheetAdapter();
  const entityId = sheet.entity.templateId;
  const headingId = useId();
  // The level the answers started from stays with them, so a save whose answer was lost is caught.
  const [state, setState] = useState(() => keptAnswers(entityId, sheet.build) ?? initialLevelUp(sheet.build));
  const update = (next: LevelUpState) => {
    levelAnswers.set(entityId, next);
    setState(next);
  };
  // After a Confirm the newest sheet may not be rendered yet: start the next stop from it.
  const drop = () => {
    levelAnswers.delete(entityId);
    setState(initialLevelUp((latest?.() ?? sheet).build));
  };
  return (
    <section className={styles.stop} aria-labelledby={headingId}>
      <h3 id={headingId} className={styles.stopHeading}>Level {level}</h3>
      <LevelUpBody state={state} onState={update} onDone={drop} onCancel={drop} blocked={blocked} onPendingChange={onPendingChange} />
    </section>
  );
}
