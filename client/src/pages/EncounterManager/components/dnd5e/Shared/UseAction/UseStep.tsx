import { ABILITY_NAMES } from "shared/domain/dnd5e/effects/words.js";
import { MOMENT_NAMES, testText } from "shared/domain/dnd5e/spellCastText.js";
import { reaches } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import { Button } from "src/components/Button/Button.js";
import { titleCase } from "../Effects/effectText.js";
import { AmountLine, resultLabel, TargetList, TypeSelect } from "./Fields.js";
import { rollD20, savingThrow, signed } from "./saves.js";
import { hasAmount, rolls, totalKey, unique } from "./useDraft.js";
import type { Form } from "./formState.js";
import { UseRow } from "./UseRow.js";
import s from "./UseAction.module.css";

/** One step of the cast. It draws a part only where the step has it: targets, one roll for all, a test, and what each target gets. */
export function UseStep({ form, step: index }: { form: Form; step: number }) {
  const { cast, use, scale, steps } = form;
  const { targets: who, test, results, when } = cast.steps[index];
  const rows = use.rows.filter(row => row.step === index);
  const self = who.who === "self", limit = form.limitOf(index);
  const repeat = who.who === "creatures" && !!who.repeat;
  const each = test?.kind === "attack";
  const active = use.active === index;
  const picking = active && (use.picking ?? (!rows.length && !form.isGm));
  const resolved = form.rowsAt(index);
  const outcomeOf = (row: typeof rows[number]) => row.outcome ?? form.hpAnswer(row);
  const count = repeat ? rows.length : unique(rows.map(row => row.target)).length;
  const titled = steps.length > 1 || form.later;
  const title = form.later && when ? MOMENT_NAMES[when.find(moment => moment !== "cast") ?? "cast"] : self ? "On the caster" : repeat && each ? "Attacks" : limit === 1 ? "Target" : "Targets";
  const facts = test && [test.kind === "attack" && form.pick.kind !== "spell" ? `${titleCase(test.reach)} attack` : testText(test), test.kind === "save" ? scale.dc !== undefined && `DC ${scale.dc}` : each && scale.attack !== undefined && signed(scale.attack)].filter(Boolean).join(" · ");
  const savers = test?.kind === "save" && form.isGm ? rows.flatMap(row => {
    const member = form.memberOf(row.target);
    return member ? [{ row, ...savingThrow(member, test.ability) }] : [];
  }) : [];
  const markAll = (outcome: "landed" | "resisted") => form.editRows(row => row.step === index ? { outcome, rolled: undefined } : undefined);
  const rollable = savers.filter(({ row, dice }) => dice && !row.outcome);

  return <section className={s.step} aria-label={titled ? title : "Targets"}>
    {(!self || titled) && <div className={s.heading}>
      <h3>{title} {!self && <span data-over={limit !== null && count > limit || undefined}>{limit === null ? count : `${count} of ${limit}`}</span>}</h3>
      {facts && <span>{facts}</span>}
      {!self && <Button variant="ghost" size="sm" aria-expanded={picking} onClick={() => active ? form.edit({ picking: !picking }) : form.activate(index, { picking: true })}>{picking ? "Done" : "Choose"}</Button>}
    </div>}
    {picking && <TargetList form={form} limit={repeat ? null : limit} />}
    {results.map((result, at) => {
      if (!hasAmount(result)) return null;
      const dice = rolls(result, scale), key = totalKey(index, at), total = use.totals[key];
      const types = result.kind === "damage" && result.damageTypes.length > 1 ? result.damageTypes : undefined;
      const type = types && <TypeSelect types={types} value={total?.damageType} change={damageType => form.edit({ totals: { ...use.totals, [key]: { text: total?.text ?? "", damageType } } })} />;
      const shared = "shared" in result && !!result.shared;
      if (each || shared && !dice?.count) {
        const given = shared ? resolved.reduce((sum, row) => sum + Number(row.heal ?? row.tempHp?.amount ?? 0), 0) : 0;
        return shared && dice ? <p key={at} className={s.line}>{dice.text} {resultLabel(result)} to share · {dice.max - given < 0 ? `${given - dice.max} too many` : `${dice.max - given} left`}</p>
          : type ? <div key={at} className={s.amount}><strong className={s.identity}>Damage type</strong>{type}</div> : null;
      }
      const half = result.kind === "damage" && !!result.half;
      // Once everybody is marked, a roll nobody takes is not asked for.
      if (test && rows.length && rows.every(row => { const outcome = outcomeOf(row); return outcome && !reaches(result, outcome) && !(half && outcome === "resisted") && !row.results?.[at]?.applies; })) return null;
      if (dice && !dice.count) return type ? <div key={at} className={s.amount}><strong className={s.identity}>{dice.text} damage</strong>{type}</div> : null;
      if ("amount" in result && result.amount === "full") return null;
      return <AmountLine key={at} label={resultLabel(result)} dice={dice} value={total?.text ?? ""}
        note={[repeat && "each", half && "half on a success", !half && result.on === "resisted" && (test?.kind === "hp" ? "above the limit" : "on a success")].filter(Boolean).join(" · ") || undefined}
        change={text => form.edit({ totals: { ...use.totals, [key]: { ...total, text } } })}>{type}</AmountLine>;
    })}
    {test?.kind === "save" && (form.isGm ? rows.length > 1 && <div className={s.bulk} data-open={rows.some(row => !row.outcome) || undefined} role="group" aria-label="All targets">
      <Button size="sm" onClick={() => markAll("landed")}>All failed</Button>
      <Button size="sm" onClick={() => markAll("resisted")}>All saved</Button>
      {rollable.length > 0 && <Button size="sm" variant="ghost" onClick={() => {
        const rolled = new Map(rollable.map(({ row, dice }) => [row.target, rollD20(dice!)]));
        form.editRows(row => {
          const die = row.step === index && !row.outcome ? rolled.get(row.target) : undefined;
          return die && { outcome: die.total >= (scale.dc ?? 0) ? "resisted" : "landed", rolled: die.text };
        });
      }}>Roll {ABILITY_NAMES[test.ability]} for the rest</Button>}
    </div> : <p className={s.line}>The GM records the saves.</p>)}
    {test?.kind === "hp" && !form.isGm && <p className={s.line}>The GM checks the Hit Points.</p>}
    {repeat && !test ? unique(rows.map(row => row.target)).map(id => <UseRow key={id} form={form} rows={rows.filter(row => row.target === id)}
      resolved={resolved.filter(row => row.target.instanceId === id)} repeat />)
      : rows.map((row, at) => <UseRow key={`${row.target}:${rows.slice(0, at).filter(other => other.target === row.target).length}`} form={form} rows={[row]} resolved={resolved.slice(at, at + 1)} repeat={repeat}
        number={rows.filter(other => other.target === row.target).length > 1 ? rows.slice(0, at + 1).filter(other => other.target === row.target).length : undefined}
        save={savers.find(entry => entry.row === row)} />)}
    {form.notes.filter(note => note.step === index && note.instanceId === undefined).map(note => <p key={note.text} className={s.hint}>{note.text}</p>)}
  </section>;
}
