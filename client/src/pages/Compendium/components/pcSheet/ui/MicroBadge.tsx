import type { ReactNode } from "react";
import { Badge, type BadgeTone } from "src/components/Badge/Badge.js";
import styles from "./SheetPrimitives.module.css";

export function MicroBadge({ tone, children }: { tone?: BadgeTone; children: ReactNode }) {
  return <Badge tone={tone} className={styles.microBadge}>{children}</Badge>;
}
