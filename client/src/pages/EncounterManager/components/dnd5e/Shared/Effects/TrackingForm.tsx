import { useEffect, useRef, useState } from "react";
import type { DamageTiming, EffectOverrides, EffectPreset, EffectSnapshot } from "shared/DTO/effects/types.js";
import { CHANGE_HOSTS } from "shared/domain/dnd5e/changeForm.js";
import { validStatChanges } from "shared/domain/dnd5e/statChange.js";
import { resolveEffectSnapshot, rulesOf } from "shared/domain/dnd5e/effects/spec.js";
import { effectAnchors, type ApplicationIntent } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import {
  activeConditions, linked, recipientEffect, sameConcentration, type HeldConcentration,
} from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { ApplicationSource, EffectApplication, EffectRecipient } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { Button } from "src/components/Button/Button.js";
import { ChangesField, UNFINISHED_CHANGE } from "src/pages/Compendium/components/changes/ChangesField.js";
import { TrackingFields } from "src/pages/Compendium/components/effects/TrackingFields.js";
import { isPlainCondition } from "./causes.js";
import { damageTimingText } from "./effectText.js";
import { memberLabel, replacedHold, shownEffectName, warnings, type Board } from "./useEffectPicker.js";
import styles from "./StatusDetails.module.css";
import { useBoardHeld } from "../BoardHold.js";

function frozenRules(snapshot: EffectSnapshot): EffectPreset {
  const { name, saves, damageTiming } = snapshot;
  return { name, ...rulesOf<unknown>(snapshot), ...(damageTiming && { damageTiming }),
    saves: saves.map(({ dc, ...save }) => ({
      ...save, dc: dc === null ? { kind: "manual" } : { kind: "fixed", value: dc },
    })) };
}

// An omitted field keeps the current live value, including a previous recipient override.
function preview(snapshot: EffectSnapshot, overrides: EffectOverrides) {
  const result = resolveEffectSnapshot(frozenRules(snapshot), {
    overrides: { ...overrides, suppress: overrides.suppress ?? snapshot.suppress },
  });
  return result.ok ? result.value : undefined;
}

/** When the GM is reminded of an effect's damage. Nothing is chosen for them, and nothing is dealt. */
const DAMAGE_TIMINGS: Record<string, DamageTiming> = {
  sourceStart: { anchor: "source", boundary: "start" }, sourceEnd: { anchor: "source", boundary: "end" },
  targetStart: { anchor: "target", boundary: "start" }, targetEnd: { anchor: "target", boundary: "end" },
};

type Props = {
  board: Board;
  app: EffectApplication;
  recipient?: EffectRecipient;
  send: (command: ApplicationIntent) => void;
  cancel: () => void;
};

export function TrackingForm({ board, app, recipient, send, cancel }: Props) {
  const held = useBoardHeld();
  const [entered, setPatch] = useState<EffectOverrides>({});
  // Only a source the user picked is a change. Otherwise the form follows the application.
  const [picked, setPicked] = useState<ApplicationSource>();
  const source = picked ?? app.source;
  // A source's turn needs a combatant as the source. Without one the effect's own such timing goes with the edit, unsaid.
  const lasts = (timing?: DamageTiming | null) => timing?.anchor !== "source" || typeof source === "number";
  const { damageTiming: chosenTiming, ...rules } = entered;
  const patch: EffectOverrides = chosenTiming === undefined || !lasts(chosenTiming) ? rules : entered;
  const [chosen, setChoice] = useState<"without" | { source: ApplicationSource; play: number; replaces?: HeldConcentration }>();
  const { members, seen: { play } } = board.targets!;
  const dead = board.members.find(m => m.inGrave && m.instanceId === app.source);
  const current = recipient ? recipientEffect(app, recipient) : app.snapshot;
  const base = frozenRules(current);
  const draft = preview(current, patch);
  const affected = recipient ? [recipient] : app.recipients;
  const effective = affected.map(r => recipient || !draft ? draft : preview(draft, r.overrides));
  const warning = effective.flatMap((rule, index) => {
    const target = members.find(m => m.instanceId === affected[index].instanceId);
    return target && rule && !affected[index].dormant
      ? warnings([target], [...activeConditions(rule, app.impliedConditions)], board.viewer.isGm) : [];
  });
  const concentrating = effective.some(r => r?.concentration);
  const conflict = typeof source === "number" && (board.effects?.manualConcentration.includes(source)
    || board.effects?.applications.some(other => other.id !== app.id && other.source === source
      && other.recipients.some(r => linked(other, r))));
  const hold = replacedHold(board, source, app.id);
  // Consent to end one concentration does not carry over to another source or to whatever took its place.
  // A choice that does not name what it ends is for the board it was made on.
  const agreed = typeof chosen === "object" ? chosen : undefined;
  const stands = agreed?.source === source && (agreed.replaces
    ? !!hold && sameConcentration(hold.held, agreed.replaces) : agreed.play === play);
  const choice = stands ? "replace" : chosen === "without" ? chosen : undefined;
  const needsChoice = concentrating && (typeof source !== "number" || conflict || choice === "without");
  const timing = patch.damageTiming === undefined ? current.damageTiming : patch.damageTiming ?? undefined;
  const damageTiming = lasts(timing) ? timing : undefined;
  const timed = typeof source !== "number" && ((draft && draft.duration.kind !== "manual" && draft.duration.anchor === "source")
    || effective.some(r => r && (r.saves.some(save => save.anchor === "source")
      || (r.duration.kind !== "manual" && r.duration.anchor === "source"))));
  // A player's draft never outlives a creature it selected: once one stops being visible the form closes unsent.
  const everSeen = useRef(new Set<number>());
  board.members.forEach(m => everSeen.current.add(m.instanceId));
  const lost = !board.viewer.isGm && [source, ...effectAnchors(patch)].some(id =>
    typeof id === "number" && everSeen.current.has(id) && !board.members.some(m => m.instanceId === id));
  useEffect(() => { if (lost) cancel(); }, [lost, cancel]);
  const invalidAnchor = effectAnchors(patch).some(id => !members.some(m => m.instanceId === id));
  // A buried source may stay displayed, but new concentration needs a caster in play.
  const buriedConcentration = typeof source === "number" && source === dead?.instanceId
    && effective.some((rule, index) => rule?.concentration && !recipientEffect(app, affected[index]).concentration);
  const invalidDC = patch.saves?.some(s => s.dc.kind !== "fixed" && (typeof source === "number" || s.dc.kind !== "manual"));
  const conditions = patch.conditions ?? current.conditions;
  const changes = patch.changes ?? current.changes ?? [];
  const error = !validStatChanges(changes) ? UNFINISHED_CHANGE
    : conditions.some(c => c.name === "exhaustion") ? "Use the Exhaustion control separately."
    : invalidDC ? "Enter a fixed DC for the edited save."
    : invalidAnchor ? "Choose an available combatant for each turn."
    : effective.some(r => !r) ? "Check tracking fields, dependencies and suppressed conditions on each target."
    : timed ? "Choose a combatant source or change all source turns, including target overrides."
    : buriedConcentration ? "Concentration needs a source in play. Choose another source or drop concentration."
    : needsChoice && recipient ? "Change concentration on the whole application first."
    : needsChoice && !choice ? !agreed?.replaces ? "Choose how to handle concentration."
    : agreed.source !== source ? "Source changed. Choose again." : "Concentration changed. Choose again." : undefined;
  const change = (delta: EffectOverrides) => {
    setChoice(undefined);
    setPatch({ ...entered, ...delta });
  };
  const caster = board.basis?.entities.find(m => m.instanceId === source);
  const sourceLabel = caster && memberLabel(caster, board.viewer.isGm);
  const identity = { applicationId: app.id, revision: app.revision };
  if (lost) return null;
  const save = () => {
    if (error) return;
    if (recipient) send({ ...identity, type: "recipient", recipientId: recipient.id, overrides: patch });
    else send({ ...identity, type: "edit", overrides: patch, ...(source !== app.source && { source }),
      ...(needsChoice && { concentration: choice }),
      ...(needsChoice && stands && agreed.replaces && { replaces: agreed.replaces }) });
  };
  return <div className={styles.form}>
    <strong>{recipient ? "Edit this target" : "Edit for everyone"} · {shownEffectName(board.viewer, board.members, app, current.name)}</strong>
    <p>{recipient ? "Other targets keep their timing. " : ""}Only what you change here is changed. Saves already waiting stay as they are.</p>
    {!recipient && <div className={styles.line}>
      <label>Application source<select value={source} onChange={e => {
        const value = e.target.value;
        const next: ApplicationSource = value === "manual" || value === "environment" ? value : Number(value);
        setPicked(next === app.source ? undefined : next);
        setChoice(undefined);
      }}>
        <option value="manual">Manual</option>
        <option value="environment">Environment</option>
        {dead && <option value={dead.instanceId}>{memberLabel(dead, board.viewer.isGm)} (dead)</option>}
        {typeof source === "number" && source !== dead?.instanceId && !members.some(m => m.instanceId === source)
          && <option disabled value={source}>Unavailable source</option>}
        {members.map(m => <option key={m.instanceId} value={m.instanceId}>{memberLabel(m, board.viewer.isGm)}</option>)}
      </select></label>
      <Button size="sm" onClick={() => {
        setPicked(app.source === "manual" ? undefined : "manual");
        change({ duration: { kind: "manual" }, saves: [], concentration: false });
      }}>Set manual tracking</Button>
    </div>}
    {!recipient && board.viewer.isGm && !isPlainCondition(app) && <div className={styles.timing}>
      <label>Damage timing<select value={Object.keys(DAMAGE_TIMINGS).find(key => DAMAGE_TIMINGS[key].anchor === damageTiming?.anchor
        && DAMAGE_TIMINGS[key].boundary === damageTiming.boundary) ?? ""} onChange={e => {
        const next = DAMAGE_TIMINGS[e.target.value];
        const same = next?.anchor === current.damageTiming?.anchor && next?.boundary === current.damageTiming?.boundary;
        change({ damageTiming: same ? undefined : next ?? null });
      }}>
        <option value="">No timing</option>
        {Object.entries(DAMAGE_TIMINGS).map(([key, timing]) => <option key={key} value={key} disabled={timing.anchor === "source" && typeof source !== "number"}>
          {damageTimingText(timing, sourceLabel)}</option>)}
      </select></label>
      <p>Remind the GM when a hit is due. The GM enters the damage.</p>
      <p>Changes start at the next matching turn. Existing hits keep their timing.</p>
    </div>}
    {board.viewer.isGm && !isPlainCondition(app) && <fieldset>
      <legend>Changes to numbers</legend>
      <ChangesField rows={changes} host={CHANGE_HOSTS.board}
        change={rows => change({ changes: JSON.stringify(rows) === JSON.stringify(current.changes ?? []) ? undefined : rows })} />
    </fieldset>}
    <TrackingFields base={base} combatants={members.map(m => ({ id: m.instanceId, name: memberLabel(m, board.viewer.isGm) }))} rules={{ ...patch, reference: patch.reference ?? undefined }} change={change} />
    {base.reference && <label><input type="checkbox" checked={patch.reference === null}
      onChange={e => change({ reference: e.target.checked ? null : undefined })} /> Clear reference</label>}
    {needsChoice && !recipient && hold && <p>{hold.ends}</p>}
    {needsChoice && !recipient && <div className={styles.line}>
      {conflict && <Button size="sm" aria-pressed={choice === "replace"} onClick={() => setChoice({ source, play, replaces: hold?.held })}>
        Replace concentration</Button>}
      <Button size="sm" aria-pressed={choice === "without"} onClick={() => setChoice(choice === "without" ? undefined : "without")}>
        Drop concentration for all targets</Button>
    </div>}
    {warning.length > 0 && <p role="alert">Possible immunity · {warning.join(", ")}</p>}
    {error && <p role="alert">{error}</p>}
    <div className={styles.line}>
      <Button size="sm" variant="primary" disabled={held || !!error || (source === app.source && !choice
        && !Object.values(patch).some(value => value !== undefined))} onClick={save}>Save tracking</Button>
      <Button size="sm" onClick={cancel}>Cancel edit</Button>
    </div>
  </div>;
}
