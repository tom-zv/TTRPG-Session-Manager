import { FiEye } from "react-icons/fi";
import styles from "./WatchingLabel.module.css";

/** A player with no combatant in play follows the fight quietly (07-player-board #watchMode). */
export function WatchingLabel() {
  return <span role="status" className={styles.watching}><FiEye aria-hidden="true" /><span>Watching</span><span className="visually-hidden"> · Read-only board</span></span>;
}
