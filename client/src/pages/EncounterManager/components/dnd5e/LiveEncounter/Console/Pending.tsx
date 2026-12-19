import type { EffectsState, PendingEffect } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { EncounterViewer } from "shared/domain/encounters/dnd5e/view.js";
import { Button } from "src/components/Button/Button.js";
import { calcMod, formatSignedValue } from "../../Shared/dnd5eUtils.js";
import { memberLabel, shownEffectName } from "../../Shared/Effects/useEffectPicker.js";
import type { LiveEncounterController } from "../useLiveEncounterController.js";
import { saveRule, type SaveRow } from "./SaveGrid.js";
import styles from "../TurnDock.module.css";

export function saveRows(effects: EffectsState, due: PendingEffect[], members: DnD5eEntity[], gm: boolean,
  exact: (member: DnD5eEntity) => boolean, concentrationLoss?: boolean, sources: DnD5eEntity[] = members,
  viewer: EncounterViewer = { userId: undefined, isGm: gm }): SaveRow[] {
  const actors = new Map(members.map(m => [m.instanceId, m]));
  const stored = new Set(effects.pending.map(p => p.id));
  const apps = new Map(effects.applications.map(app => [app.id, shownEffectName(viewer, sources, app)]));
  // The identity keeps the stored name: revealing a source changes what is shown, not which check this is.
  const storedApps = new Map(effects.applications.map(app => [app.id, app.snapshot.name]));
  const checks = [...effects.pending, ...due.filter(p => !stored.has(p.id))];
  return checks.flatMap(prompt => {
    const member = actors.get(prompt.instanceId);
    if (!member) return [];
    const { applicationId, id, save } = prompt;
    const name = applicationId === 0 ? "Manual concentration" : `${apps.get(applicationId) ?? "Application"} · #${applicationId}`;
    const who = memberLabel(member, gm);
    const label = `${who} · ${name} · check #${id}`;
    const storedLabel = `${who} · ${applicationId === 0 ? name : `${storedApps.get(applicationId) ?? "Application"} · #${applicationId}`} · check #${id}`;
    const score = member.abilityScores?.[save.ability];
    const value = member.saves?.[save.ability] ?? (Number.isFinite(score) ? calcMod(score) : undefined);
    const modifier = exact(member) && value !== undefined ? formatSignedValue(value) : undefined;
    const projected = !stored.has(id);
    // Projected IDs can be reused for a different recipient after an intervening edit.
    const rule = saveRule(prompt, concentrationLoss);
    const identity = JSON.stringify([prompt, projected, member.controllerRevision, storedLabel, modifier, rule]);
    return [{ prompt, label, identity, projected, modifier, rule }];
  }).sort((a, b) => priority(a) - priority(b));
}

function priority({ prompt }: SaveRow) {
  return prompt.status === "deferred" ? 2 : prompt.reason === "concentration" ? 0 : 1;
}

export function Pending({ controller }: { controller: LiveEncounterController }) {
  const { saves, handleNextTurn, nextTurnDisabled, canEndTurn } = controller;
  const stored = saves.rows.some(row => !row.projected);
  const projected = saves.rows.some(row => row.projected);
  return <div className={styles.checks}>
    <div className={styles.line}>
      {stored && <Button size="sm" disabled={saves.busy} onClick={saves.open}>Resolve saves</Button>}
      {projected && (canEndTurn
        ? <Button size="sm" disabled={nextTurnDisabled} onClick={handleNextTurn.request}>Review turn end</Button>
        : <span>Turn-end saves can be settled when the turn advances.</span>)}
    </div>
    {!saves.rows.length && <p>No pending saves</p>}
    {saves.rows.map(({ prompt, label, projected, rule }) => <p key={prompt.id}>
      <strong>{projected ? "Turn end" : prompt.status === "deferred" ? "Deferred" : "Due"}</strong>
      {" · "}{label} · {rule}
    </p>)}
  </div>;
}
