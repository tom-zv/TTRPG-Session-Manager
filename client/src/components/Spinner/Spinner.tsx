import React from "react";
import styles from "./Spinner.module.css";

type SpinnerProps = {
  size?: "sm" | "md" | "lg";
  /** Announced to screen readers. Without one the spinner is decorative (for example inside a busy button). */
  label?: string;
  className?: string;
};

export const Spinner: React.FC<SpinnerProps> = ({ size = "md", label, className }) => {
  const classes = [styles.spinner, styles[size], className].filter(Boolean).join(" ");
  if (!label) return <span className={classes} aria-hidden="true" />;
  return (
    <span role="status" className={styles.labelled}>
      <span className={classes} aria-hidden="true" />
      <span className="visually-hidden">{label}</span>
    </span>
  );
};
