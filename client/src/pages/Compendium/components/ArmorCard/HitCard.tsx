import type { ReactNode } from "react";
import type { PcCalculatedAttack, PcDamageValue } from "shared/DTO/pcSheets/types.js";
import type { AttackCard, HitCall } from "shared/domain/dnd5e/hitNumbers.js";
import { hitAmountText } from "shared/domain/dnd5e/statChange.js";
import { ReferencePreview } from "../RichText/ReferencePreview.js";
import { formatModifier } from "../pcSheet/play/AbilitiesAndSkills.js";
import { ReasonCard } from "./ReasonCard.js";
import styles from "./ArmorCard.module.css";

/** "+8", "+8 +1d4": dice are rolled with the attack and stay beside its number. */
export const attackText = (total: number, card: Pick<AttackCard, "dice"> | undefined): string =>
  [formatModifier(total), ...(card?.dice ?? []).map(hitAmountText)].join(" ");

export const damageText = (damage: readonly PcDamageValue[]): string => damage
  .map(({ expression, type, beams }) => `${expression} ${type}${beams && beams > 1 ? ` × ${beams}` : ""}`).join(" + ");

type Cards = Pick<PcCalculatedAttack, "attackCard" | "damageCard">;

const typeText = ({ type, types }: HitCall) => type ?? types?.join(" or ");

/** What only the table can say about an attack, a line for each: "Flame Tongue · +2d6 fire · while it is ablaze". */
export function hitCallLines({ attackCard, damageCard }: Cards): { key: string; text: string }[] {
  const damage = [...damageCard?.calls ?? []];
  const line = (call: HitCall, what: string) => ({
    key: call.key, text: [call.source, [call.amount !== undefined && hitAmountText(call.amount), what].filter(Boolean).join(" "), call.when].join(" · "),
  });
  const attack = (attackCard?.calls ?? []).map(call => {
    // The same bonus to both rolls is one line.
    const both = damage.findIndex(other => other.source === call.source && other.when === call.when && !typeText(other) && JSON.stringify(other.amount) === JSON.stringify(call.amount));
    if (both >= 0) damage.splice(both, 1);
    return line(call, both >= 0 ? "to hit and damage" : "to hit");
  });
  return [...attack, ...damage.map(call => line(call, typeText(call) ?? "damage"))];
}

/** Why an attack rolls what it rolls. */
export function AttackReasons({ card, children }: { card: AttackCard; children?: ReactNode }) {
  const own = card.counts.reduce((rest, { amount }) => typeof amount === "number" ? rest - amount : rest, card.total);
  return <ReasonCard title={`To hit ${attackText(card.total, card)}`} base={[{ source: "The attack itself", value: formatModifier(own) }]} {...card}>{children}</ReasonCard>;
}

/** Why an attack deals what it deals. */
export const DamageReasons = ({ damage, card }: { damage: readonly PcDamageValue[]; card: NonNullable<Cards["damageCard"]> }) =>
  <ReasonCard title={`Damage ${damageText(damage)}`} base={[]} {...card} />;

/** A number in a line or a row. A tap opens why, where anything changes it. */
export function ReasonValue({ name, what, card, children }: { name: string; what: string; card?: ReactNode; children: ReactNode }) {
  if (!card) return <>{children}</>;
  const label = `${name}, ${what.toLowerCase()}`;
  return (
    <span className={styles.value}>
      <ReferencePreview label={label} closeLabel={`Close ${label}`} preview={card}><span className="visually-hidden">{what}</span> {children}</ReferencePreview>
    </span>
  );
}
