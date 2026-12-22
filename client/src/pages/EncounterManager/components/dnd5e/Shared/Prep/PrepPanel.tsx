import type { ReactNode } from "react";
import { FiArrowLeft } from "react-icons/fi";
import styles from "./PrepWorkspace.module.css";

interface Props {
  title: string;
  /** A temporary panel returns to what it replaced. */
  back?: { label: string; go: () => void };
  /** Stays under the scrolling body. */
  foot?: ReactNode;
  /** Names the body as a region, for content that scrolls its own host. */
  bodyLabel?: string;
  flush?: boolean;
  children: ReactNode;
}

/** The right pane of study 06-preparation: a heading strip over a body that scrolls on its own. */
export function PrepPanel({ title, back, foot, bodyLabel, flush, children }: Props) {
  return <>
    <div className={styles.strip}>
      {back && <>
        <button type="button" className={styles.link} data-back onClick={back.go}><FiArrowLeft aria-hidden="true" /> {back.label}</button>
        <i className={styles.barrier} aria-hidden="true" />
      </>}
      <h2>{title}</h2>
    </div>
    <div className={styles.body} data-flush={flush || undefined} role={bodyLabel ? "region" : undefined} aria-label={bodyLabel}>{children}</div>
    {foot}
  </>;
}
