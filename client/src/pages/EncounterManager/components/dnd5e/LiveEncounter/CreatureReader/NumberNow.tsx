import { attackNumber, damageNumbers, type DamageCard, type HitReason } from "shared/domain/dnd5e/hitNumbers.js";
import { hitAmountText } from "shared/domain/dnd5e/statChange.js";
import type { ActionDamagePart } from "shared/domain/encounters/dnd5e/actionFacts.js";
import { creatureQuestion, printedKinds } from "shared/domain/encounters/dnd5e/combat/creatureHits.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { AttackReasons, DamageReasons, ReasonValue } from "src/pages/Compendium/components/ArmorCard/HitCard.js";
import type { ActionNumber } from "./actionNumbers.js";
import styles from "./CreatureReader.module.css";

type Actor = Pick<DnD5eEntityDetails, "abilityScores">;
type Of<Kind extends ActionNumber["kind"]> = Extract<ActionNumber, { kind: Kind }>;

export const attackNow = (actor: Actor, hits: readonly HitReason[], { bonus }: Of<"attack">, text: string) =>
  attackNumber(bonus, creatureQuestion(actor, hits, printedKinds(text)));

/** What a hit deals more than its text prints. A save that deals damage is no hit. */
export const damageNow = (actor: Actor, hits: readonly HitReason[], { hit }: Of<"damage">, text: string): DamageCard | undefined =>
  hit.save ? undefined : damageNumbers(hit.parts.map(({ type }) => ({ dice: [], flat: 0, type })), creatureQuestion(actor, hits, printedKinds(text)));

/** The same as parts that the Damage editor can roll. What lowers the damage stays with the table. */
export const addedParts = (card: DamageCard | undefined, printed: readonly ActionDamagePart[]): ActionDamagePart[] => (card?.counts ?? []).flatMap(({ amount, type = printed.at(0)?.type }) => {
  const flat = typeof amount === "number", part = type as ActionDamagePart["type"] | undefined;
  if (!part || (flat ? amount : amount.count) <= 0) return [];
  return [flat ? { type: part, average: amount } : { type: part, dice: `${amount.count}d${amount.sides}`, average: Math.floor(amount.count * (amount.sides + 1) / 2) }];
});

/** What the board adds to one printed number, beside it. What only the table can judge is named with a question mark. */
export function NumberNow({ actor, hits, number, text, action }: { actor: Actor; hits: readonly HitReason[]; number: ActionNumber; text: string; action: string }) {
  const attack = number.kind === "attack" ? attackNow(actor, hits, number, text) : undefined;
  const damage = number.kind === "damage" ? damageNow(actor, hits, number, text) : undefined;
  const card = attack ?? damage;
  if (!card || !card.counts.length && !card.calls.length) return null;
  const said = [...card.counts.map(({ amount, type }) => [hitAmountText(amount), type].filter(Boolean).join(" ")), ...card.calls.map(({ source }) => `${source}?`)].join(" ");
  return <em className={styles.now}> <ReasonValue name={action} what={attack ? "To hit now" : "Damage now"}
    card={attack ? <AttackReasons card={attack} own="Printed" /> : <DamageReasons title="More damage" card={damage!} />}>{said}</ReasonValue></em>;
}
