import React from "react";
import styles from "./Badge.module.css";

export type BadgeTone = "neutral" | "accent" | "success" | "warning" | "danger" | "info";

type BadgeProps = {
  tone?: BadgeTone;
  /** "soft" (default) tints the tone, "solid" fills with it, "outline" is a border only, for quiet
      metadata such as a source book or a GM-only marker. */
  appearance?: "soft" | "solid" | "outline";
  children: React.ReactNode;
  className?: string;
  title?: string;
};

/** A short status or category label. */
export const Badge: React.FC<BadgeProps> = ({ tone = "neutral", appearance = "soft", children, className, title }) => (
  <span className={[styles.badge, styles[tone], appearance !== "soft" && styles[appearance], className].filter(Boolean).join(" ")} title={title}>
    {children}
  </span>
);
