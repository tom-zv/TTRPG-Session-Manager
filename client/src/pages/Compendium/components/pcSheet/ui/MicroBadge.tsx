import type { ReactNode } from "react";
import { Badge, type BadgeTone } from "src/components/Badge/Badge.js";
import styles from "./SheetPrimitives.module.css";

export function MicroBadge({ tone, title, children }: { tone?: BadgeTone; title?: string; children: ReactNode }) {
  return <Badge tone={tone} title={title} className={styles.microBadge}>{children}</Badge>;
}
