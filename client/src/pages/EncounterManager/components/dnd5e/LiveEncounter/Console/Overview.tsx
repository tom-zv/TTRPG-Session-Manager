import { linked } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectClock } from "shared/domain/encounters/dnd5e/combat/timing.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { Button } from "src/components/Button/Button.js";
import { getVitalStatus, VITAL_STATUS_LABEL } from "../../Shared/DnD5eEntityRow/vitalStatus.js";
import { memberLabel } from "../../Shared/Effects/useEffectPicker.js";
import { StatusBadges } from "../../Shared/Effects/StatusBadges.js";
import type { LiveEncounterController } from "../useLiveEncounterController.js";
import styles from "../TurnDock.module.css";

export function Overview({ controller }: { controller: LiveEncounterController }) {
  const { board, saves, visibleEntities, handleSelectEntity, targets } = controller;
  if (!controller.isGm || !board?.effects) return null;
  const effects = board.effects;
  const members = new Map(visibleEntities.map(m => [m.instanceId, m]));
  const name = (id: number) => {
    const member = members.get(id);
    return member ? memberLabel(member, true) : "Unavailable";
  };
  const sourceName = (id: number) => name(id) + (members.get(id)?.inGrave ? " (dead)" : "");
  function timing(clock: EffectClock | null) {
    if (!clock) return "Manual";
    return `${clock.remaining} remaining · ${clock.boundary} of ${name(clock.instanceId)}’s turn`;
  }
  const inspect = (member: DnD5eEntity) => <Button size="sm" disabled={!!targets?.draft}
    onClick={() => handleSelectEntity(member.instanceId)}>Inspect {name(member.instanceId)}</Button>;
  const concentrating = visibleEntities.filter(m => m.isConcentrating);
  const deaths = visibleEntities.flatMap(member => {
    const status = getVitalStatus(member);
    return status && status !== "down" ? [{ member, status }] : [];
  });
  return <div className={styles.checks}>
    {!!saves.rows.length && <section><h3>Saves</h3>
      {saves.rows.map(({ prompt, projected, label, rule }) => <p key={prompt.id}>
        {projected ? "Turn end" : prompt.status} · {label} · {rule}
      </p>)}
    </section>}
    {!!concentrating.length && <section><h3>Concentration</h3>
      {concentrating.map(member => {
        const app = effects.applications.find(a => a.source === member.instanceId && a.recipients.some(r => linked(a, r)));
        return <div key={member.instanceId} className={styles.line}>
          {inspect(member)}
          <span>{app ? `${app.snapshot.name} · #${app.id}` : "Manual concentration"}</span>
          <StatusBadges member={member} manage={`Manage concentration for ${name(member.instanceId)}`} />
        </div>;
      })}
    </section>}
    {!!deaths.length && <section><h3>Death saves</h3>
      {deaths.map(({ member, status }) => <div key={member.instanceId} className={styles.line}>
        {inspect(member)} {VITAL_STATUS_LABEL[status]} · {member.deathSaveSuccesses} successes · {member.deathSaveFailures} failures
      </div>)}
    </section>}
    <h3>Active effects</h3>
    {effects.applications.map(app => {
      const active = app.recipients.filter(r => !r.dormant && members.has(r.instanceId));
      if (!active.length) return null;
      return <section key={app.id}>
        <strong>{app.snapshot.name} · #{app.id}</strong> · From {typeof app.source === "number" ? sourceName(app.source) : app.source}
        {active.map(r => <div key={r.id} className={styles.line}>
          {inspect(members.get(r.instanceId)!)}
          <span>{timing(r.clock === undefined ? app.clock : r.clock)}{linked(app, r) && " · Linked"}</span>
          <StatusBadges member={members.get(r.instanceId)!} manage={`Manage effects for ${name(r.instanceId)}`} />
        </div>)}
      </section>;
    })}
    {effects.legacy.map(({ id, condition, instanceId, clock }) => {
      const member = members.get(instanceId);
      return member && <div key={id} className={styles.line}>
        {inspect(member)} {condition.name} · {condition.carry ? "Lasting sheet condition" : timing(clock)}
      </div>;
    })}
    {!effects.applications.length && !effects.legacy.length && <p>No active effects</p>}
  </div>;
}
