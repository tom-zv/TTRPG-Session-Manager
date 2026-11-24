import React from "react";
import { FiPlus } from "react-icons/fi";
import styles from "./CreateButton.module.css";

type CreateButtonProps = {
  onClick: () => void;
  /** E.g. "New spell". */
  children: React.ReactNode;
  className?: string;
  title?: string;
  "aria-keyshortcuts"?: string;
};

/** The quiet button that starts something new, beside a list's search and filters. */
export const CreateButton: React.FC<CreateButtonProps> = ({
  onClick,
  children,
  className,
  title,
  "aria-keyshortcuts": ariaKeyShortcuts,
}) => (
  <button
    type="button"
    className={className ? `${styles.button} ${className}` : styles.button}
    onClick={onClick}
    title={title}
    aria-keyshortcuts={ariaKeyShortcuts}
  >
    <FiPlus className={styles.icon} aria-hidden="true" />
    {children}
  </button>
);
