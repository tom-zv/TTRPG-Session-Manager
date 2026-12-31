import { useContext, type KeyboardEvent } from "react";
import { FiCheck, FiSend } from "react-icons/fi";
import { spellEffectText } from "shared/domain/dnd5e/spellCastText.js";
import type { UsePayment } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import { Button } from "src/components/Button/Button.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { AddedResults } from "./AddedResults.js";
import { InDrawer, Panel } from "./Panel.js";
import { useForm, type Form, type FormProps } from "./formState.js";
import { UseStep } from "./UseStep.js";
import s from "./UseAction.module.css";

/** How it is paid and at what level. One choice is told and not asked. */
function Payment({ form }: { form: Form }) {
  const { payment, options, use, scale, reviewing, laterSteps } = form;
  if (payment.kind === "none") return null;
  const index = payment.kind === "cast" ? options.findIndex(option => sameJson(option.casting, payment.casting)) : -1;
  const option = options.at(index < 0 ? options.length : index);
  const pool = payment.kind === "pool" ? form.sheet?.calculated.pools.find(row => row.id === payment.poolId) : undefined;
  const marked = "marked" in payment && !!payment.marked;
  const label = ({ label: name, castLevel, casting, current }: Form["options"][number]) =>
    [casting.kind === "slot" ? `Level ${castLevel} slot` : name, current !== undefined && `${current} left`].filter(Boolean).join(" · ");
  const later = payment.kind === "continues";
  const told = later ? `Continues an earlier cast${scale.level ? ` · level ${payment.castLevel}` : ""}`
    : option ? label(option) : pool ? `${pool.label} · ${pool.current} left` : reviewing && scale.castLevel ? `Level ${scale.castLevel}` : "No way to pay on the sheet";
  // Something has to be spent before it can have been spent for this.
  const spent = option?.capacity !== undefined ? option.current! < option.capacity : !!pool && pool.current < pool.capacity;
  const { pay, paymentIssue, goOn } = form;
  const choosing = !reviewing && (options.length > 1 || laterSteps);
  return <div className={s.cost}>
    {choosing ? <label>{later ? "Uses" : "Pay with"}
      <select aria-label="Pay with" value={later ? "later" : String(index)} onChange={event => pay(event.target.value === "later"
        ? { kind: "continues", castLevel: scale.level } : { kind: "cast", casting: options[Number(event.target.value)].casting })}>
        {index < 0 && !later && <option value="-1" disabled>Choose…</option>}
        {options.map((row, at) => <option key={at} value={at}>{label(row)}</option>)}
        {laterSteps && <option value="later">Continue an earlier cast</option>}
      </select></label> : <strong>{told}</strong>}
    {later && !reviewing && scale.level > 0 && <label>Cast at level
      <select aria-label="Level it was cast at" value={payment.castLevel} onChange={event => pay({ ...payment, castLevel: Number(event.target.value) })}>
        {Array.from({ length: 10 - scale.level }, (_, at) => scale.level + at).map(level => <option key={level}>{level}</option>)}
      </select></label>}
    {(spent || marked) && (reviewing ? marked && <span>Already marked on the sheet</span> : <label className={s.tick}>
      <input type="checkbox" checked={marked} onChange={event =>
        form.edit({ payment: { ...payment as Extract<UsePayment, { kind: "cast" }>, marked: event.target.checked || undefined } })} />Already marked</label>)}
    {use.proposal && !reviewing && marked && <span className={s.hint}>Nothing more is spent.</span>}
    {paymentIssue && <p className={s.warn} role="alert">{paymentIssue} {goOn.map((way, at) => <Button key={at} size="sm" variant="ghost" onClick={() => pay(way.payment)}>{way.label}</Button>)}</p>}
  </div>;
}

/** What stays on them and for how long, and the concentration that it takes. */
function Leaves({ form }: { form: Form }) {
  const { left, choice, scale, ends, use } = form;
  const { conditions, saves, duration } = left ?? {};
  const unchosen = choice?.asked && use.variant === undefined;
  const text = left && duration && spellEffectText({ duration, ...(conditions && { conditions }), ...(saves && { saves }) });
  return <>
    {left && <div className={s.leaves}>
      <span><strong>{unchosen ? "Effect" : left.name}</strong> · {text}</span>
      {choice && <select aria-label="Effect" value={unchosen ? "" : String(choice.variants.findIndex(({ key }) => key === use.variant))}
        onChange={event => form.edit({ variant: choice.variants.find((_, index) => index === Number(event.target.value))?.key ?? null })}>
        {unchosen && <option value="" disabled>Choose…</option>}
        <option value="-1">{scale.name}</option>
        {choice.variants.map(({ key, name }, index) => <option key={key} value={index}>{name}</option>)}
      </select>}
    </div>}
    {scale.concentration && <p className={ends || form.holdMoved ? s.warn : s.hint} role={form.holdMoved ? "alert" : undefined}>
      {form.holdMoved && "Changed since this was filled in · "}{ends ? `Concentration · ends ${ends}` : "Concentration"}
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
  const { targets, actor, use, proposal, reviewing, sending, blocked, pending, steps, bound, isGm } = form;
  const name = bound?.name ?? proposal?.name ?? "Use a spell or ability";
  const above = [memberLabel(actor, isGm), bound && (bound.level ? `Level ${bound.castLevel}` : props.pick.kind === "spell" ? "Cantrip" : undefined)].filter(Boolean).join(" · ");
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
      <div className={s.actions}>
        {proposal ? <Button variant="ghost" onClick={() => reviewing ? form.edit({ returning: true }) : form.withdraw()}>{reviewing ? "Send back" : "Withdraw"}</Button>
          : props.back && !inDrawer && <Button variant="ghost" onClick={props.back}>Back</Button>}
        <Button data-submit variant="primary" disabled={!!blocked || pending} icon={sending ? <FiSend /> : <FiCheck />} onClick={form.submit}>
          {pending ? sending ? "Sending…" : "Applying…" : sending ? proposal ? "Send again" : "Send to GM" : "Apply"}</Button>
      </div>
    </>}>
      {!isGm && proposal?.note && <p role="status" className={s.alert}>GM returned · {proposal.note}</p>}
      <Payment form={form} />
      {steps.map(step => <UseStep key={step} form={form} step={step} />)}
      <Leaves form={form} />
      {general.map(note => <p key={note.text} className={s.hint}>{note.text}</p>)}
      <AddedResults form={form} />
    </Panel>
  </div>;
}
