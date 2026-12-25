import { FiX } from "react-icons/fi";
import { Button } from "src/components/Button/Button.js";
import { dismissHistoryNotice, useHistoryNotice } from "../../services/historyNotice.js";
import styles from "./NoteHistory.module.css";

/** Says once that a save of this note could not keep the text it replaced. */
export function HistoryNotice({ path }: { path: string | null }) {
  const problem = useHistoryNotice(path);
  if (path === null || problem === null) return null;
  return (
    <div role="status" className={styles.notice}>
      <span>Your text was saved. {problem}.</span>
      <Button
        variant="ghost" size="sm" iconOnly icon={<FiX aria-hidden="true" />}
        aria-label="Dismiss" onClick={() => dismissHistoryNotice(path)}
      />
    </div>
  );
}
