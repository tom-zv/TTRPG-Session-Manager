import React from "react";
import styles from "./PageHeader.module.css";

type PageHeaderProps = {
  title: React.ReactNode;
  /** A small line above the title, such as the campaign the page belongs to. */
  eyebrow?: React.ReactNode;
  /** A line under the title. */
  subtitle?: React.ReactNode;
  /** Buttons at the end of the header. */
  actions?: React.ReactNode;
  className?: string;
  titleId?: string;
};

/** The title row at the top of a content page. */
export const PageHeader: React.FC<PageHeaderProps> = ({ title, eyebrow, subtitle, actions, className, titleId }) => (
  <header className={[styles.header, className].filter(Boolean).join(" ")}>
    <div className={styles.text}>
      {eyebrow && <p className={styles.eyebrow}>{eyebrow}</p>}
      <h1 id={titleId} className={styles.title}>{title}</h1>
      {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
    </div>
    {actions && <div className={styles.actions}>{actions}</div>}
  </header>
);
