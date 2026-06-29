import type { FC, ReactNode } from "react";
import {
  FiAlertOctagon,
  FiAlertTriangle,
  FiBookmark,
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
    default:
      return <FiBookmark />;
  }
}

export const Callout: FC<CalloutProps> = ({ type, title, children }) => (
  <aside className={styles.callout} data-callout={type}>
    <div className={styles.calloutHeader}>
      <span className={styles.calloutIcon} aria-hidden="true">{calloutIcon(type)}</span>
      <strong className={styles.calloutTitle}>{title}</strong>
    </div>
    {children && <div className={styles.calloutBody}>{children}</div>}
  </aside>
);
