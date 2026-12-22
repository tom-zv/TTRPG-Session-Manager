import React from "react";
import styles from "./PanelTitle.module.css";

type PanelTitleProps = {
  id?: string;
  /** A count after the title. */
  meta?: React.ReactNode;
  /** The lit dot in the panel's audio colour. The decks leave it out: there colour means "playing". */
  dot?: boolean;
  children: React.ReactNode;
};

/** The title in a Sound Manager panel's header row. */
export const PanelTitle: React.FC<PanelTitleProps> = ({ id, meta, dot = true, children }) => (
  <h2 id={id} className={styles.title}>
    {dot && <span className={styles.dot} aria-hidden="true" />}
    {children}
    {meta !== undefined && <span className={styles.meta}>{meta}</span>}
  </h2>
);
