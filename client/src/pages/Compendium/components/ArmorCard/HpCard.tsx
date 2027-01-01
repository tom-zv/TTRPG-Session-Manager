import type { ReactNode } from "react";
import type { StatCard } from "shared/domain/dnd5e/armorClass.js";
import { ReferencePreview } from "../RichText/ReferencePreview.js";
import { ReasonCard } from "./ReasonCard.js";
import styles from "./ArmorCard.module.css";

/** The maximum in use, after "12 /". A tap opens what it is made of, for whoever has the card. */
export function FullHp({ fullHp, card, children }: { fullHp: number; card?: StatCard; children?: ReactNode }) {
  if (!card) return <>{fullHp}</>;
  const title = `Maximum Hit Points ${fullHp}`;
  return (
    <span className={styles.value}>
      <ReferencePreview label={title} closeLabel="Close maximum Hit Points" preview={
        <ReasonCard title={title} base={[{ source: card.base.source, value: card.base.total }]} counts={card.counts} calls={card.calls} lost={card.lost}>{children}</ReasonCard>}>
        {fullHp} <span className="visually-hidden">maximum Hit Points</span>
      </ReferencePreview>
    </span>
  );
}
