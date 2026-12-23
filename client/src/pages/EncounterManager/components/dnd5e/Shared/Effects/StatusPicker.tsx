import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { EffectSuggestion, LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectPreset, EffectRules } from "shared/DTO/effects/types.js";
import { activeConditions, sameConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectApplication } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { STANDARD_CONDITIONS } from "shared/domain/dnd5e/effects/conditionRules.js";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { hasUnknownSource } from "shared/domain/encounters/dnd5e/view.js";
import { ConditionIcon } from "src/components/CombatEffects/ConditionIcon.js";
import { CONDITION_REMINDERS } from "src/components/CombatEffects/conditionIcons.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { useEffectWrite } from "src/pages/Compendium/api/query/useEffectQueries.js";
import { EffectIcon } from "src/pages/Compendium/components/effects/EffectIcon.js";
import { TrackingFields } from "src/pages/Compendium/components/effects/TrackingFields.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import { targetCount } from "../HpEditor.js";
import { departedNotice, DraftRecovery, NOT_SENT_NOTICE } from "../DraftRecovery.js";
import { LostTargets } from "../PlayerActions/PlayerDraftParts.js";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import { CustomizeEffects } from "./CustomizeEffects.js";
import { StatusBadges, titleCase } from "./StatusBadges.js";
import { memberLabel, replacedHold, shownEffectName, warnings, usePickerLibrary, type EffectPick, type useEffectPicker } from "./useEffectPicker.js";
import styles from "./StatusPicker.module.css";

/** The value of the disabled source option, so the DOM keeps no ID of a source that left. */
const LOST_SOURCE = "unavailable";
/** Rows the library list renders before the viewer filters or asks for more. */
const ROW_LIMIT = 60;

type Props = { board: ReturnType<typeof useEffectPicker>; targets: CombatTargets };

export function StatusPicker({ board, targets }: Props) {
  const { editor, setEditor, viewer, actors } = board;
  const { source, tab } = editor;
  const { draft, ids, members, actions, missing } = targets;
  const [lethal, setLethal] = useState<number>();
  const [exhaustionAsked, setExhaustionAsked] = useState(false);
  const first = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { first.current?.focus(); }, []);
  const replacing = editor.pick?.concentration === "replace";
  const lost = typeof source === "number" && !actors.some(m => m.instanceId === source);
  // Consent given for a source does not wait for it to come back.
  useEffect(() => {
    if (lost && replacing) setEditor(current => ({ ...current, pick: current.pick && { ...current.pick, concentration: undefined } }));
  }, [lost, replacing, setEditor]);
  // A refusal on a board that has not moved is not a version conflict: the next change to the draft
  // clears it, so Apply needs no trip through "Use current board".
  const failedWith = useRef<readonly [unknown, unknown, string]>(undefined);
  const idsKey = ids.join(",");
  const retryable = !!draft?.failed && !draft.unconfirmed && !targets.outdated && missing.length === 0;
  const { review: reviewDraft } = targets;
  useEffect(() => {
    if (!retryable) {
      failedWith.current = undefined;
      return;
    }
    const now = [editor.pick, source, idsKey] as const;
    const before = failedWith.current;
    if (!before) failedWith.current = now;
    else if (before.some((value, i) => value !== now[i])) {
      failedWith.current = undefined;
      reviewDraft();
    }
  }, [retryable, editor.pick, source, idsKey, reviewDraft]);
  if (!draft || !actions) return null;
  const recipients = members.filter(member => ids.includes(member.instanceId));
  const actor = actors.find(m => m.instanceId === source);
  const actorScope = JSON.stringify([viewer.userId, viewer.isGm, viewer.campaignId, source,
    actor?.templateId, actor?.controllerRevision, actor?.role]);
  // Conditions and effects are only added, so another action does not touch them. Exhaustion sets a level.
  const stale = targets.outdated;
  // A replacement that does not name what it ends is for the board it was made on.
  const unnamed = stale && replacing && !editor.pick?.replaces;
  const blocked = missing.length > 0 || draft.failed || unnamed;
  // A player takes the empty places off one by one, and reads nothing about who had them.
  const slots = !viewer.isGm && missing.length > 0;
  const review = blocked || (stale && exhaustionAsked && tab === "Conditions");
  const disabled = targets.paused || !!blocked || lost || ids.length === 0 || ids.length > 500 || !!draft.pending;
  const label = (m: DnD5eEntity) => memberLabel(m, viewer.isGm);
  const level = (recipients[0]?.exhaustion ?? 0) + 1;
  function exhaust() {
    if (disabled || level > 6 || ids.length !== 1 || !viewer.isGm) return;
    if (stale) {
      setExhaustionAsked(true);
      return;
    }
    setEditor({ ...editor, quickName: "Exhaustion" });
    void targets.submit(([instanceId], version) => actions!.effects.apply(version, {
      type: "exhaustion", instanceId, level, ...(level === 6 && { confirmed: true }),
    }));
  }
  return <fieldset disabled={draft.pending} className={styles.picker} aria-label="Effect targets"
    onKeyDown={event => { if (event.key === "Enter" && event.repeat) event.preventDefault(); }}>
    <div className={styles.line}>
      {(["Conditions", "Effects"] as const).map((name, i) =>
        <button key={name} type="button" ref={i ? undefined : first} aria-pressed={tab === name}
          onClick={() => setEditor({ ...editor, tab: name, quickName: undefined })}>{name}</button>)}
      <strong aria-live="polite">{targetCount(recipients.length)}</strong>
      <select aria-label="Effect source" value={lost ? LOST_SOURCE : source} onChange={event => {
        const next = event.target.value;
        setEditor({ ...editor, source: next === "manual" || next === "environment" ? next : Number(next),
          pick: editor.pick?.custom ? { ...editor.pick, concentration: undefined } : undefined });
      }}>
        {lost && <option disabled value={LOST_SOURCE}>Unavailable source</option>}
        <option value="manual">Manual</option>
        <option value="environment">Environment</option>
        {actors.map(m => <option key={m.instanceId} value={m.instanceId}>{label(m)}</option>)}
      </select>
      <select aria-label="Add recipient" value="" onChange={event => targets.toggle(Number(event.target.value))}>
        <option value="" disabled>Add target…</option>
        {members.filter(m => !ids.includes(m.instanceId)).map(m =>
          <option key={m.instanceId} value={m.instanceId}>{label(m)}</option>)}
      </select>
      <button type="button" onClick={targets.cancel}>Cancel</button>
    </div>
    <div className={styles.chips}>
      {recipients.map(m => <button type="button" key={m.instanceId} onClick={() => targets.toggle(m.instanceId)}
        aria-label={`Remove ${label(m)} from targets`}>{label(m)} ×</button>)}
    </div>
    {lost && <p role="alert">Choose an available source.</p>}
    {editor.again && !editor.pick && <p role="alert">The chosen effect could not be kept. Choose it again.</p>}
    {ids.length > 500 && <p role="alert">Choose at most 500 targets.</p>}
    {slots && <LostTargets targets={targets} />}
    {(slots ? draft.failed : review) && !draft.pending && <div role="alert">
      {draft.failed && !draft.unconfirmed && editor.quickName && <span>{editor.quickName} was not applied. </span>}
      {missing.length && !slots ? departedNotice(targets, label)
        : draft.unconfirmed ? NO_ANSWER_NOTICE
        : draft.unsent ? NOT_SENT_NOTICE
        : draft.failed ? "Action failed. Review before retrying."
        : unnamed ? "Board changed. Review before applying." : "Board changed. Review before setting exhaustion."}
      {draft.unconfirmed && (slots || !missing.length) ? <DraftRecovery targets={targets} /> : <button type="button" onClick={() => {
        if (editor.pick?.concentration === "replace") {
          setEditor({ ...editor, pick: { ...editor.pick, concentration: undefined } });
        }
        setExhaustionAsked(false);
        targets.review();
      }}>{missing.length && !slots ? "Remove unavailable" : "Use current board"}</button>}
    </div>}
    {tab === "Conditions" ? <><div className={styles.grid}>
      {STANDARD_CONDITIONS.map(code => {
        const name = titleCase(code);
        const exhaustion = code === "exhaustion";
        const active = recipients.filter(m => exhaustion ? m.exhaustion : m.conditions?.some(c => c.name.toLowerCase() === code));
        const custom = { name, conditions: [{ name: code }] };
        const preview = resolveEffectSnapshot(custom);
        const warning = preview.ok
          ? warnings(recipients, [...activeConditions(preview.value, board.impliedConditions)], viewer.isGm) : [];
        return <button key={code} type="button" aria-pressed={active.length > 0} aria-label={name}
          title={CONDITION_REMINDERS[code]} aria-description={CONDITION_REMINDERS[code]}
          disabled={disabled || (exhaustion && (!viewer.isGm || ids.length !== 1 || level > 6))}
          onClick={() => {
            if (exhaustion) {
              if (level === 6 && !stale) setLethal(ids[0]);
              else exhaust();
              return;
            }
            // A player's ordinary choice is reviewed and applied explicitly, as every other player action is.
            if (warning.length || active.length || !viewer.isGm) {
              setEditor({ ...editor, tab: "Effects", quickName: undefined, pick: { custom, overrides: {} } });
              return;
            }
            setEditor({ ...editor, quickName: name });
            void targets.submit((selected, version) => actions.effects.apply(version, {
              type: "apply", preset: custom, source, targets: selected.map(instanceId => ({ instanceId })),
            }));
          }}>
          <ConditionIcon code={code} decorative />
          <span>{name}{active.length > 0 && ` ✓ ${active.length}`}{warning.length > 0 && " ⚠"}</span>
        </button>;
      })}
    </div>
    <details><summary>Condition reminders</summary>
      {STANDARD_CONDITIONS.map(code => <p key={code}><strong>{titleCase(code)}</strong> · {CONDITION_REMINDERS[code]}</p>)}
    </details></> : <Effects key={actorScope} actorScope={actorScope} board={board} targets={targets} actor={actor} recipients={recipients} disabled={disabled} />}
    <div className={styles.line}>
      {recipients.map(m => <StatusBadges key={m.instanceId} member={m} manage={`Manage ${label(m)}`} />)}
    </div>
    {lethal !== undefined && <ConfirmDialog isOpen title="Lethal exhaustion?"
      message="Level six causes death. Apply this level?" danger confirmLabel="Apply level six"
      onCancel={() => setLethal(undefined)} onConfirm={() => {
        setLethal(undefined);
        if (level === 6 && ids[0] === lethal) exhaust();
      }} />}
  </fieldset>;
}

function Effects({ board, targets, actor, recipients, disabled, actorScope }: Props & {
  actorScope: string;
  actor?: DnD5eEntity; recipients: DnD5eEntity[]; disabled: boolean;
}) {
  const { editor, setEditor } = board;
  const { search, pick } = editor;
  const [customizing, setCustomizing] = useState(false);
  const [selected, setSelected] = useState<number>();
  const { authorized, draftLibrary, library, suggested, loading, refreshing, failed, refresh } = usePickerLibrary(board, actor);
  const [shown, setShown] = useState(ROW_LIMIT);
  const write = useEffectWrite(board.viewer);
  const choose = (next?: EffectPick) => setEditor({ ...editor, pick: next });
  const matches = (effect: LibraryEffect) => effect.preset.name.toLowerCase().includes(search.trim().toLowerCase());
  const option = (effect: LibraryEffect, suggestion?: EffectSuggestion) =>
    <button key={effect.id} type="button" onClick={() => choose({
      actorScope, installed: effect, suggestion, variantKey: suggestion?.choice?.variantKey,
      overrides: suggestion?.choice?.overrides ?? {},
    })}><EffectIcon {...effect.preset} /> {effect.preset.name}</button>;
  const effect = draftLibrary?.find(item => item.id === selected);
  const rows = library.filter(matches);
  if (!pick && customizing && actor) return <>
    <div className={styles.line}>
      <button type="button" onClick={() => setCustomizing(false)}>Back to library</button>
      <strong>Customize for {memberLabel(actor, board.viewer.isGm)}</strong>
      <button type="button" onClick={refresh}>Refresh</button>
    </div>
    {authorized ? <>
      <label>Catalog effect <select value={effect?.id ?? ""} onChange={e => setSelected(Number(e.target.value))}>
        <option value="" disabled>Choose an effect…</option>
        {library.map(item => <option key={item.id} value={item.id}>{item.preset.name} · {item.origin} #{item.id}</option>)}
      </select></label>
    </> : <p role="status">{loading ? "Checking access…" : "Character preferences unavailable."}</p>}
    {effect && <CustomizeEffects key={effect.id} viewer={board.viewer} entityId={actor.templateId}
      effect={effect} confirmed={authorized} />}
  </>;
  if (!pick) return <>
    <div className={styles.line}>
      {actor && (board.viewer.isGm || actor.role === "pc") && authorized && <button type="button" onClick={() => setCustomizing(true)}>
        Customize for {memberLabel(actor, board.viewer.isGm)}</button>}
      <a href="/compendium?section=effects" target="_blank" rel="noopener noreferrer">Create, fork or share presets ↗</a>
      <input type="search" aria-label="Search effects" placeholder="Search effects" value={search}
        onChange={event => setEditor({ ...editor, search: event.target.value })} />
      <button type="button" onClick={() => choose({ custom: { name: "" }, overrides: {} })}>One-off</button>
      <button type="button" onClick={refresh}>Refresh</button>
    </div>
    {(loading || refreshing) && <p role="status">{loading ? "Loading effects…" : "Refreshing effects…"}</p>}
    {suggested.length > 0 && <section><strong>Suggested</strong>
      <div className={styles.line}>{suggested.filter(s => matches(s.effect)).map(s => option(s.effect, s))}</div>
    </section>}
    <strong>Library</strong>
    {failed && <p role="alert">Library unavailable. You can still add a one-off.</p>}
    <div className={styles.line}>{rows.slice(0, shown).map(effect => option(effect))}</div>
    {rows.length > shown && <button type="button" onClick={() => setShown(shown + ROW_LIMIT)}>
      Show more ({rows.length - shown} more, or search)</button>}
  </>;
  const current = pick.suggestion ? suggested.find(s => s.effect.id === pick.installed?.id)
    : library.find(e => e.id === pick.installed?.id);
  return <>
    <button type="button" onClick={() => { write.reset(); choose(); }}>Back to library</button>
    {pick.installed && (pick.actorScope !== actorScope || JSON.stringify(current) !== JSON.stringify(pick.suggestion ?? pick.installed))
      ? loading ? <p>Checking access…</p> : <p role="alert">Effect or source changed. Choose again.</p>
      : <Review write={write} board={board} targets={targets} pick={pick} choose={choose} actor={actor}
          recipients={recipients} disabled={disabled} />}
  </>;
}

function Review({ board, targets, pick, choose, actor, recipients, disabled, write }: Props & {
  write: ReturnType<typeof useEffectWrite>;
  pick: EffectPick; choose: (next: EffectPick) => void; actor?: DnD5eEntity; recipients: DnD5eEntity[]; disabled: boolean;
}) {
  const { viewer, editor: { source } } = board;
  const { installed, custom, suggestion, variantKey, overrides } = pick;
  const preset = installed?.preset ?? custom!;
  const saveName = pick.saveName ?? "";
  const resolved = resolveEffectSnapshot(preset, { variantKey, overrides });
  const snapshot = resolved.ok ? resolved.value : undefined;
  const invalidDefaults = suggestion?.snapshot === null && !pick.usePresetDefaults;
  const base = { ...preset, ...preset.variants?.find(v => v.key === variantKey)?.rules };
  const rules = overrides.saves ?? base.saves;
  // Only the original character choice has a server-resolved preview. Edited saves require fresh input.
  const preview = suggestion?.snapshot && !pick.usePresetDefaults
    && JSON.stringify(overrides) === JSON.stringify(suggestion.choice?.overrides ?? {}) && variantKey === suggestion.choice?.variantKey
    ? suggestion.snapshot.saves : undefined;
  const saves = preview ?? snapshot?.saves.map((save, index) =>
    actor && rules?.[index]?.dc.kind !== "fixed" ? { ...save, dc: null } : save) ?? [];
  const missingDC = saves.some(save => save.dc === null);
  const hold = actor && replacedHold(board, source);
  const holding = !!hold || !!actor?.isConcentrating;
  // Consent to end one concentration does not carry over to whatever took its place.
  const swapped = pick.concentration === "replace" && !!pick.replaces
    && !!hold && !sameConcentration(hold.held, pick.replaces) && !targets.draft?.pending;
  const concentration = swapped ? undefined : pick.concentration;
  const needsChoice = snapshot?.concentration && (!actor || holding || concentration === "without");
  const duration = snapshot?.duration;
  const activeNames = snapshot && activeConditions(snapshot, board.impliedConditions);
  const imposed = snapshot?.conditions.filter(c => activeNames?.has(c.name)) ?? [];
  const warning = activeNames ? warnings(recipients, [...activeNames], viewer.isGm) : [];
  const manualDC = !!custom && overrides.saves?.some(s => s.dc.kind !== "manual" && s.dc.kind !== "fixed");
  const missingSource = !actor && (saves.some(save => save.anchor === "source")
    || (duration && duration.kind !== "manual" && duration.anchor === "source"));
  const invalid = missingSource || !snapshot || manualDC || invalidDefaults || missingDC || (needsChoice && !concentration)
    || snapshot.conditions.some(c => c.name === "exhaustion");
  const change = (patch: EffectRules) => choose({ ...pick, concentration: undefined, overrides: { ...overrides, ...patch } });
  // A player learns no more of an effect from a creature they cannot know than the name shown for it: matching
  // its preset would confirm the creature.
  const isPicked = (app: EffectApplication) => hasUnknownSource(viewer, app, id => board.members.find(m => m.instanceId === id))
    ? shownEffectName(viewer, board.members, app) === preset.name
    : installed ? app.preset?.id === installed.id : app.snapshot.name === preset.name;
  const active = recipients.filter(m => m.conditions?.some(c => c.name.toLowerCase() === preset.name.toLowerCase())
    || board.effects?.applications.some(a => isPicked(a) && a.recipients.some(r => r.instanceId === m.instanceId)));
  return <div className={styles.details}>
    {custom ? <label>Effect name <input value={custom.name}
      onChange={event => choose({ ...pick, custom: { ...custom, name: event.target.value } })} /></label>
      : <strong><EffectIcon {...preset} /> {preset.name}</strong>}
    {active.length > 0 && <p>Active on {active.map(m => memberLabel(m, viewer.isGm)).join(", ")}. Apply another instance?</p>}
    {invalidDefaults && <p role="alert">Character defaults need review.
      <button type="button" onClick={() => choose({ actorScope: pick.actorScope, installed, suggestion, usePresetDefaults: true, overrides: {} })}>Use preset defaults</button></p>}
    {!!preset.variants?.length && <label>Variant <select value={variantKey ?? ""}
      onChange={event => choose({ actorScope: pick.actorScope, installed, suggestion, usePresetDefaults: true, overrides: {}, variantKey: event.target.value || undefined })}>
      <option value="">Base</option>
      {preset.variants.map(v => <option key={v.key} value={v.key}>{v.name}</option>)}
    </select></label>}
    {duration && <p>{duration.kind === "manual" ? "Manual duration" : duration.kind === "nextTurn"
      ? "Next turn" : `${duration.count} ${duration.kind}`}{snapshot?.concentration && " · Concentration"}
      {imposed.map(c => " · " + titleCase(c.name))}</p>}
    {snapshot?.reminders?.map((r, i) => <p key={i}>{r.context} · {r.text}</p>)}
    {saves.map((save, index) => <label key={index}>{save.ability.toUpperCase()} DC <input type="number" min="1" max={Number.MAX_SAFE_INTEGER}
      value={save.dc ?? ""} onChange={event => change({ saves: saves.map((s, i) => {
        const dc = i === index ? Number(event.target.value) : s.dc;
        return { ...s, dc: dc ? { kind: "fixed", value: dc } : { kind: "manual" } };
      }) })} /></label>)}
    <details><summary>Adjust tracking for this use</summary>
      <TrackingFields base={base} rules={{ ...overrides, reference: overrides.reference ?? undefined }} change={change} />
      {base.reference && <label><input type="checkbox" checked={overrides.reference === null}
        onChange={e => choose({ ...pick, overrides: { ...overrides, reference: e.target.checked ? null : undefined } })} />
        Clear reference</label>}
    </details>
    {needsChoice && swapped && <p role="alert">Concentration changed. Choose again.</p>}
    {needsChoice && hold && <p>{hold.ends}</p>}
    {needsChoice && <div className={styles.line}>
      {holding && <button type="button" aria-pressed={concentration === "replace"}
        onClick={() => choose({ ...pick, concentration: "replace", replaces: hold?.held })}>Replace concentration</button>}
      <button type="button" aria-pressed={concentration === "without"}
        onClick={() => choose({ ...pick, concentration: concentration === "without" ? undefined : "without" })}>Apply without concentration</button>
    </div>}
    {warning.length > 0 && <p role="alert">Possible immunity · {warning.join(", ")}</p>}
    {invalid && !invalidDefaults && <p>{missingSource ? "Choose a source combatant or change the turn timing." : manualDC ? "Use a fixed DC for a one-off." : missingDC ? "Enter a save DC." : needsChoice ? "Choose concentration." :
      snapshot ? "Use the Exhaustion control separately." : "Review the name and tracking fields."}</p>}
    <div className={styles.line}>
      <button type="button" className="btn btn-primary" disabled={disabled || invalid} onClick={() => {
        void targets.submit((ids, version) => {
          // Freeze the reviewed actor values even if character data changes before the command arrives.
          const reviewed = preview?.length ? { ...overrides, saves: preview.map(save => ({
            ...save, dc: { kind: "fixed" as const, value: save.dc! },
          })) } : overrides;
          const common = { source, targets: ids.map(instanceId => ({ instanceId })),
            concentration: needsChoice ? concentration : undefined, overrides: reviewed,
            ...(needsChoice && concentration === "replace" && pick.replaces && { replaces: pick.replaces }) };
          return targets.actions!.effects.apply(version, installed
            ? { ...common, type: "preset", presetId: installed.id, revision: installed.revision, variantKey }
            : { ...common, type: "apply", preset: custom! });
        });
      }}>Apply</button>
      <label>Save as <input value={saveName} placeholder="New preset name" onChange={event => { write.reset(); choose({ ...pick, saveName: event.target.value }); }} /></label>
      <button type="button" disabled={!saveName.trim() || !snapshot || write.isPending || invalidDefaults || !!snapshot.suppress.length}
        onClick={() => {
          const { glyph, tint, category } = preset;
          const input: EffectPreset = { name: saveName.trim(), glyph, tint, category, duration,
            concentration: snapshot!.concentration, conditions: snapshot!.conditions, reminders: snapshot!.reminders,
            saves: overrides.saves ?? base.saves, reference: overrides.reference ?? undefined };
          write.mutate({ action: "create", input });
        }}>Save copy</button>
      {!!snapshot?.suppress.length && <span>Remove per-use suppressions before saving a copy.</span>}
      {write.isSuccess && <span role="status">Saved to your library.</span>}
      {write.isError && <span role="alert">Could not save copy.</span>}
    </div>
  </div>;
}
