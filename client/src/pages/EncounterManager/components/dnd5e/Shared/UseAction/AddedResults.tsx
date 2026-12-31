import { FiPlus, FiX } from "react-icons/fi";
import { STANDARD_CONDITIONS } from "shared/domain/dnd5e/effects/conditionRules.js";
import { LIFE_NAMES } from "shared/domain/dnd5e/useRulesText.js";
import { isBareEffect, partOf, variantsOf } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { UseEffect } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import { Button } from "src/components/Button/Button.js";
import { titleCase } from "../Effects/effectText.js";
import { AmountLine, TargetList, TypeSelect } from "./Fields.js";
import { changedEnds, endOptions } from "./outcomes.js";
import { addedSlot, raisesAt, type AddedDraft } from "./useDraft.js";
import type { Form } from "./formState.js";
import s from "./UseAction.module.css";

const KINDS: Record<AddedDraft["kind"], string> = {
  damage: "Damage", heal: "Healing", tempHp: "Temporary HP", effect: "Effect or condition", end: "End an effect", life: "Stabilize, revive or kill",
};
const CONDITIONS = STANDARD_CONDITIONS.filter(name => name !== "exhaustion");
const effectKey = (effect?: UseEffect) => !effect ? "" : effect.kind === "conditions" ? `condition:${effect.conditions[0]}` : `own:${effect.variant ?? ""}`;
const effectAt = (key: string): UseEffect => {
  const [kind, value] = key.split(":");
  return kind === "condition" ? { kind: "conditions", conditions: CONDITIONS.filter(name => name === value) } : { kind: "own", ...(value && { variant: value }) };
};

/** Whatever the data does not say. A use without data is this alone. */
export function AddedResults({ form }: { form: Form }) {
  const { use, targets, board } = form;
  const change = (index: number, patch: Partial<AddedDraft>) => {
    const added = use.added.map((group, at) => at === index ? { ...group, ...patch } : group);
    // Whoever this no longer reaches was not lost, but let go of here.
    if (!raisesAt({ added }, addedSlot(index))) added[index].targets = added[index].targets.filter(id => targets.buried.every(({ instanceId }) => instanceId !== id));
    form.edit({ added });
  };
  const resolved = form.rowsAt(form.addedIndex);
  /** An effect that is only a choice between its parts is not offered by itself. */
  const itself = variantsOf(partOf(form.rules, -1))?.itself ?? true;
  return <>
    {use.added.map((group, index) => {
      const active = use.active === addedSlot(index);
      const picking = active && (use.picking ?? (!group.targets.length && !form.isGm));
      const own = form.owner && form.rules.effect;
      const number = use.added.length > 1 ? ` ${index + 1}` : "";
      const standing = (group.ends ?? []).filter(({ target, ...end }) => !changedEnds(board, target, [end]));
      return <section key={index} className={s.step} aria-label={`Added result${number}`}>
        <div className={s.heading}>
          <select aria-label={`Kind of added result${number}`} value={group.kind} onChange={event =>
            change(index, { kind: event.target.value as AddedDraft["kind"], text: "", full: undefined, becomes: undefined, effect: undefined, ends: undefined, damageType: undefined, rulings: undefined })}>
            {Object.entries(KINDS).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
          </select>
          <Button variant="ghost" size="sm" data-choose aria-expanded={picking} onClick={() => active ? form.edit({ picking: !picking }) : form.activate(addedSlot(index), { picking: true })}>{picking ? "Done" : "Choose"}</Button>
          <Button variant="ghost" size="sm" iconOnly icon={<FiX />} aria-label={`Remove added result${number}`} onClick={() => form.removeAdded(index)} />
        </div>
        {picking && <TargetList form={form} place={addedSlot(index)} />}
        {(group.kind === "damage" || group.kind === "tempHp" || group.kind === "heal" && !group.full) && <AmountLine label={KINDS[group.kind]} name={`Added ${KINDS[group.kind].toLowerCase()}${number}`}
          note={group.targets.length > 1 ? "each" : undefined} value={group.text} change={text => change(index, { text })}>
          {group.kind === "damage" && <TypeSelect name={`Added damage type${number}`} value={group.damageType} none="No type" change={damageType => change(index, { damageType })} />}
        </AmountLine>}
        {group.kind === "heal" && <label className={s.tick}><input type="checkbox" checked={!!group.full} onChange={event => change(index, { full: event.target.checked || undefined })} />All Hit Points</label>}
        {group.kind === "life" && <div className={s.line}><select aria-label="What becomes of them" value={group.becomes ?? ""} onChange={event => change(index, { becomes: event.target.value as AddedDraft["becomes"] })}>
          <option value="" disabled>Choose…</option>
          {Object.entries(LIFE_NAMES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></div>}
        {group.kind === "effect" && <div className={s.line}><select aria-label="Effect or condition" value={group.effect && isBareEffect(form.rules, group.effect) ? "" : effectKey(group.effect)} onChange={event => change(index, { effect: effectAt(event.target.value) })}>
          <option value="" disabled>Choose…</option>
          {own && [...itself ? [{ key: "", name: form.owner!.name }] : [], ...own.variants ?? []].map(({ key, name }) => <option key={key} value={`own:${key}`}>{name}</option>)}
          {CONDITIONS.map(name => <option key={name} value={`condition:${name}`}>{titleCase(name)}</option>)}
        </select></div>}
        {standing.length < (group.ends?.length ?? 0) && <p className={s.warn} role="alert">What this was to end has changed. <Button size="sm" variant="ghost" onClick={() => change(index, { ends: standing })}>Choose again</Button></p>}
        {group.kind === "end" && <div className={s.choices}>{group.targets.flatMap(target => {
          const options = endOptions(board, target);
          return options.length ? options.map(({ pick, name }) => {
            const same = ({ target: _, ...end }: typeof pick & { target: number }) => sameJson(end, pick);
            const checked = !!group.ends?.some(same);
            return <label key={`${pick.applicationId}:${pick.recipientId}`} className={s.tick}><input type="checkbox" checked={checked} onChange={() =>
              change(index, { ends: checked ? standing.filter(end => !same(end)) : [...standing, { ...pick, target }] })} />{name} on {form.nameOf(target)}</label>;
          }) : [<span key={target} className={s.hint}>{form.nameOf(target)} has no effect to end.</span>];
        })}</div>}
        {!group.targets.length ? !picking && <p className={s.hint}>Choose targets on the board or here.</p> : <ul className={s.added}>{group.targets.map(id => {
          // Everything added for one creature lands together, so it is told once.
          const told = form.outcome(resolved.filter(row => row.target.instanceId === id));
          const last = use.added.findLastIndex(other => other.targets.includes(id)) === index;
          const ruling = form.addedTo(index, id)?.ruling;
          return <li key={id}><strong>{form.nameOf(id)}</strong>{last && told?.text && <span className={s.result}>{told.text}</span>}{last && told?.issue && <span className={s.warn} role="alert">{told.issue}</span>}
            {group.kind === "damage" && ruling !== undefined && (told?.ruling || ruling) && <AmountLine label="Final damage" name={`Final added damage${number} for ${form.nameOf(id)}`} note="after your ruling"
              value={ruling} change={text => { const others = Object.fromEntries(Object.entries(group.rulings ?? {}).filter(([key]) => Number(key) !== id)); change(index, { rulings: text ? { ...others, [id]: { text } } : others }); }} />}</li>;
        })}</ul>}
      </section>;
    })}
    <Button variant="ghost" size="sm" className={s.add} icon={<FiPlus />} onClick={() =>
      form.activate(addedSlot(use.added.length), { added: [...use.added, { kind: "damage", text: "", targets: [] }], picking: undefined })}>Add result</Button>
  </>;
}
