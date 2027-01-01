import type { ReactNode } from "react";
import type { StatCard } from "shared/domain/dnd5e/armorClass.js";
import { ReferencePreview } from "../RichText/ReferencePreview.js";
import { ReasonCard } from "./ReasonCard.js";
import styles from "./ArmorCard.module.css";

/** Why an Armor Class is what it is. `shield`: a control in place of the plain line about the shield. */
export function ArmorCard({ card, shield, children }: { card: StatCard; shield?: ReactNode; children?: ReactNode }) {
  return (
    <ReasonCard title={`Armor Class ${card.total}`} note={card.typed !== undefined && `Typed for this fight · calculated ${card.calculated}`}
      base={[{ source: card.base.source, value: card.base.total }]} counts={card.counts} calls={card.calls} lost={card.lost}>
      {shield ?? (card.shield && <p className={styles.muted}>{card.shield.with} with shield · {card.shield.without} without</p>)}
      {card.shield?.turnsOff && <p className={styles.muted}>With the shield, {card.shield.turnsOff} does not count.</p>}
      {children}
    </ReasonCard>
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
