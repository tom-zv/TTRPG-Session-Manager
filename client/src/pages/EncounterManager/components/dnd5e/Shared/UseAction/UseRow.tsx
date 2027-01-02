import { useState } from "react";
import { FiMinus, FiPlus, FiSliders } from "react-icons/fi";
import { GiDiceTwentyFacesTwenty } from "react-icons/gi";
import { allows, canMark, gets, type ResolvedRow } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import { conditionText } from "shared/domain/dnd5e/useRulesText.js";
import { dcAt } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { sameJson } from "shared/domain/sameJson.js";
import { ArmorValue } from "src/pages/Compendium/components/ArmorCard/ArmorCard.js";
import { usePcSheet } from "src/pages/Compendium/api/query/usePcSheet.js";
import { Button } from "src/components/Button/Button.js";
import { titleCase } from "../Effects/effectText.js";
import type { Board } from "../Effects/useEffectPicker.js";
import { AmountLine, MARKS, resultLabel, TypeSelect } from "./Fields.js";
import { conditionOptions, conditionPicks, endOptions, type Outcome } from "./outcomes.js";
import { rollNotes, type RollCard } from "shared/domain/dnd5e/rollNumbers.js";
import { evasionText, rollChoice, rollD20, saveOutcome, type D20 } from "./saves.js";
import { lowers } from "shared/domain/encounters/dnd5e/useAction/hits.js";
import { isPcUnarmedStrike } from "shared/domain/encounters/dnd5e/pcUnarmedRules.js";
import { hitAmountText } from "shared/domain/dnd5e/statChange.js";
import { attackText, hitCallText, typeText } from "src/pages/Compendium/components/ArmorCard/HitCard.js";
import { hasAmount, resultOf, rolls, takesExtra, tickedOf, unique, type AmountDraft, type RowDraft } from "./useDraft.js";
import type { Form } from "./formState.js";
import { RollSwitch } from "./RollSwitch.js";
import s from "./UseAction.module.css";

type Own = NonNullable<RowDraft["results"]>[number];

/** A character's features stand on the sheet alone. */
function Evasion({ viewer, member }: { viewer: Board["viewer"]; member: DnD5eEntity }) {
  const { data } = usePcSheet(viewer, member.templateId, { enabled: member.role === "pc" });
  const text = evasionText(member, data?.build.features);
  return text && <span>{text}</span>;
}

/** Which weapon of a character the effect is on. Somebody who may not read that sheet leaves it open, and it is then a line on each of them. */
function WeaponPick({ viewer, member, name, value, change }: { viewer: Board["viewer"]; member?: DnD5eEntity; name: string; value?: string; change: (attack?: string, item?: number) => void }) {
  const { data } = usePcSheet(viewer, member?.templateId ?? null, { enabled: member?.role === "pc" });
  const weapons = data?.calculated.attacks.filter(({ id, roll }) => roll.kind === "attack" && !isPcUnarmedStrike(id)) ?? [];
  return weapons.length === 0 ? null : <label className={s.choices}>Weapon <select aria-label={`Weapon of ${name}`} value={value ?? ""} onChange={({ target: { value } }) =>
    change(value || undefined, data?.inventory.items.find(({ rowId }) => value === `item:${rowId}`)?.itemId)}>
    <option value="">Not said</option>
    {weapons.map(({ id, name: weapon }) => <option key={id} value={id}>{weapon}</option>)}
  </select></label>;
}

/**
 * One target of a step, or one of several attacks on it. Darts without a test share a line, whose changes count for each.
 * `first` of its target, a line also tells what everything on that target does together.
 */
export function UseRow({ form, rows, resolved, told, repeat, first, number, save }: {
  form: Form; rows: RowDraft[]; resolved?: ResolvedRow; told?: Outcome; repeat?: boolean; first: boolean; number?: number; save?: { detail: string; dice?: D20; card?: RollCard; ticked: string[]; choose: (keys: string[]) => void };
}) {
  const { rules, use, scale, isGm } = form;
  const [row] = rows;
  const { test, results } = rules.steps[row.step];
  const [adjusting, setAdjusting] = useState(false);
  const attack = test?.kind === "attack";
  const name = `${form.nameOf(row.target)}${number ? ` ${number}` : ""}`;
  const outcome = form.markOf(row);
  const change = (patch: Partial<RowDraft>) => form.edit({ rows: use.rows.map(entry => rows.includes(entry) ? { ...entry, ...patch } : entry) });
  const own = (at: number, patch: Own) => {
    const next = { ...row.results?.[at], ...patch };
    const all = { ...row.results, [at]: next };
    if (Object.values(next).every(value => value === undefined || value === "")) delete all[at];
    change({ results: Object.keys(all).length ? all : undefined });
  };
  const counts = (at: number) => gets(results[at], outcome, row.results?.[at]?.applies, row.mark);
  const perRow = (at: number) => attack || ("shared" in results[at] && !!results[at].shared);
  /** Has an amount of its own in place of the common one, or with `any` could have. */
  const hasOwn = (at: number, any = false) => counts(at) && hasAmount(results[at]) && !perRow(at) && (any || !!row.results?.[at]?.text);
  const mine = form.use.rows.filter(other => other.step === row.step);
  const same = mine.filter(other => other.target === row.target);
  // Each line of darts has its own count. Attacks are told apart by their marks, so one count is enough.
  const steppable = repeat && (!test || first), counted = test ? same : rows, countName = test ? form.nameOf(row.target) : name;
  /** What takes more than the outcome, by its condition. One tick answers all that rest on the same. */
  const conditions = Map.groupBy(results.flatMap((result, at) => result.if !== undefined && allows(result, outcome) ? [{ result, at }] : []), ({ result }) => result.if!);
  const overruled = results.some((result, at) => result.if === undefined && row.results?.[at]?.applies !== undefined);
  const adjustable = mine.length > 1 || !!test || overruled || results.some(result => result.kind === "damage");
  // Darts and other rows of one step are one hit on their target, so they have one ruling.
  const ruled = attack ? rows : same;
  const hits = form.hitsOn(row);
  const bonus = attack ? form.attackOn(row) : undefined;
  const dice: D20 | undefined = form.waits ? undefined : save?.dice ?? (bonus !== undefined ? { bonus, keep: rollChoice({}, row.mode).keep, dice: hits?.attack.dice } : undefined);
  const marks = rules.marks?.filter(({ mark }) => canMark(rules.steps[row.step], mark, row.target === form.actor.instanceId));
  const changedRoll = row.rolled ? row.rolled.keep !== dice?.keep : attack && outcome && row.mode !== row.outcomeMode;
  const hurts = takesExtra(rules.steps[row.step], outcome);
  const asksWeapon = form.asksWeapon(row);
  const ready = hurts ? form.extrasFor(row) : [], lowered = hurts ? (hits?.damage.counts ?? []).filter(lowers) : [];
  /** What only the table can say, for the attack roll until the outcome is marked and for the damage after it. */
  const untold = form.hitsOn(row, new Set()), ticked = tickedOf(row);
  const calls = [...(attack && !outcome ? untold?.attack.calls ?? [] : []).map(call => ({ ...call, text: hitCallText(call, "to hit") })),
    ...(hurts && (outcome || !test || !form.mayMark(row)) ? untold?.damage.calls ?? [] : []).map(call => ({ ...call, text: hitCallText(call, typeText(call) ?? "damage") }))];
  const changeReady = (key: string, patch: Partial<AmountDraft>) => {
    const { text, damageType, types, result: held } = { ...ready.find(part => part.key === key)!, ...patch };
    const result = resultOf(form.dealsOn(row), damageType) ?? held;
    // While the field is empty nothing but the tick holds its line.
    change({ ready: { ...row.ready, [key]: { text, damageType, result, types } }, ticked: unique([...row.ticked ?? [], key]) });
  };
  /** Taken back by hand, the answer goes with it. */
  const tick = (key: string, on: boolean) => {
    const left = Object.fromEntries(Object.entries(row.ready ?? {}).filter(([other]) => other !== key)), others = (row.ticked ?? []).filter(other => other !== key), now = on ? [...others, key] : others;
    change({ ready: Object.keys(left).length ? left : undefined, ticked: now.length ? now : undefined });
  };
  const extra = hurts ? row.extra ?? [] : [];
  const extraName = (at: number, what = "") => `Extra damage${what}${extra.length > 1 ? ` ${at + 1}` : ""} for ${name}`;
  const notes = first ? form.notes.filter(note => note.step === row.step && note.instanceId === row.target) : [];
  const refused = first && form.refusedAt === row.target ? form.stored.refused : undefined;
  const member = form.memberOf(row.target);
  const sentAc = form.proposal?.seenAc?.[row.target];
  const held = member && form.board.hpDisplay(member) === "exact" ? member.tempHp : 0;
  const replaceable = resolved?.tempHp, ruling = form.rulingOf(row);

  return <div className={s.recipient} role="group" aria-label={name}>
    <div className={s.targetLine}>
      <div className={s.identity}><strong>{name}{!test && rows.length > 1 && ` × ${rows.length}`}</strong>
        {attack && isGm && member && <span>AC <ArmorValue ac={member.ac} card={member.armorCard} />{sentAc !== undefined && sentAc !== member.ac && ` now, ${sentAc} when sent`}</span>}
        {save && <span>{row.mark === "careful" && outcome === "resisted"
          ? `${(rules.marks?.find(entry => entry.mark === "careful")?.name ?? "Careful").replace(/ Spell$/, "").replace(/^Sculpt Spells$/, "Sculpted")} · Saved`
          : save.detail}</span>}
        {row.rolled && <span>{row.rolled.text}</span>}
        {save?.card && <small>{rollNotes(save.card, !save.dice)}</small>}
        {!save && !row.rolled && !outcome && dice && (dice.dice?.length || attack && form.attackAt(row.step) === undefined) ? <span>{attackText(dice.bonus, { dice: [...dice.dice ?? []] })}</span> : null}
        {save && test?.kind === "save" && test.ability === "dex" && results.some(result => result.kind === "damage" && result.half) && member && <Evasion viewer={form.board.viewer} member={member} />}</div>
      {test && form.mayMark(row) && <div className={s.marks} data-open={!outcome || undefined} role="group" aria-label={`Result for ${name}`}>
        {MARKS[test.kind].map(mark => <button key={mark.outcome} type="button" data-mark={mark.outcome} aria-pressed={outcome === mark.outcome}
          onClick={() => change({ outcome: row.outcome === mark.outcome ? undefined : mark.outcome, outcomeMode: row.mode, rolled: undefined })}>{mark.label}</button>)}
      </div>}
      {dice && form.mayMark(row) && <Button variant="ghost" size="sm" iconOnly icon={<GiDiceTwentyFacesTwenty />} aria-label={`Roll d20 for ${name}`} title="Roll d20" onClick={() => {
        const die = rollD20(dice);
        change({ rolled: die, outcomeMode: undefined, outcome: save ? saveOutcome(die.total, dcAt(scale, row.step)) : die.natural === 20 ? "critical" : die.natural === 1 ? "resisted" : undefined });
      }} />}
      {adjustable && <Button variant="ghost" size="sm" iconOnly icon={<FiSliders />} aria-label={`Adjust ${name}`} title="Adjust" aria-expanded={adjusting}
        onClick={() => setAdjusting(!adjusting)} />}
      {steppable && <>
        <Button variant="ghost" size="sm" iconOnly icon={<FiMinus />} aria-label={`One fewer on ${countName}`}
          onClick={() => form.edit({ rows: use.rows.filter(other => other !== counted.at(-1)) })} />
        <Button variant="ghost" size="sm" iconOnly icon={<FiPlus />} aria-label={`One more on ${countName}`} onClick={() => {
          const at = use.rows.indexOf(counted.at(-1)!) + 1;
          form.edit({ rows: use.rows.toSpliced(at, 0, { step: row.step, target: row.target, ...(!test && { results: row.results, extra: row.extra }) }) });
        }} />
      </>}
    </div>
    {(first && !!marks?.length || isGm && (attack || save)) && <div className={s.rollOptions}>
      {first && marks?.map(({ mark, name: option }) => <label className={s.tick} key={mark}>
        <input type="checkbox" aria-label={`${option} for ${name}`} checked={row.mark === mark}
          onChange={({ target: { checked } }) => {
            if (!checked && row.step === rules.markStep) {
              form.edit({ rows: use.rows.filter(entry => entry !== row) });
              return;
            }
            form.editRows(entry => {
              if (entry.target !== row.target) return;
              const next = checked && canMark(rules.steps[entry.step], mark, entry.target === form.actor.instanceId) ? mark : undefined;
              return { mark: next, known: undefined, ...(next === "careful" && { outcome: undefined, rolled: undefined }) };
            });
          }} />{option}</label>)}
      {isGm && (attack || save) && <RollSwitch label={name} mode={row.mode} change={mode => change({ mode })} />}
    </div>}
    {changedRoll && <p className={s.warn} role="status">Roll mode changed. Roll again to use it.</p>}
    {save?.dice && !outcome && save.card?.calls.map(call => call.amount !== undefined && <label key={call.key} className={s.tick}>
      <input type="checkbox" checked={save.ticked.includes(call.key)} onChange={event => save.choose(event.target.checked
        ? [...save.ticked, call.key] : save.ticked.filter(key => key !== call.key))} />{hitCallText(call, "to save")}</label>)}
    {[...conditions].map(([condition, all]) => <label key={condition} className={s.tick}><input type="checkbox" checked={all.every(({ at }) => counts(at))} onChange={event =>
      change({ results: { ...row.results, ...Object.fromEntries(all.map(({ at }) => [at, { ...row.results?.[at], applies: event.target.checked || undefined }])) } })} />{conditionText(all.map(({ result }) => result), rules.effect)}</label>)}
    {calls.map(({ key, text, amount }) => amount === undefined ? <p key={key} className={s.hint}>{text}</p>
      : <label key={key} className={s.tick}><input type="checkbox" checked={ticked.has(key)} onChange={event => tick(key, event.target.checked)} />{text}</label>)}
    {results.map((result, at) => {
      if (!counts(at)) return null;
      if (hasAmount(result) && perRow(at)) {
        const die = rolls(result, scale, outcome === "critical");
        const fixed = attack && die && !die.count || "amount" in result && result.amount === "full";
        return fixed ? null : <AmountLine key={at} label={resultLabel(result)} name={`${resultLabel(result)} for ${name}`} dice={attack && !form.waits ? die : undefined}
          value={row.results?.[at]?.text ?? ""} change={text => own(at, { text })} />;
      }
      if (result.kind !== "end" || result.own) return null;
      const { conditions } = result;
      if (conditions) {
        const options = conditionOptions(form.board, row.target, conditions), moved = form.endsMoved(row);
        const picked = moved ? [] : [...new Set((resolved?.ends ?? []).flatMap(end => end.conditions ?? []))];
        const choose = (next: typeof picked) => own(at, { ends: conditionPicks(form.board, row.target, next) });
        return options.length === 1 && picked.length && !moved && !form.priced ? null : <div key={at} className={s.choices}>
          {moved && <p className={s.warn} role="alert">What this was to end has changed. <Button size="sm" variant="ghost" onClick={() => choose([])}>Choose again</Button></p>}
          {!options.length && <span className={s.hint}>No condition on it to end.</span>}
          {options.map(({ condition, from }) => {
            const checked = picked.includes(condition), names = from.filter(name => !name.toLowerCase().includes(condition));
            return <label key={condition} className={s.tick}><input type={result.one ? "radio" : "checkbox"} checked={checked} onChange={() =>
              choose(result.one ? [condition] : checked ? picked.filter(name => name !== condition) : [...picked, condition])} />End {titleCase(condition)}{names.length > 0 && ` (${names.join(", ")})`}</label>;
          })}
          {options.length > 0 && !picked.length && !form.priced && <span className={s.hint}>Nothing is chosen to end.</span>}
        </div>;
      }
      const options = endOptions(form.board, row.target);
      // What changed since it was picked is not picked any more.
      const picked = (resolved?.ends ?? []).filter(end => options.some(({ pick }) => sameJson(pick, end)));
      const moved = form.endsMoved(row);
      return options.length === 1 && picked.length && !moved ? null : <div key={at} className={s.choices}>
        {moved && <p className={s.warn} role="alert">What this was to end has changed. <Button size="sm" variant="ghost" onClick={() => own(at, { ends: [] })}>Choose again</Button></p>}
        {!options.length && <span className={s.hint}>Nothing on it to end.</span>}
        {options.map(({ pick, name: effect }) => {
          const checked = picked.some(end => sameJson(pick, end));
          return <label key={`${pick.applicationId}:${pick.recipientId}`} className={s.tick}><input type="checkbox" checked={checked} onChange={() =>
            own(at, { ends: checked ? picked.filter(end => !sameJson(pick, end)) : [...picked, pick] })} />End {effect}</label>;
        })}
        {options.length > 0 && !picked.length && <span className={s.hint}>Nothing is chosen to end.</span>}
      </div>;
    })}
    {ready.map(part => <AmountLine key={part.key} label={part.source} name={`${part.source} for ${name}`} value={part.text} change={text => changeReady(part.key, { text })}
      note={[!part.types && (part.damageType ?? part.like) && titleCase(part.damageType ?? part.like!), !part.text && "left out while empty", part.off && "not counted without the damage it was added to"].filter(Boolean).join(" · ") || undefined}
      dice={part.dice && !form.waits ? { ...part.dice, text: `${part.dice.count}d${part.dice.sides}`, flat: 0, min: part.dice.count, max: part.dice.count * part.dice.sides } : undefined}>
      {part.types && <TypeSelect name={`${part.source} type for ${name}`} types={part.types} value={part.damageType} change={damageType => changeReady(part.key, { damageType })} />}
    </AmountLine>)}
    {lowered.map(count => <p key={count.key} className={s.hint}>{count.source}: take {hitAmountText(count.amount)} off the damage.</p>)}
    {asksWeapon && <WeaponPick viewer={form.board.viewer} member={member} name={name} value={row.attack} change={(attack, item) => change({ attack, item })} />}
    {form.answerMoved(row) && <p className={s.warn} role="alert">{test?.kind === "hp" ? "Its Hit Points" : "Its conditions"} changed since this was filled in. Mark it again.</p>}
    {(attack || first) && (told?.ruling || ruling || adjusting && isGm && !!resolved?.damage.length) && <AmountLine label="Final damage" name={`Final damage for ${name}`} note="after your ruling"
      value={ruling} change={text => form.edit({ rows: use.rows.map(entry => ruled.includes(entry) ? { ...entry, ruling: text ? { text } : undefined } : entry) })} />}
    {replaceable && held >= replaceable.amount && held > 0 && <label className={s.tick}><input type="checkbox" checked={replaceable.replace} onChange={event =>
      own(results.findIndex(result => result.kind === "tempHp"), { replace: event.target.checked || undefined })} />Replace the {held} they have</label>}
    {(adjusting || extra.length > 0 || results.some((_, at) => hasOwn(at))) && <div className={s.adjust}>
      {results.map((result, at) => <div key={at}>
        {(adjusting || !!row.results?.[at]?.text) && hasOwn(at, true) && <AmountLine label={`Own ${resultLabel(result).toLowerCase()}`} name={`Own ${resultLabel(result).toLowerCase()} for ${name}`}
          value={row.results?.[at]?.text ?? ""} change={text => own(at, { text })} />}
        {adjusting && result.if === undefined && form.mayOverrule(row, at) && <label className={s.tick}><input type="checkbox" checked={counts(at)} onChange={event => own(at, { applies: event.target.checked })} />{resultLabel(result)} applies</label>}
      </div>)}
      {extra.map((part, at) => <AmountLine key={at} label="Extra damage" name={extraName(at)} value={part.text}
        change={text => change({ extra: extra.map((entry, place) => place === at ? { ...entry, text } : entry) })}>
        <TypeSelect name={extraName(at, " type")} value={part.damageType} none="No type" change={damageType => change({ extra: extra.map((entry, place) => place === at ? { ...entry, damageType } : entry) })} />
      </AmountLine>)}
      {adjusting && takesExtra(rules.steps[row.step], outcome) && <Button variant="ghost" size="sm" icon={<FiPlus />} onClick={() => change({ extra: [...extra, { text: "" }] })}>Extra damage</Button>}
    </div>}
    {told?.text && <p className={s.result}>{told.text}</p>}
    {(refused ?? told?.issue) && <p className={s.warn} role="alert" {...refused && { "data-refused": true, tabIndex: -1 }}>{refused ?? told?.issue}</p>}
    {notes.map(note => <p key={note.text} className={s.hint}>{note.text}</p>)}
  </div>;
}
