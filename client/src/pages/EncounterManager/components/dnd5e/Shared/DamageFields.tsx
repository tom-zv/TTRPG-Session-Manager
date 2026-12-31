import { useEffect, useRef, useState, type ReactNode } from "react";
import { FiSliders } from "react-icons/fi";
import { applyDamage } from "shared/domain/encounters/dnd5e/entity.js";
import { damageDefenseKey, defenseSources } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";
import { portionShare, type DamageQuestion, type DamageRuling } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import type { DamageReview } from "shared/domain/encounters/dnd5e/combat/damageReview.js";
import type { HpDisplay } from "shared/domain/encounters/dnd5e/view.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import type { DamageEdits, Hit, Share } from "./damageDraft.js";
import { parseAmount } from "./amount.js";
import { vitalsKey } from "./vitalsDraft.js";
import styles from "./TargetBar.module.css";
import player from "./PlayerActions/PlayerActions.module.css";

const vitalsLine = ({ currentHp, tempHp }: { currentHp: number; tempHp: number }) => `${currentHp} + ${tempHp}`;
const shareNames = { full: "Full", half: "Half", zero: "Zero" };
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
      const key = JSON.stringify(question.rules.map(rule => [damageDefenseKey(rule), rule.sources]).sort());
      const group = groups.get(key) ?? { question, affected: [] };
      group.affected.push(row);
      groups.set(key, group);
    }
  }
  return { groups, types, missing };
}

/** The one damage type any remaining recipient has a rule for. Zero shares and final amounts no longer ask. */
function onlyType(rows: Row[]) {
  const asking = rows.flatMap(({ id, review: { hit, finalAmount } }) =>
    hit.mode !== "rolled" || hit.share === "zero" || finalAmount !== undefined || hit.facts.status !== "known" ? []
      : hit.facts.defenses.map(rule => ({ id, rule, type: rule.damageType.trim().toLowerCase() })));
  const [type, ...others] = new Set(asking.map(entry => entry.type).filter(Boolean));
  return type !== undefined && !others.length ? { type, asking } : undefined;
}
/** What gives these rules, for the GM alone: a player's facts carry no names. */
const sourceNote = (rules: Parameters<typeof defenseSources>[0], types?: Parameters<typeof defenseSources>[1]) => {
  const names = defenseSources(rules, types);
  return names.length ? ` (${names.join(", ")})` : "";
};
const takes = { resistance: "resists", immunity: "is immune to", vulnerability: "is vulnerable to" };

/** What a player may read about each target. The GM's editor passes nothing and keeps every detail. */
export type DamageDisplay = {
  label: (id: number) => string;
  hp: (id: number) => HpDisplay;
  /** Every amount is agreed at the table, so one amount counts for whoever has no other. */
  common: boolean;
  /** An adjustment cannot be finished while something is in its way. */
  blocked: boolean;
};

export function DamageFields({ targets, hit, before, setBefore, display, notes, byType, save }: {
  targets: CombatTargets;
  /** Absent while nothing could be worked out. Adjusting then still offers its way back. */
  hit?: Hit;
  before?: DamageEdits;
  setBefore: (edits?: DamageEdits) => void;
  display?: DamageDisplay;
  /** What stands in the way of the hit, shown while adjusting. */
  notes?: ReactNode;
  /** The amount is already split by type in fields of its own, so no list of portions is offered. */
  byType?: boolean;
  /** A save the GM marks for each target; those who saved take what it says. */
  save?: { onSuccess: "half" | "none" };
}) {
  const draft = targets.draft!;
  const edits = draft.damage ?? {};
  const { rows, remaining, valid } = hit ?? { rows: [], remaining: 0, valid: false };
  const automation = targets.gm?.automation;
  const { parts = [], resolved } = edits;
  const { groups, types, missing } = prompts(rows);
  const member = (id: number) => targets.members.find(m => m.instanceId === id)!;
  const name = (id: number) => display ? display.label(id) : member(id).privateLabel || member(id).displayName || member(id).name;
  const protectedTargets = save || resolved ? [] : rows.flatMap(({ id, share, review: { hit } }) =>
    share !== "zero" && hit.facts.status === "known" && hit.facts.criticalProtection === "fungalBody" ? [name(id)] : []);
  // Numbers a viewer may not read stay out of every line, the accessible text included.
  const readable = (id: number) => !display || display.hp(id) === "exact";
  const answers: Record<number, DamageReview> = Object.fromEntries(rows.map(row => [row.id, row.review]));
  const edit = (patch: DamageEdits, decided?: number, emptied?: boolean) => targets.edit({ damage: { ...edits, answers, ...patch } }, decided, emptied);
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
  // One type is all that matters: how much of the hit it is replaces the lists. An entry they do not cover keeps the lists.
  const only = onlyType(rows);
  const [part] = parts;
  const typeShare = !only ? undefined : !parts.length ? edits.remainder === null ? "none" : edits.remainder === only.type ? "all" : edits.remainder === undefined ? "" : undefined
    : parts.length === 1 && part.damageType === only.type && edits.remainder === null ? "part" : undefined;
  const partField = useRef<HTMLInputElement>(null);
  const askingPart = useRef(false);
  useEffect(() => {
    if (!askingPart.current) return;
    askingPart.current = false;
    partField.current?.focus();
  });
  const howMuch = only && typeShare !== undefined && <div className={styles.typeShare}>
    <p className={styles.explain}>{only.asking.filter(({ rule }) => !rule.conditionNote).map(({ id, rule }) => `${name(id)} ${takes[rule.kind]} ${only.type}${sourceNote([rule])}.`).join(" ")}</p>
    <div className={styles.question}>How much is {only.type}?</div>
    <div className={styles.seg} role="group" aria-label={`How much is ${only.type}?`}>
      <button type="button" aria-pressed={typeShare === "none"} onClick={() => edit({ parts: [], remainder: null })}>None</button>
      <button type="button" aria-pressed={typeShare === "all"} onClick={() => edit({ parts: [], remainder: only.type })}>All</button>
      <button type="button" aria-pressed={typeShare === "part"} onClick={() => {
        if (typeShare === "part") return partField.current?.focus();
        askingPart.current = true;
        edit({ parts: [{ input: "", damageType: only.type }], remainder: null });
      }}>Part</button>
    </div>
    {typeShare === "part" && <div className={styles.part}>
      <span className={styles.unit}>{only.type}</span>
      <input type="text" ref={partField} aria-label={`Amount of ${only.type}`} inputMode="numeric" value={part.input}
        onChange={event => edit({ parts: [{ ...part, input: event.target.value }] })} />
      <output>+ {valid ? remaining : "—"}</output><span className={styles.unit}>Other</span>
      {!valid && part.input !== "" && <p className={styles.warning}>Enter a part within the total.</p>}
    </div>}
  </div>;
  const split = <button type="button" onClick={() => edit({ parts: [...parts, { input: "" }] })}>Split damage</button>;
  // Targets whose final amount is being typed. An empty field still means the calculated one.
  const [finals, setFinals] = useState<number[]>([]);
  const keepFinal = (id: number) => setFinals(open => open.includes(id) ? open : [...open, id]);
  // The field is focused because it was asked for, never because it came back with a read.
  const opening = useRef<number | undefined>(undefined);
  // Entering or leaving Adjust replaces the button under focus, so focus follows to the controls that stay.
  const done = useRef<HTMLButtonElement>(null);
  const adjust = useRef<HTMLButtonElement>(null);
  const adjusting = useRef(!!before);
  useEffect(() => {
    if (!!before === adjusting.current) return;
    adjusting.current = !!before;
    (before ? done : adjust).current?.focus();
  }, [before]);
  const count = (what: string, test: (row: Row) => boolean) => {
    const found = rows.filter(test).length;
    return found > 0 && `${found} ${what}`;
  };
  const defended = rows.filter(({ review: { hit, finalAmount }, result }) => {
    if (hit.mode !== "rolled" || finalAmount !== undefined || result.status === "pending") return false;
    const rolled = hit.portions.reduce((sum, part) => sum + portionShare(part.amount, hit.share), 0);
    return result.status === "damage" ? result.amount !== rolled : result.status === "zero" && rolled > 0;
  }).length;
  const single = (id: number, value: Share) => {
    delete answers[id];
    edit({ answers, shares: { ...edits.shares, [id]: value } }, id);
  };
  const saved: Share = save?.onSuccess === "none" ? "zero" : "half";
  const savedButton = (id: number, share: Share, review: DamageReview) => {
    const pressed = share === saved && review.finalAmount === undefined;
    return <button type="button" className={styles.saved} aria-pressed={pressed} aria-label={`Saved · ${save!.onSuccess} · ${name(id)}`}
      onClick={() => single(id, pressed ? "full" : saved)}>
      {pressed ? "✓ " : ""}Saved · {save!.onSuccess}
    </button>;
  };
  const questions = byType && !groups.size ? null : resolved ? display ? <strong>Already resolved · bypass defenses</strong>
    : <p className={styles.help}>Skips defenses. Temporary HP still absorbs damage.</p> : <div className={styles.ask}>
      {byType ? null : howMuch || <>{parts.map((part, i) => <div key={i} className={styles.part}>
        <input type="text" aria-label={`Portion ${i + 1}`} placeholder="Amount" value={part.input}
          onChange={event => edit({ parts: parts.map((p, j) => j === i ? { ...p, input: event.target.value } : p) })} />
        {typeField(i, part.damageType)}
        <button type="button" onClick={() => edit({ parts: parts.filter((_, j) => j !== i) })}>Remove portion</button>
      </div>)}
      {(!parts.length || remaining > 0) && <div className={styles.part}>
        {parts.length > 0 && <output>{remaining} left</output>}{typeField(parts.length, edits.remainder)}
        {!parts.length && split}
      </div>}
      {!!parts.length && split}
      {!!parts.length && !valid && <p className={styles.warning}>Enter positive portions within the total.</p>}</>}
      {[...groups].map(([key, { question, affected }]) => <div key={key} className={styles.ruling}>
        <strong>{question.damageType}</strong> · {question.rules.map(rule => [rule.kind, rule.conditionNote].filter(Boolean).join(" ") + sourceNote([rule])).join(" / ")}
        <div>{choose(question, affected)}</div>
        {affected.length > 1 && <details><summary>Exceptions</summary>
          {affected.map(row => <div key={row.id}>{choose(question, [row])}</div>)}
        </details>}
      </div>)}
    </div>;
  const outcomes = rows.map(({ id, review, result, share, keepsConcentration }) => {
    const m = member(id);
    const total = result.status === "damage" ? result.amount : result.status === "zero" ? 0 : undefined;
    const shown = readable(id);
    const table = review.hit.mode === "settled";
    const after = shown && valid && total !== undefined ? applyDamage(m, total) : undefined;
    const concentration = after && total && m.isConcentrating
      ? !after.currentHp && automation?.concentrationLoss !== false ? " · concentration ends"
        : automation?.concentrationChecks !== false && !keepsConcentration ? " · concentration check" : ""
      : "";
    // The GM's editor says this once for every kind of change, above the form.
    const original = display && draft.hp?.get(id);
    const changed = shown && original && vitalsKey(original) !== vitalsKey(m);
    const base = review.hit.mode === "rolled" ? review.hit.portions.reduce((n, p) => n + portionShare(p.amount, share), 0) : undefined;
    const portions = before && review.hit.mode === "rolled" && review.hit.portions.map(part =>
      `${portionShare(part.amount, share)} ${part.damageType === null ? "other" : part.damageType ?? "unspecified"}`).join(" + ");
    const final = review.finalAmount !== undefined || finals.includes(id);
    const segments = <div className={styles.seg} role="group" aria-label={`Share for ${name(id)}`}>
      {(["full", "half", "zero"] as const).map(value => <button key={value} type="button"
        aria-pressed={share === value && review.finalAmount === undefined} onClick={() => single(id, value)}>{shareNames[value]}</button>)}
    </div>;
    const own = (table || final) && <label className={styles.final}>
      {!table ? "Final damage" : display?.common ? "Amount" : "Table amount"}
      <input aria-label={`${!table ? "Final damage" : display?.common ? "Amount" : "Table amount"} for ${name(id)}`}
        ref={element => {
          if (!element || opening.current !== id) return;
          opening.current = undefined;
          element.focus();
        }}
        onFocus={() => keepFinal(id)}
        value={review.finalAmount ?? review.settledAmount ?? ""} inputMode="numeric" onChange={event => {
          const amount = parseAmount(event.target.value, true);
          answers[id] = { hit: review.hit, ...(amount === null ? {} : table ? { settledAmount: amount } : { finalAmount: amount }) };
          edit({ answers }, id, amount === null);
        }} />
      {!table && <button type="button" className={styles.link} onClick={() => {
        setFinals(finals.filter(other => other !== id));
        answers[id] = { hit: review.hit };
        edit({ answers }, id);
      }}>Use calculation</button>}
    </label>;
    const setFinal = !table && !resolved && !final && share !== "zero" && <button type="button" className={styles.link}
      onClick={() => { opening.current = id; keepFinal(id); }}>Set final damage</button>;
    if (display) {
      const was = changed && `was ${vitalsLine(original)}, now ${vitalsLine(m)}`;
      if (!before) {
        const note = [was, concentration.replace(" · ", "")].filter(Boolean).join(" · ");
        const asked = table && !display.common && share !== "zero" && own;
        return (asked || note) && <div key={id} className={player.asked}><span>{name(id)}{note && <small>{note}</small>}</span>{asked}</div>;
      }
      const line = share === "zero" ? "Skipped" : total === undefined || !valid && !table ? ""
        : [after ? `HP ${m.currentHp} → ${after.currentHp}` : `${total} damage`, after && m.tempHp > after.tempHp && `${m.tempHp - after.tempHp} temp`,
          after && base !== undefined && base !== total && `${base} → ${total} damage${review.finalAmount !== undefined ? "" : " by defenses"}`, was].filter(Boolean).join(" · ") + concentration;
      return <div key={id} className={player.portion}>
        <div className={player.recipient}>{name(id)}<small>{line}</small></div>
        {segments}
        {share !== "zero" && !resolved && (own || setFinal)}
      </div>;
    }
    if (!before && !save && rows.length > 1 && !table && !changed && !concentration && !(shown && m.tempHp) && review.finalAmount === undefined) return null;
    return <div key={id} className={styles.target}>
      <div className={styles.targetHead}>
        <strong>{name(id)}</strong>
        {before ? segments : save ? <>{share !== "full" && share !== saved && <span> · {share}</span>}{savedButton(id, share, review)}</>
          : <span> · {share}</span>}
      </div>
      <small>
        {portions && `${portions} · `}
        {after && <span>{base !== undefined && base !== total && `${base} → `}{total} damage
          {review.finalAmount !== undefined ? " (override)" : base !== undefined && base !== total
            ? review.hit.mode === "rolled" && review.hit.facts.status === "known" && sourceNote(review.hit.facts.defenses, review.hit.portions.map(part => part.damageType)) || " (defenses)" : ""}
          {m.tempHp > after.tempHp && ` · ${m.tempHp - after.tempHp} absorbed`} · {after.currentHp} HP
          {concentration}</span>}
      </small>
      {before && setFinal}
      {share !== "zero" && (table || before && !resolved) && own}
    </div>;
  });
  return <fieldset className={styles.hit} disabled={draft.pending}
    onKeyDown={event => {
      if (!before) return;
      if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
      if (event.key === "Escape") {
        event.stopPropagation();
        targets.back();
      }
    }}>
    {!!protectedTargets.length && <p className={styles.help} role="status">
      Fungal Body · Critical hits count as normal hits against {protectedTargets.join(", ")} unless Incapacitated.
      {draft.printed?.mode === "critical" && (protectedTargets.length === rows.length
        ? " Choose Roll again for normal dice." : " Adjust damage by target to enter normal damage for them.")}
    </p>}
    {!before && <>
      {display && !display.common && <details className={player.more}><summary>Damage options</summary>
        <label><input type="checkbox" checked={!!resolved}
          onChange={event => targets.restart({ damage: { resolved: event.target.checked } })} /> Already resolved</label>
      </details>}
      {!display?.common && questions}
      {save && rows.length > 0 && <p className={styles.help}>Mark who saved. Everyone else takes full damage.</p>}
      {outcomes}
      {display ? (rows.length > 1 || !display.common) && <button type="button" ref={adjust} className={player.adjust} onClick={() => setBefore(edits)}>
        {targets.missing.length ? "Review targets" : `Adjust damage${rows.length > 1 ? " by target" : ""}`}</button> : <div className={styles.allocation}>
        <button type="button" ref={adjust} className={styles.link} onClick={() => setBefore(edits)}>
          <FiSliders aria-hidden="true" />Adjust damage{rows.length > 1 && " by target"}</button>
        <small>{[count("half", row => row.share === "half" && row.review.finalAmount === undefined), count("zero", row => row.share === "zero"),
          count("final", row => row.review.finalAmount !== undefined), defended && `${defended} adjusted by defenses`].filter(Boolean).join(" · ")}</small>
      </div>}
    </>}
    {before && (display ? <>
      <p className={player.meta}>{parseAmount(draft.input, true) === null ? "Amount pending" : `${parseAmount(draft.input, true)} damage`} · {rows.length + targets.missing.length === 1 ? "1 target" : `${rows.length + targets.missing.length} targets`}</p>
      {outcomes}
      {notes}
      <div className={player.controls}>
        <button type="button" className={player.cancel} onClick={targets.back}>Back</button>
        <button type="button" ref={done} data-done className={player.primary} disabled={display.blocked} onClick={() => setBefore(undefined)}>Done</button>
      </div>
    </> : <>
      <p className={styles.help}>{byType ? parseAmount(draft.input, true) : draft.input} {resolved ? "already resolved" : "rolled · Choose shares before defenses"}</p>
      {outcomes}
      {notes}
      <div className={styles.bottom}>
        <button type="button" ref={done} data-done className={styles.primary} onClick={() => setBefore(undefined)}>Done</button>
        <button type="button" className={styles.secondary} onClick={targets.back}>Cancel adjustments</button>
      </div>
    </>)}
  </fieldset>;
}
