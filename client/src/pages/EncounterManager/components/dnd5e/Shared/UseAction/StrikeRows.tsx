import { GiDiceSixFacesFive } from "react-icons/gi";
import { hexDice, strikeDice, strikeLabel } from "shared/domain/encounters/dnd5e/useAction/rolls.js";
import { wardRuling } from "shared/domain/encounters/dnd5e/useAction/review.js";
import type { UseAttacks, UseParticipant } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { Button } from "src/components/Button/Button.js";
import { AmountField } from "../AmountField.js";
import { parseAmount } from "../amount.js";
import { rollDice } from "../dice.js";
import { AttackModifiers, type Recipient } from "./ActionReview.js";
import { attackDice, attackFormula, attackRoll, signedTotal, type StrikeDraft } from "./strikes.js";
import s from "./ActionReview.module.css";

const marks = { hit: "Hit", miss: "Miss", critical: "Critical" } as const;

export function StrikeRows({ resolution, rows, targets, outcomes, mocked, guided, hexed, wards, change }: {
  resolution: UseAttacks;
  rows: StrikeDraft[];
  targets: Recipient[];
  outcomes: Map<number, string>;
  mocked: boolean;
  guided: ReadonlySet<number>;
  hexed: ReadonlySet<number>;
  wards: ReadonlyMap<number, UseParticipant["bladeWard"]>;
  change: (rows: StrikeDraft[]) => void;
}) {
  const { unit, bonus, damage, each } = resolution;
  return rows.map((row, index) => {
    const label = strikeLabel(unit, index);
    const attackLabel = unit === "Attack" ? label : `${label} attack`;
    const selected = targets.find(t => t.instanceId === row.instanceId);
    const ward = selected && wards.get(selected.instanceId);
    const bladeWard = typeof ward === "number" ? ward : undefined;
    const earlier = rows.slice(0, index);
    const ruling = wardRuling(ward, earlier.some(r => r.instanceId === row.instanceId && !!r.grade && r.grade !== "miss"))
      ?? (bladeWard !== undefined && earlier.some(r => r.instanceId === undefined || r.instanceId === row.instanceId && !r.grade)
        ? "Resolve earlier attacks first to check Blade Ward." : undefined);
    const edit = (patch: Partial<StrikeDraft>) => change(rows.map((r, i) => i === index ? { ...r, bladeWard, ...patch } : r));
    const { roll: dice, applied } = strikeDice(resolution, row);
    // Order is the cast order, even if the table enters a later ray first.
    const first = !!selected && guided.has(selected.instanceId) && rows.findIndex(r => r.instanceId === selected.instanceId) === index;
    const attack = attackDice(first, index === 0 && mocked, row.canceled);
    const hit = row.grade === "hit" || row.grade === "critical";
    return <div key={index} role="group" aria-label={label} className={s.strike}>
      {each ? <div className={s.heading}><strong>{label}</strong><span>{selected?.name}{selected?.detail && " · " + selected.detail}</span></div>
        : <label className={s.heading}><strong>{label}</strong>
        <select aria-label={label + " target"} value={selected?.instanceId ?? ""}
          onChange={event => {
            const instanceId = Number(event.target.value);
            // The one attack beside a save was rolled against its creature, so another one starts without answers.
            change(rows.map((r, i) => i !== index ? r : unit === "Attack" || ward !== undefined || wards.get(instanceId) !== undefined
              ? { instanceId } : { ...r, instanceId, canceled: undefined }));
          }}>
          <option value="" disabled>{unit === "Attack" ? "Who is attacked?" : "Choose target"}</option>
          {targets.map(t => <option value={t.instanceId} key={t.instanceId}>{t.name}{t.detail && " · " + t.detail}</option>)}
        </select>
      </label>}
      {ruling ? <p className={s.warn}>{ruling}</p> : <>
        {bladeWard !== undefined && <p className={s.alert}>Blade Ward: enter the final total after subtracting 1d4. Roll includes it.</p>}
        <AttackModifiers dice={attack} change={canceled => edit({ canceled })} />
        <div className={s.amount}>
          <div className={s.identity}><strong>Attack total</strong><span>{attackFormula(bonus, attack.rolling, bladeWard)} · Optional note{row.rolledAttack && " · " + row.rolledAttack}</span></div>
          <AmountField inline brief aria-label={attackLabel + " total"} placeholder="Total" title="Optional signed whole number"
            value={row.attackTotal ?? ""} amount={signedTotal(row.attackTotal ?? "")} onChange={e => edit({ attackTotal: e.target.value, rolledAttack: undefined })} />
          <Button variant="ghost" icon={<GiDiceSixFacesFive />} aria-label={"Roll " + attackLabel}
            disabled={!selected} onClick={() => edit({ ...attackRoll(bonus, attack.rolling, bladeWard), grade: undefined, damage: undefined, hex: undefined })}>Roll</Button>
        </div>
        <div className={s.marks}>
          {(["hit", "miss", "critical"] as const).map(grade => <button type="button" key={grade}
            data-mark={marks[grade]} aria-pressed={row.grade === grade}
            onClick={() => { if (grade !== row.grade) edit({ grade, damage: undefined, hex: undefined }); }}>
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
        {hit && selected && hexed.has(selected.instanceId) && <div className={s.amount}>
          <div className={s.identity}><strong>Hex: necrotic damage</strong><span>{hexDice(row.grade).text}</span></div>
          <AmountField inline brief inputMode="numeric" placeholder="Total" aria-label={label + " Hex damage"}
            value={row.hex ?? ""} amount={parseAmount(row.hex ?? "", true)} onChange={e => edit({ hex: e.target.value })} />
          <Button variant="ghost" icon={<GiDiceSixFacesFive />} aria-label={"Roll " + label + " Hex damage"}
            onClick={() => edit({ hex: String(rollDice(hexDice(row.grade).text).total) })}>Roll</Button>
        </div>}
        {(outcomes.has(index) || row.grade === "miss") && <div className={s.result}>{outcomes.get(index) ?? "Miss · no damage"}</div>}
      </>}
    </div>;
  });
}
