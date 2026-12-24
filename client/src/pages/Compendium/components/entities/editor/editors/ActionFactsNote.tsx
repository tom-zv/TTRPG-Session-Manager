import React from "react";
import { readActionFacts, type ActionDamage, type ActionFacts } from "shared/domain/encounters/dnd5e/actionFacts.js";
import styles from "./EntryCards.module.css";

const signed = (bonus: number) => (bonus < 0 ? `${bonus}` : `+${bonus}`);
const said = ({ parts }: ActionDamage) => parts.map(part => `${part.dice ?? part.average} ${part.type}`).join(" + ");
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

function summary({ attack, hit, saves }: ActionFacts): string {
  const found = [
    ...(attack ? [`Attack ${signed(attack.bonus)}`] : []),
    ...(hit ? [`Damage ${said(hit)}`, ...hit.alternatives.map(other => `or ${said(other)} ${other.condition}`)] : []),
    ...saves.map(save => `Save DC ${save.dc} ${capital(save.ability)} ${said(save.damage)}, ${save.onSuccess} on a success`),
  ];
  return found.length ? `The board can use: ${found.join(" · ")}` : "No numbers recognised";
}

/** What the reader makes of an action's text as it stands in the open field. Display only. */
export const ActionFactsNote: React.FC<{ name: string; text: string }> = ({ name, text }) => (
  <span className={styles.actionFacts}>{summary(readActionFacts({ name, text }))}</span>
);
