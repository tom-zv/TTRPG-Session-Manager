import { forwardRef } from "react";
import { stripInlineTags } from "shared/domain/dnd5e/richText.js";
import { parseAmount } from "./amount.js";
import { hasAverage, hasDice, rollPrinted, typePrinted, type PrintedDraft, type PrintedMode } from "./printedDamage.js";
import styles from "./TargetBar.module.css";

const modes: Record<PrintedMode, string> = { roll: "Roll again", average: "Printed average", critical: "Critical, double dice" };

/** One field for each typed part of a printed action, and the ways to fill them. The first takes the ref. */
export const PrintedFields = forwardRef<HTMLInputElement, {
  printed: PrintedDraft; disabled: boolean; change: (next: PrintedDraft) => void;
}>(function PrintedFields({ printed, disabled, change }, ref) {
  const offered = (Object.keys(modes) as PrintedMode[]).filter(mode => hasDice(printed)
    && (mode !== "average" || hasAverage(printed)) && (mode !== "critical" || !printed.save));
  return <div className={styles.printed}>
    {printed.fields.map((field, index) => {
      const { type, dice } = printed.parts[index]!;
      return <label key={index} className={styles.typed}>
        <input type="text" autoComplete="off" ref={index ? undefined : ref} aria-label={`${type} damage`} value={field.value} disabled={disabled}
          aria-invalid={parseAmount(field.value, true) === null || undefined}
          // The Space that opened the form may still be held.
          onKeyDown={event => { if (event.repeat && event.key === " ") event.preventDefault(); }}
          onChange={event => change(typePrinted(printed, index, event.target.value))} />
        <span className={styles.type}>{type}</span>
        <small>{[dice, field.how].filter(Boolean).join(" · ")}</small>
      </label>;
    })}
    {offered.length > 0 && <div className={styles.tools} role="group" aria-label="Amounts">
      {offered.map(mode => <button key={mode} type="button" disabled={disabled} onClick={() => change(rollPrinted(printed, mode))}
        aria-pressed={mode === "roll" ? undefined : printed.mode === mode}>{modes[mode]}</button>)}
    </div>}
    <details>
      <summary>Printed text</summary>
      <p>{stripInlineTags(printed.text)}</p>
    </details>
  </div>;
});
