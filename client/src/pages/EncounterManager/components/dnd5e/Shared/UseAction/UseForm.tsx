import { CastTicks, optionCost } from "src/pages/Compendium/components/pcSheet/play/CastTicks.js";
import { rulesOf } from "shared/domain/dnd5e/effects/spec.js";
import { Fragment, useContext, type KeyboardEvent } from "react";
import { FiCheck, FiSend } from "react-icons/fi";
import { lastingText, momentName } from "shared/domain/dnd5e/useRulesText.js";
import { spendLabel, TURN_KINDS } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { NUMBER_NAMES } from "shared/domain/encounters/dnd5e/useAction/creatureSpells.js";
import { isUnchosen, variantsOf } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { UsePayment } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { Button } from "src/components/Button/Button.js";
import { titleCase } from "../Effects/effectText.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { AddedResults } from "./AddedResults.js";
import { InDrawer, Panel } from "./Panel.js";
import { samePayer, useForm, type Form, type FormProps } from "./formState.js";
import { UseStep } from "./UseStep.js";
import s from "./UseAction.module.css";

/** How it is paid and at what level. One choice is told and not asked. */
function Payment({ form }: { form: Form }) {
  const { payment, options, use, scale, reviewing, pick } = form;
  if (pick.kind === "laterStep") return <><strong>{momentName(pick.moment, form.owner?.kind)}</strong><span className={s.hint}>No {form.owner && form.owner.kind !== "spell" ? "use" : "slot"} is spent.</span></>;
  if (payment.kind === "none" && pick.kind !== "spell" || payment.kind === "item" && !form.itemPrice) return null;
  const sheet = pick.kind === "spell" || payment.kind === "pool";
  const index = options.findIndex(option => samePayer(option.payment, payment));
  const option = options.at(index < 0 ? options.length : index);
  const pool = payment.kind === "pool" ? form.sheet?.calculated.pools.find(row => row.id === payment.poolId) : undefined;
  const marked = "marked" in payment && !!payment.marked;
  // The sheet names a slot of Pact Magic by its kind and level. It comes back sooner than another of that level.
  const ordinary = (id: string) => form.sheet?.calculated.pools.find(row => row.id === id)?.kind !== "pact";
  const label = ({ label: name, castLevel, payment: by, current }: Form["options"][number]) =>
    [by.kind === "cast" && by.casting.kind === "slot" && ordinary(by.casting.poolId) ? `Level ${castLevel} slot` : name, current !== undefined && `${current} left`].filter(Boolean).join(" · ");
  const { command } = scale;
  const several = command?.kind === "spendPool" && command.amount > 1 ? `${command.amount} of ` : "";
  const told = option ? label(option) : payment.kind === "item" ? form.itemPrice?.text : pool ? `${several}${pool.label} · ${pool.current} left` : reviewing && scale.castLevel ? `Level ${scale.castLevel}` : sheet ? "No way to pay on the sheet" : "No way to pay on the stat block";
  // Something has to be spent before it can have been spent for this.
  const spent = form.castOptions?.choices.some(row => row.payers.some(payer => payer.spent)) || (option?.capacity !== undefined ? option.current! < option.capacity : payment.kind === "item" ? !!form.itemPrice?.spent : !!pool && pool.current < pool.capacity);
  const { pay, paymentIssue } = form;
  // A payment that no longer counts is chosen anew, also where one way to pay is left.
  const choosing = !reviewing && (options.length > 1 || index < 0 && options.length > 0);
  return <>
    {choosing ? <label>Pay with
      <select aria-label="Pay with" value={String(index)} onChange={event => { const next = options[Number(event.target.value)].payment; pay(payment.kind === "cast" && next.kind === "cast" ? { ...next, artificer: payment.artificer } : next); }}>
        {index < 0 && <option value="-1" disabled>Choose…</option>}
        {options.map((row, at) => <option key={at} value={at}>{label(row)}</option>)}
      </select></label> : <strong>{told}</strong>}
    {(spent || marked) && (reviewing ? marked && <span>Already marked{sheet && " on the sheet"}</span> : <label className={s.tick}>
      <input type="checkbox" checked={marked} onChange={event =>
        form.edit({ payment: { ...payment as Extract<UsePayment, { kind: "cast" }>, artificer: undefined, marked: event.target.checked || undefined } })} />Already marked</label>)}
    {form.focus?.choices && !reviewing && <label className={s.focus}>Spellcasting focus in hand
      <select value={form.focus.focus} onChange={event => form.edit({ payment: { ...payment as Extract<UsePayment, { kind: "cast" }>, artificer: { focus: event.target.value } } })}>
        {form.focus.choices.map(row => <option key={row.key} value={row.key}>{row.label}</option>)}
      </select></label>}
    {form.focus?.hints.map(hint => <span key={hint} className={`${s.hint} ${s.focus}`}>{hint}</span>)}
    {use.proposal && !reviewing && marked && <span className={s.hint}>Nothing more is spent.</span>}
    {paymentIssue && <p className={s.warn} role="alert">{paymentIssue} {!form.refusal && <Button size="sm" variant="ghost" onClick={() => pay(payment)}>Go on with this</Button>}</p>}
  </>;
}

/** The numbers that the rolls rest on and the stat block does not print. */
function Given({ form: { scale: { asks }, use: { given }, give } }: { form: Form }) {
  return asks && <div className={s.cost} role="group" aria-label="Not on the stat block">
    {asks.map(({ key, required }) => <label key={key}>{NUMBER_NAMES[key][0].toUpperCase() + NUMBER_NAMES[key].slice(1)}
      <input inputMode="numeric" size={4} data-amount placeholder={required ? "Needed" : "Optional"} value={given?.[key] ?? ""}
        onChange={event => give(key, event.target.value)} /></label>)}
    <span className={s.hint}>Not on the stat block</span>
  </div>;
}

/** The numbers that its effect rests on and somebody rolls or decides. */
function Typed({ form: { scale: { asksFor }, use: { typed }, edit } }: { form: Form }) {
  return asksFor && <div className={s.cost} role="group" aria-label="For its effect">
    {asksFor.map(ask => <label key={ask}>{ask[0].toUpperCase() + ask.slice(1)}
      <input inputMode="numeric" size={4} data-amount placeholder="Optional" value={typed?.[ask] ?? ""}
        onChange={event => edit({ typed: { ...typed, [ask]: event.target.value } })} /></label>)}
    <span className={s.hint}>Left empty, the table adds it by hand</span>
  </div>;
}

/** What can be done along with it, and with an effect of its own which part of that. */
function Extras({ form }: { form: Form }) {
  const { extras, rules, reviewing, chooseExtra } = form;
  if (reviewing) return rules.extras && <p className={s.line}>With {rules.extras.map(({ name }) => name).join(" and ")}</p>;
  return extras.length > 0 && <div className={s.cost} role="group" aria-label="Goes with it">
    {extras.map(({ held, chosen, ...extra }) => {
      const choice = chosen && variantsOf({ steps: held.use.steps, effect: held.use.effect }), { name } = held.use;
      return <Fragment key={`${extra.featureId}:${extra.use}`}>
        <label className={s.tick}><input type="checkbox" checked={!!chosen} onChange={event => chooseExtra(extra, event.target.checked ? {} : undefined)} />With {name}</label>
        {choice && <select aria-label={name} value={isUnchosen(choice, chosen.variant) ? "" : String(choice.variants.findIndex(({ key }) => key === chosen.variant))}
          onChange={event => chooseExtra(extra, { variant: choice.variants.at(Number(event.target.value))?.key })}>
          {choice.asked ? <option value="" disabled>Choose…</option> : <option value="-1">{name}</option>}
          {choice.variants.map(({ key, name: part }, index) => <option key={key} value={index}>{part}</option>)}
        </select>}
      </Fragment>;
    })}
  </div>;
}

/** What it marks as spent this turn. What is printed is chosen already. */
function Takes({ form: { takes, refusal, edit } }: { form: Form }) {
  return !refusal && <label>Takes
    <select aria-label="Takes" value={takes ?? ""} onChange={event => edit({ spends: TURN_KINDS.find(kind => kind === event.target.value) ?? null })}>
      {TURN_KINDS.map(kind => <option key={kind} value={kind}>{spendLabel(kind)}</option>)}
      <option value="">Nothing</option>
    </select></label>;
}

/** What stays on them and for how long, and the concentration that it takes. */
function Leaves({ form }: { form: Form }) {
  const { left, choice, scale, ends, use } = form;
  const unchosen = isUnchosen(choice, use.variant);
  return <>
    {left.map(effect => <div key={effect.name} className={s.leaves}>
      <span><strong>{unchosen ? "Effect" : effect.name}</strong> · {effect.duration && lastingText({ ...rulesOf(effect), duration: effect.duration }, form.owner?.kind)}</span>
      {choice && <select aria-label="Effect" value={unchosen ? "" : String(choice.variants.findIndex(({ key }) => key === use.variant))}
        onChange={event => form.edit({ variant: choice.variants.find((_, index) => index === Number(event.target.value))?.key ?? null })}>
        {unchosen && <option value="" disabled>Choose…</option>}
        {choice.itself && <option value="-1">{scale.name}</option>}
        {choice.variants.map(({ key, name }, index) => <option key={key} value={index}>{name}</option>)}
      </select>}
    </div>)}
    {form.endsEarlier && <p className={s.hint}>{form.endsEarlier}</p>}
    {(scale.concentration || ends || form.holdMoved) && <p className={ends || form.holdMoved ? s.warn : s.hint} role={form.holdMoved ? "alert" : undefined}>
      {form.holdMoved && "Changed since this was filled in · "}{[scale.concentration && "Concentration", ends && `ends ${ends}`].filter(Boolean).join(" · ")}
      {form.holdMoved && <> <Button size="sm" variant="ghost" onClick={form.confirmHold}>Go on with this</Button></>}</p>}
  </>;
}

/** Enter goes to the next amount that is still empty, then to a mark that is missing, and then to the button that ends the form. */
function nextAmount(event: KeyboardEvent<HTMLElement>) {
  const field = event.target;
  if (event.key !== "Enter" || !(field instanceof HTMLInputElement) || !("amount" in field.dataset)) return;
  event.preventDefault();
  if (event.repeat) return;
  const fields = [...event.currentTarget.querySelectorAll<HTMLInputElement>("input[data-amount]")];
  const at = fields.indexOf(field);
  const next = [...fields.slice(at + 1), ...fields.slice(0, at)].find(input => !input.value);
  (next ?? event.currentTarget.querySelector<HTMLButtonElement>("[data-open] button, button[data-submit]:enabled"))?.focus();
}

/** One form for every use. It asks for what the cast's steps have, and for nothing else. */
export function UseForm(props: FormProps & { back?: () => void }) {
  const form = useForm(props);
  // The drawer closes, Cancel starts over, and a third way out would be one too many.
  const inDrawer = useContext(InDrawer);
  const { targets, actor, use, proposal, reviewing, sending, blocked, pending, steps, bound, isGm, spent } = form;
  const name = bound?.owner?.kind === "spell" ? titleCase(bound.name) : bound?.name ?? proposal?.name ?? "Use a spell or ability";
  const above = [memberLabel(actor, isGm), bound && (bound.level ? `Level ${bound.castLevel}` : bound.owner?.kind === "spell" ? "Cantrip" : undefined)].filter(Boolean).join(" · ");
  const aside = !targets.held && !use.returning && <Button variant="ghost" size="sm" onClick={() => targets.dismiss(undefined, true)}>Set aside</Button>;
  if (reviewing && use.returning) return <Panel title={`Return ${name}`} above={above} close={targets.cancel} footer={<div className={s.actions}>
    <Button variant="ghost" onClick={() => form.edit({ returning: undefined })}>Back</Button>
    <Button variant="primary" onClick={form.sendBack}>Return to player</Button></div>}>
    <label className={s.note}>What should the player change?
      <textarea maxLength={500} rows={3} value={use.note ?? ""} placeholder="Optional note to the player" onChange={event => form.edit({ note: event.target.value })} />
      <small>Only this note goes back. Your results stay private.</small></label>
    {form.problem && <p role="alert" className={s.warn}>{form.problem}</p>}
  </Panel>;
  const general = form.notes.filter(note => note.step === undefined);
  // A refusal that names a target is told at that target.
  const { problem } = form;
  return <div className={s.editor} onKeyDown={nextAmount}>
    <Panel title={name} above={above} close={targets.cancel} aside={aside} footer={<>
      {(problem ?? blocked) && <p role={problem ? "alert" : "status"} className={problem ? s.warn : undefined} {...problem && { "data-refused": true, tabIndex: -1 }}>{problem ?? blocked}</p>}
      {spent && <p role="status" className={s.warn}>{spent}</p>}
      {form.unmet.map(text => <p key={text} className={s.hint}>{text}</p>)}
      {form.bound?.options && <p aria-live="polite">{form.castOptions?.marked ? "Already marked" : [
        form.castOptions?.payment.kind === "slot" && `Level ${form.paidLevel} slot`, optionCost(form.bound.options),
        form.takes && (form.takes === "bonus" ? "Bonus Action" : spendLabel(form.takes)),
      ].filter(Boolean).join(" · ")}</p>}
      <div className={s.actions}>
        {proposal ? <Button variant="ghost" onClick={() => reviewing ? form.edit({ returning: true }) : form.withdraw()}>{reviewing ? "Send back" : "Withdraw"}</Button>
          : props.back && !inDrawer && <Button variant="ghost" onClick={props.back}>Back</Button>}
        <Button data-submit variant="primary" disabled={!!blocked || pending} icon={sending ? <FiSend /> : <FiCheck />} onClick={form.submit}>
          {pending ? sending ? "Sending…" : "Applying…" : sending ? spent ? "Send anyway" : proposal ? "Send again" : "Send to GM" : spent ? "Use anyway" : "Apply"}</Button>
      </div>
    </>}>
      {!isGm && proposal?.note && <p role="status" className={s.alert}>GM returned · {proposal.note}</p>}
      {form.late && <p role="status" className={s.alert}>{form.late}</p>}
      <div className={s.cost}><Payment form={form} /><Takes form={form} />{form.price && <output className={s.price}>{form.price}</output>}</div>
      {form.castOptions && <CastTicks {...form.castOptions} readOnly={reviewing} change={form.tick} />}
      {form.quickWarning && <p role="status" className={s.warn}>{form.quickWarning}</p>}
      <Given form={form} />
      <Typed form={form} />
      {form.scale.remark && <p className={s.hint}>Stat block: {form.scale.remark}</p>}
      <Extras form={form} />
      {form.stored.lost && <p role="alert" className={s.warn}>What goes with this changed since it was filled in. Check it again.</p>}
      {form.rules.note && <p className={s.hint}>{form.rules.note}</p>}
      {steps.map(step => <UseStep key={step} form={form} step={step} />)}
      <Leaves form={form} />
      {general.map(note => <p key={note.text} className={s.hint}>{note.text}</p>)}
      <AddedResults form={form} />
    </Panel>
  </div>;
}
