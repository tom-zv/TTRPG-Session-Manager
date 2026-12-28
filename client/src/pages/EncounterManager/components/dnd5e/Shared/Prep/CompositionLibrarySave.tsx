import { useState, type RefObject } from "react";
import { useUnsavedDraft } from "./useUnsavedDraft.js";
import type { CompositionDefinition, StartingEffect } from "shared/DTO/encounterLibrary.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { leaveOut, omissionsOf } from "shared/domain/encounters/dnd5e/combat/composition.js";
import { playVersion, scheduleOf } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { Button } from "src/components/Button/Button.js";
import type { LibraryWrite } from "src/pages/EncounterManager/api/dnd5e/encounters/libraryApi.js";
import { useEntryCheck, validateEffects } from "./CompositionLibraryCheck.js";
import { EffectEditor, PickerStatus } from "./CompositionLibraryEditor.js";
import { boardParts, counted, EntryPreview, OmissionReview, useOmissionAnswers } from "./CompositionLibraryEntry.js";
import styles from "./CompositionLibrary.module.css";

interface Props {
  encounter: DnD5eEncounter;
  campaignId: number;
  userId: number;
  disabled: boolean;
  save: (command: LibraryWrite) => Promise<void>;
  /** What holds the save, and what became of the last one. */
  outcome: React.ReactNode;
  /** Set while the draft differs from what the pane opened with. */
  unsaved: RefObject<boolean>;
}

/** Save this roster. It writes only the library entry: the board stays as it is. */
export function SavePane({ encounter, campaignId, userId, disabled, save, outcome, unsaved }: Props) {
  const [name, setName] = useState(encounter.name);
  const [kind, setKind] = useState<CompositionDefinition["kind"]>("template");
  const [destination, setDestination] = useState<number | null>(campaignId);
  const [selected, setSelected] = useState<readonly number[]>([]);
  const [characters, setCharacters] = useState<readonly number[]>([]);
  const [includeInitiative, setIncludeInitiative] = useState(false);
  const [withReminders, setWithReminders] = useState(true);
  const [effects, setEffects] = useState<readonly StartingEffect[]>([]);
  const [reviewed, setReviewed] = useState(playVersion(encounter));
  const [error, setError] = useState("");
  const stale = reviewed !== playVersion(encounter);

  const whole = kind === "template";
  const roster = encounter.entities.filter(entity => !entity.inGrave);
  const pcs = roster.filter(entity => entity.role === "pc");
  const chosen = roster.filter(entity => !whole ? selected.includes(entity.instanceId)
    : entity.role !== "pc" || characters.includes(entity.instanceId));
  const planned = scheduleOf(encounter).reminders.length;
  const includeReminders = whole && withReminders && planned > 0;
  const nameOf = (entity: (typeof roster)[number]) => entity.privateLabel || entity.displayName || entity.name;
  // Only those who read the same need their place on the board.
  const numbered = new Map(encounter.entities.map((entity, index) => [entity.instanceId,
    encounter.entities.some(other => other !== entity && nameOf(other) === nameOf(entity)) ? `${index + 1} · ${nameOf(entity)}` : nameOf(entity)]));
  const label = (key: string) => numbered.get(Number(key.replace(/^(m|out:)/, ""))) ?? "a combatant who left the roster";

  const keys = new Map(chosen.map(entity => [entity.instanceId, "m" + entity.instanceId]));
  const { parts: board, leftOut } = boardParts(encounter, { keys, includeInitiative, includeReminders });
  // An effect keeps naming someone the GM unchecked, so the review asks about it.
  const named = (key: string) => keys.has(Number(key.slice(1))) ? key : "out:" + key.slice(1);
  const parts = { ...board, effects: effects.map(effect => ({ ...effect, targets: effect.targets.map(target => ({ ...target, key: named(target.key) })),
    source: typeof effect.source === "object" ? { key: named(effect.source.key) } : effect.source })) };
  const omissions = omissionsOf(parts, leftOut);
  const { answers, answer } = useOmissionAnswers(omissions);
  useUnsavedDraft(unsaved, [name, kind, destination, [...selected].sort(), [...characters].sort(), includeInitiative, withReminders, effects, answers]);
  const kept = leaveOut(parts, leftOut, answers);
  const members = board.members.filter(member => !leftOut.has(member.key));
  const check = useEntryCheck({ campaignId, userId, destination, members: [], groups: [], effects, picking: effects.length > 0 });
  const options = chosen.map(entity => ({ key: "m" + entity.instanceId, label: numbered.get(entity.instanceId)! }));
  const labels = new Map(board.members.map(member => [member.key, label(member.key)]));

  async function submit() {
    setError("");
    if (disabled || stale || !kept || !check.ready || !name.trim()) return;
    if (!members.length || members.length > 100) return setError("Choose between 1 and 100 members.");
    const issue = validateEffects(kept.effects ?? [], new Set(keys.values()), check.presets);
    if (issue) return setError(issue);
    // The server reads the roster itself, so it needs only the answers about what it holds.
    const asked = omissions.filter(omission => omission.kind !== "effect");
    try {
      await save({ action: "create", campaignId: destination, input: { name: name.trim(), kind, effects: kept.effects ?? [], selection: {
        encounterId: encounter.id, expectedVersion: encounter.version, includeInitiative,
        members: chosen.map(({ instanceId }) => ({ key: keys.get(instanceId)!, instanceId })),
        ...(includeReminders && { includeReminders }),
        ...(asked.length && { answers: Object.fromEntries(asked.map(({ id }) => [id, answers[id]])) }),
      } } });
    } catch {
      check.retry();
    }
  }

  const toggle = (list: readonly number[], id: number, on: boolean) => on ? [...list, id] : list.filter(entry => entry !== id);
  return <form className={styles.panes} onSubmit={event => { event.preventDefault(); void submit(); }}>
    <fieldset className={styles.aside} disabled={disabled}>
      <h3>Save to library</h3>
      <p className={styles.line}>From {encounter.name}</p>
      <div className={styles.seg} role="group" aria-label="Save as">
        {(["squad", "template"] as const).map(option => <button key={option} type="button" aria-pressed={kind === option} onClick={() => setKind(option)}>
          {option === "squad" ? "Squad" : "Template"}</button>)}
      </div>
      <label className={styles.field}>Library name · GM only
        <input required maxLength={128} autoComplete="off" value={name} onChange={event => setName(event.target.value)} /></label>
      <label className={styles.field}>Destination
        <select value={destination ?? ""} onChange={event => setDestination(Number(event.target.value) || null)}>
          <option value={campaignId}>This campaign</option><option value="">Global</option>
        </select></label>
      <div className={styles.choices}>
        <label className={styles.choice}><input type="checkbox" checked={includeInitiative} onChange={event => setIncludeInitiative(event.target.checked)} />Keep NPC initiative totals</label>
        {whole && planned > 0 && <label className={styles.choice}><input type="checkbox" checked={withReminders} onChange={event => setWithReminders(event.target.checked)} />
          Include planned GM reminders ({planned})</label>}
        {whole ? pcs.length > 0 && <details className={styles.people}>
          <summary>Include specific PCs{characters.length > 0 && ` (${chosen.filter(entity => entity.role === "pc").length})`}</summary>
          {pcs.map(({ instanceId }) => <label key={instanceId} className={styles.choice}><input type="checkbox" checked={characters.includes(instanceId)}
            onChange={event => setCharacters(toggle(characters, instanceId, event.target.checked))} />{numbered.get(instanceId)}</label>)}
        </details> : <fieldset className={styles.people}>
          <legend>Who belongs to the squad</legend>
          {roster.map(({ instanceId, inReserve, hidden }) => <label key={instanceId} className={styles.choice}><input type="checkbox" checked={selected.includes(instanceId)}
            onChange={event => setSelected(toggle(selected, instanceId, event.target.checked))} />
            <span>{numbered.get(instanceId)}<small>{inReserve ? "In reserve" : "Opening"}{hidden && " · Hidden"}</small></span></label>)}
        </fieldset>}
      </div>
    </fieldset>
    <article className={styles.article}>
      <div className={styles.entryHead}>
        <div className={styles.top}><span className={styles.eyebrow}>Save preview</span><small>{counted(members.length, "combatant")}</small></div>
        <h3>{name.trim() || "Untitled"}</h3>
      </div>
      {!roster.length && <p className={styles.line}>Add combatants before saving.</p>}
      <EntryPreview parts={{ ...(kept ?? { ...board, members }), effects: [] }} labels={labels} templates={check.templates} effectName={check.effectName} />
      <OmissionReview {...{ omissions, answers, answer, label, members: board.members, effectName: check.effectName }} />
      <fieldset className={styles.stack} disabled={disabled}>
        {effects.length > 0 && <h4 className={styles.section}>Starting effects<span>{effects.length}</span></h4>}
        {effects.map((effect, index) => <EffectEditor key={index} effect={effect} members={options} presets={check.presets} readonly={false}
          change={next => setEffects(effects.map(item => item === effect ? next : item))}
          remove={() => setEffects(effects.filter(item => item !== effect))} />)}
        <PickerStatus picker={check.picker} />
        <Button variant="ghost" size="sm" className={styles.quiet} onClick={() => setEffects([...effects, { type: "manual", name: "", source: "manual", targets: [] }])}>Add starting effect</Button>
      </fieldset>
      <div className={styles.foot}><div className={styles.result}>
        <strong>{whole ? "Opening roster and reserves" : `${counted(chosen.length, "selected combatant")}`}</strong>
        <small>{whole ? `${characters.length ? "PCs use carried HP and roll at the table. " : pcs.length ? "The party stays out and can be added later. " : ""}Damage and live effects stay behind.`
          : "Only the selected combatants are saved. Damage, live effects and reminders stay behind."}</small>
        {check.loading && <p>Checking references…</p>}
        {check.failed && <p role="alert">Could not check references. <Button onClick={check.retry}>Retry</Button></p>}
        {error && <p role="alert">{error}</p>}
        {outcome}
      </div>
      <div className={styles.action}>
        {stale && <Button onClick={() => setReviewed(playVersion(encounter))}>Board changed · review current version</Button>}
        <Button variant="primary" type="submit" disabled={disabled || stale || !kept || !check.ready || !name.trim()}>{whole ? "Save template" : "Save squad"}</Button>
      </div></div>
    </article>
  </form>;
}
