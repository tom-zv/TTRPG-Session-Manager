import { useState } from "react";
import type { UseResult } from "shared/domain/dnd5e/useRules.js";
import { extraAt, isDerived } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import { dcAt } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { ABILITY_NAMES } from "shared/domain/dnd5e/effects/words.js";
import { stepName, testText } from "shared/domain/dnd5e/useRulesText.js";
import { Button } from "src/components/Button/Button.js";
import { titleCase } from "../Effects/effectText.js";
import { AmountLine, resultLabel, TargetList, TypeSelect } from "./Fields.js";
import { rollD20, saveDice, saveOutcome, savingThrow, signed } from "./saves.js";
import { asksTotal, hasAmount, rolls, totalKey, unique, type RowDraft } from "./useDraft.js";
import type { Form } from "./formState.js";
import { UseRow } from "./UseRow.js";
import s from "./UseAction.module.css";

/** Darts without a test share a line for as long as they are answered alike. */
function linesOf(rows: RowDraft[]): RowDraft[][] {
  const lines = new Map<string, RowDraft[]>();
  for (const row of rows) {
    const { target, results, extra, ready, ticked } = row, key = JSON.stringify([target, results, extra, ready, ticked]);
    lines.set(key, [...lines.get(key) ?? [], row]);
  }
  return [...lines.values()];
}

/** One step of the cast. It draws a part only where the step has it: targets, one roll for all, a test, and what each target gets. */
export function UseStep({ form, step: index }: { form: Form; step: number }) {
  const { rules, use, scale, steps } = form;
  const { targets: who, test, results } = rules.steps[index];
  const rows = use.rows.filter(row => row.step === index);
  const self = who.who === "self", limit = form.limitOf(index);
  const repeat = who.who === "creatures" && !!who.repeat;
  const each = test?.kind === "attack";
  const active = use.active === index;
  const picking = active && (use.picking ?? (!rows.length && !form.isGm));
  const resolved = form.rowsAt(index);
  const lines = repeat && !test ? linesOf(rows) : rows.map(row => [row]);
  const count = repeat ? rows.length : unique(rows.map(row => row.target)).length;
  const owner = form.owner?.kind, spell = form.isSpell;
  const name = stepName(rules.steps[index]);
  const titled = steps.length > 1;
  /** Whoever the use landed on, so nobody is chosen. */
  const derived = isDerived(rules, index), extra = rules.extras?.[extraAt(rules, index)];
  const title = rules.markStep === index ? name : extra ? extra.name : self ? `On the ${owner && owner !== "spell" ? "user" : "caster"}` : steps.length > 1 && test ? name.charAt(0).toUpperCase() + name.slice(1) : repeat && each ? "Attacks" : limit === 1 ? "Target" : "Targets";
  const dc = dcAt(scale, index), attack = each ? form.attackAt(index) : undefined;
  const sent = form.reviewing && form.proposal ? dcAt({ rules, dc: form.proposal.dc }, index) : undefined;
  const dcText = dc !== undefined && `DC ${dc}${sent !== undefined && dc !== sent ? ` now, ${sent} when sent` : ""}`;
  const facts = test && [test.kind === "attack" && form.pick.kind === "creatureAction" ? `${titleCase(test.reach)} attack` : testText(test, owner), test.kind === "save" ? dcText : attack !== undefined && signed(attack)].filter(Boolean).join(" · ");
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const savers = test?.kind === "save" && form.isGm ? rows.flatMap(row => {
    const member = form.memberOf(row.target);
    if (!member) return [];
    const save = savingThrow(member, test.ability, spell, {
      ignoreCover: test.ignoreCover, heightened: row.mark === "heightened" || scale.heightened?.includes(row.target), mode: row.mode,
    });
    const key = JSON.stringify([index, row.target, save.card]), ticked = answers[key] ?? [];
    const choose = (keys: string[]) => setAnswers(current => ({ ...current, [key]: keys }));
    return [{ row, ...save, ticked, choose, dice: save.dice && save.card && saveDice(save.card, ticked, save.dice.keep) }];
  }) : [];
  const markAll = (outcome: "landed" | "resisted") => form.editRows(row => {
    if (row.step !== index || outcome === "landed" && row.mark === "careful") return;
    return { outcome, rolled: undefined };
  });
  /** Results with the same types to choose from are one roll of the spell, so its type is chosen once, beside the first that is asked. */
  const typed = new Set<string>();
  const typeOf = ({ damageTypes: types }: Extract<UseResult, { kind: "damage" }>) => {
    const list = JSON.stringify(types), all = results.flatMap((other, at) => other.kind === "damage" && JSON.stringify(other.damageTypes) === list ? [totalKey(index, at)] : []);
    if (types.length < 2 || typed.has(list)) return undefined;
    typed.add(list);
    return <TypeSelect types={types} value={all.map(key => use.totals[key]?.damageType).find(Boolean)} change={damageType => form.edit({ totals: { ...use.totals,
      ...Object.fromEntries(all.map(key => [key, { text: use.totals[key]?.text ?? "", damageType }])) } })} />;
  };
  const rollable = form.waits ? [] : savers.filter(({ row, dice }) => dice && !form.markOf(row));

  return <section className={s.step} aria-label={titled ? title : "Targets"}>
    {(!self || titled) && <div className={s.heading}>
      <h3>{title} {!self && <span data-over={limit !== null && count > limit || undefined}>{limit === null ? count : `${count} of ${limit}`}</span>}</h3>
      {derived && !count && <span>Whoever this lands on</span>}
      {facts && <span>{facts}</span>}
      {!self && !derived && <Button variant="ghost" size="sm" data-choose aria-expanded={picking} onClick={() => active ? form.edit({ picking: !picking }) : form.activate(index, { picking: true })}>{picking ? "Done" : "Choose"}</Button>}
    </div>}
    {picking && <TargetList form={form} place={index} limit={repeat ? null : limit} />}
    {results.map((result, at) => {
      if (!hasAmount(result)) return null;
      const dice = rolls(result, scale), key = totalKey(index, at), total = use.totals[key];
      const type = result.kind === "damage" && (each || asksTotal(rules.steps[index], at, rows, form.markOf)) && typeOf(result);
      const shared = "shared" in result && !!result.shared;
      if (each || shared && !dice?.count) {
        const given = shared ? resolved.reduce((sum, row) => sum + Number(row.heal ?? row.tempHp?.amount ?? 0), 0) : 0;
        return shared && dice ? <p key={at} className={s.line}>{dice.text} {resultLabel(result)} to share · {dice.max - given < 0 ? `${given - dice.max} too many` : `${dice.max - given} left`}</p>
          : type ? <div key={at} className={s.amount}><strong className={s.identity}>Damage type</strong>{type}</div> : null;
      }
      const half = result.kind === "damage" && !!result.half;
      if (!asksTotal(rules.steps[index], at, rows, form.markOf)) return null;
      if (dice && !dice.count) return type ? <div key={at} className={s.amount}><strong className={s.identity}>{dice.text} damage</strong>{type}</div> : null;
      if ("amount" in result && result.amount === "full") return null;
      return <AmountLine key={at} label={resultLabel(result)} dice={form.waits ? undefined : dice} value={total?.text ?? ""}
        note={[repeat && "each", "amount" in result && result.amount === "byHand" && "entered by hand", half && "half on a success", !half && result.on === "resisted" && (test?.kind === "hp" ? "above the limit" : "on a success")].filter(Boolean).join(" · ") || undefined}
        change={text => form.edit({ totals: { ...use.totals, [key]: { ...total, text } } })}>{type}</AmountLine>;
    })}
    {test?.kind === "save" && (form.isGm ? rows.length > 1 && <div className={s.bulk} data-open={rows.some(row => !form.markOf(row)) || undefined} role="group" aria-label="All targets">
      <Button size="sm" onClick={() => markAll("landed")}>All failed</Button>
      <Button size="sm" onClick={() => markAll("resisted")}>All saved</Button>
      {rollable.length > 0 && <Button size="sm" variant="ghost" onClick={() => {
        const rolled = new Map(rollable.map(({ row, dice }) => [row.target, rollD20(dice!)]));
        form.editRows(row => {
          const die = row.step === index && !row.outcome ? rolled.get(row.target) : undefined;
          return die && { outcome: saveOutcome(die.total, dc), rolled: die };
        });
      }}>Roll {ABILITY_NAMES[test.ability]} for the rest</Button>}
    </div> : <p className={s.line}>The GM records the saves.</p>)}
    {test?.kind === "hp" && !form.isGm && <p className={s.line}>The GM checks the Hit Points.</p>}
    {lines.map((line, at) => {
      const { target } = line[0], mine = lines.filter(([row]) => row.target === target), number = mine.indexOf(line);
      const all = resolved.filter(row => row.target.instanceId === target);
      return <UseRow key={`${target}:${number}`} form={form} rows={line} repeat={repeat} first={number === 0} number={mine.length > 1 ? number + 1 : undefined}
        resolved={resolved[rows.indexOf(line[0])]} told={each ? form.outcome(resolved.slice(at, at + 1)) : number === 0 ? form.outcome(all) : undefined}
        save={savers.find(entry => entry.row === line[0])} />;
    })}
    {form.notes.filter(note => note.step === index && note.instanceId === undefined).map(note => <p key={note.text} className={s.hint}>{note.text}</p>)}
  </section>;
}
