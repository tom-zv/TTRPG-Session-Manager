import { useEffect, useRef } from "react";
import { applyDamage } from "shared/domain/encounters/dnd5e/entity.js";
import { damageDefenseKey } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";
import { portionShare, type DamageQuestion, type DamageRuling } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import type { DamageReview } from "shared/domain/encounters/dnd5e/combat/damageReview.js";
import type { HpDisplay } from "shared/domain/encounters/dnd5e/view.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import type { DamageEdits, Hit, Share } from "./damageDraft.js";
import { parseAmount } from "./amount.js";
import styles from "./TargetBar.module.css";

type Row = Hit["rows"][number];
type Ruling = Extract<DamageQuestion, { kind: "ruling" }>;

function prompts(rows: Row[]) {
  const groups = new Map<string, { question: Ruling; affected: Row[] }>();
  const types = new Set(["bludgeoning", "piercing", "slashing"]);
  const missing = new Map<number, number[]>();
  for (const row of rows) {
    const { hit, finalAmount } = row.review;
    if (hit.mode !== "rolled" || hit.share === "zero" || finalAmount !== undefined) continue;
    if (hit.facts.status === "known") for (const rule of hit.facts.defenses) types.add(rule.damageType.trim().toLowerCase());
    if (row.result.status === "pending") for (const q of row.result.questions) {
      if (q.kind === "type") missing.set(q.portionIndex, [...missing.get(q.portionIndex) ?? [], row.id]);
    }
    if (row.questions.status !== "pending") continue;
    for (const question of row.questions.questions) {
      if (question.kind !== "ruling") continue;
      const key = JSON.stringify(question.rules.map(damageDefenseKey).sort());
      const group = groups.get(key) ?? { question, affected: [] };
      group.affected.push(row);
      groups.set(key, group);
    }
  }
  return { groups, types, missing };
}

/** What a player may read about each target. The GM's editor passes nothing and keeps every detail. */
export type DamageDisplay = { label: (id: number) => string; hp: (id: number) => HpDisplay };

export function DamageFields({ targets, hit, before, setBefore, display }: {
  targets: CombatTargets;
  hit: Hit;
  before?: DamageEdits;
  setBefore: (edits?: DamageEdits) => void;
  display?: DamageDisplay;
}) {
  const draft = targets.draft!;
  const edits = draft.damage ?? {};
  const { rows, remaining, valid } = hit;
  const automation = targets.gm?.automation;
  const { parts = [], resolved } = edits;
  const { groups, types, missing } = prompts(rows);
  const member = (id: number) => targets.members.find(m => m.instanceId === id)!;
  const name = (id: number) => display ? display.label(id) : member(id).privateLabel || member(id).displayName || member(id).name;
  // Numbers a viewer may not read stay out of every line, the accessible text included.
  const readable = (id: number) => !display || display.hp(id) === "exact";
  const answers: Record<number, DamageReview> = Object.fromEntries(rows.map(row => [row.id, row.review]));
  const edit = (patch: DamageEdits) => targets.edit({ damage: { ...edits, answers, ...patch } });
  function choose(question: Ruling, affected: Row[]) {
    const { damageType, rules } = question;
    const choices = new Set<DamageRuling["outcome"]>(["none", ...rules.map(rule => rule.kind)]);
    const values = new Set(affected.map(row => row.review.rulings?.find(r => r.damageType === damageType)?.outcome));
    const names = affected.map(row => name(row.id)).join(", ");
    return <label>{names} <select aria-label={`${damageType} ruling for ${names}`}
      value={values.size === 1 ? [...values][0] ?? "" : ""} onChange={event => {
        const outcome = [...choices].find(kind => kind === event.target.value);
        for (const { id, review } of affected) {
          const rulings = review.rulings?.filter(rule => rule.damageType !== damageType) ?? [];
          if (outcome) rulings.push({ damageType, outcome });
          answers[id] = { hit: review.hit, rulings };
        }
        edit({ answers });
      }}>
      <option value="">{values.size > 1 ? "Mixed" : "Decide…"}</option>
      {[...choices].map(kind => <option key={kind}>{kind}</option>)}
    </select></label>;
  }
  function typeField(index: number, damageType?: string | null) {
    const affected = missing.get(index);
    return <label>
      <select aria-label={index === parts.length ? "Remaining type" : `Type ${index + 1}`}
        value={damageType === null ? "-" : damageType ?? ""} onChange={event => {
          const value = event.target.value;
          const next = value === "-" ? null : value || undefined;
          if (index === parts.length) edit({ remainder: next });
          else edit({ parts: parts.map((part, i) => i === index ? { ...part, damageType: next } : part) });
        }}>
        <option value="">Unspecified</option>
        {[...new Set([...types, ...(damageType ? [damageType] : [])])].map(type => <option key={type}>{type}</option>)}
        <option value="-">Other (unaffected)</option>
      </select>
      {affected && <span> Type needed for {affected.map(name).join(", ")}</span>}
    </label>;
  }
  function undoAdjustments() {
    targets.edit({ damage: before });
    setBefore(undefined);
  }
  // Entering or leaving Adjust replaces the button under focus, so focus follows to the controls that stay.
  const done = useRef<HTMLButtonElement>(null);
  const adjust = useRef<HTMLButtonElement>(null);
  const adjusting = useRef(!!before);
  useEffect(() => {
    if (!!before === adjusting.current) return;
    adjusting.current = !!before;
    (before ? done : adjust).current?.focus();
  }, [before]);
  const adjusted = rows.filter(row => row.share !== "full").length;
  const defended = rows.filter(({ review: { hit, finalAmount }, result }) => {
    if (hit.mode !== "rolled" || finalAmount !== undefined || result.status === "pending") return false;
    const rolled = hit.portions.reduce((sum, part) => sum + portionShare(part.amount, hit.share), 0);
    return result.status === "damage" ? result.amount !== rolled : result.status === "zero" && rolled > 0;
  }).length;
  return <fieldset className={styles.hit} disabled={draft.pending}
    onKeyDown={event => {
      if (!before) return;
      if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
      if (event.key === "Escape") {
        event.stopPropagation();
        undoAdjustments();
      }
    }}>
    {!before && <>
      <details><summary>Damage options</summary>
        <label><input type="checkbox" checked={!!resolved}
          onChange={event => edit({ resolved: event.target.checked, answers: {} })} /> Already resolved</label>
      </details>
      {resolved ? <strong>Already resolved · bypass defenses</strong> : <>
        {parts.map((part, i) => <div key={i}>
          <input type="text" aria-label={`Portion ${i + 1}`} placeholder="Amount" value={part.input}
            onChange={event => edit({ parts: parts.map((p, j) => j === i ? { ...p, input: event.target.value } : p) })} />
          {typeField(i, part.damageType)}
          <button type="button" onClick={() => edit({ parts: parts.filter((_, j) => j !== i) })}>Remove portion</button>
        </div>)}
        {(!parts.length || remaining > 0) && <div>{parts.length > 0 && `${remaining} left `}{typeField(parts.length, edits.remainder)}</div>}
        <button type="button" onClick={() => edit({ parts: [...parts, { input: "" }] })}>Split damage</button>
        {!!parts.length && !valid && <span>Enter positive portions within the total.</span>}
        {[...groups].map(([key, { question, affected }]) => <div key={key}>
          <strong>{question.damageType}</strong> · {question.rules.map(rule => [rule.kind, rule.conditionNote].filter(Boolean).join(" ")).join(" / ")}
          <div>{choose(question, affected)}</div>
          {affected.length > 1 && <details><summary>Exceptions</summary>
            {affected.map(row => <div key={row.id}>{choose(question, [row])}</div>)}
          </details>}
        </div>)}
      </>}
      <button type="button" ref={adjust} onClick={() => setBefore(edits)}>Adjust damage{rows.length > 1 && " by target"}</button>
      {!!adjusted && <span>{adjusted} manual shares changed</span>}
      {!!defended && <span>{defended} adjusted by defenses</span>}
    </>}
    {rows.map(({ id, review, result, share }) => {
      const m = member(id);
      const total = result.status === "damage" ? result.amount : result.status === "zero" ? 0 : undefined;
      const shown = readable(id);
      const after = shown && valid && total !== undefined ? applyDamage(m, total) : undefined;
      const concentration = after && total && m.isConcentrating
        ? !after.currentHp && automation?.concentrationLoss !== false ? " · concentration ends"
          : automation?.concentrationChecks !== false ? " · concentration check" : ""
        : "";
      const table = review.hit.mode === "settled";
      const original = draft.hp?.get(id);
      const changed = shown && original && original !== `${m.currentHp} + ${m.tempHp}`;
      const base = review.hit.mode === "rolled" ? review.hit.portions.reduce((n, p) => n + portionShare(p.amount, share), 0) : undefined;
      if (!before && rows.length > 1 && !table && !changed && !concentration && !(shown && m.tempHp) && review.finalAmount === undefined) return null;
      return <div key={id}>
        <strong>{name(id)}</strong> · {share}
        {changed && <span> · was {original}, now {m.currentHp} + {m.tempHp}</span>}
        {!shown && total !== undefined && valid && <span> · {total} damage</span>}
        {after && <span> · {base !== undefined && base !== total && `${base} → `}{total} damage
          {review.finalAmount !== undefined ? " (override)" : base !== undefined && base !== total ? " (defenses)" : ""}
          {m.tempHp > after.tempHp && ` · ${m.tempHp - after.tempHp} absorbed`} · {after.currentHp} HP
          {concentration}</span>}
        {before && review.hit.mode === "rolled" && <span> · {review.hit.portions.map(part =>
          `${portionShare(part.amount, share)} ${part.damageType === null ? "other" : part.damageType ?? "unspecified"}`).join(" + ")}</span>}
        {before && <select aria-label={`Share for ${name(id)}`} value={share} onChange={event => {
          delete answers[id];
          edit({ answers, shares: { ...edits.shares, [id]: event.target.value as Share } });
        }}>
          <option value="full">Full</option><option value="half">Half</option><option value="zero">Zero</option>
        </select>}
        {(table || (before && !resolved)) && share !== "zero" && <label>{table ? "Table amount" : "Final override"}
          <input aria-label={`${table ? "Table amount" : "Final override"} for ${name(id)}`}
            value={review.finalAmount ?? review.settledAmount ?? ""} inputMode="numeric" onChange={event => {
              const amount = parseAmount(event.target.value, true);
              answers[id] = { hit: review.hit, ...(amount === null ? {} : table ? { settledAmount: amount } : { finalAmount: amount }) };
              edit({ answers });
            }} />
        </label>}
      </div>;
    })}
    {before && <>
      <button type="button" ref={done} onClick={() => setBefore(undefined)}>Done</button>
      <button type="button" onClick={undoAdjustments}>Cancel adjustments</button>
    </>}
  </fieldset>;
}
