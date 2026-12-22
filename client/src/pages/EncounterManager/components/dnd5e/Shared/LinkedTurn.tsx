import type { ReactNode } from "react";
import { FiChevronRight, FiLink } from "react-icons/fi";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { SlotId } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import styles from "./LinkedTurn.module.css";

/**
 * A combatant's second turn in the order. Its HP, target, pin and controls are on its one full row, so
 * this is only a link there. It is no roster target or member, and a range or an arrow key passes it by.
 */
export function LinkedTurn({ slotId, member, gm, active, score, scoreText, locate }: {
  slotId: SlotId;
  member: DnD5eEntity;
  gm: boolean;
  active: boolean;
  /** The GM's control for the score. Everyone else reads `scoreText`. */
  score?: ReactNode;
  scoreText: string;
  /** Scroll to the full row and focus it. */
  locate: (instanceId: number) => void;
}) {
  const name = (gm && member.privateLabel) || member.displayName || member.name;
  const common = { "data-turn-slot": slotId, "data-active": active || undefined };
  const go = () => locate(member.instanceId);
  if (!gm) {
    return <button type="button" {...common} className={styles.player} data-role={member.role} aria-current={active || undefined}
      aria-label={`${name}, extra turn at ${scoreText}. Find in roster`} onClick={go}>
      <b>{scoreText}</b><FiLink aria-hidden="true" />
      <span className={styles.copy}><strong>{name}</strong><small>Extra turn · Find in roster</small></span>
      <FiChevronRight aria-hidden="true" />
    </button>;
  }
  return <div {...common} data-compact-row className={styles.linked} aria-current={active || undefined}>
    {score ?? <span>{scoreText}</span>}
    <button type="button" className={styles.link} title={`Find ${name} in the roster`} onClick={go}>
      <FiLink aria-hidden="true" /><strong>{name}</strong>{" "}<small>Extra turn</small>
    </button>
  </div>;
}
