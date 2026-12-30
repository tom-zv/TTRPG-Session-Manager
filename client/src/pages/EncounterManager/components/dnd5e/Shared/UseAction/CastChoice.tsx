import { useId } from "react";
import type { UseChoice } from "shared/domain/encounters/dnd5e/useAction/types.js";
import s from "./ActionReview.module.css";

/** The caster's one pick for the cast. A GM reviewing a request reads it and cannot change it. */
export function CastChoice({ choice: { label, options }, value, locked, change }: {
  choice: UseChoice;
  value: string | undefined;
  locked: boolean;
  change: (key: string | undefined) => void;
}) {
  const name = useId();
  if (locked) return <div className={s.cost}><span>{label}</span><strong>{options.find(option => option.key === value)?.label}</strong></div>;
  // A dozen or more take too much of a phone's screen as radios.
  if (options.length > 11) return <div className={s.cost}>
    <label>{label} <select value={value ?? ""} onChange={event => change(event.target.value || undefined)}>
      <option value="">Choose…</option>
      {options.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
    </select></label>
  </div>;
  return <div className={s.cost} role="radiogroup" aria-label={label}>
    <span>{label}</span>
    {options.map(option => <label key={option.key} className={s.tick}>
      <input type="radio" name={name} checked={value === option.key} onChange={() => change(option.key)} />
      {option.label}
    </label>)}
  </div>;
}
