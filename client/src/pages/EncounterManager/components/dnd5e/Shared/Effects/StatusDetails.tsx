import { useState } from "react";
import type { EffectSnapshot, EffectTiming } from "shared/DTO/effects/types.js";
import { effectAnchors, type ApplicationIntent } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { linked, recipientEffect } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectApplication, EffectRecipient, PendingEffect } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { controlsEntity } from "shared/domain/encounters/dnd5e/view.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { TrackingForm } from "./TrackingForm.js";
import { memberLabel, type Board } from "./useEffectPicker.js";
import styles from "./StatusDetails.module.css";

type Send = (command: ApplicationIntent) => void;
type DetailsProps = { board: Board; member: DnD5eEntity; close: () => void };

function Exhaustion({ instanceId, current, send }: { instanceId: number; current: number; send: Send }) {
  const [level, setLevel] = useState(current);
  const [confirm, setConfirm] = useState(false);
  return <section className={styles.line}>
    <label>Exhaustion level<select value={level} onChange={e => setLevel(Number(e.target.value))}>
      {[0, 1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n}</option>)}
    </select></label>
    <Button size="sm" disabled={level === current} onClick={() => {
      if (level === 6) setConfirm(true);
      else send({ type: "exhaustion", instanceId, level });
    }}>Set level</Button>
    {confirm && <ConfirmDialog isOpen title="Lethal exhaustion?" danger confirmLabel="Apply level six"
      message="Level six causes death. The combatant will remain on the board."
      onCancel={() => setConfirm(false)} onConfirm={() => {
        setConfirm(false);
        send({ type: "exhaustion", instanceId, level: 6, confirmed: true });
      }} />}
  </section>;
}

function Check({ prompt, application, send }: { prompt: PendingEffect; application?: EffectApplication; send?: Send }) {
  const { id, save, revision, applicationId } = prompt;
  const origin = applicationId === 0 ? "Manual concentration" : `${application?.snapshot.name ?? "Application"} · #${applicationId}`;
  const label = `${origin} · check #${id}`;
  const [ability, setAbility] = useState(save.ability);
  const [dc, setDC] = useState(String(save.dc ?? ""));
  return <section aria-label={label}>
    <strong>{label}</strong>
    <p>{prompt.reason === "concentration" ? "Concentration" : "Repeat"} · {save.ability.toUpperCase()} DC {save.dc ?? "manual"}</p>
    <p>{prompt.status} · occurrence {prompt.occurrenceId}</p>
    {send && <details><summary>Override this check only</summary>
      <div className={styles.line}>
        <label>Check ability<select value={ability} onChange={e => setAbility(e.target.value as typeof ability)}>
          {["str", "dex", "con", "int", "wis", "cha"].map(a => <option key={a} value={a}>{a.toUpperCase()}</option>)}
        </select></label>
        <label>Check DC<input type="number" min="1" placeholder="Manual" value={dc} onChange={e => setDC(e.target.value)} /></label>
        <Button size="sm" disabled={!!dc && (!Number.isSafeInteger(Number(dc)) || Number(dc) < 1)}
          onClick={() => send({ type: "resolve", outcome: "override", pendingId: id, revision, ability, dc: dc ? Number(dc) : null })}>
          Update check</Button>
      </div>
    </details>}
  </section>;
}

function describe(board: Board, id: number) {
  const member = board.members.find(m => m.instanceId === id);
  return member ? memberLabel(member, board.viewer.isGm) : "Unavailable combatant";
}

function timing(board: Board, { anchor, boundary }: EffectTiming) {
  return boundary + " of " + (typeof anchor === "object" ? describe(board, anchor.instanceId) : anchor) + " turn";
}

function Rules({ board, snapshot, remaining }: { board: Board; snapshot: EffectSnapshot; remaining?: number }) {
  const { duration, concentration, conditions, implications, suppress, saves, reminders, reference } = snapshot;
  return <>
    <p>{duration.kind === "manual" ? "Manual duration" :
      (duration.kind === "nextTurn" ? "Next turn" : duration.count + " " + duration.kind) + " · " + timing(board, duration)}
      {remaining !== undefined && ` · ${remaining} remaining`}{concentration && " · Requires concentration"}</p>
    {conditions.map(c => <p key={c.name}>{c.name}{c.dependsOn && " depends on " + c.dependsOn}
      {suppress.includes(c.name) && " · suppressed"}</p>)}
    {implications.map(({ parent, child }) => <p key={parent + child}>{parent} implies {child}</p>)}
    {saves.map((s, i) => <p key={i}>{s.ability.toUpperCase()} DC {s.dc ?? "manual"} · {timing(board, s)}
      {" · success "}{s.onSuccess === "endRecipient" ? "ends for target" : s.onSuccess === "endApplication" ? "ends for everyone" : "manual"}
      {" · failure "}{s.onFailure}</p>)}
    {reminders?.map((r, i) => <p key={i}>{r.context} · {r.text}</p>)}
    {reference && <p>{reference}</p>}
  </>;
}

export function references(app: EffectApplication, id: number) {
  return app.source === id || effectAnchors(app.snapshot).includes(id)
    || app.recipients.some(r => effectAnchors(r.overrides).includes(id));
}

function Application({ board, app, instanceId, send }: {
  board: Board; app: EffectApplication; instanceId: number; send?: Send;
}) {
  const [editing, setEditing] = useState<"whole" | number>();
  const { viewer, targets } = board;
  const { source, snapshot, recipients } = app;
  const eligible = (id: number) => targets?.members.some(m => m.instanceId === id);
  const accessible = viewer.isGm || ((typeof source !== "number" || eligible(source))
    && effectAnchors(snapshot).every(eligible));
  const canEdit = (r: EffectRecipient) => viewer.isGm || (eligible(r.instanceId) && effectAnchors(r.overrides).every(eligible));
  const whole = send && accessible && recipients.every(canEdit);
  // A player never edits an effect linked to a creature they cannot see; removing it from their own target stays.
  const seen = (id: number) => board.members.some(m => m.instanceId === id);
  const hidden = (r: EffectRecipient) => !viewer.isGm
    && [source, ...effectAnchors(recipientEffect(app, r))].some(id => typeof id === "number" && !seen(id));
  const editable = (r: EffectRecipient) => !!send && accessible && canEdit(r);
  const removable = (r: EffectRecipient) => editable(r) || (!!send && eligible(r.instanceId) && hidden(r));
  if (editing !== undefined && !(editing === "whole" ? whole : recipients.some(r => r.id === editing && editable(r)))) setEditing(undefined);
  const deadSource = viewer.isGm && typeof source === "number" && board.members.some(m => m.instanceId === source && m.inGrave);
  const identity = { applicationId: app.id, revision: app.revision };
  const anchor = viewer.isGm && references(app, instanceId);
  const visible = recipients.filter(r => r.instanceId === instanceId || anchor
    || (app.source === instanceId && board.members.some(m => m.instanceId === r.instanceId)));
  if (!visible.length && !anchor) return null;
  return <section aria-label={snapshot.name + " application " + app.id}>
    <strong>{snapshot.name} · #{app.id}{snapshot.variant && " · " + snapshot.variant.name}</strong>
    <p>Source · {typeof source === "number" ? describe(board, source) + (deadSource ? " (dead)" : "") : source}</p>
    {anchor && <p>Before removing this combatant, reassign the source or turn, switch to manual tracking or end the effect.</p>}
    {visible.map(r => {
      const target = { ...identity, recipientId: r.id };
      const effect = recipientEffect(app, r);
      const clock = r.clock === undefined ? app.clock : r.clock;
      return <div key={r.id} className={styles.target}>
        <strong>{describe(board, r.instanceId)} · temporary{r.dormant && " · dormant"}</strong>
        <Rules board={board} snapshot={effect} remaining={clock?.remaining} />
        {send && removable(r) && <>
          <div className={styles.line}>
            {editable(r) && <>
              <Button size="sm" onClick={() => setEditing(r.id)}>Edit target</Button>
              {clock && <Button size="sm" onClick={() => send({ ...target, type: "recipient", overrides: {}, refresh: true })}>
                Refresh target</Button>}
              {effect.conditions.filter(c => !effect.suppress.includes(c.name)).map(c =>
                <Button key={c.name} size="sm" onClick={() => send({ ...target, type: "suppress", condition: c.name })}>
                  End only {c.name}</Button>)}
            </>}
            <Button size="sm" variant="danger-ghost" onClick={() => send({ ...target, type: "remove" })}>Remove from target</Button>
          </div>
          {editing === r.id && editable(r) && <TrackingForm board={board} app={app} recipient={r} send={send} cancel={() => setEditing(undefined)} />}
        </>}
      </div>;
    })}
    {whole && <details>
      <summary>Whole application · {recipients.map(r => describe(board, r.instanceId)).join(", ")}</summary>
      <Rules board={board} snapshot={snapshot} remaining={app.clock?.remaining} />
      <div className={styles.line}>
        <Button size="sm" onClick={() => setEditing("whole")}>Edit application</Button>
        {snapshot.duration.kind !== "manual" && <Button size="sm" onClick={() => send({ ...identity, type: "edit", refresh: true })}>
          Refresh application</Button>}
        <Button size="sm" variant="danger-ghost" onClick={() => send({ ...identity, type: "remove" })}>End whole application</Button>
      </div>
      {editing === "whole" && <TrackingForm board={board} app={app} send={send} cancel={() => setEditing(undefined)} />}
    </details>}
  </section>;
}

export function StatusDetails({ board, member, close }: DetailsProps) {
  const { effects, viewer, targets } = board;
  const { instanceId } = member;
  // A correction can restore an old application revision. Keep the matching board version too.
  const [{ version, revisions }] = useState(() => ({
    version: targets?.version, revisions: new Map(effects?.applications.map(app => [app.id, app.revision])),
  }));
  const [status, setStatus] = useState<"ready" | "sending" | "failed">("ready");
  const stale = version !== targets?.version || effects?.applications.some(app => revisions.get(app.id) !== app.revision);
  const writable = targets?.actions && targets.phase !== "ended";
  const targetable = writable && targets.members.some(m => m.instanceId === instanceId);
  const grave = writable && viewer.isGm && member.inGrave && board.selected?.instanceId === instanceId;
  const submit: Send | undefined = targetable || grave ? async command => {
    if (version === undefined || stale || status !== "ready" || !targets.actions) return;
    setStatus("sending");
    if (await targets.actions.effects.apply(version, command)) close();
    else setStatus("failed");
  } : undefined;
  const send = targetable ? submit : undefined;
  const checks = controlsEntity(viewer, member) ? effects?.pending.filter(p => p.instanceId === instanceId) : [];
  const manual = effects?.manualConcentration.includes(instanceId);
  const mayEnd = manual || effects?.applications.some(app => app.source === instanceId && app.recipients.some(r => linked(app, r))
    && (viewer.isGm || app.recipients.every(r => targets?.members.some(m => m.instanceId === r.instanceId))));
  return <>
    {stale && <p role="alert">Board changed. Reopen to review current tracking.</p>}
    {status === "failed" && <p role="alert">Change refused. Review your draft before retrying.
      {!stale && <Button size="sm" onClick={() => setStatus("ready")}>Review draft</Button>}</p>}
    <fieldset className={styles.panel} disabled={stale || status !== "ready" || targets?.draft?.pending}>
      {checks?.map(p => <Check key={p.id + "/" + p.revision} prompt={p}
        application={effects?.applications.find(app => app.id === p.applicationId)} send={send} />)}
      {manual && <p>Manual concentration · no linked effect</p>}
      {send && mayEnd && <Button size="sm" onClick={() => send({ type: "endConcentration", instanceId })}>
        {manual ? "End manual concentration" : "End concentration and linked effects"}</Button>}
      {effects?.legacy.filter(f => f.instanceId === instanceId).map(({ id, condition, clock }) => <section key={id}>
        {condition.name} · {condition.carry ? "Lasting sheet condition" : clock
          ? `Legacy · ${clock.remaining} remaining · ${clock.boundary} of turn` : condition.duration === null
            ? "Legacy · manual" : "Legacy · unknown timing"}
        {send && !condition.carry && <Button size="sm" onClick={() => send({ type: "removeLegacy", id })}>Remove legacy condition</Button>}
      </section>)}
      {send && effects?.fallenProne.includes(instanceId) && <Button size="sm"
        disabled={member.conditions?.some(c => c.name.toLowerCase() === "unconscious")}
        onClick={() => send({ type: "stand", instanceId })}>Stand up after falling</Button>}
      {effects?.applications.map(app => <Application key={app.id} board={board} app={app} instanceId={instanceId}
        send={grave && references(app, instanceId) ? submit : send} />)}
      {viewer.isGm && send && <Exhaustion instanceId={instanceId} current={member.exhaustion ?? 0} send={send} />}
      {targetable && !targets.draft && <Button size="sm" onClick={() => { close(); board.open(instanceId); }}>
        Add another source or effect</Button>}
    </fieldset>
  </>;
}
