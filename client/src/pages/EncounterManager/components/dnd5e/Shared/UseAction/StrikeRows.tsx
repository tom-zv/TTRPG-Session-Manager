import { GiDiceSixFacesFive } from "react-icons/gi";
import { strikeDice } from "shared/domain/encounters/dnd5e/useAction/rolls.js";
import type { UseResolution } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { Button } from "src/components/Button/Button.js";
import { AmountField } from "../AmountField.js";
import { parseAmount } from "../amount.js";
import { rollDice } from "../dice.js";
import { AttackModifiers, type Recipient } from "./ActionReview.js";
import { attackDice, attackFormula, attackRoll, signedTotal, type StrikeDraft } from "./strikes.js";
import s from "./ActionReview.module.css";

const marks = { hit: "Hit", miss: "Miss", critical: "Critical" } as const;

type Attacks = Extract<UseResolution, { kind: "attacks" }>;

export function StrikeRows({ resolution, rows, targets, outcomes, mocked, guided, change }: {
  resolution: Attacks;
  rows: StrikeDraft[];
  targets: Recipient[];
  outcomes: Map<number, string>;
  mocked: boolean;
  guided: ReadonlySet<number>;
  change: (rows: StrikeDraft[]) => void;
}) {
  const { unit, bonus, damage } = resolution;
  return rows.map((row, index) => {
    const label = unit + " " + (index + 1);
    const selected = targets.find(t => t.instanceId === row.instanceId);
    const edit = (patch: Partial<StrikeDraft>) => change(rows.map((r, i) => i === index ? { ...r, ...patch } : r));
    const { roll: dice, applied } = strikeDice(resolution, row);
    // Order is the cast order, even if the table enters a later ray first.
    const first = !!selected && guided.has(selected.instanceId) && rows.findIndex(r => r.instanceId === selected.instanceId) === index;
    const attack = attackDice(first, index === 0 && mocked, row.canceled);
    const hit = row.grade === "hit" || row.grade === "critical";
    return <div key={index} role="group" aria-label={label} className={s.strike}>
      <label className={s.heading}><strong>{label}</strong>
        <select aria-label={label + " target"} value={selected?.instanceId ?? ""}
          onChange={event => edit({ instanceId: Number(event.target.value), canceled: undefined })}>
          <option value="" disabled>Choose target</option>
          {targets.map(t => <option value={t.instanceId} key={t.instanceId}>{t.name}{t.detail && " · " + t.detail}</option>)}
        </select>
      </label>
      <AttackModifiers dice={attack} change={canceled => edit({ canceled })} />
      <div className={s.amount}>
        <div className={s.identity}><strong>Attack total</strong><span>{attackFormula(bonus, attack.rolling)} · Optional note</span></div>
        <AmountField inline brief aria-label={label + " attack total"} placeholder="Total" title="Optional signed whole number"
          value={row.attackTotal ?? ""} amount={signedTotal(row.attackTotal ?? "")} onChange={e => edit({ attackTotal: e.target.value })} />
        <Button variant="ghost" icon={<GiDiceSixFacesFive />} aria-label={"Roll " + label + " attack"}
          disabled={!selected} onClick={() => edit({ attackTotal: String(attackRoll(bonus, attack.rolling)), grade: undefined, damage: undefined })}>Roll</Button>
      </div>
      <div className={s.marks}>
        {(["hit", "miss", "critical"] as const).map(grade => <button type="button" key={grade}
          data-mark={marks[grade]} aria-pressed={row.grade === grade}
          onClick={() => { if (grade !== row.grade) edit({ grade, damage: undefined }); }}>
          {marks[grade]}
        </button>)}
      </div>
      {hit && resolution.agonizing && <label className={s.tick}>
        <input type="checkbox" checked={applied} aria-label={label + " Agonizing Blast"}
          onChange={e => edit({ agonizing: e.target.checked, damage: undefined })} />
        Agonizing Blast ({resolution.agonizing.modifier > 0 && "+"}{resolution.agonizing.modifier})
      </label>}
      {hit && <div className={s.amount}>
        <div className={s.identity}><strong>{damage.damageType} damage</strong><span>{dice.text}</span></div>
        <AmountField inline brief inputMode="numeric" placeholder="Total" aria-label={label + " damage"}
          value={row.damage ?? ""} amount={parseAmount(row.damage ?? "", true)} onChange={e => edit({ damage: e.target.value })} />
        <Button variant="ghost" icon={<GiDiceSixFacesFive />} aria-label={"Roll " + label + " damage"}
          onClick={() => edit({ damage: String(rollDice(dice.text).total) })}>Roll</Button>
      </div>}
      {(outcomes.has(index) || row.grade === "miss") && <div className={s.result}>{outcomes.get(index) ?? "Miss · no damage"}</div>}
    </div>;
  });
}
