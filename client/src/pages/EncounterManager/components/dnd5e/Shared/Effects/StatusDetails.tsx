import { grantTexts } from "shared/domain/dnd5e/effects/spec.js";
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { hashKey } from "@tanstack/react-query";
import { FiMoreHorizontal } from "react-icons/fi";
import type { EffectSnapshot } from "shared/DTO/effects/types.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import { effectAnchors, type ApplicationIntent } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { activeConditions, linked, recipientEffect } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectApplication, EffectRecipient, EffectsState, PendingEffect } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { playerIconKey } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { controlsEntity, shownText } from "shared/domain/encounters/dnd5e/view.js";
import { Button } from "src/components/Button/Button.js";
import { ConditionIcon } from "src/components/CombatEffects/ConditionIcon.js";
import { CONDITION_REMINDERS } from "src/components/CombatEffects/conditionIcons.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { EffectIcon } from "src/pages/Compendium/components/effects/EffectIcon.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import { useBoardHeld } from "../BoardHold.js";
import { CreatureMark } from "../DnD5eEntityRow/CreatureMark.js";
import {
  causeGroups, clockOf, clockText, damageTurns, describe, effectKey, endingOf, isActive, isPlainCondition, needsConsent, references, remainingCauses, savesText,
  shownRecipients, sourceName, turnText, type Cause, type CauseGroup, type DamageTurn,
} from "./causes.js";
import { DueTag, EffectDamage } from "./EffectDamage.js";
import { spanText, titleCase } from "./effectText.js";
import { rollText } from "shared/domain/dnd5e/rollNumbers.js";
import { saveCard } from "../UseAction/saves.js";
import { saveTexts, type SaveText } from "../../LiveEncounter/Console/saveRows.js";
import { LaterSteps, offeredMoments } from "../UseAction/LaterSteps.js";
import { TrackingForm } from "./TrackingForm.js";
import { shownEffectName, warnings, type Board } from "./useEffectPicker.js";
import { useEscapeStep } from "./useEscapeStep.js";
import forms from "./StatusDetails.module.css";
import styles from "./CauseView.module.css";

/** What was done, to be said once it is accepted. `ended` names the conditions another cause may still give. */
type Said = { text: string; ended?: string[]; /** It came from the open form, which is finished with it. */ form?: true };
type Send = (command: ApplicationIntent, said: Said) => void;
type DetailsProps = {
  board: Board; member: DnD5eEntity; close: () => void;
  /** The condition or effect that was pressed. */
  first?: string;
  /** The effect whose overflow is open from the start. */
  app?: number;
  /** Where the keyboard begins: the condition that is shown. */
  start?: RefObject<HTMLElement | null>;
};
type EffectCause = Extract<Cause, { kind: "effect" }>;

/** One step inside the view, which Escape takes back. An effect is named by its ID, a recipient by theirs. */
type Layer =
  | { kind: "panel"; app: number; part: "targets" | "more" }
  | { kind: "form"; app: number; recipient?: number }
  | { kind: "confirm"; app: number; recipient?: number }
  | { kind: "confirm"; app: number; due: number }
  | { kind: "confirm"; concentration: true };

/** Everything here acts at once, so nothing is offered while the board waits for a newer one. */
function Act({ disabled, ...props }: ComponentProps<"button">) {
  const held = useBoardHeld();
  return <button type="button" {...props} disabled={disabled || held} />;
}
const SendButton = ({ disabled, ...props }: ComponentProps<typeof Button>) => {
  const held = useBoardHeld();
  return <Button {...props} disabled={disabled || held} />;
};

function Exhaustion({ name, instanceId, current, send }: { name: string; instanceId: number; current: number; send: Send }) {
  const [level, setLevel] = useState(current);
  const [confirm, setConfirm] = useState(false);
  const said = { text: `${name} is at exhaustion ${level}.` };
  return <section className={`${styles.side} ${styles.line}`} data-section="exhaustion">
    <label>Exhaustion level<select value={level} onChange={e => setLevel(Number(e.target.value))}>
      {[0, 1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n}</option>)}
    </select></label>
    <SendButton size="sm" disabled={level === current} onClick={() => {
      if (level === 6) setConfirm(true);
      else send({ type: "exhaustion", instanceId, level }, said);
    }}>Set level</SendButton>
    {confirm && <ConfirmDialog isOpen title="Lethal exhaustion?" danger confirmLabel="Apply level six"
      message="Level six causes death. The combatant will remain on the board."
      onCancel={() => setConfirm(false)} onConfirm={() => {
        setConfirm(false);
        send({ type: "exhaustion", instanceId, level: 6, confirmed: true }, said);
      }} />}
  </section>;
}

function Check({ prompt, text, send }: { prompt: PendingEffect; text: SaveText; send?: Send }) {
  const { id, save, revision } = prompt;
  const { label, when, round, what, check, apart } = text;
  const [ability, setAbility] = useState(save.ability);
  const [dc, setDC] = useState(String(save.dc ?? ""));
  return <section aria-label={label} className={styles.check}>
    <strong>{[when, round !== undefined && `Round ${round}`, prompt.status === "deferred" && "Deferred"].filter(Boolean).join(" · ")}</strong>
    <p>{[what, check, apart].filter(Boolean).join(" · ")}</p>
    {send && <details><summary>Override this check only</summary>
      <div className={styles.line}>
        <label>Check ability<select value={ability} onChange={e => setAbility(e.target.value as typeof ability)}>
          {["str", "dex", "con", "int", "wis", "cha"].map(a => <option key={a} value={a}>{a.toUpperCase()}</option>)}
        </select></label>
        <label>Check DC<input type="number" min="1" max={Number.MAX_SAFE_INTEGER} placeholder="Manual" value={dc} onChange={e => setDC(e.target.value)} /></label>
        <SendButton size="sm" disabled={!!dc && (!Number.isSafeInteger(Number(dc)) || Number(dc) < 1)}
          onClick={() => send({ type: "resolve", outcome: "override", pendingId: id, revision, ability, dc: dc ? Number(dc) : null }, { text: "Check updated." })}>
          Update check</SendButton>
      </div>
    </details>}
  </section>;
}

/** What a player may change on an effect, as the server allows it. The GM may change all of it. */
function rights(board: Board, app: EffectApplication, may: boolean) {
  const { viewer, targets } = board;
  const eligible = (id: number) => !!targets?.members.some(m => m.instanceId === id);
  const accessible = viewer.isGm || ((typeof app.source !== "number" || eligible(app.source)) && effectAnchors(app.snapshot).every(eligible));
  const canEdit = (r: EffectRecipient) => viewer.isGm || (eligible(r.instanceId) && effectAnchors(r.overrides).every(eligible));
  // A player never edits an effect linked to a creature that is not eligible for them, but may remove it from their
  // own eligible target whatever state its source or anchor is in, as the server allows.
  const editable = (r: EffectRecipient) => may && accessible && canEdit(r);
  return { editable, removable: (r: EffectRecipient) => editable(r) || (may && eligible(r.instanceId)), whole: may && accessible && app.recipients.every(canEdit) };
}

/** The effects this panel showed at the last review that now show something else or are gone. */
function changedEffects(board: Board, instanceId: number, before?: EffectsState) {
  const { viewer, members, effects } = board;
  // When damage is due is the GM's own note.
  const rules = ({ damageTiming, ...rest }: EffectSnapshot) => viewer.isGm ? { ...rest, damageTiming } : rest;
  const seen = (id: unknown) => viewer.isGm || members.some(m => m.instanceId === id);
  const shown = (app: EffectApplication) => app.recipients.some(r => r.instanceId === instanceId
    || (app.source === instanceId && seen(r.instanceId))) || (viewer.isGm && references(app, instanceId));
  // Compare only what the viewer is shown, so a change to a creature they cannot see is not announced.
  const content = ({ source, snapshot, clock, recipients }: EffectApplication) => hashKey([JSON.parse(JSON.stringify(
    { source, snapshot: rules(snapshot), clock, recipients: recipients.filter(r => seen(r.instanceId)) },
    (key, value: unknown) => (key === "source" || key === "instanceId") && typeof value === "number" && !seen(value) ? null : value))]);
  const label = (app: EffectApplication) => shownEffectName(viewer, members, app);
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
  return <p role="alert" className={styles.prompt}>Board changed. {changed.length > 0 && `${changed.join(", ")} changed. Check the current values below. `}
    {ended.length > 0 && `No longer here: ${ended.join(", ")}. `}
    {!changed.length && !ended.length && "The effects shown here are the same. "}
    <Button size="sm" ref={continueRef} onClick={proceed}>Continue</Button></p>;
}

const GroupIcon = ({ group, size }: { group: Pick<CauseGroup, "condition" | "glyph" | "tint">; size: number }) =>
  group.condition ? <ConditionIcon code={group.condition} size={size} tone="ivory" decorative /> : <EffectIcon glyph={group.glyph} tint={group.tint} />;

export function StatusDetails({ board: current, member, first, app: opened, start, close }: DetailsProps) {
  // While the board is read again nobody may act. A draft waits on the last one, and nothing is sent from it.
  const [kept, setKept] = useState(current.targets);
  if (current.targets && current.targets.version !== kept?.version) setKept(current.targets);
  const away = !current.targets && !!kept;
  const board = away ? { ...current, targets: kept } : current;
  const { effects, viewer, members, targets } = board;
  const { instanceId } = member;
  const held = useBoardHeld();
  const who = describe(board, instanceId);
  const play = targets?.seen.play;
  // A correction can restore an old application revision. Keep the board it was read on too.
  const [reviewed, setReviewed] = useState({ play, effects });
  const [status, setStatus] = useState<"ready" | "sending" | "failed" | "unconfirmed">("ready");
  /** How often the board had been read whole when a send went without an answer. */
  const [since, setSince] = useState(0);
  const [done, setDone] = useState<Said & { command?: ApplicationIntent }>();
  const groups = causeGroups(board, instanceId);
  const [picked, setPicked] = useState(() => first ?? groups[0]?.key);
  const [stack, setLayers] = useState<Layer[]>(opened === undefined ? [] : [{ kind: "panel", app: opened, part: "more" }]);

  const writable = targets?.actions && targets.phase !== "ended";
  const targetable = !!writable && targets.members.some(m => m.instanceId === instanceId);
  const grave = !!writable && viewer.isGm && member.inGrave && board.selected?.instanceId === instanceId;
  const may = (app: EffectApplication) => targetable || (!!grave && references(app, instanceId));
  const application = (id: number) => effects?.applications.find(app => app.id === id);
  const manual = effects?.manualConcentration.includes(instanceId);
  const mayEnd = manual || effects?.applications.some(app => app.source === instanceId && app.recipients.some(r => linked(app, r))
    && (viewer.isGm || app.recipients.every(r => targets?.members.some(m => m.instanceId === r.instanceId))));
  // A step belongs to an effect. It goes when the effect, its recipient or the right to change it goes.
  const damaging = viewer.isGm && !!writable && targets.phase === "running";
  const turnOf = (id: number, due: number) => {
    const app = application(id);
    return app && damageTurns(board, app).find(turn => turn.due.id === due && turn.open.length > 0);
  };
  const stands = (layer: Layer) => {
    if ("concentration" in layer) return targetable && !!mayEnd;
    if ("due" in layer) return damaging && !!turnOf(layer.app, layer.due);
    const app = application(layer.app);
    if (!app || layer.kind === "panel") return !!app;
    const { editable, removable, whole } = rights(board, app, may(app));
    if (layer.recipient === undefined) return whole;
    const recipient = app.recipients.find(({ id }) => id === layer.recipient);
    return !!recipient && (layer.kind === "form" ? editable : removable)(recipient);
  };
  const layers = stack.every(stands) ? stack : stack.filter(stands);
  if (layers !== stack) {
    setLayers(layers);
    // The board took away what a draft or a question was about. One's own send does so too, and says what it did.
    const lost = stack.find((layer): layer is Exclude<Layer, { kind: "panel" }> => layer.kind !== "panel" && !layers.includes(layer));
    if (lost && status !== "sending" && status !== "unconfirmed") {
      const old = "app" in lost && reviewed.effects?.applications.find(({ id }) => id === lost.app);
      const name = old && shownEffectName(viewer, members, old), now = "app" in lost && application(lost.app);
      const why = "due" in lost && now ? "That hit is no longer due" : name && !now ? `${name} is no longer here`
        : name && now && "recipient" in lost && lost.recipient !== undefined && !now.recipients.some(({ id }) => id === lost.recipient) ? `${name} is no longer on that target`
          : "concentration" in lost && targetable ? `${who} is no longer concentrating` : "You can no longer change this";
      setDone({ text: `${why}, so what you had open was closed.` });
    }
  }
  const open = (next: Layer) => setLayers([...layers.filter(({ kind }) => kind !== next.kind), next]);
  const shut = (kind: Layer["kind"]) => setLayers(layers.filter(layer => layer.kind !== kind));
  const panel = layers.find(layer => layer.kind === "panel");
  const form = layers.find(layer => layer.kind === "form");
  const confirm = layers.find(layer => layer.kind === "confirm");

  // Only a draft or a question was made for one board. Without either, the newest board is simply what is shown.
  const moved = reviewed.play !== play || !!effects?.applications.some(app =>
    reviewed.effects?.applications.find(old => old.id === app.id)?.revision !== app.revision);
  if (moved && !away && status === "ready" && !form && !confirm) setReviewed({ play, effects });
  // The viewer's own change arrives before its acknowledgement.
  const stale = moved && !away && status !== "sending" && !!(form || confirm);
  if (status === "unconfirmed" && board.reads.count > since) {
    setStatus("ready");
    setDone({ text: "No answer came, so the board was read again. It shows what is saved." });
  }

  const latest = useRef({ play, effects });
  const root = useRef<HTMLDivElement>(null);
  const pressed = useRef<Element>(undefined);
  useLayoutEffect(() => {
    latest.current = { play, effects };
    // A change that took the pressed button away, or disabled it for the send, gives the keyboard to the next sensible one.
    const from = pressed.current;
    if (!from || away || status === "sending" || status === "unconfirmed") return;
    pressed.current = undefined;
    const active = document.activeElement;
    if (active && active !== document.body && !active.matches(":disabled")) return;
    const next = from.isConnected && !from.matches(":disabled") ? from
      : root.current?.querySelector('[role="alert"] button:enabled') ?? root.current?.querySelector("[data-end]:enabled") ?? root.current?.querySelector('[aria-pressed="true"]:enabled') ?? root.current;
    if (next instanceof HTMLElement) next.focus({ preventScroll: true });
  });

  // A step that opens or closes can take the pressed button with it. The keyboard goes on in the step, or at the effect it was about.
  const before = useRef(layers);
  useLayoutEffect(() => {
    const was = before.current;
    before.current = layers;
    if (was === layers || document.activeElement && document.activeElement !== document.body) return;
    const step = layers.at(-1), about = step ?? was.at(-1);
    const entry = about && "app" in about ? root.current?.querySelector(`[data-app="${about.app}"]`) : root.current;
    const next = entry?.querySelector<HTMLElement>(step?.kind === "form" ? "input:enabled, select:enabled" : "[aria-expanded]:enabled") ?? root.current;
    next?.focus({ preventScroll: true });
  });

  const busy = held || away || moved || status !== "ready" || !!targets?.draft?.pending;
  const send: Send = async (command, said) => {
    if (busy || !targets?.actions) return;
    const { version } = targets;
    const reads = board.reads.count;
    pressed.current = document.activeElement ?? undefined;
    setStatus("sending");
    setDone(undefined);
    if (shown) setPicked(shown.key);
    if (await targets.actions.effects.apply(version, command)) {
      setStatus("ready");
      setLayers(current => current.filter(({ kind }) => kind !== "confirm" && (kind !== "form" || !said.form)));
      // Nothing else happened in between, so a draft that is still open was made for this board too.
      if (play !== undefined && latest.current.play === play + 1) setReviewed(latest.current);
      setDone({ ...said, command });
    } else if (board.lastSendUnconfirmed()) {
      setSince(reads);
      setStatus("unconfirmed");
      board.reads.again();
    } else setStatus("failed");
  };
  const wholeText = (app: EffectApplication) => `${shownEffectName(viewer, members, app)} ended for everyone.`;
  /** End at once, or ask first when more is lost than what was pressed. */
  const end = (app: EffectApplication, recipient: EffectRecipient | undefined, ended?: string[]) => {
    const command = { type: "remove", applicationId: app.id, revision: app.revision, ...(recipient && { recipientId: recipient.id }) } as const;
    if (needsConsent(endingOf(board, command))) return open({ kind: "confirm", app: app.id, recipient: recipient?.id });
    send(command, { text: recipient ? `${shownEffectName(viewer, members, app)} ended for ${describe(board, recipient.instanceId)}.` : wholeText(app), ended });
  };

  useEscapeStep(root, layers.length > 0 && status !== "sending", () => setLayers(layers.slice(0, -1)));

  const group = groups.find(({ key }) => key === picked) ?? groups.find(({ causes }) => causes.some(cause => cause.kind === "effect"
    && [cause.effect.name, cause.effect.name + " (suppressed)"].some(name => picked?.startsWith(effectKey(name, "")))));
  // The tab of a cause that just ended stays, to say so.
  const shown = group ?? (done?.ended ? undefined : groups[0]);
  const active = shown?.causes.filter(isActive).length ?? 0;
  const own = shown?.causes.filter((cause): cause is EffectCause => cause.kind === "effect") ?? [];

  /** Set apart what has one name and one source. */
  const twin = (app: EffectApplication, among: EffectApplication[]) => among.some(other => other.id !== app.id
    && shownEffectName(viewer, members, other) === shownEffectName(viewer, members, app) && sourceName(board, other) === sourceName(board, app));

  const confirming = (layer: Extract<Layer, { kind: "confirm" }>, app?: EffectApplication): ReactNode => {
    if (app && "due" in layer) return skipping(app, turnOf(app.id, layer.due)!);
    const recipient = app && "recipient" in layer ? app.recipients.find(({ id }) => id === layer.recipient) : undefined;
    const command: ApplicationIntent = app ? { type: "remove", applicationId: app.id, revision: app.revision, ...(recipient && { recipientId: recipient.id }) }
      : { type: "endConcentration", instanceId };
    const ending = endingOf(board, command);
    const name = app && shownEffectName(viewer, members, app);
    const others = ending?.effects.filter(({ id }) => id !== app?.id) ?? [];
    return <Confirm title={!name ? `End ${who}’s concentration?` : recipient ? `End ${name} for ${describe(board, recipient.instanceId)}?` : `End ${name} for all remaining targets?`}
      label={app ? "End effect" : "End concentration"} disabled={busy} cancel={() => shut("confirm")}
      confirm={() => send(command, { text: !name ? `${who} stopped concentrating.` : recipient ? `${name} ended for ${describe(board, recipient.instanceId)}.` : wholeText(app),
        ended: own.find(cause => cause.app.id === app?.id && !cause.stopped) && shown?.condition ? conditionsOf(app!) : undefined })}>
      {app && !recipient && <p>{shownRecipients(board, app).map(r => describe(board, r.instanceId)).join(" · ")}</p>}
      {others.map(({ id, name: other, from }) => <p key={id}>{app ? "Also ends " : "Ends "}{other} on {from.join(", ")}.</p>)}
      {!!ending?.released.length && app && <p>Ends {ending.released.join("’s and ")}’s concentration.</p>}
      {!ending && <p role="alert">This cannot be ended on the current board.</p>}
    </Confirm>;
  };
  /** The question before a turn is settled without a hit. */
  const skipping = (app: EffectApplication, { due, open: owed }: DamageTurn) => {
    const names = owed.map(r => describe(board, r.instanceId)).join(" and ");
    return <Confirm title="No damage this time?" label="Record no damage" ends={false} disabled={busy} cancel={() => shut("confirm")} confirm={() => send(
      { type: "noDamage", dueId: due.id, recipientIds: owed.map(({ id }) => id) }, { text: `No damage recorded for ${names} · ${turnText(board, due)}.` })}>
      <p>{shownEffectName(viewer, members, app)} · {turnText(board, due)}</p><p><b>{names}</b></p>
      <p>Clears this reminder for the remaining targets. HP and statistics stay unchanged.</p>
    </Confirm>;
  };
  /** The conditions an effect gives this combatant now. */
  const conditionsOf = (app: EffectApplication) => groups.filter(({ condition, causes }) => condition
    && causes.some(cause => cause.kind === "effect" && cause.app.id === app.id && isActive(cause))).map(({ key }) => key);

  /** One effect: on this combatant (`cause`), or one they hold or time for others. */
  const row = (app: EffectApplication, among: EffectApplication[], cause?: EffectCause) => {
    const { editable, removable, whole } = rights(board, app, may(app));
    const recipient = cause?.recipient;
    const effect = cause?.effect ?? app.snapshot;
    const name = shownEffectName(viewer, members, app, effect.name) + (twin(app, among) ? ` · #${app.id}` : "");
    const everyone = shownRecipients(board, app);
    const last = (recipient ? [recipient] : everyone).some(r => !r.dormant && clockOf(app, r)?.remaining === 1);
    const identity = { applicationId: app.id, revision: app.revision };
    const part = panel?.app === app.id ? panel.part : undefined;
    const toggle = (next: "targets" | "more") => part === next ? shut("panel") : open({ kind: "panel", app: app.id, part: next });
    const edit = (r?: EffectRecipient) => setLayers([...layers.filter(({ kind }) => kind === "confirm"), { kind: "form", app: app.id, recipient: r?.id }]);
    const stopped = cause?.stopped && shown?.condition;
    const restored = stopped && { ...effect, suppress: effect.suppress.filter(condition => condition !== stopped) };
    const immune = restored && recipient ? warnings([member], [...activeConditions(restored)].filter(c => !activeConditions(effect).has(c)), viewer.isGm) : [];
    const saves = savesText(board, app, recipient, effect);
    const asking = confirm && "app" in confirm && confirm.app === app.id ? confirm : undefined;
    const editing = form?.app === app.id ? form : undefined;
    // Only one draft can be open. It is finished or left before another begins.
    const editButton = (r: EffectRecipient | undefined, label: string) =>
      <button type="button" className={styles.secondary} disabled={!!form} onClick={() => edit(r)}>{label}</button>;
    return <section key={app.id} className={styles.entry} data-app={app.id} aria-label={`${name} from ${sourceName(board, app)}`}>
      <div className={styles.what}>
        <div className={styles.title}>
          <span className={styles.glyph}>{shown?.condition && cause ? <GroupIcon group={shown} size={18} /> : <EffectIcon glyph={effect.glyph} tint={effect.tint} />}</span>
          <b>{name}</b><small>from {sourceName(board, app)}</small>
        </div>
        <div className={styles.info}>{stopped ? `No longer gives ${stopped} here` : clockText(board, app, recipient, effect)}
          {damaging && part !== "more" && damageTurns(board, app).some(({ open: owed }) => owed.length) && <> <DueTag /></>}
          {last && <span className={styles.dot} role="img" aria-label="Last round" title="Last round" />}
          {(recipient ? linked(app, recipient) : app.recipients.some(r => linked(app, r))) && " · Concentration"}</div>
        {saves.length > 0 && <div className={styles.info}>{saves.join(" · ")}</div>}
      </div>
      <div className={styles.buttons}>
        <button type="button" className={styles.secondary} aria-expanded={part === "targets"} onClick={() => toggle("targets")}>
          {everyone.length} {everyone.length === 1 ? "target" : "targets"} ⌄</button>
        {stopped && recipient && editable(recipient) && <Act className={styles.link} onClick={() => send({ ...identity, type: "recipient", recipientId: recipient.id,
          overrides: { suppress: restored!.suppress } }, { text: `${name} gives ${stopped} to ${who} again.` })}>Restore</Act>}
        {recipient ? !stopped && removable(recipient) && <Act data-end className={styles.red} onClick={() => end(app, recipient, conditionsOf(app))}>End here</Act>
          : whole && <Act className={styles.red} onClick={() => end(app, undefined)}>End effect</Act>}
        <button type="button" className={styles.more} aria-label={`More for ${name}`} aria-expanded={part === "more"} onClick={() => toggle("more")}><FiMoreHorizontal aria-hidden="true" /></button>
      </div>
      <LaterSteps board={board} app={app} moments={offeredMoments(board, app)} className={`${styles.line} ${styles.later}`} opened={done => done ? close()
        : setDone({ text: "Finish or cancel an open action before starting another." })} />
      {immune.length > 0 && <p className={styles.warning}>Possible immunity · {immune.join(", ")}</p>}
      {part === "targets" && <div className={styles.details}>
        <b>{name} · {sourceName(board, app)}</b>
        {recipient ? <p>{everyone.map(r => describe(board, r.instanceId)).join(" · ")}</p> : everyone.map(r => <div key={r.id} className={styles.line}>
          <span className={styles.who}>{describe(board, r.instanceId)}</span>
          {editable(r) && editButton(r, `Edit for ${describe(board, r.instanceId)}`)}
          {removable(r) && <Act className={styles.red} onClick={() => end(app, r)}>End for {describe(board, r.instanceId)}</Act>}
        </div>)}
        {recipient && <div className={styles.line}>
          {editable(recipient) && editButton(recipient, `Edit for ${who}`)}
          {whole && app.recipients.length > 1 && <Act className={`${styles.red} ${styles.right}`} onClick={() => end(app, undefined, conditionsOf(app))}>End for everyone…</Act>}
        </div>}
      </div>}
      {part === "more" && <div className={styles.details}>
        <Rules board={board} app={app} recipient={recipient} effect={effect} />
        {damaging && !isPlainCondition(app) && <EffectDamage board={board} app={app} skip={turn => open({ kind: "confirm", app: app.id, due: turn.due.id })}
          begin={(link, when) => {
            // The hit is entered on the board, so the view makes way for it.
            if (board.managing && board.hit({ ...link, name: shownEffectName(viewer, members, app) + (twin(app, among) ? ` · #${app.id}` : ""), when,
              origin: { instanceId, first: shown?.key, trigger: board.managing.trigger } })) close();
          }} />}
        <div className={styles.line}>
          {/* Restart stays where it is, so the second half of a double-click would send it again. */}
          {whole && editButton(undefined, "Edit tracking")}
          {recipient && !recipient.dormant && clockOf(app, recipient) && editable(recipient) && <Act className={styles.secondary} onClick={event => event.detail < 2 && send({ ...identity, type: "recipient", recipientId: recipient.id, overrides: {}, refresh: true },
            { text: `${name} starts over for ${who}.` })}>Restart for {who}</Act>}
          {whole && app.snapshot.duration.kind !== "manual" && <Act className={styles.secondary} onClick={event => event.detail < 2 && send({ ...identity, type: "edit", refresh: true },
            { text: `${name} starts over for everyone.` })}>Restart for everyone</Act>}
          {recipient && !recipient.dormant && editable(recipient) && effect.conditions.filter(c => !effect.suppress.includes(c.name)).map(c =>
            <Act key={c.name} className={styles.secondary} onClick={() => send({ ...identity, type: "suppress", recipientId: recipient.id, condition: c.name as StandardCondition },
              { text: `${name} no longer gives ${c.name} to ${who}.`, ended: [c.name] })}>Stop {c.name}</Act>)}
        </div>
      </div>}
      {editing && <div className={`${styles.details} ${forms.panel}`}>
        <TrackingForm board={board} app={app} recipient={app.recipients.find(({ id }) => id === editing.recipient)} cancel={() => shut("form")}
          send={command => send(command, { text: `Updated ${name} for ${editing.recipient === undefined ? "everyone" : describe(board, app.recipients.find(({ id }) => id === editing.recipient)!.instanceId)}.`, form: true })} />
      </div>}
      {asking && confirming(asking, app)}
    </section>;
  };

  const checks = controlsEntity(viewer, member) ? effects?.pending.filter(p => p.instanceId === instanceId) : [];
  const checkTexts = effects && checks?.length ? saveTexts(checks, { effects, members, viewer, turnOwner: board.turnOwner,
    modifier: ({ rolls }, prompt) => {
      const card = saveCard(rolls, prompt.save.ability, prompt.reason === "concentration");
      return card && rollText(card);
    } }) : undefined;
  const onOthers = effects?.applications.filter(app => !app.recipients.some(r => r.instanceId === instanceId) && (
    viewer.isGm ? references(app, instanceId) : app.source === instanceId && shownRecipients(board, app).length > 0)) ?? [];
  const linksHere = viewer.isGm && member.inGrave && effects?.applications.some(app => references(app, instanceId));
  useLayoutEffect(() => {
    if (start) start.current = root.current?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? root.current;
  }, [start]);
  // The first place a slot without causes of its own leads to.
  useEffect(() => {
    if (first && !groups.some(({ key }) => key === first)) root.current?.querySelector(`[data-section="${CSS.escape(first)}"]`)?.scrollIntoView?.({ block: "nearest" });
    // Only where it was opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const undo = done?.command && board.undoOf(done.command);
  const still = done?.ended?.flatMap(condition => {
    const left = remainingCauses(board, instanceId, condition);
    return left.length ? [`Still ${condition} from ${left.join(" and ")}.`] : [`${who} is no longer ${condition}.`];
  });
  const hint = active > 1 && shown?.condition ? `Ending one cause leaves ${who} ${shown.condition} until the ${active === 2 ? "other ends" : "others end"}.`
    : own.some(cause => isActive(cause) && rights(board, cause.app, may(cause.app)).removable(cause.recipient)) ? `“End here” affects ${who} only.` : "";

  return <div ref={root} tabIndex={-1} className={styles.root} aria-busy={status === "sending" || undefined}
    onKeyDown={event => { if (event.key === "Enter" && event.repeat) event.preventDefault(); }}>
    {stale && <BoardChanged {...changedEffects(board, instanceId, reviewed.effects)} proceed={() => {
      // Continue removes itself and the form is disabled until then, so focus moves to this stable container first.
      root.current?.focus();
      setReviewed({ play, effects });
      setStatus("ready");
    }} />}
    {(status === "failed" || status === "unconfirmed") && <p role="alert" className={styles.refused}>{status === "unconfirmed" ? NO_ANSWER_NOTICE
      : form ? "Change refused. Review your draft before retrying." : "Change refused. Nothing was changed."}{" "}
      {status === "unconfirmed" ? board.reads.failed && <Button size="sm" onClick={board.reads.again}>Check again</Button>
        : !stale && <Button size="sm" onClick={event => {
          pressed.current = event.currentTarget;
          setStatus("ready");
        }}>{form ? "Review draft" : "OK"}</Button>}</p>}
    <fieldset className={styles.panel} disabled={away || stale || status !== "ready" || targets?.draft?.pending}>
      <div className={styles.whoNow}>
        <CreatureMark iconKey={viewer.isGm ? member.iconKey : playerIconKey(member)} affiliation={viewer.isGm ? member.affiliation : undefined} />
        <div><b>{who}</b>{viewer.isGm && <small>{member.inGrave ? "In the Grave" : `Initiative ${member.initiative}`}{member.affiliation && ` · ${titleCase(member.affiliation)}`}</small>}</div>
        {groups.length > 0 && <div className={styles.seg} role="group" aria-label="Conditions and effects">
          {groups.map(option => {
            const count = option.causes.filter(isActive).length;
            return <button key={option.key} type="button" aria-pressed={option === shown} onClick={() => {
              setPicked(option.key);
              setDone(undefined);
              shut("panel");
            }}><GroupIcon group={option} size={16} />{option.name}{count > 1 ? ` ×${count}` : count ? "" : option.causes.some(c => c.kind === "effect" && c.stopped) ? " · stopped" : " · waiting"}</button>;
          })}
        </div>}
      </div>
      {shown && <>
        <div className={styles.heading}><h3>{shown.name}</h3><span>{active} active {active === 1 ? "cause" : "causes"}</span></div>
        {shown.condition && <p className={styles.reminder}>{CONDITION_REMINDERS[shown.condition]}</p>}
        <div className={styles.rows}>{shown.causes.map(cause => {
          if (cause.kind === "effect") return row(cause.app, own.map(({ app }) => app), cause);
          if (cause.kind === "fall") return <section key="fall" className={styles.entry} aria-label="Fell prone">
            <div className={styles.what}><div className={styles.title}><b>Fell prone</b></div><div className={styles.info}>Until they stand up</div></div>
            {targetable && <div className={styles.buttons}><Act className={styles.secondary} disabled={member.conditions?.some(c => c.name.toLowerCase() === "unconscious")}
              onClick={() => send({ type: "stand", instanceId }, { text: `${who} stood up.`, ended: ["prone"] })}>Stand up after falling</Act></div>}
          </section>;
          if (cause.kind === "sheet") return <section key="sheet" className={styles.entry} aria-label={`${cause.name} without a source`}>
            <div className={styles.what}><div className={styles.title}><b>{cause.name}</b></div><div className={styles.info}>No source on record</div></div>
          </section>;
          const { id, condition, clock } = cause.fact;
          return <section key={`legacy-${id}`} className={styles.entry} aria-label={`${condition.name} without a source`}>
            <div className={styles.what}><div className={styles.title}><b>{condition.name}</b></div><div className={styles.info}>{condition.carry ? "Lasting sheet condition" : clock
              ? `Legacy · ${spanText(clock.remaining)} left · ${clock.boundary} of turn` : condition.duration === null ? "Legacy · manual" : "Legacy · unknown timing"}</div></div>
            {targetable && !condition.carry && <div className={styles.buttons}><Act className={styles.red}
              onClick={() => send({ type: "removeLegacy", id }, { text: `${condition.name} removed from ${who}.`, ended: [condition.name.toLowerCase()] })}>Remove legacy condition</Act></div>}
          </section>;
        })}</div>
      </>}
      <div className={styles.note} data-updated={!!done || undefined}>
        <span role="status">{undo?.undone ? "Undone. The previous state is back." : done ? [done.text, ...still ?? []].join(" ") : hint}</span>
        {undo?.run && <Act className={styles.link} onClick={event => {
          // It goes with the effect's return. Whoever has the keyboard on it keeps it in here.
          if (event.currentTarget === document.activeElement) root.current?.focus();
          undo.run!();
          // The review opens in Activity, behind this.
          if (undo.review) close();
        }}>{undo.review ? "Review undo" : "Undo"}</Act>}
      </div>
      {linksHere && <p className={styles.warning}>Before removing this combatant, reassign the source or turn, switch to manual tracking or end the effect.</p>}
      {(manual || mayEnd || onOthers.length > 0) && <section className={styles.side} data-section="effect:Concentrating|Concentrating">
        <div className={styles.heading}><h3>{onOthers.length ? `From or timed by ${who}` : "Concentration"}</h3>
          {targetable && mayEnd && <Act className={`${styles.red} ${styles.right}`} onClick={() => open({ kind: "confirm", concentration: true })}>
            {manual ? "End manual concentration" : "End concentration"}</Act>}</div>
        {manual && <p>Manual concentration · no linked effect</p>}
        {confirm && "concentration" in confirm && confirming(confirm)}
        {onOthers.map(app => row(app, onOthers))}
      </section>}
      {!!checks?.length && <div className={styles.side} data-section="effect:Pending save|Pending save"><div className={styles.heading}><h3>Pending save</h3></div></div>}
      {checks?.map(p => <Check key={p.id + "/" + p.revision} prompt={p}
        text={checkTexts!.get(p.id)!} send={targetable ? send : undefined} />)}
      {viewer.isGm && targetable && <Exhaustion key={member.exhaustion ?? 0} name={who} instanceId={instanceId} current={member.exhaustion ?? 0} send={send} />}
      {targetable && !targets.draft && <Button size="sm" onClick={() => { close(); board.open(instanceId); }}>
        Add another source or effect</Button>}
    </fieldset>
  </div>;
}

/** What an effect does here, beside the line in its row. */
function Rules({ board, app, recipient, effect }: { board: Board; app: EffectApplication; recipient?: EffectRecipient; effect: EffectSnapshot }) {
  const { variant, conditions, implications, saves, reminders, reference } = effect;
  const implied = recipient ? recipientEffect(app, recipient).implications : implications;
  // What a creature is proof against is for the GM and whoever plays it, as in a hit.
  const seen = board.viewer.isGm || (recipient ? [recipient] : app.recipients).every(row => board.members.some(member => member.instanceId === row.instanceId && controlsEntity(board.viewer, member)));
  return <>
    {variant && !effect.name.endsWith(variant.name) && <p>{variant.name}</p>}
    {conditions.filter(c => c.dependsOn).map(c => <p key={c.name}>{titleCase(c.name)} depends on {c.dependsOn}</p>)}
    {implied.map(({ parent, child }) => <p key={parent + child}>{titleCase(parent)} implies {child}</p>)}
    {seen && grantTexts(effect).map(text => <p key={text}>{shownText(app, text)}</p>)}
    {saves.map((save, index) => <p key={index}>{savesText(board, app, recipient, { ...effect, saves: [save] })[0]} · success {
      save.onSuccess === "endRecipient" ? "ends it for the target" : save.onSuccess === "endApplication" ? "ends it for everyone" : "is settled by hand"} · failure {
      save.onFailure === "continue" ? "continues it" : "is settled by hand"}</p>)}
    {reminders?.map((r, i) => <p key={i}>{r.text}</p>)}
    {reference && <p>{reference}</p>}
  </>;
}

/** The question before an end that reaches others. It reads the board shown, so it always names what would end now. */
function Confirm({ title, label, ends = true, disabled, cancel, confirm, children }: {
  title: string; label: string; ends?: boolean; disabled: boolean; cancel: () => void; confirm: () => void; children: ReactNode;
}) {
  const keep = useRef<HTMLButtonElement>(null);
  const from = useRef(typeof document === "undefined" ? null : document.activeElement);
  const group = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const opener = from.current, asked = group.current;
    keep.current?.focus();
    keep.current?.scrollIntoView?.({ block: "nearest" });
    // Before the question is taken out, or the keyboard would be on nothing and the effect's first control would take it.
    return () => {
      if (opener instanceof HTMLElement && asked?.contains(document.activeElement)) opener.focus({ preventScroll: true });
    };
  }, []);
  return <div ref={group} className={styles.details} role="group" aria-label={title}>
    <b className={styles.amber}>{title}</b>
    {children}
    <div className={styles.line}>
      <Act className={ends ? `${styles.secondary} ${styles.red}` : styles.primary} disabled={disabled} onClick={event => { if (event.detail < 2) confirm(); }}>{label}</Act>
      <button type="button" ref={keep} onClick={cancel}>Cancel</button>
    </div>
  </div>;
}
