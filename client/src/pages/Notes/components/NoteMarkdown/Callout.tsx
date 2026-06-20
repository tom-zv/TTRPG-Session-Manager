import type { FC, ReactNode } from "react";
import styles from "./NoteMarkdown.module.css";

interface CalloutProps {
  type: string;
  title: ReactNode;
  children?: ReactNode;
}

export const Callout: FC<CalloutProps> = ({ type, title, children }) => (
  <aside className={styles.callout} data-callout={type}>
    <strong className={styles.calloutTitle}>{title}</strong>
    {children}
  </aside>
);
