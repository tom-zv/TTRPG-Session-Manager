import { GiRoundShield } from "react-icons/gi";
import styles from "./DnD5eEntityRow.module.css";

const TONE: Record<string, string> = { party: "party", pc: "party", ally: "ally", enemy: "enemy" };

/**
 * The plain creature token in a 30px box. Every row gets the same kind of mark, so one with a disguise cannot be told
 * apart. Only the GM's rows pass an affiliation, which tints it blue (party), green (ally), red (enemy) or grey.
 */
export function CreatureMark({ affiliation }: { affiliation?: string }) {
  return (
    <span className={styles.mark} data-tone={affiliation ? TONE[affiliation] ?? "neutral" : undefined} aria-hidden="true">
      <GiRoundShield />
    </span>
  );
}
