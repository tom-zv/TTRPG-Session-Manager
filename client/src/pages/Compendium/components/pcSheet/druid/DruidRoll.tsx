import { useState } from "react";
import { readActionFacts } from "shared/domain/encounters/dnd5e/actionFacts.js";
import { guardianBonus } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";
import type { EntityAction } from "shared/domain/encounters/dnd5e/entity.js";
import { rollNotes, type RollCard } from "shared/domain/dnd5e/rollNumbers.js";
import { hitAmountText } from "shared/domain/dnd5e/statChange.js";
import { rollDice, rollExtra } from "src/pages/EncounterManager/components/dnd5e/Shared/dice.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { useDruid } from "./DruidControls.js";
import styles from "./Druid.module.css";

export const bonus = (value: number) => value > 0 ? `+${value}` : value < 0 ? String(value) : "";

function addBonus(dice: string, amount: number) {
  const roll = /^(\d+d\d+)([+-]\d+)?$/.exec(dice);
  return amount && roll ? roll[1] + bonus(Number(roll[2] ?? 0) + amount) : dice;
}

export function Roll({ name, dice, critical, onRoll, card }: {
  name: string; dice: string; card?: RollCard; critical?: boolean; onRoll?: (total: number) => void;
}) {
  const { rollDie } = usePcSheetAdapter();
  const [last, setLast] = useState<{ label: string; result: string }>();
  const label = [name, dice, ...card?.dice.map(hitAmountText) ?? []].join(" ");
  const roll = (crit: boolean) => {
    const { rolls, modifier } = rollDice(dice, crit, rollDie);
    const extra = rollExtra(card?.dice ?? [], rollDie);
    const total = rolls.reduce((sum, n) => sum + n, modifier) + extra.total;
    setLast({ label, result: `${crit ? "Critical · " : ""}${rolls.join(" + ")}${bonus(modifier)}${extra.text} = ${total}` });
    onRoll?.(total);
  };
  return <div className={styles.row}>
    <Button size="sm" onClick={() => roll(false)}>{label}</Button>
    {critical && <Button size="sm" variant="ghost" aria-label={`Critical ${name}`} onClick={() => roll(true)}>Crit</Button>}
    {card && <small>{rollNotes(card)}</small>}
    <output>{last?.label === label && last.result}</output>
  </div>;
}

/** The character's own attack in a form. Exhaustion counts, unlike for a companion. */
export function DruidAttack({ name, modifier }: { name: string; modifier: number }) {
  const { sheet } = useDruid();
  return <Roll name={name} dice={`1d20${bonus(modifier - 2 * sheet.vitals.exhaustion)}`} />;
}

/** The board's conservative parser only offers rolls for unambiguous, printed damage. */
export function BeastRolls({ action, active }: { action: EntityAction; active?: boolean }) {
  const { state, sheet } = useDruid();
  const [melee, setMelee] = useState(true);
  const { attack, hit, saves } = readActionFacts({ name: action.name, text: action.description });
  const parts = [...(hit?.parts ?? []), ...saves.flatMap(save => save.damage.parts)];
  const armor = active && attack ? guardianBonus(sheet.inventory.items, state) : 0;
  const mixed = !!armor && /\b(?:Melee or Ranged|Ranged or Melee)\b/i.test(action.description);
  const extra = (mixed ? melee : /\bMelee(?: Weapon| Spell)? Attack\b/i.test(action.description)) ? armor : 0;
  return <>
    {mixed && <label className={styles.check}><input type="checkbox" checked={melee} onChange={event => setMelee(event.target.checked)} />Use as a melee attack</label>}
    {attack && (active ? <DruidAttack name={`${action.name} attack`} modifier={attack.bonus + extra} />
      : <Roll name={`${action.name} attack`} dice={`1d20${bonus(attack.bonus)}`} />)}
    {parts.map((part, i) => {
      const amount = part === hit?.parts[0] ? extra : 0;
      return part.dice ? <Roll key={i} name={part.type} dice={addBonus(part.dice, amount)} critical={!!hit?.parts.includes(part)} />
        : part.average !== undefined && <p key={i}>{part.average + amount} {part.type} damage</p>;
    })}
  </>;
}
