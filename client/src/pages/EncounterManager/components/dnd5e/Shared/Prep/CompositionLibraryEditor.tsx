import { useState, type RefObject } from "react";
import { useUnsavedDraft } from "./useUnsavedDraft.js";
import type { CompositionDefinition, CompositionMember, EncounterComposition, StartingEffect } from "shared/DTO/encounterLibrary.js";
import { effectKey, type EffectOffer } from "shared/DTO/effects/library.js";
import type { EffectOverrides, EffectRules } from "shared/DTO/effects/types.js";
import { offeredPreset } from "shared/domain/dnd5e/spellEffect.js";
import { leaveOut, omissionsOf } from "shared/domain/encounters/dnd5e/combat/composition.js";
import { Button } from "src/components/Button/Button.js";
import { TrackingFields } from "src/pages/Compendium/components/effects/TrackingFields.js";
import type { LibraryWrite } from "src/pages/EncounterManager/api/dnd5e/encounters/libraryApi.js";
import { timeText } from "../../LiveEncounter/Console/scheduleText.js";
import { CastLevel } from "../Effects/CastLevel.js";
import { choiceOf, findOffer, useEntryCheck, validateEffects } from "./CompositionLibraryCheck.js";
import { labelsOf, OmissionReview, useOmissionAnswers } from "./CompositionLibraryEntry.js";
import styles from "./CompositionLibrary.module.css";

/** The option for the effect without a variant. No key is empty. */
const ITSELF = "itself:";

interface Member { key: string; label: string }

interface EditorProps {
  mode: "edit" | "duplicate";
  row: EncounterComposition;
  campaignId: number;
  userId: number;
  /** Another edit was saved first, so this draft can only become a new entry. */
  fork: boolean;
  disabled: boolean;
  save: (command: LibraryWrite) => Promise<void>;
  /** Set while the draft differs from what the editor opened with. */
  unsaved: RefObject<boolean>;
}

/** Everything one entry holds, for an edit or a copy of it. */
export function EntryEditor({ mode, row, campaignId, userId, fork, disabled, save, unsaved }: EditorProps) {
  const [name, setName] = useState(row.name + (mode === "duplicate" ? " copy" : ""));
  const [destination, setDestination] = useState(row.campaignId);
  const [members, setMembers] = useState(row.members);
  const [groups, setGroups] = useState(row.groups ?? []);
  const [effects, setEffects] = useState(row.effects ?? []);
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState("");
  useUnsavedDraft(unsaved, [name, destination, members, groups, effects, [...leftOut].sort()]);
  const readonly = mode === "duplicate";
  const staying = members.filter(member => !leftOut.has(member.key));
  const check = useEntryCheck({ campaignId, userId, destination, members: staying, groups, effects, picking: !readonly && effects.length > 0 });
  const labels = labelsOf(members);
  const label = (key: string) => labels.get(key) ?? "a combatant who is not included";
  const parts = { members, groups, effects, reminders: row.reminders };
  const omissions = omissionsOf(parts, leftOut);
  const { answers, answer } = useOmissionAnswers(omissions);
  const kept = leaveOut(parts, leftOut, answers);
  const options: Member[] = staying.map(({ key }) => ({ key, label: label(key) }));

  async function submit() {
    setError("");
    if (disabled || !check.ready || !kept) return;
    if (!kept.members.length) return setError("Keep at least one member.");
    const issue = validateEffects(kept.effects ?? [], new Set(kept.members.map(member => member.key)), check.presets);
    if (issue) return setError(issue);
    try {
      if (mode === "duplicate") {
        return await save({ action: "duplicate", campaignId: row.campaignId, id: row.id,
          input: { revision: row.revision, name: name.trim(), destinationCampaignId: destination } });
      }
      const next = { members: leftOut.size ? kept.members : members, groups: leftOut.size ? kept.groups ?? [] : groups,
        effects: leftOut.size ? kept.effects ?? [] : effects };
      if (fork) {
        return await save({ action: "create", campaignId: row.campaignId, input: { kind: row.kind, name: name.trim(), tags: row.tags, ...next,
          ...(kept.reminders?.length && { reminders: kept.reminders }) } });
      }
      const patch: Partial<CompositionDefinition> = {};
      if (name.trim() !== row.name) patch.name = name.trim();
      if (next.members !== row.members) patch.members = next.members;
      if (next.groups !== row.groups && (row.groups || next.groups.length)) patch.groups = next.groups;
      if (next.effects !== row.effects && (row.effects || next.effects.length)) patch.effects = next.effects;
      if (leftOut.size && row.reminders) patch.reminders = kept.reminders ?? [];
      if (!Object.keys(patch).length) return setError("No changes to save.");
      await save({ action: "edit", campaignId: row.campaignId, id: row.id, input: { revision: row.revision, patch } });
    } catch {
      // A source may have changed while this draft was open.
      check.retry();
    }
  }

  return <form className={styles.editor} onSubmit={event => { event.preventDefault(); void submit(); }}>
    <fieldset className={styles.stack} disabled={disabled}>
      <div className={styles.row}>
        <label>Library name · GM only<input required maxLength={128} value={name} onChange={event => setName(event.target.value)} /></label>
        {mode === "duplicate" && <label>Destination<select value={destination ?? ""} onChange={event => setDestination(Number(event.target.value) || null)}>
          <option value={campaignId}>This campaign</option><option value="">Global</option>
        </select></label>}
        <small>#{row.id} · revision {row.revision}</small>
      </div>
      {check.loading && <p>Checking references…</p>}
      {check.failed && <p role="alert">Could not check references. <Button onClick={check.retry}>Retry</Button></p>}
      {members.map((member, index) => {
        const out = leftOut.has(member.key);
        const toggle = !readonly && <Button size="sm" variant={out ? "secondary" : "ghost"} aria-label={`${out ? "Keep" : "Leave out"} ${label(member.key)}`}
          onClick={() => setLeftOut(new Set(out ? [...leftOut].filter(key => key !== member.key) : [...leftOut, member.key]))}>{out ? "Keep" : "Leave out"}</Button>;
        if (out) return <div key={member.key} className={styles.card}>
          <div className={styles.cardHead}><strong>{index + 1} · {label(member.key)}</strong><span>Left out when you save</span>{toggle}</div>
        </div>;
        const { current, group, canRollHp, canRollTurn, issue } = check.choices[staying.indexOf(member)];
        const change = (patch: Partial<CompositionMember>) => setMembers(members.map(item => item === member ? { ...item, ...patch } : item));
        const isPc = member.role === "pc";
        const extra = member.extraTurn;
        return <div key={member.key} className={styles.card}>
          <div className={styles.cardHead}>
            <strong>{index + 1} · {member.templateName} ({member.role}) {group && "· " + group.name + (group.rollerKey === member.key ? " · roller" : "")}</strong>{toggle}
          </div>
          {!check.loading && (!current ? <p role="alert">Template unavailable.</p>
            : (current.role !== member.role || current.name !== member.templateName) && <p>Now {current.name} ({current.role}){" "}
              {!readonly && <Button onClick={() => change({ templateName: current.name, role: current.role, hp: current.role === "pc" ? undefined : member.hp })}>Accept current template</Button>}
            </p>)}
          {!check.loading && issue && <p role="alert">{issue}</p>}
          {readonly ? <span>{member.displayName || "Automatic name"} {member.privateLabel} · {member.affiliation ?? "enemy"}
            {" · "}{member.inReserve ? "Reserve" : "Active"}{member.hidden && " · Hidden"} · HP {isPc ? "carry" : member.hp ?? "average"}
            {" · Initiative "}{group?.initiative ?? member.initiative ?? "unset"}{extra && ` · Second turn ${extra.initiative ?? "unset"}`}</span>
            : <>
              <div className={styles.row}>
                <label>Public name<input placeholder="Automatic" value={member.displayName ?? ""} onChange={event => change({ displayName: event.target.value || undefined })} /></label>
                <label>Private label<input value={member.privateLabel ?? ""} onChange={event => change({ privateLabel: event.target.value || undefined })} /></label>
                <label><input type="checkbox" checked={!!member.hidden} onChange={event => change({ hidden: event.target.checked })} /> Hidden</label>
                <label><input type="checkbox" checked={!!member.inReserve} onChange={event => setMembers(members.map(item =>
                  item === member || (group && item.groupKey === group.key) ? { ...item, inReserve: event.target.checked } : item))} />
                  {group ? "Reserve group" : "Reserve"}</label>
              </div>
              <div className={styles.row}>
                {!isPc && <Policy rollable={!!canRollHp} label="HP" value={member.hp} change={hp => change({ hp })} />}
                {group ? group.rollerKey === member.key && <Policy rollable={canRollTurn} label="Group initiative" value={group.initiative}
                  change={value => setGroups(groups.map(entry => entry === group ? { ...entry, initiative: value } : entry))} />
                  // The table enters a player's total. Only an older entry can still hold one.
                  : (!isPc || member.initiative !== undefined) && <Policy rollable={canRollTurn} label="Initiative" value={member.initiative} change={value => change({ initiative: value })} />}
                {extra && (isPc ? <span>Second turn</span> : <Policy label="Second turn" value={extra.initiative}
                  change={value => change({ extraTurn: typeof value === "number" ? { initiative: value } : {} })} />)}
              </div>
            </>}
        </div>;
      })}
      <OmissionReview {...{ omissions, answers, answer, label, members, effectName: check.effectName }} />
      <strong>Starting effects</strong>
      {effects.map((effect, index) => <EffectEditor key={index} effect={effect} members={options} presets={check.presets}
        readonly={readonly} change={next => setEffects(effects.map(item => item === effect ? next : item))}
        remove={() => setEffects(effects.filter(item => item !== effect))} />)}
      <PickerStatus picker={check.picker} />
      {!readonly && <Button onClick={() => setEffects([...effects, { type: "manual", name: "", source: "manual", targets: [] }])}>
        Add starting effect
      </Button>}
      {!!row.reminders?.length && <><strong>Planned GM reminders</strong>
        {row.reminders.map((reminder, index) => <p key={index}>{timeText(reminder.round, reminder)} · {reminder.text}
          {reminder.link && ` · For ${reminder.link.map(label).join(", ")}`}</p>)}</>}
      {check.drift && <p role="alert">Review changed references before continuing.</p>}
      {error && <p role="alert">{error}</p>}
      <Button variant="primary" type="submit" disabled={!name.trim() || !check.ready || !kept}>
        {mode === "duplicate" ? "Save duplicate" : fork ? "Save draft as a new copy" : "Save library entry"}
      </Button>
    </fieldset>
  </form>;
}

function Policy({ label, value, change, rollable }: {
  /** Left out where nothing can be rolled in advance. */
  rollable?: boolean;
  label: string; value: CompositionMember["hp"]; change: (value: CompositionMember["initiative"]) => void;
}) {
  const hp = label === "HP";
  return <>
    <label>{label}<select value={typeof value === "number" ? "fixed" : value === "roll" ? "roll" : ""}
      onChange={e => change(e.target.value === "fixed" ? hp ? 1 : 0 : e.target.value === "roll" ? "roll" : undefined)}>
      <option value="">{hp ? "Average" : "Unset"}</option>{rollable !== undefined && <option value="roll" disabled={!rollable}>Roll</option>}<option value="fixed">Fixed</option>
    </select></label>
    {typeof value === "number" && <label>Fixed {label}<input type="number" required min={hp ? 1 : undefined}
      value={value} onChange={e => change(Number(e.target.value))} /></label>}
  </>;
}

/** The stored slot, unless the spell as it is now has no use for it. */
const slotOf = (offer: EffectOffer, castLevel?: number) =>
  castLevel !== undefined && offer.kind === "spell" && offer.bySlot?.length && castLevel >= offer.level ? castLevel : undefined;
const refOf = ({ kind, id, revision }: EffectOffer) => ({ kind, id, revision });

/** Why the effect picker offers nothing but Manual. */
export function PickerStatus({ picker }: { picker: ReturnType<typeof useEntryCheck>["picker"] }) {
  if (picker?.loading) return <p role="status">Loading effects…</p>;
  if (picker?.failed) return <p role="alert">Could not load effects. <Button onClick={picker.retry}>Retry</Button></p>;
  return null;
}

export function EffectEditor({ effect, members, presets, readonly, change, remove }: {
  effect: StartingEffect; members: Member[]; presets: EffectOffer[]; readonly: boolean;
  change: (next: StartingEffect) => void; remove: () => void;
}) {
  const offer = findOffer(presets, effect);
  const preset = offer && offeredPreset(offer, effect.type === "preset" ? effect.castLevel : undefined);
  const variant = effect.type === "preset" ? preset?.variants?.find(v => v.key === effect.variantKey) : undefined;
  const { choice, unchosen } = choiceOf(effect, preset);
  const base = { ...preset, ...variant?.rules };
  const { source, targets, overrides } = effect;
  const memberName = (key: string) => members.find(m => m.key === key)?.label ?? "Excluded member";
  const title = effect.type === "manual" ? effect.name : preset?.name ?? "Unavailable preset";
  if (readonly) return <div className={styles.card}>
    <strong>{title} {variant?.name}</strong>
    <span>{typeof source === "object" ? memberName(source.key) : source} → {targets.map(t => memberName(t.key)).join(", ")}</span>
  </div>;
  return <fieldset className={styles.card}>
    <legend>{title || "New effect"}</legend>
    <div className={styles.row}>
      <label>Effect preset<select value={effect.type === "preset" ? effectKey(effect.effect) : ""} onChange={e => {
        const row = presets.find(p => effectKey(p) === e.target.value);
        change(row ? { type: "preset", effect: refOf(row), source, targets, overrides }
          : { type: "manual", name: "", source, targets, overrides });
      }}>
        <option value="">Manual</option>
        {effect.type === "preset" && !offer && <option disabled value={effectKey(effect.effect)}>Unavailable</option>}
        {presets.map(p => <option key={effectKey(p)} value={effectKey(p)}>{p.preset.name} · {p.kind === "spell" ? p.source : `#${p.id}`}</option>)}
      </select></label>
      {effect.type === "manual" ? <label>Effect name<input required maxLength={128} value={effect.name}
        onChange={e => change({ ...effect, name: e.target.value })} /></label> : <>
        {offer && effect.effect.revision !== offer.revision && <Button onClick={() => change({ ...effect, effect: refOf(offer), castLevel: slotOf(offer, effect.castLevel) })}>
          Accept revision {offer.revision} (was {effect.effect.revision})
        </Button>}
        <label>{choice ? "Effect" : "Variant"}<select value={unchosen ? "" : effect.variantKey ?? ITSELF} onChange={e =>
          change({ ...effect, variantKey: e.target.value === ITSELF ? choice ? null : undefined : e.target.value })}>
          {unchosen && <option value="" disabled>Choose…</option>}
          <option value={ITSELF}>{choice ? preset!.name : "Default"}</option>
          {effect.variantKey && !variant && <option disabled value={effect.variantKey}>Unavailable</option>}
          {preset?.variants?.map(v => <option key={v.key} value={v.key}>{v.name}</option>)}
        </select></label>
        <CastLevel effect={offer} value={effect.castLevel} change={castLevel => change({ ...effect, castLevel })} />
      </>}
      <label>Effect source<select value={typeof source === "object" ? "member:" + source.key : source} onChange={e => {
        const value = e.target.value;
        change({ ...effect, source: value === "manual" || value === "environment" ? value : { key: value.slice(7) } });
      }}>
        <option value="manual">Manual</option><option value="environment">Environment</option>
        {typeof source === "object" && !members.some(m => m.key === source.key) &&
          <option disabled value={"member:" + source.key}>Excluded member</option>}
        {members.map(m => <option key={m.key} value={"member:" + m.key}>{m.label}</option>)}
      </select></label>
    </div>
    <details><summary>Shared tracking</summary>
      <Rules base={base} overrides={overrides} change={next => change({ ...effect, overrides: next })} />
    </details>
    <strong>Targets</strong>
    {members.map(member => {
      const target = targets.find(t => t.key === member.key);
      return <div key={member.key}>
        <label><input type="checkbox" checked={!!target} onChange={() => change({ ...effect, targets: target
          ? targets.filter(t => t !== target) : [...targets, { key: member.key }] })} />{member.label}</label>
        {target && <details><summary>Tracking for {member.label}</summary>
          <Rules base={{ ...base, ...overrides }} overrides={target.overrides} change={next =>
            change({ ...effect, targets: targets.map(t => t === target ? { ...t, overrides: next } : t) })} />
        </details>}
      </div>;
    })}
    {targets.some(t => !members.some(m => m.key === t.key)) && <Button onClick={() =>
      change({ ...effect, targets: targets.filter(t => members.some(m => m.key === t.key)) })}>Remove excluded targets</Button>}
    <Button variant="danger-ghost" onClick={remove}>Remove effect</Button>
  </fieldset>;
}

function Rules({ base, overrides = {}, change }: {
  base: EffectOverrides; overrides?: EffectOverrides; change: (next: EffectOverrides) => void;
}) {
  const suppressed = overrides.suppress ?? base.suppress ?? [];
  function update(delta: EffectRules) {
    const next = { ...overrides, ...delta };
    if ("conditions" in delta && suppressed.length) {
      const kept = suppressed.filter(name => (delta.conditions ?? base.conditions)?.some(c => c.name === name));
      if (kept.length !== suppressed.length) next.suppress = kept;
    }
    // Returning to base removes the override before shared and target rules merge.
    change(Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined)));
  }
  return <>
    <TrackingFields base={{ ...base, reference: base.reference ?? undefined }}
      rules={{ ...overrides, reference: overrides.reference ?? undefined }} change={update} />
    {suppressed.length > 0 && <Button onClick={() => change({ ...overrides, suppress: [] })}>
      Clear condition suppression ({suppressed.join(", ")})
    </Button>}
  </>;
}
