import { playerIconKey } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { useEffect, useRef, useState } from "react";
import type { CombatEventSource } from "shared/DTO/combatStats.js";
import { applyDamage, type DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { controlsEntity, getHpStatus, HP_STATUS_LABEL } from "shared/domain/encounters/dnd5e/view.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import { DraftRecovery, NOT_SENT_NOTICE } from "../DraftRecovery.js";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import type { LiveEncounterController } from "../../LiveEncounter/useLiveEncounterController.js";
import { AmountField } from "../AmountField.js";
import { parseAmount } from "../amount.js";
import { DamageFields } from "../DamageFields.js";
import type { DamageEdits } from "../damageDraft.js";
import type { Board } from "../Effects/useEffectPicker.js";
import { CreatureMark } from "../DnD5eEntityRow/CreatureMark.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { useReviewedHit } from "../useReviewedHit.js";
import { useAnnounce, type NoticeEntry } from "./PlayerActionNotice.js";
import { startingSource, usableSource } from "./playerSource.js";
import styles from "./PlayerActions.module.css";

type Props = {
  controller: LiveEncounterController;
  board: Board;
  /** The combatant the viewer picked. Actions open on this one only, never on the acting row. */
  member?: DnD5eEntity;
  /** The action finished. A drawer closes here. */
  onAccepted?: () => void;
  /** Effects keep their own picker, which the host places. */
  onEffect: (id: number) => void;
};

/** The drafts this component owns. A host keeps its drawer for the whole of one. */
export const isPlayerDraft = (action: string | undefined) =>
  action === "damage" || action === "heal" || action === "setTempHp" || action === "setCurrentHp";

/**
 * A player's ordinary Damage, Heal and Effect for the combatant they chose, one explicit Apply each,
 * and the personal marks of a character they run. Nothing here sends on blur or on opening, and
 * nothing repeats the HP the row already shows.
 */
export function PlayerActions({ controller, board, member, onAccepted, onEffect }: Props) {
  const { targets } = board;
  const draft = targets?.draft;
  if (!targets) return null;
  if (draft && (draft.action === "damage" || draft.action === "heal")) {
    return <PlayerHpForm controller={controller} targets={targets} />;
  }
  if (draft && (draft.action === "setTempHp" || draft.action === "setCurrentHp")) {
    return <PlayerVitalsForm controller={controller} targets={targets} />;
  }
  if (draft || !member || !targets.members.some(candidate => candidate.instanceId === member.instanceId)) return null;
  const name = memberLabel(member, false);
  const { viewer } = controller;
  const own = controlsEntity(viewer, member);
  const exact = own && controller.hpDisplayForEntity(member) === "exact";
  const start = (action: "damage" | "heal") => targets.begin(action, member.instanceId, "", targets.version, onAccepted,
    startingSource(action, [member], () => own, controller.actionSource));
  return (
    <div role="group" aria-label={`Actions for ${name}`} className={styles.choices}>
      <button type="button" className="btn btn-secondary" aria-keyshortcuts="d" onClick={() => start("damage")}>Damage</button>
      <button type="button" className="btn btn-secondary" aria-keyshortcuts="h" onClick={() => start("heal")}>Heal</button>
      <button type="button" className="btn btn-secondary" aria-keyshortcuts="e" onClick={() => onEffect(member.instanceId)}>Effect</button>
      <div className={styles.personal}>
        <button type="button" aria-pressed={targets.ids.includes(member.instanceId)}
          onClick={() => targets.toggle(member.instanceId)}>{targets.ids.includes(member.instanceId) ? "Deselect" : "Select"}</button>
      {exact && <button type="button" className="btn btn-secondary"
        onClick={() => targets.begin("setCurrentHp", member.instanceId, String(member.currentHp), targets.version, onAccepted, controller.actionSource)}>
        Set HP</button>}
      </div>
      {own && <ReactionAction controller={controller} member={member} targets={targets} />}
    </div>
  );
}

/** The labeled form of the row's reaction mark. It sets the other state and nothing else. */
function ReactionAction({ controller, member, targets }: { controller: LiveEncounterController; member: DnD5eEntity; targets: CombatTargets }) {
  const [pending, setPending] = useState(false);
  const { actions } = controller;
  const used = !!member.reactionUsed;
  const marking = targets.reaction;
  const recovering = marking?.id === member.instanceId && marking.reading;
  return (
    <>
      <button type="button" className="btn btn-secondary" aria-pressed={used} disabled={pending || !actions || !!marking}
        onClick={() => {
          if (pending || !actions) return;
          setPending(true);
          void targets.mark(member.instanceId, !used).finally(() => setPending(false));
        }}>
        {used ? "Reaction used · Mark ready" : "Reaction ready · Mark used"}
      </button>
      {recovering && (marking.failed
        ? <button type="button" className="btn btn-secondary" onClick={targets.reread}>Read the board again</button>
        : <span role="status">No answer. Reading the board again…</span>)}
    </>
  );
}

const label = (member: DnD5eEntity) => memberLabel(member, false);

function healed(member: DnD5eEntity, amount: number) {
  return Math.min(member.maxHp, member.currentHp + amount);
}

function PlayerHpForm({ controller, targets }: { controller: LiveEncounterController; targets: CombatTargets }) {
  const { campaignId, encounterId, actions, viewer, sourceCombatants, hpDisplayForEntity, authorizedTemplateIds } = controller;
  const draft = targets.draft!;
  const action = draft.action === "heal" ? "heal" : "damage";
  const { ids, members, missing } = targets;
  const announce = useAnnounce();
  const choose = useRef<HTMLButtonElement>(null);
  const [choosing, setChoosing] = useState(false);
  const [snapshot, setSnapshot] = useState<{ edits: DamageEdits; key: string }>();
  const [temp, setTemp] = useState(false);
  const source = usableSource(draft.source, sourceCombatants);
  const review = useReviewedHit(targets, action === "damage" ? {
    campaignId, encounterId, runId: controller.run?.runId, source,
    access: { actors: sourceCombatants, sheetTemplateIds: [...authorizedTemplateIds ?? []] },
  } : undefined);
  const { preview, hit, changed, facts } = review;
  const recipients = members.filter(member => ids.includes(member.instanceId));
  const parsed = parseAmount(draft.input);
  const table = hit?.rows.every(row => row.review.hit.mode === "settled");
  // A refusal ends the review but not the question the player was answering.
  const asked = useRef(false);
  if (table !== undefined) asked.current = table;
  // A rollback restores answers for the targets and roll it was taken on. Another set or roll ends the adjustment.
  const basis = JSON.stringify([ids, draft.input]);
  const before = snapshot?.edits;
  // Adjusting belongs to a calculated hit. Once nothing is calculated its controls are gone, so it ends with them.
  if (snapshot && (table || snapshot.key !== basis)) setSnapshot(undefined);
  const adjusting = !!before && !!hit && !table;
  // A roll and an amount agreed at the table are different answers. What was typed belongs to the mode the player
  // saw, and to none before the first answer arrives. Only a roll typed in a roll mode, or a table amount typed
  // against a table prompt, survives. Anything else needs a fresh answer.
  const entered = useRef<boolean | undefined>(undefined);
  const { edit } = targets;
  const pending = !!draft.pending;
  const hasEntry = draft.input !== "" || !!draft.damage?.answers && Object.keys(draft.damage.answers).length > 0;
  useEffect(() => {
    if (table === undefined || pending) return;
    if (hasEntry && entered.current !== table && (entered.current !== undefined || table)) edit({ input: "", damage: undefined });
    entered.current = table;
  }, [table, pending, hasEntry, edit]);
  const lost = !source;
  const failed = draft.failed || missing.length > 0;
  const damageReady = action !== "damage" || (!!hit?.request && !adjusting && !changed.length);
  const invalid = !source || !ids.length || ids.length > 500 || parsed === null && !(table && hit?.request)
    || !damageReady || failed || pending;
  const sourceName = (candidate: CombatEventSource | undefined) => candidate?.kind === "combatant"
    ? label(sourceCombatants.find(actor => actor.instanceId === candidate.instanceId)!) : undefined;
  const selfHit = source?.kind === "combatant" && ids.includes(source.instanceId);
  const sole = sourceCombatants.length === 1 && !recipients.some(member => controlsEntity(viewer, member));
  const named = sourceName(source);
  const own = recipients.length === 1 && controlsEntity(viewer, recipients[0]) && hpDisplayForEntity(recipients[0]) === "exact";

  function pick(next: CombatEventSource) {
    targets.edit({ source: next, damage: { ...draft.damage, answers: {} } });
    setChoosing(false);
    queueMicrotask(() => choose.current?.focus());
  }
  /** What the action did, as facts. The notice decides its wording from the board it is shown on. */
  function entries(): NoticeEntry[] {
    return recipients.flatMap((member): NoticeEntry[] => {
      if (action === "heal") return [{ id: member.instanceId, kind: "heal", amount: parsed ?? 0, from: member.currentHp, to: healed(member, parsed ?? 0) }];
      const row = hit?.rows.find(candidate => candidate.id === member.instanceId);
      const amount = row?.result.status === "damage" ? row.result.amount : row?.result.status === "zero" ? 0 : undefined;
      if (amount === undefined) return [];
      return [{ id: member.instanceId, kind: "damage", amount, from: member.currentHp, to: applyDamage(member, amount).currentHp }];
    });
  }

  // A heal that turns into temporary HP keeps its draft, target and amount, and never sends healing.
  // When the target stops qualifying the form stays and blocks Apply. Only the player can turn it back into healing.
  if (temp) return <PlayerVitalsForm controller={controller} targets={targets} onHealing={() => setTemp(false)} />;

  return (
    <form className={styles.form} aria-label={action === "damage" ? "Damage" : "Heal"}
      onKeyDown={event => {
        if (event.key === "Enter" && event.repeat) event.preventDefault();
        if (event.key === "Escape" && choosing) {
          event.stopPropagation();
          setChoosing(false);
          choose.current?.focus();
        }
      }}
      onSubmit={event => {
        event.preventDefault();
        if (invalid || !actions) return;
        const facts = entries();
        const scope = controller.boardScope;
        void targets.submit(async memberIds => {
          const applied = action === "damage"
            ? hit?.request ? await actions.hp.reviewDamage(hit.request, targets.version) : false
            : await actions.hp.applyBatch(memberIds, { type: "heal", actionSource: source, amount: parsed ?? 0 });
          if (applied && facts.length) announce?.(facts, scope);
          return applied;
        });
      }}>
      <strong aria-live="polite">{action === "damage" ? "Damage" : "Heal"} · {recipients.map(label).join(", ") || "no target"}</strong>
      {action === "heal" && own && <button type="button" className={styles.link} disabled={pending}
        onClick={() => setTemp(true)}>Temporary HP instead</button>}
      <AmountField aria-label={asked.current ? "Amount agreed at the table" : "Amount"} amount={parsed}
        placeholder={asked.current ? "Amount agreed at the table, after defenses" : "Amount"} value={draft.input}
        inputMode="text" autoFocus disabled={pending || adjusting}
        onChange={event => {
          entered.current = table;
          targets.edit({ input: event.target.value, damage: { ...draft.damage, answers: {} } });
        }} />
      {asked.current && <p className={styles.hint}>Enter the amount settled at the table, after any defenses.</p>}
      <div className={styles.source}>
        {sole && source?.kind === "combatant" ? <span>From {named}</span> : <>
          <button type="button" ref={choose} className={styles.link} aria-haspopup="listbox" aria-expanded={choosing}
            disabled={pending} onClick={() => setChoosing(open => !open)}>
            {source?.kind !== "combatant" ? "Add source" : selfHit ? "Self-inflicted" : `From ${named}`}
          </button>
          {choosing && <div role="listbox" aria-label="Source" className={styles.options}>
            {sourceCombatants.map(actor => <button key={actor.instanceId} type="button" role="option"
              aria-selected={source?.kind === "combatant" && source.instanceId === actor.instanceId}
              onClick={() => pick({ kind: "combatant", instanceId: actor.instanceId })}>{label(actor)}</button>)}
            <button type="button" role="option" aria-selected={source?.kind === "unknown"}
              onClick={() => pick({ kind: "unknown" })}>No source</button>
          </div>}
        </>}
        {selfHit && <span className={styles.hint}> Counted as damage they dealt to themselves.</span>}
        {lost && draft.source !== undefined && <span role="alert"> That source is no longer available. Choose another or No source.</span>}
      </div>
      {!!changed.length && <div role="alert">
        Defenses changed · {recipients.filter(m => changed.includes(m.instanceId)).map(label).join(", ")}
        <button type="button" onClick={() => targets.rememberFacts(facts)}>Use updated defenses</button>
      </div>}
      {hit && table && recipients.length > 1 && hit.rows.map(row => {
        const member = members.find(candidate => candidate.instanceId === row.id)!;
        return <label key={row.id} className={styles.amount}>{label(member)}
          <input inputMode="numeric" aria-label={`Amount for ${label(member)}`} disabled={pending}
            value={row.review.settledAmount ?? ""} onChange={event => {
              const amount = parseAmount(event.target.value, true);
              entered.current = true;
              const answers = Object.fromEntries(hit.rows.map(other => [other.id, other.review]));
              answers[row.id] = { hit: row.review.hit, ...(amount === null ? {} : { settledAmount: amount }) };
              targets.edit({ damage: { ...draft.damage, answers } });
            }} />
        </label>;
      })}
      {hit && !table && <DamageFields targets={targets} hit={hit} before={before}
        setBefore={edits => setSnapshot(edits && { edits, key: basis })}
        display={{ label: id => label(members.find(candidate => candidate.instanceId === id)!),
          hp: id => hpDisplayForEntity(members.find(candidate => candidate.instanceId === id)!) }} />}
      {action === "damage" && !hit && !failed && !!ids.length && source && <span role="status">
        {preview.status === "failed" ? preview.error.message : "Checking defenses…"}
        {preview.status === "failed" && preview.reason === "run" && <button type="button" onClick={controller.refreshRun}>Refresh combat</button>}
        {(preview.status === "ready" || preview.status === "failed" && !["access", "session", "run"].includes(preview.reason)) &&
          <button type="button" onClick={preview.refresh}>Refresh defenses</button>}
      </span>}
      {!adjusting && recipients.map(member => {
        if (hpDisplayForEntity(member) !== "exact" || parsed === null) return null;
        const row = hit?.rows.find(candidate => candidate.id === member.instanceId);
        const amount = action === "heal" ? undefined
          : row?.result.status === "damage" ? row.result.amount : row?.result.status === "zero" ? 0 : undefined;
        if (action === "damage" && amount === undefined) return null;
        const after = action === "heal" ? { currentHp: healed(member, parsed), tempHp: member.tempHp } : applyDamage(member, amount!);
        return <p key={member.instanceId} className={styles.result}>
          {label(member)} · {member.currentHp} → {after.currentHp} HP
          {action === "damage" && member.tempHp > after.tempHp && ` · ${member.tempHp - after.tempHp} absorbed`}
        </p>;
      })}
      {!adjusting && <div className={styles.add}>
        <select aria-label="Add target" value="" disabled={pending}
          onChange={event => targets.toggle(Number(event.target.value))}>
          <option value="" disabled>Add target…</option>
          {members.filter(member => !ids.includes(member.instanceId)).map(member =>
            <option key={member.instanceId} value={member.instanceId}>{label(member)}</option>)}
        </select>
        {recipients.length > 1 && recipients.map(member => <button key={member.instanceId} type="button" disabled={pending}
          aria-label={`Remove ${label(member)} from targets`} onClick={() => targets.toggle(member.instanceId)}>{label(member)} ×</button>)}
      </div>}
      {failed && !pending && <p role="alert">
        {draft.unconfirmed ? NO_ANSWER_NOTICE : draft.unsent ? NOT_SENT_NOTICE : missing.length ? `No longer eligible: ${missing.map(id => "#" + id).join(", ")}.`
          : "Action failed. Review before retrying."}
        {draft.unconfirmed ? <DraftRecovery targets={targets} />
          : <button type="button" onClick={targets.review}>{missing.length ? "Remove unavailable" : "Use current board"}</button>}
      </p>}
      {!adjusting && <div className={styles.buttons}>
        <button type="submit" className="btn btn-primary" disabled={invalid}>Apply</button>
        <button type="button" className="btn btn-secondary" disabled={pending} onClick={targets.cancel}>Cancel</button>
      </div>}
    </form>
  );
}

/**
 * Temporary HP and a deliberate current HP, for one character the player runs with exact HP.
 * Temporary HP keeps the higher balance unless the player chooses to replace it, and zero clears.
 * Current HP stays within the maximum and asks once before it reaches zero.
 */
function PlayerVitalsForm({ controller, targets, onHealing }: {
  controller: LiveEncounterController; targets: CombatTargets; onHealing?: () => void;
}) {
  const { actions, viewer, hpDisplayForEntity, sourceCombatants } = controller;
  const draft = targets.draft!;
  const current = draft.action === "setCurrentHp";
  const announce = useAnnounce();
  const { ids, members, missing } = targets;
  // Both ways in keep the higher balance. Lowering one is a deliberate choice, and zero clears without it.
  const [replace, setReplace] = useState(false);
  const [reviewed, setReviewed] = useState<string>();
  const member = ids.length === 1 ? members.find(candidate => candidate.instanceId === ids[0]) : undefined;
  const eligible = !!member && controlsEntity(viewer, member) && hpDisplayForEntity(member) === "exact";
  const parsed = parseAmount(draft.input, true);
  const pending = !!draft.pending;
  const failed = draft.failed || missing.length > 0;
  const source = usableSource(draft.source, sourceCombatants) ?? { kind: "unknown" as const };
  const next = !member || parsed === null ? undefined
    : current || replace || parsed === 0 ? parsed : Math.max(member.tempHp, parsed);
  const old = member ? current ? member.currentHp : member.tempHp : 0;
  const tooHigh = current && !!member && parsed !== null && parsed > member.maxHp;
  const crossing = current && next === 0 && old > 0;
  const confirmed = crossing && reviewed === draft.input;
  const invalid = !eligible || next === undefined || next === old || tooHigh || failed || pending;
  const name = member ? label(member) : "no target";

  return (
    <form className={styles.form} aria-label={current ? "Set current HP" : "Temporary HP"}
      onKeyDown={event => { if (event.key === "Enter" && event.repeat) event.preventDefault(); }}
      onSubmit={event => {
        event.preventDefault();
        if (invalid || !actions || !member || next === undefined) return;
        if (crossing && !confirmed) {
          setReviewed(draft.input);
          return;
        }
        const entry: NoticeEntry = { id: member.instanceId, kind: current ? "hp" : "temp", from: old, to: next };
        const scope = controller.boardScope;
        void targets.submit(async memberIds => {
          const applied = await actions.hp.applyBatch(memberIds, current
            ? { type: "setCurrentHp", actionSource: source, hp: next, expectedVersion: draft.version }
            : { type: "setTempHp", actionSource: source, tempHp: next, expectedVersion: draft.version });
          if (applied) announce?.([entry], scope);
          return applied;
        });
      }}>
      <strong aria-live="polite">{current ? "Set current HP" : "Temporary HP"} · {name}</strong>
      {onHealing && <button type="button" className={styles.link} disabled={pending} onClick={onHealing}>Healing instead</button>}
      <AmountField aria-label={current ? "Current HP" : "Temporary HP"} amount={parsed}
        placeholder={current ? "Current HP" : "Temporary HP"} value={draft.input} inputMode="text" autoFocus disabled={pending}
        onChange={event => {
          setReviewed(undefined);
          targets.edit({ input: event.target.value });
        }} />
      {!current && <fieldset className={styles.choices} disabled={pending}>
        <legend className="visually-hidden">How the amount applies</legend>
        <label><input type="radio" name="temp-mode" checked={!replace} onChange={() => setReplace(false)} /> Keep the higher</label>
        <label><input type="radio" name="temp-mode" checked={replace} onChange={() => setReplace(true)} /> Replace the balance</label>
      </fieldset>}
      {!eligible && <p role="alert">{current ? "Current HP" : "Temporary HP"} can be changed for one character you run with exact HP.</p>}
      {tooHigh && member && <p role="alert">At most {member.maxHp} HP.</p>}
      {member && eligible && next !== undefined && !tooHigh && <p className={styles.result}>
        {name} · {current ? `${old} → ${next} HP` : next === 0 && old > 0 ? `Temporary HP ${old} → cleared`
          : next === old && parsed !== null && parsed < old ? `Keeps ${old} temporary HP, the higher balance`
          : `Temporary HP ${old} → ${next}`}
      </p>}
      {crossing && confirmed && member && <p role="alert">
        This drops {name} to 0 HP. Apply again to confirm. It may start death saves or end concentration.
      </p>}
      {failed && !pending && <p role="alert">
        {draft.unconfirmed ? NO_ANSWER_NOTICE : draft.unsent ? NOT_SENT_NOTICE : missing.length ? `No longer eligible: ${missing.map(id => "#" + id).join(", ")}.`
          : "Action failed. Review before retrying."}
        {draft.unconfirmed ? <DraftRecovery targets={targets} />
          : <button type="button" onClick={targets.review}>{missing.length ? "Remove unavailable" : "Use current board"}</button>}
      </p>}
      <div className={styles.buttons}>
        <button type="submit" className="btn btn-primary" disabled={invalid}>
          {crossing && !confirmed ? "Review" : crossing ? "Set to 0 HP" : "Apply"}
        </button>
        <button type="button" className="btn btn-secondary" disabled={pending} onClick={targets.cancel}>Cancel</button>
      </div>
    </form>
  );
}

export function OpenMySheet({ controller, board, member }: Required<Pick<Props, "controller" | "board" | "member">>) {
  if (!board.targets?.members.some(pc => pc.instanceId === member.instanceId) ||
      !controlsEntity(controller.viewer, member) ||
      !controller.quickSheet?.openable.some(pc => pc.instanceId === member.instanceId)) return null;
  return <button type="button" className={styles.openSheet} disabled={!controller.sheetAdmitted}
    onClick={event => controller.openQuickSheet(member.instanceId, event.currentTarget)}>
    Open My Sheet <span aria-hidden="true">→</span>
  </button>;
}

export function PublicSummary({ controller, member, phone }: Required<Pick<Props, "controller" | "member">> & { phone?: boolean }) {
  const display = controller.hpDisplayForEntity(member);
  const own = controlsEntity(controller.viewer, member);
  return <div className={styles.summary} data-phone={phone || undefined}>
    {!phone && <small>{own ? "Your combatant" : "Inspecting"}</small>}
    <div className={styles.identity}>
      <CreatureMark iconKey={playerIconKey(member)} />
      <div>
        {!phone && <h2>{memberLabel(member, false)}</h2>}
        <span>Initiative {member.initiative}</span>
      </div>
    </div>
    {display === "exact" && <div className={styles.vitals}>
      <div>{!phone && <span>Hit points</span>}<strong>{member.currentHp} / {member.maxHp}{member.tempHp > 0 && ` (+${member.tempHp} temp)`}</strong></div>
      <div><span>{phone ? "AC " : "Armor class"}</span><strong>{member.ac}</strong></div>
    </div>}
    {display === "status" && <strong>{HP_STATUS_LABEL[getHpStatus(member)]}</strong>}
  </div>;
}
