import type { ReactNode } from "react";
import type { StatCard } from "shared/domain/dnd5e/armorClass.js";
import { ReferencePreview } from "../RichText/ReferencePreview.js";
import { formatModifier } from "../pcSheet/play/AbilitiesAndSkills.js";
import styles from "./ArmorCard.module.css";

/** Why an Armor Class is what it is. `shield`: a control in place of the plain line about the shield. */
export function ArmorCard({ card, shield, children }: { card: StatCard; shield?: ReactNode; children?: ReactNode }) {
  const isTyped = card.typed !== undefined;
  return (
    <article className={styles.card}>
      <header>
        <strong>Armor Class {card.total}</strong>
        {isTyped && <span className={styles.muted}>Typed for this fight · calculated {card.calculated}</span>}
      </header>
      <ul className={styles.rows} aria-label="Counts">
        <li><span>{card.base.source}</span><b>{card.base.total}</b></li>
        {card.counts.map((row, index) => <li key={index}><span>{row.source}</span><b>{formatModifier(row.amount)}</b></li>)}
      </ul>
      {card.calls.length > 0 && (
        <ul className={styles.rows} aria-label="Not in the total, for the table to judge">
          {card.calls.map((row, index) => (
            <li key={index}>
              <span>{row.source}<small>{row.when}</small></span>
              {row.amount !== undefined && <span className={styles.muted}>{formatModifier(row.amount)}</span>}
            </li>
          ))}
        </ul>
      )}
      {card.lost.length > 0 && (
        <ul className={styles.rows} aria-label="Does not count">
          {card.lost.map((row, index) => <li key={index} className={styles.muted}><span>{row.source}<small>{row.why}</small></span></li>)}
        </ul>
      )}
      {shield ?? (card.shield && <p className={styles.muted}>{card.shield.with} with shield · {card.shield.without} without</p>)}
      {card.shield?.turnsOff && <p className={styles.muted}>With the shield, {card.shield.turnsOff} does not count.</p>}
      {children}
    </article>
  );
}

/** An Armor Class in a line or a row. A tap opens its card, for whoever has one. */
export function ArmorValue({ ac, card, shield, children }: { ac: number; card?: StatCard; shield?: ReactNode; children?: ReactNode }) {
  if (!card) return <>{ac}</>;
  return (
    <span className={styles.value}>
      <ReferencePreview label={`Armor Class ${ac}`} closeLabel="Close Armor Class" preview={<ArmorCard card={card} shield={shield}>{children}</ArmorCard>}>
        <span className="visually-hidden">Armor Class</span> {ac}
      </ReferencePreview>
    </span>
  );
}
