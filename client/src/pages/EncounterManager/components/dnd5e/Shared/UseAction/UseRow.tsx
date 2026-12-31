import { useState } from "react";
import { FiMinus, FiPlus, FiSliders } from "react-icons/fi";
import { GiDiceTwentyFacesTwenty } from "react-icons/gi";
import { reaches, type ResolvedRow } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import { Button } from "src/components/Button/Button.js";
import { AmountLine, MARKS, resultLabel, TypeSelect } from "./Fields.js";
import { endOptions } from "./outcomes.js";
import { rollD20, type D20 } from "./saves.js";
import { hasAmount, rolls, type RowDraft } from "./useDraft.js";
import type { Form } from "./formState.js";
import s from "./UseAction.module.css";

type Own = NonNullable<RowDraft["results"]>[number];

/** One target of a step, or one of several attacks on it. Darts without a test share one line, whose changes count for each. */
export function UseRow({ form, rows, resolved, repeat, number, save }: {
  form: Form; rows: RowDraft[]; resolved: ResolvedRow[]; repeat?: boolean; number?: number; save?: { detail: string; dice?: D20 };
}) {
  const { cast, use, scale, isGm } = form;
  const [row] = rows;
  const { test, results } = cast.steps[row.step];
  const [adjusting, setAdjusting] = useState(false);
  const attack = test?.kind === "attack";
  const name = `${form.nameOf(row.target)}${number ? ` ${number}` : ""}`;
  const outcome = row.outcome ?? form.hpAnswer(row);
  const change = (patch: Partial<RowDraft>) => form.edit({ rows: use.rows.map(entry => rows.includes(entry) ? { ...entry, ...patch } : entry) });
  const own = (at: number, patch: Own) => {
    const next = { ...row.results?.[at], ...patch };
    const all = { ...row.results, [at]: next };
    if (Object.values(next).every(value => value === undefined || value === "")) delete all[at];
    change({ results: Object.keys(all).length ? all : undefined });
  };
  const counts = (at: number) => row.results?.[at]?.applies ?? (reaches(results[at], outcome) || (results[at].kind === "damage" && !!results[at].half && outcome === "resisted"));
  const perRow = (at: number) => attack || ("shared" in results[at] && !!results[at].shared);
  const mine = form.use.rows.filter(other => other.step === row.step);
  const firstOfTarget = attack || mine.find(other => other.target === row.target) === row;
  const told = form.outcome(resolved);
  const same = mine.filter(other => other.target === row.target);
  const steppable = repeat && same[0] === row;
  const adjustable = mine.length > 1 || !!test || results.some(result => result.kind === "damage");
  const dice = save?.dice ?? (attack && scale.attack !== undefined ? { bonus: scale.attack } : undefined);
  const extra = row.extra ?? [];
  const notes = firstOfTarget ? form.notes.filter(note => note.step === row.step && note.instanceId === row.target) : [];
  const refused = firstOfTarget && form.refusedAt === row.target ? form.stored.refused : undefined;
  const member = form.memberOf(row.target);
  const held = member && form.board.hpDisplay(member) === "exact" ? member.tempHp : 0;
  const replaceable = resolved.at(0)?.tempHp;

  return <div className={s.recipient} role="group" aria-label={name}>
    <div className={s.targetLine}>
      <div className={s.identity}><strong>{name}{!test && rows.length > 1 && ` × ${rows.length}`}</strong>
        {(row.rolled ?? save?.detail) && <span>{row.rolled ?? save?.detail}</span>}</div>
      {test && form.mayMark(row) && <div className={s.marks} data-open={!outcome || undefined} role="group" aria-label={`Result for ${name}`}>
        {MARKS[test.kind].map(mark => <button key={mark.outcome} type="button" data-mark={mark.outcome} aria-pressed={outcome === mark.outcome}
          onClick={() => change({ outcome: row.outcome === mark.outcome ? undefined : mark.outcome, rolled: undefined })}>{mark.label}</button>)}
      </div>}
      {dice && form.mayMark(row) && <Button variant="ghost" size="sm" iconOnly icon={<GiDiceTwentyFacesTwenty />} aria-label={`Roll d20 for ${name}`} title="Roll d20" onClick={() => {
        const die = rollD20(dice);
        change({ rolled: die.text, outcome: save ? die.total >= (scale.dc ?? 0) ? "resisted" : "landed" : die.natural === 20 ? "critical" : die.natural === 1 ? "resisted" : undefined });
      }} />}
      {adjustable && <Button variant="ghost" size="sm" iconOnly icon={<FiSliders />} aria-label={`Adjust ${name}`} title="Adjust" aria-expanded={adjusting}
        onClick={() => setAdjusting(!adjusting)} />}
      {steppable && <>
        <Button variant="ghost" size="sm" iconOnly icon={<FiMinus />} aria-label={`One fewer on ${form.nameOf(row.target)}`} onClick={() => {
          form.edit({ rows: use.rows.filter(other => other !== same.at(-1)) });
          if (same.length === 1 && use.active === row.step) form.targets.replace(form.targets.ids.filter(id => id !== row.target));
        }} />
        <Button variant="ghost" size="sm" iconOnly icon={<FiPlus />} aria-label={`One more on ${form.nameOf(row.target)}`} onClick={() => {
          const at = use.rows.indexOf(same.at(-1)!) + 1;
          form.edit({ rows: use.rows.toSpliced(at, 0, { step: row.step, target: row.target }) });
        }} />
      </>}
    </div>
    {results.map((result, at) => {
      if (!counts(at)) return null;
      if (hasAmount(result) && perRow(at)) {
        const die = rolls(result, scale, outcome === "critical");
        const fixed = attack && die && !die.count || "amount" in result && result.amount === "full";
        return fixed ? null : <AmountLine key={at} label={resultLabel(result)} name={`${resultLabel(result)} for ${name}`} dice={attack ? die : undefined}
          value={row.results?.[at]?.text ?? ""} change={text => own(at, { text })} />;
      }
      if (result.kind !== "end") return null;
      const options = endOptions(form.board, row.target, result);
      const picked = resolved.at(0)?.ends ?? [];
      return options.length === 1 && picked.length ? null : <div key={at} className={s.choices}>
        {!options.length && <span className={s.hint}>Nothing on it to end.</span>}
        {options.map(({ pick, name: effect }) => {
          const checked = picked.some(end => end.applicationId === pick.applicationId && end.recipientId === pick.recipientId);
          return <label key={`${pick.applicationId}:${pick.recipientId}`} className={s.tick}><input type="checkbox" checked={checked} onChange={() =>
            own(at, { ends: checked ? picked.filter(end => end.applicationId !== pick.applicationId || end.recipientId !== pick.recipientId) : [...picked, pick] })} />End {effect}</label>;
        })}
      </div>;
    })}
    {(told?.ruling || adjusting && isGm && resolved.some(entry => entry.damage.length)) && <AmountLine label="Final damage" name={`Final damage for ${name}`} note="after your ruling"
      value={row.finalDamage ?? ""} change={text => form.edit({ rows: use.rows.map(entry => rows.includes(entry) ? { ...entry, finalDamage: text && (entry === row ? text : "0") || undefined } : entry) })} />}
    {replaceable && held >= replaceable.amount && held > 0 && <label className={s.tick}><input type="checkbox" checked={replaceable.replace} onChange={event =>
      own(results.findIndex(result => result.kind === "tempHp"), { replace: event.target.checked || undefined })} />Replace the {held} they have</label>}
    {adjusting && <div className={s.adjust}>
      {results.map((result, at) => <div key={at}>
        {counts(at) && hasAmount(result) && !perRow(at) && <AmountLine label={`Own ${resultLabel(result).toLowerCase()}`} name={`Own ${resultLabel(result).toLowerCase()} for ${name}`}
          value={row.results?.[at]?.text ?? ""} change={text => own(at, { text })} />}
        {form.mayOverrule(row, at) && <label className={s.tick}><input type="checkbox" checked={counts(at)} onChange={event => own(at, { applies: event.target.checked })} />{resultLabel(result)} applies</label>}
      </div>)}
      {extra.map((part, at) => <AmountLine key={at} label="Extra damage" name={`Extra damage for ${name}`} value={part.text}
        change={text => change({ extra: extra.map((entry, place) => place === at ? { ...entry, text } : entry) })}>
        <TypeSelect name="Extra damage type" value={part.damageType} none="No type" change={damageType => change({ extra: extra.map((entry, place) => place === at ? { ...entry, damageType } : entry) })} />
      </AmountLine>)}
      <Button variant="ghost" size="sm" icon={<FiPlus />} onClick={() => change({ extra: [...extra, { text: "" }] })}>Extra damage</Button>
    </div>}
    {told?.text && firstOfTarget && <p className={s.result}>{told.text}</p>}
    {(refused ?? told?.issue) && <p className={s.warn} role="alert">{refused ?? told?.issue}</p>}
    {notes.map(note => <p key={note.text} className={s.hint}>{note.text}</p>)}
  </div>;
}
