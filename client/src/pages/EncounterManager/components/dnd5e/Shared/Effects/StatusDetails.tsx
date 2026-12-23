import { useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { hashKey } from "@tanstack/react-query";
import type { EffectSnapshot, EffectTiming } from "shared/DTO/effects/types.js";
import { effectAnchors, type ApplicationIntent } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { linked, recipientEffect } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectApplication, EffectRecipient, EffectsState, PendingEffect } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { controlsEntity } from "shared/domain/encounters/dnd5e/view.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import { TrackingForm } from "./TrackingForm.js";
import { memberLabel, shownEffectName, type Board } from "./useEffectPicker.js";
import styles from "./StatusDetails.module.css";
import { useBoardHeld } from "../BoardHold.js";

type Send = (command: ApplicationIntent) => void;
type DetailsProps = { board: Board; member: DnD5eEntity; close: () => void };

/** Everything here acts at once, so nothing is offered while the board waits for a newer one. */
function SendButton({ disabled, ...props }: ComponentProps<typeof Button>) {
  const held = useBoardHeld();
  return <Button {...props} disabled={disabled || held} />;
}

function Exhaustion({ instanceId, current, send }: { instanceId: number; current: number; send: Send }) {
  const [level, setLevel] = useState(current);
  const [confirm, setConfirm] = useState(false);
  return <section className={styles.line}>
    <label>Exhaustion level<select value={level} onChange={e => setLevel(Number(e.target.value))}>
      {[0, 1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n}</option>)}
    </select></label>
    <SendButton size="sm" disabled={level === current} onClick={() => {
      if (level === 6) setConfirm(true);
      else send({ type: "exhaustion", instanceId, level });
    }}>Set level</SendButton>
    {confirm && <ConfirmDialog isOpen title="Lethal exhaustion?" danger confirmLabel="Apply level six"
      message="Level six causes death. The combatant will remain on the board."
      onCancel={() => setConfirm(false)} onConfirm={() => {
        setConfirm(false);
        send({ type: "exhaustion", instanceId, level: 6, confirmed: true });
      }} />}
  </section>;
}

function Check({ prompt, application, send, board }: { prompt: PendingEffect; application?: EffectApplication; send?: Send; board: Board }) {
  const { id, save, revision, applicationId } = prompt;
  const origin = applicationId === 0 ? "Manual concentration" : `${application ? shownEffectName(board.viewer, board.members, application) : "Application"} · #${applicationId}`;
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
        <label>Check DC<input type="number" min="1" max={Number.MAX_SAFE_INTEGER} placeholder="Manual" value={dc} onChange={e => setDC(e.target.value)} /></label>
        <SendButton size="sm" disabled={!!dc && (!Number.isSafeInteger(Number(dc)) || Number(dc) < 1)}
          onClick={() => send({ type: "resolve", outcome: "override", pendingId: id, revision, ability, dc: dc ? Number(dc) : null })}>
          Update check</SendButton>
      </div>
    </details>}
  </section>;
}

/** A combatant as this viewer may name it. One they are not shown is only "unavailable". */
export function describe(board: Board, id: number) {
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
  // A player never edits an effect linked to a creature that is not eligible for them, but may remove it from their
  // own eligible target whatever state its source or anchor is in, as the server allows.
  const editable = (r: EffectRecipient) => !!send && accessible && canEdit(r);
  const removable = (r: EffectRecipient) => editable(r) || (!!send && eligible(r.instanceId));
  if (editing !== undefined && !(editing === "whole" ? whole : recipients.some(r => r.id === editing && editable(r)))) setEditing(undefined);
  const deadSource = viewer.isGm && typeof source === "number" && board.members.some(m => m.instanceId === source && m.inGrave);
  const identity = { applicationId: app.id, revision: app.revision };
  const anchor = viewer.isGm && references(app, instanceId);
  const visible = recipients.filter(r => r.instanceId === instanceId || anchor
    || (app.source === instanceId && board.members.some(m => m.instanceId === r.instanceId)));
  if (!visible.length && !anchor) return null;
  const shownName = shownEffectName(viewer, board.members, app, snapshot.name);
  return <section aria-label={shownName + " application " + app.id}>
    <strong>{shownName} · #{app.id}{snapshot.variant && " · " + snapshot.variant.name}</strong>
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
              {clock && <SendButton size="sm" onClick={() => send({ ...target, type: "recipient", overrides: {}, refresh: true })}>
                Refresh target</SendButton>}
              {effect.conditions.filter(c => !effect.suppress.includes(c.name)).map(c =>
                <SendButton key={c.name} size="sm" onClick={() => send({ ...target, type: "suppress", condition: c.name })}>
                  End only {c.name}</SendButton>)}
            </>}
            <SendButton size="sm" variant="danger-ghost" onClick={() => send({ ...target, type: "remove" })}>Remove from target</SendButton>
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
        {snapshot.duration.kind !== "manual" && <SendButton size="sm" onClick={() => send({ ...identity, type: "edit", refresh: true })}>
          Refresh application</SendButton>}
        <SendButton size="sm" variant="danger-ghost" onClick={() => send({ ...identity, type: "remove" })}>End whole application</SendButton>
      </div>
      {editing === "whole" && <TrackingForm board={board} app={app} send={send} cancel={() => setEditing(undefined)} />}
    </details>}
  </section>;
}

/** The effects this panel showed at the last review that now show something else or are gone. */
function changedEffects(board: Board, instanceId: number, before?: EffectsState) {
  const { viewer, members, effects } = board;
  const seen = (id: unknown) => viewer.isGm || members.some(m => m.instanceId === id);
  const shown = (app: EffectApplication) => app.recipients.some(r => r.instanceId === instanceId
    || (app.source === instanceId && seen(r.instanceId))) || (viewer.isGm && references(app, instanceId));
  // Compare only what the viewer is shown, so a change to a creature they cannot see is not announced.
  const content = ({ source, snapshot, clock, recipients }: EffectApplication) => hashKey([JSON.parse(JSON.stringify(
    { source, snapshot, clock, recipients: recipients.filter(r => seen(r.instanceId)) },
    (key, value: unknown) => (key === "source" || key === "instanceId") && typeof value === "number" && !seen(value) ? null : value))]);
  const label = (app: EffectApplication) => `${shownEffectName(viewer, members, app)} · #${app.id}`;
  const changed: string[] = [];
  const ended: string[] = [];
  for (const old of before?.applications.filter(shown) ?? []) {
    const now = effects?.applications.find(app => app.id === old.id);
    if (!now || !shown(now)) ended.push(label(old));
    else if (content(old) !== content(now)) changed.push(label(now));
  }
  return { changed, ended };
}

function BoardChanged({ changed, ended, proceed }: ReturnType<typeof changedEffects> & { proceed: () => void }) {
  const continueRef = useRef<HTMLButtonElement>(null);
  // The form below is disabled while this shows, so a focused control in it would drop focus to the page.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body || (active instanceof HTMLElement && active.matches(":disabled"))) {
      continueRef.current?.focus();
    }
  }, []);
  return <p role="alert" className={styles.prompt}>Board changed. {changed.length > 0 && `${changed.join(", ")} changed. The current values are shown, so check them against your draft. `}
    {ended.length > 0 && `No longer here: ${ended.join(", ")}. `}
    {!changed.length && !ended.length && "The effects shown here are the same. "}
    <Button size="sm" ref={continueRef} onClick={proceed}>Continue</Button></p>;
}

export function StatusDetails({ board, member, close }: DetailsProps) {
  const { effects, viewer, targets } = board;
  const { instanceId } = member;
  const held = useBoardHeld();
  // A correction can restore an old application revision. Keep the board it was read on too.
  const [reviewed, setReviewed] = useState({ play: targets?.seen.play, effects });
  const [status, setStatus] = useState<"ready" | "sending" | "failed" | "unconfirmed">("ready");
  const moved = reviewed.play !== targets?.seen.play || effects?.applications.some(app =>
    reviewed.effects?.applications.find(old => old.id === app.id)?.revision !== app.revision);
  // The viewer's own change arrives before its acknowledgement.
  const stale = moved && status !== "sending";
  const writable = targets?.actions && targets.phase !== "ended";
  const targetable = writable && targets.members.some(m => m.instanceId === instanceId);
  const grave = writable && viewer.isGm && member.inGrave && board.selected?.instanceId === instanceId;
  const submit: Send | undefined = targetable || grave ? async command => {
    if (held || moved || status !== "ready" || !targets.actions) return;
    setStatus("sending");
    if (await targets.actions.effects.apply(targets.version, command)) close();
    else setStatus(board.lastSendUnconfirmed() ? "unconfirmed" : "failed");
  } : undefined;
  const send = targetable ? submit : undefined;
  const checks = controlsEntity(viewer, member) ? effects?.pending.filter(p => p.instanceId === instanceId) : [];
  const manual = effects?.manualConcentration.includes(instanceId);
  const mayEnd = manual || effects?.applications.some(app => app.source === instanceId && app.recipients.some(r => linked(app, r))
    && (viewer.isGm || app.recipients.every(r => targets?.members.some(m => m.instanceId === r.instanceId))));
  // Continue removes itself and the form is disabled until then, so focus moves to this stable container first.
  const root = useRef<HTMLDivElement>(null);
  return <div ref={root} tabIndex={-1} className={styles.root}>
    {stale && <BoardChanged {...changedEffects(board, instanceId, reviewed.effects)} proceed={() => {
      root.current?.focus();
      setReviewed({ play: targets?.seen.play, effects });
      setStatus("ready");
    }} />}
    {(status === "failed" || status === "unconfirmed") && <p role="alert">{status === "failed"
      ? "Change refused. Review your draft before retrying." : NO_ANSWER_NOTICE}
      {!stale && <Button size="sm" onClick={() => setStatus("ready")}>Review draft</Button>}</p>}
    <fieldset className={styles.panel} disabled={stale || status !== "ready" || targets?.draft?.pending}>
      {checks?.map(p => <Check key={p.id + "/" + p.revision} prompt={p}
        application={effects?.applications.find(app => app.id === p.applicationId)} send={send} board={board} />)}
      {manual && <p>Manual concentration · no linked effect</p>}
      {send && mayEnd && <SendButton size="sm" onClick={() => send({ type: "endConcentration", instanceId })}>
        {manual ? "End manual concentration" : "End concentration and linked effects"}</SendButton>}
      {effects?.legacy.filter(f => f.instanceId === instanceId).map(({ id, condition, clock }) => <section key={id}>
        {condition.name} · {condition.carry ? "Lasting sheet condition" : clock
          ? `Legacy · ${clock.remaining} remaining · ${clock.boundary} of turn` : condition.duration === null
            ? "Legacy · manual" : "Legacy · unknown timing"}
        {send && !condition.carry && <SendButton size="sm" onClick={() => send({ type: "removeLegacy", id })}>Remove legacy condition</SendButton>}
      </section>)}
      {send && effects?.fallenProne.includes(instanceId) && <SendButton size="sm"
        disabled={member.conditions?.some(c => c.name.toLowerCase() === "unconscious")}
        onClick={() => send({ type: "stand", instanceId })}>Stand up after falling</SendButton>}
      {effects?.applications.map(app => <Application key={app.id} board={board} app={app} instanceId={instanceId}
        send={grave && references(app, instanceId) ? submit : send} />)}
      {viewer.isGm && send && <Exhaustion key={member.exhaustion ?? 0} instanceId={instanceId} current={member.exhaustion ?? 0} send={send} />}
      {targetable && !targets.draft && <Button size="sm" onClick={() => { close(); board.open(instanceId); }}>
        Add another source or effect</Button>}
    </fieldset>
  </div>;
}
