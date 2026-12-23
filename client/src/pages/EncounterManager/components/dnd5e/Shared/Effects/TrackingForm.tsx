import { useEffect, useRef, useState } from "react";
import type { EffectOverrides, EffectPreset, EffectSnapshot } from "shared/DTO/effects/types.js";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { effectAnchors, type ApplicationIntent } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import {
  activeConditions, linked, recipientEffect, sameConcentration, type HeldConcentration,
} from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { ApplicationSource, EffectApplication, EffectRecipient } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { Button } from "src/components/Button/Button.js";
import { TrackingFields } from "src/pages/Compendium/components/effects/TrackingFields.js";
import { memberLabel, replacedHold, shownEffectName, warnings, type Board } from "./useEffectPicker.js";
import styles from "./StatusDetails.module.css";
import { useBoardHeld } from "../BoardHold.js";

function frozenRules(snapshot: EffectSnapshot): EffectPreset {
  const { name, conditions, concentration, duration, reminders, reference, saves } = snapshot;
  return { name, conditions, concentration, duration, reminders, reference,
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

type Props = {
  board: Board;
  app: EffectApplication;
  recipient?: EffectRecipient;
  send: (command: ApplicationIntent) => void;
  cancel: () => void;
};

export function TrackingForm({ board, app, recipient, send, cancel }: Props) {
  const held = useBoardHeld();
  const [patch, setPatch] = useState<EffectOverrides>({});
  // Only a source the user picked is a change. Otherwise the form follows the application.
  const [picked, setPicked] = useState<ApplicationSource>();
  const source = picked ?? app.source;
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
  const suppressed = patch.suppress ?? current.suppress;
  const error = conditions.some(c => c.name === "exhaustion") ? "Use the Exhaustion control separately."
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
    setPatch({ ...patch, ...delta });
  };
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
    <strong>{recipient ? "Edit this target" : "Edit whole application"} · {shownEffectName(board.viewer, board.members, app, current.name)}</strong>
    <p>Base means current tracking. Only changed fields are sent. Existing checks stay separate.</p>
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
    <TrackingFields base={base} rules={{ ...patch, reference: patch.reference ?? undefined }} change={change} />
    {base.reference && <label><input type="checkbox" checked={patch.reference === null}
      onChange={e => change({ reference: e.target.checked ? null : undefined })} /> Clear reference</label>}
    {suppressed.length > 0 && <Button size="sm" onClick={() => change({ suppress: [] })}>
      Restore suppressed conditions ({suppressed.join(", ")})
    </Button>}
    <details><summary>Combatant IDs for other turns</summary>
      {members.map(m => <p key={m.instanceId}>{m.instanceId} · {memberLabel(m, board.viewer.isGm)}</p>)}
    </details>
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
