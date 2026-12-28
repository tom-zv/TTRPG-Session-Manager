import { useState } from "react";
import { readActionFacts } from "shared/domain/encounters/dnd5e/actionFacts.js";
import { guardianBonus } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";
import type { EntityAction } from "shared/domain/encounters/dnd5e/entity.js";
import { rollDice } from "src/pages/EncounterManager/components/dnd5e/Shared/dice.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { Use, useDruid } from "./DruidControls.js";
import styles from "./Druid.module.css";

export const bonus = (value: number) => value > 0 ? `+${value}` : value < 0 ? String(value) : "";

function addBonus(dice: string, amount: number) {
  const roll = /^(\d+d\d+)([+-]\d+)?$/.exec(dice);
  return amount && roll ? roll[1] + bonus(Number(roll[2] ?? 0) + amount) : dice;
}

export function Roll({ name, dice, critical, floor, onRoll, advantage, disadvantage, resolve }: {
  name: string; dice: string; critical?: boolean; floor?: number; onRoll?: (total: number) => void; advantage?: boolean;
  disadvantage?: boolean; resolve?: "stepAttack" | "endSpell";
}) {
  const { rollDie } = usePcSheetAdapter();
  const [last, setLast] = useState<{ label: string; result: string; resolved?: string }>();
  const doubled = !!advantage !== !!disadvantage;
  const label = `${name} ${dice}${!doubled ? "" : advantage ? " with Advantage" : " with Disadvantage"}`;
  const roll = (crit: boolean) => {
    const { rolls, modifier } = rollDice(dice, crit, rollDie);
    if (doubled) rolls.push(...rollDice(dice, false, rollDie).rolls);
    const kept = doubled ? [advantage ? Math.max(...rolls) : Math.min(...rolls)] : rolls;
    const used = kept.map(n => Math.max(n, floor ?? 1));
    const total = used.reduce((sum, n) => sum + n, modifier);
    const display = doubled ? `${rolls.join(", ")} → ${used[0]}` : rolls.map((n, i) => used[i] > n ? `${n}→${used[i]}` : n).join(" + ");
    setLast({ label, resolved: resolve && `${name} ${dice}`, result: `${crit ? "Critical · " : ""}${display}${bonus(modifier)} = ${total}` });
    onRoll?.(total);
  };
  return <div className={styles.row}>
    {resolve ? <Use action={{ kind: resolve }} after={() => roll(false)}>{label}</Use>
      : <Button size="sm" onClick={() => roll(false)}>{label}</Button>}
    {critical && <Button size="sm" variant="ghost" aria-label={`Critical ${name}`} onClick={() => roll(true)}>Crit</Button>}
    <output>{(last?.label === label || last?.resolved === `${name} ${dice}`) && last.result}</output>
  </div>;
}

/** The caster's own attacks can consume Moonlight Step and Feral Prowl. A companion has its own modifiers. */
export function DruidAttack({ name, modifier, advantage, onAttack }: {
  name: string; modifier: number; advantage?: boolean; onAttack?(advantage: boolean): void;
}) {
  const { state, sheet } = useDruid();
  const [seen, setSeen] = useState(false);
  const [disadvantage, setDisadvantage] = useState(false);
  const step = state.step && state.shape?.form !== "guardian" && state.shape?.form !== "fluid";
  const prowl = state.shape?.spell === "prowl";
  const extra = !!(step || prowl && !seen || advantage);
  const reduced = !!(step || prowl || advantage) && disadvantage;
  const resolve = step ? "stepAttack" : prowl ? "endSpell" : undefined;
  return <>
    {prowl && !step && <label className={styles.check}><input type="checkbox" checked={seen}
      onChange={event => setSeen(event.target.checked)} />Target can see me</label>}
    {(step || prowl || advantage) && <label className={styles.check}><input type="checkbox" checked={disadvantage}
      onChange={event => setDisadvantage(event.target.checked)} />Disadvantage on this attack</label>}
    {resolve && <small>The roll ends {step && "Moonlight Step Advantage"}{step && prowl && " and "}{prowl && "Feral Prowl"}.</small>}
    <Roll name={name} dice={`1d20${bonus(modifier - 2 * sheet.vitals.exhaustion)}`}
      advantage={extra} disadvantage={reduced} resolve={resolve} onRoll={() => onAttack?.(extra && !reduced)} />
  </>;
}

/** The board's conservative parser only offers rolls for unambiguous, printed damage. */
export function BeastRolls({ action, active }: { action: EntityAction; active?: boolean }) {
  const { druid, state, sheet } = useDruid();
  const [radiant, setRadiant] = useState(false);
  const [melee, setMelee] = useState(true);
  const { attack, hit, saves } = readActionFacts({ name: action.name, text: action.description });
  const parts = [...(hit?.parts ?? []), ...saves.flatMap(save => save.damage.parts)];
  const lunar = active && state.shape?.form !== "fluid" && state.shape?.form !== "guardian" && druid.circle === "moon" && druid.level >= 6 && attack;
  const armor = active && attack ? guardianBonus(sheet.inventory.items, state) : 0;
  const mixed = !!armor && /\b(?:Melee or Ranged|Ranged or Melee)\b/i.test(action.description);
  const extra = (mixed ? melee : /\bMelee(?: Weapon| Spell)? Attack\b/i.test(action.description)) ? armor : 0;
  return <>
    {mixed && <label className={styles.check}><input type="checkbox" checked={melee} onChange={event => setMelee(event.target.checked)} />Use as a melee attack</label>}
    {attack && (active ? <DruidAttack name={`${action.name} attack`} modifier={attack.bonus + extra} />
      : <Roll name={`${action.name} attack`} dice={`1d20${bonus(attack.bonus)}`} />)}
    {lunar && <label className={styles.check}><input type="checkbox" checked={radiant} onChange={event => setRadiant(event.target.checked)} />Deal Radiant damage on this hit</label>}
    {parts.map((part, i) => {
      const amount = part === hit?.parts[0] ? extra : 0;
      const name = lunar && radiant ? "Radiant" : part.type;
      return part.dice ? <Roll key={i} name={name} dice={addBonus(part.dice, amount)} critical={!!hit?.parts.includes(part)} />
        : part.average !== undefined && <p key={i}>{part.average + amount} {name} damage</p>;
    })}
  </>;
}
