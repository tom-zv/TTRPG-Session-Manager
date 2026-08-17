import React from "react";
import styles from "./PanelTitle.module.css";

type PanelTitleProps = {
  id?: string;
  /** A count after the title. */
  meta?: React.ReactNode;
  children: React.ReactNode;
};

/** The title in a Sound Manager panel's header row, after a lit dot in the panel's audio colour. */
export const PanelTitle: React.FC<PanelTitleProps> = ({ id, meta, children }) => (
  <h2 id={id} className={styles.title}>
    <span className={styles.dot} aria-hidden="true" />
    {children}
    {meta !== undefined && <span className={styles.meta}>{meta}</span>}
  </h2>
);
