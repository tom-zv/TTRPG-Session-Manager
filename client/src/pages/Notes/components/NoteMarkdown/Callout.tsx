import type { FC, ReactNode } from "react";
import {
  FiAlertOctagon,
  FiAlertTriangle,
  FiBookmark,
  FiBookOpen,
  FiColumns,
  FiFlag,
  FiHelpCircle,
  FiInfo,
  FiLayers,
  FiMessageSquare,
  FiZap,
} from "react-icons/fi";
import styles from "./NoteMarkdown.module.css";

interface CalloutProps {
  type: string;
  title: ReactNode;
  children?: ReactNode;
  /** True when a `pair` callout holds direct child callouts laid out side by side. */
  pair?: boolean;
  /** Source lines of a callout that is a top-level block. */
  blockLine?: number;
  blockEnd?: number;
}

function calloutIcon(type: string): ReactNode {
  switch (type) {
    case "note":
    case "info":
      return <FiInfo />;
    case "tip":
      return <FiZap />;
    case "warning":
      return <FiAlertTriangle />;
    case "danger":
      return <FiAlertOctagon />;
    case "quote":
      return <FiMessageSquare />;
    case "question":
      return <FiHelpCircle />;
    case "example":
      return <FiLayers />;
    case "pair":
      return <FiColumns />;
    case "round":
      return <FiFlag />;
    case "ruling":
      return <FiBookOpen />;
    default:
      return <FiBookmark />;
  }
}

export const Callout: FC<CalloutProps> = ({ type, title, children, pair, blockLine, blockEnd }) => (
  <aside
    className={styles.callout}
    data-callout={type}
    data-pair={pair ? "" : undefined}
    data-block-line={blockLine}
    data-block-end={blockEnd}
  >
    <div className={styles.calloutHeader}>
      <span className={styles.calloutIcon} aria-hidden="true">{calloutIcon(type)}</span>
      <strong className={styles.calloutTitle}>{title}</strong>
    </div>
    {children && <div className={styles.calloutBody}>{children}</div>}
  </aside>
);
