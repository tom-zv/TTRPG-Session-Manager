import { Glyph } from "src/pages/Compendium/components/entities/art/Glyph.js";
import styles from "./CreatureMark.module.css";

const TONE: Record<string, string> = { party: "party", pc: "party", ally: "ally", enemy: "enemy" };

/**
 * The creature icon or plain token in a 30px box. Every row gets the same kind of mark, so one with a disguise cannot be told
 * apart. Only the GM's rows pass an affiliation, which tints it blue (party), green (ally), red (enemy) or grey.
 */
export function CreatureMark({ affiliation, iconKey }: { affiliation?: string; iconKey?: string }) {
  return (
    <span className={styles.mark} data-creature-mark data-tone={affiliation ? TONE[affiliation] ?? "neutral" : undefined} aria-hidden="true">
      <Glyph iconKey={iconKey} />
    </span>
  );
}
