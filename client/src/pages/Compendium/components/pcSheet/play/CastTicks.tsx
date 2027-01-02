import { TRANSMUTABLE, type Transmutable } from "shared/DTO/pcSheets/types.js";
import { useState } from "react";
import type { PcCastOption, PcCastingPayment, PcPoolId, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { pcCastPaymentAmount } from "shared/domain/encounters/dnd5e/pcCastCandidates.js";
import { combinationNote, sameChoice, selectedOptions, type CastChoice, type SelectedOption } from "shared/domain/encounters/dnd5e/useAction/castOptions.js";
import s from "./CastTicks.module.css";

export const optionCost = (choices: SelectedOption[]) => {
  const costs = new Map<PcPoolId, { label: string; amount: number }>();
  for (const { amount, payer } of choices) {
    if (payer) costs.set(payer.id, { label: payer.label, amount: (costs.get(payer.id)?.amount ?? 0) + amount });
  }
  return [...costs.values()].map(({ label, amount }) => `${amount} ${amount === 1 ? label.replace(/ Points$/, " Point") : label}`).join(" · ");
};

interface Props {
  choices: CastChoice[];
  picks: PcCastOption[];
  spell: PcSpellView;
  payment: PcCastingPayment;
  marked?: boolean;
  readOnly?: boolean;
  twoMetamagic?: boolean;
  change: (picks: PcCastOption[]) => void;
}

/** One payer per option. Reserve the price of the spell itself and all other ticks on that counter. */
export function CastTicks({ choices, picks, spell, payment, marked, readOnly, twoMetamagic, change }: Props) {
  const [preferred, setPreferred] = useState<Record<string, PcPoolId>>({});
  const { selected = [] } = selectedOptions(choices, picks);
  const note = combinationNote(selected, twoMetamagic);
  if (!choices.length && !picks.length || readOnly && !picks.length) return null;
  const title = choices.every(row => row.rule.group === "metamagic") ? "Metamagic" : "Cast options";
  return <div className={s.options} role="group" aria-label={title}>
    <strong>{title}</strong>
    {choices.map(choice => {
      const { pick, name, payers, amount } = choice;
      const key = JSON.stringify([pick.featureId, pick.use]);
      const at = picks.findIndex(row => sameChoice(row, pick)), checked = at >= 0;
      if (readOnly && !checked) return null;
      const from = choice.types?.[0], swap = picks[at]?.swap;
      const initial = from && { from, to: TRANSMUTABLE.find(type => type !== from)! };
      const payer = payers.find(pool => pool.id === (picks[at]?.poolId ?? preferred[key])) ?? payers[0];
      const base = "poolId" in payment && payment.poolId === payer?.id ? pcCastPaymentAmount(spell, payment) : 0;
      const other = selected.reduce((sum, row) => row.payer?.id === payer?.id && !sameChoice(row.pick, pick) ? sum + row.amount : sum, 0);
      const left = Math.max(0, (payer?.current ?? 0) - base - other);
      const short = !marked && !payer?.unlimited && amount > left;
      const disabled = readOnly || !checked && short;
      const price = !amount ? "Free" : !payer ? "No counter" : payer.unlimited ? "Unlimited" : `${short ? "Needs " : ""}${amount} · ${left} left`;
      return <div key={key}>
        <label className={s.tick}>
          <input type="checkbox" checked={checked} disabled={disabled}
            onChange={() => change(checked ? picks.toSpliced(at, 1) : [...picks, { ...pick, ...(initial && { swap: initial }), ...(payer && { poolId: payer.id }) }])} />
          <span>{name}</span><small>{price}</small>
        </label>
        {payers.length > 1 && <label className={s.payer}>Pay with
          <select aria-label={`Pay for ${name} with`} value={payer.id} disabled={readOnly} onChange={event => {
            const poolId = event.target.value as PcPoolId;
            setPreferred({ ...preferred, [key]: poolId });
            if (checked) change(picks.with(at, { ...picks[at], poolId }));
          }}>
            {payers.map(pool => <option key={pool.id} value={pool.id}>{pool.label} · {pool.current} left</option>)}
          </select>
        </label>}
        {checked && swap && choice.types && <>
          <label className={s.payer}>Replace
            <select value={swap.from} disabled={readOnly} onChange={event => {
              const from = event.target.value as Transmutable;
              change(picks.with(at, { ...picks[at], swap: { from, to: from === swap.to ? swap.from : swap.to } }));
            }}>
              {choice.types.map(type => <option key={type}>{type}</option>)}
            </select>
          </label>
          <label className={s.payer}>With
            <select value={swap.to} disabled={readOnly} onChange={event => change(picks.with(at, {
              ...picks[at], swap: { ...swap, to: event.target.value as Transmutable },
            }))}>
              {TRANSMUTABLE.filter(type => type !== swap.from).map(type => <option key={type}>{type}</option>)}
            </select>
          </label>
        </>}
        {checked && choice.note && <p>{choice.note}</p>}
      </div>;
    })}
    {picks.some(pick => !choices.some(choice => sameChoice(choice.pick, pick))) && !readOnly &&
      <button type="button" onClick={() => change([])}>Clear unavailable options</button>}
    {note && <p>{note}</p>}
  </div>;
}
