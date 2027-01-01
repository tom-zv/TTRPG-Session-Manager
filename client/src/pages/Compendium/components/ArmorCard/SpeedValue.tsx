import type { SpeedCard } from "shared/domain/dnd5e/speed.js";
import { ReferencePreview } from "../RichText/ReferencePreview.js";
import { ReasonCard } from "./ReasonCard.js";
import styles from "./ArmorCard.module.css";

interface SpeedProps {
  speeds: Record<string, number>;
  card?: SpeedCard;
  printed?: string;
  compact?: boolean;
}

/** The short sheet line opens the same complete breakdown as the creature reader. */
export function SpeedValue({ speeds, card, printed, compact }: SpeedProps) {
  const modes = Object.entries(speeds).sort(([a], [b]) => Number(b === "walk") - Number(a === "walk"));
  const line = modes.map(([mode, feet]) => (mode === "walk" ? "" : mode + " ") + feet + " ft").join(", ") || "—";
  const value = compact && speeds.walk !== undefined ? speeds.walk + " ft" : line;
  if (!card) return <>{value}</>;
  const title = "Speed " + line;
  return (
    <span className={styles.value}>
      <ReferencePreview label={title} closeLabel="Close Speed" preview={
        <ReasonCard title={title} note={printed && "Printed · " + printed}
          base={card.counts.map(({ source, text }) => ({ source, value: text }))} counts={[]}
          calls={card.calls.map(({ source, text }) => ({ source, when: text }))}
          lost={card.lost.map(({ source, text }) => ({ source, why: text }))} />
      }>{value}</ReferencePreview>
    </span>
  );
}
