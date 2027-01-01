import { fullHpOf } from "shared/domain/encounters/dnd5e/entity.js";
import { ArmorValue } from "src/pages/Compendium/components/ArmorCard/ArmorCard.js";
import { FullHp } from "src/pages/Compendium/components/ArmorCard/HpCard.js";
import { flipSpend, isSpent } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { UseActionEditor } from "../UseAction/UseActionEditor.js";
import { InDrawer } from "../UseAction/Panel.js";
import { playerIconKey } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { applyDamage, type DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { portionShare } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import { controlsEntity, getHpStatus, HP_STATUS_LABEL } from "shared/domain/encounters/dnd5e/view.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import { DraftRecovery, NOT_SENT_NOTICE, RecoveryButton } from "../DraftRecovery.js";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import type { LiveEncounterController } from "../../LiveEncounter/useLiveEncounterController.js";
import { AmountField } from "../AmountField.js";
import { parseAmount } from "../amount.js";
import { DamageFields } from "../DamageFields.js";
import type { Board } from "../Effects/useEffectPicker.js";
import { reactionRestriction } from "../Reactions/reactionRestriction.js";
import { CreatureMark } from "../DnD5eEntityRow/CreatureMark.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { planVitals } from "../vitalsDraft.js";
import { useReviewedHit } from "../useReviewedHit.js";
import { useAnnounce, type NoticeEntry } from "./PlayerActionNotice.js";
import { DraftNotes, draftTitle, HeldDraft, LostTargets, once, SourceControl, SourceOptions, useDraftSource, useFormFocus } from "./PlayerDraftParts.js";
import { preventSecondPress, targetCount } from "../HpEditor.js";
import { shownScore } from "../turnText.js";
import styles from "./PlayerActions.module.css";

type Props = {
  controller: LiveEncounterController;
  board: Board;
  /** The combatant the viewer picked. Actions open on this one only, never on the acting row. */
  member?: DnD5eEntity;
  /** The drawer around it already shows what the action is. */
  titled?: boolean;
  /** The combatant was selected or let go from here. */
  onSelect?: (id: number) => void;
  /** The action finished. A drawer closes here. */
  onAccepted?: () => void;
  /** Effects keep their own picker, which the host places. */
  onEffect: (id: number) => void;
};

/** The drafts this component owns. A host keeps its drawer for the whole of one. */
export const isPlayerDraft = (action: string | undefined) =>
  action === "use" || action === "damage" || action === "heal" || action === "setTempHp" || action === "setCurrentHp";

/**
 * A player's ordinary Damage, Heal and Effect for the combatant they chose or everyone they selected, one explicit
 * Apply each, and the personal marks of a character they run. Nothing here sends on blur or on opening, and
 * nothing repeats the HP the row already shows.
 */
export function PlayerActions({ controller, board, member, titled, onAccepted, onEffect, onSelect }: Props) {
  const { targets } = board;
  const draft = targets?.draft;
  if (!targets) return null;
  if (draft?.action === "use") return <>
    <InDrawer value={!!titled}><UseActionEditor key={draft.opening} board={board} targets={targets} /></InDrawer>
    <HeldDraft board={board} />
  </>;
  if (draft && (draft.action === "damage" || draft.action === "heal")) {
    return <PlayerHpForm key={draft.opening} controller={controller} board={board} targets={targets} titled={titled} />;
  }
  if (draft && (draft.action === "setTempHp" || draft.action === "setCurrentHp")) {
    // A heal that turned into temporary HP keeps its target and amount, and never sends healing. When the target stops
    // qualifying the form stays and blocks Apply. Only the player can turn it back into healing.
    return <PlayerVitalsForm key={draft.opening} controller={controller} board={board} targets={targets} titled={titled}
      onHealing={draft.fromHeal ? () => targets.switchTo("heal") : undefined} />;
  }
  if (draft || !member || !targets.members.some(candidate => candidate.instanceId === member.instanceId)) return null;
  const name = memberLabel(member, false);
  const { viewer } = controller;
  const id = member.instanceId;
  const own = controlsEntity(viewer, member);
  const exact = own && controller.hpDisplayForEntity(member) === "exact";
  return (
    <div role="group" aria-label={`Actions for ${name}`} className={styles.choices}>
      <button type="button" className="btn btn-secondary" aria-keyshortcuts="d" onClick={() => board.start("damage", id, onAccepted)}>Damage</button>
      <button type="button" className="btn btn-secondary" aria-keyshortcuts="h" onClick={() => board.start("heal", id, onAccepted)}>Heal</button>
      <button type="button" className="btn btn-secondary" aria-keyshortcuts="e" onClick={() => onEffect(id)}>Effect</button>
      <button type="button" className="btn btn-secondary" aria-keyshortcuts="u" onClick={() => board.start("use", id, onAccepted)}>Use</button>
      <div className={styles.personal}>
        <button type="button" aria-pressed={targets.ids.includes(id)}
          onClick={once(() => {
            targets.press(id);
            onSelect?.(id);
          })}>{targets.ids.includes(id) ? "Deselect" : "Select"}</button>
      {exact && <button type="button" className="btn btn-secondary"
        onClick={() => targets.begin("setCurrentHp", id, String(member.currentHp), targets.seen, onAccepted, controller.actionSource)}>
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
  const spends = controller.encounter?.spends;
  const used = isSpent({ spends }, member, "reaction");
  const restriction = reactionRestriction(controller.encounter?.effects, member.instanceId);
  const blocked = !!restriction && !used;
  const marking = targets.reaction;
  const recovering = marking?.id === member.instanceId && marking.reading;
  return (
    <>
      <button type="button" className="btn btn-secondary" aria-pressed={used} title={restriction}
        disabled={blocked || pending || !actions || !!marking || targets.paused}
        onClick={() => {
          if (blocked || pending || !actions) return;
          setPending(true);
          void targets.mark(flipSpend({ spends }, member, "reaction")).finally(() => setPending(false));
        }}>
        {restriction ? used ? "Reaction used and blocked · Clear mark" : "Reaction blocked until your next turn"
          : used ? "Reaction used · Mark ready" : "Reaction ready · Mark used"}
      </button>
      {recovering && (marking.failed
        ? <button type="button" className="btn btn-secondary" onClick={targets.reread}>Read the board again</button>
        : <span role="status">No answer. Reading the board again…</span>)}
    </>
  );
}

const label = (member: DnD5eEntity) => memberLabel(member, false);

/** The board's targets, or a way to change them where the board is out of reach. */
function ChangeTargets({ targets }: { targets: CombatTargets }) {
  const { ids, members, draft, missing } = targets;
  const recipients = members.filter(member => ids.includes(member.instanceId));
  const pending = !!draft?.pending;
  return <details className={styles.more} open={!ids.length || undefined}>
    <summary>Change targets</summary>
    <div className={styles.add}>
      <select aria-label="Add target" value="" disabled={pending}
        onChange={event => targets.toggle(Number(event.target.value))}>
        <option value="" disabled>Add target…</option>
        {members.filter(member => !ids.includes(member.instanceId) && !missing.includes(member.instanceId)).map(member =>
          <option key={member.instanceId} value={member.instanceId}>{label(member)}</option>)}
      </select>
      {recipients.length > 1 && recipients.map(member => <button key={member.instanceId} type="button" disabled={pending}
        aria-label={`Remove ${label(member)} from targets`} onClick={once(() => targets.toggle(member.instanceId))}>{label(member)} ×</button>)}
    </div>
  </details>;
}

/** Why the action cannot go on, and the way on. */
function Recovery({ targets, stale }: { targets: CombatTargets; stale?: boolean }) {
  const draft = targets.draft!;
  if (draft.pending || !draft.failed && !stale) return null;
  return <p role="alert" className={styles.alert}>
    {draft.unconfirmed ? NO_ANSWER_NOTICE : draft.unsent ? NOT_SENT_NOTICE
      : draft.failed ? "Action failed. Review before retrying." : "Board changed. Review before applying."}
    {draft.unconfirmed ? <DraftRecovery targets={targets} />
      : <RecoveryButton onClick={targets.review}>Use current board</RecoveryButton>}
  </p>;
}

/** Everything a press on the form's edge shares: Escape closes the source list first, a held Enter sends nothing. */
function draftKeys(targets: CombatTargets) {
  return (event: KeyboardEvent) => {
    if (event.key === "Enter" && event.repeat) event.preventDefault();
    if (event.key === "Escape" && targets.draft?.search !== undefined) {
      event.stopPropagation();
      if (!event.repeat) targets.show({ search: undefined });
    }
  };
}

/** A press beside the open source list only closes it. */
function closesList(targets: CombatTargets, press: () => void) {
  return (event: MouseEvent) => {
    press();
    if (targets.draft?.search === undefined || !(event.target instanceof Element) || event.target.closest("[role=listbox], [data-source]")) return;
    event.preventDefault();
    event.stopPropagation();
    targets.show({ search: undefined });
  };
}

/** What the player entered or chose lives in the draft: the board can be taken away and this form built again. */
function PlayerHpForm({ controller, board, targets, titled }: {
  controller: LiveEncounterController; board: Board; targets: CombatTargets; titled?: boolean;
}) {
  const { campaignId, encounterId, actions, viewer, sourceCombatants, hpDisplayForEntity, authorizedTemplateIds } = controller;
  const draft = targets.draft!;
  const action = draft.action === "heal" ? "heal" : "damage";
  const damage = action === "damage";
  const { ids, members, missing, basis } = targets;
  const announce = useAnnounce();
  const form = useRef<HTMLFormElement>(null);
  const press = useFormFocus(targets, form);
  const { source, name: sourceName, lost } = useDraftSource(targets, sourceCombatants);
  const review = useReviewedHit(targets, damage ? {
    campaignId, encounterId, runId: controller.run?.runId, source,
    access: { actors: sourceCombatants, sheetTemplateIds: [...authorizedTemplateIds ?? []] },
  } : undefined);
  const { preview, hit, table, checking, changed, facts } = review;
  // In the order they were chosen, which a new initiative does not change under the player's hands.
  const recipients = ids.flatMap(id => members.find(member => member.instanceId === id) ?? []);
  const several = ids.length + missing.length > 1;
  const parsed = parseAmount(draft.input);
  // A refusal ends the review but not the question the player was answering.
  const asked = table ?? draft.table;
  // Going back restores answers for the targets and roll they were taken on. Another set or roll ends the adjustment.
  // Someone who left still counts until the player removes them.
  const ended = !!draft.before && draft.basis !== basis;
  const before = ended ? undefined : draft.before;
  const adjusting = !!before;
  const choosing = draft.search !== undefined;
  // A roll and an amount agreed at the table are different answers. What was typed belongs to the mode the player
  // saw, and to none before the first answer arrives. `settleMode` says what becomes of it.
  const { settleMode, show } = targets;
  const pending = !!draft.pending;
  useEffect(() => {
    if (table !== undefined && !pending && draft.table !== table) settleMode(table);
  }, [table, pending, draft.table, settleMode]);
  useEffect(() => {
    if (ended && !pending) show({ before: undefined, basis: undefined });
  }, [ended, pending, show]);
  const plan = damage ? undefined : planVitals("heal", draft.input, recipients, draft);
  const amountOf = (id: number) => {
    const result = hit?.rows.find(row => row.id === id)?.result;
    return result?.status === "damage" ? result.amount : result?.status === "zero" ? 0 : undefined;
  };
  const shareOf = (id: number) => draft.damage?.shares?.[id] ?? "full";
  // Whoever gets nothing by the player's own choice. What the amount does to anyone's HP has no say in it.
  const skipped = (id: number) => damage ? (several || !asked) && shareOf(id) === "zero" : draft.choices?.[id]?.use === false;
  const affected = recipients.filter(member => !skipped(member.instanceId));
  const again = affected.filter(member => draft.again?.includes(member.instanceId));
  // An empty field holds nothing to look at: each target can have an amount of their own.
  const unchecked = !!draft.unchecked && draft.input !== "";
  // Until the draft has the mode on screen, nobody has said what its amount means there.
  const ready = damage ? !!hit?.request && draft.table === table && !unchecked && !changed.length && (!table || hit.rows.some(row => row.review.settledAmount)) : parsed !== null;
  const invalid = targets.paused || lost || choosing || adjusting || !affected.length || ids.length > 500 || !ready
    || !!draft.failed || missing.length > 0 || pending || again.length > 0;
  const self = source?.kind === "combatant" ? recipients.find(member => member.instanceId === source.instanceId) : undefined;
  const selfAmount = self && amountOf(self.instanceId);
  const hitsSelf = damage && !!self && !skipped(self.instanceId) && (selfAmount === undefined ? parsed !== null : selfAmount > 0);
  const fixed = sourceCombatants.length === 1 && !recipients.some(member => controlsEntity(viewer, member));
  const own = !several && recipients.length === 1 && controlsEntity(viewer, recipients[0]) && hpDisplayForEntity(recipients[0]) === "exact";

  /** What the action did, as facts. The notice decides its wording from the board it is shown on. */
  function entries(): NoticeEntry[] {
    return affected.flatMap((member): NoticeEntry[] => {
      const id = member.instanceId;
      const row = plan?.rows.find(entry => entry.id === id);
      if (row) return [{ id, kind: "heal", amount: parsed ?? 0, from: row.old, to: row.after }];
      const amount = amountOf(id);
      return amount === undefined ? [] : [{ id, kind: "damage", amount, from: member.currentHp, to: applyDamage(member, amount).currentHp }];
    });
  }

  const slots = <LostTargets targets={targets} />;
  const waiting = damage && checking && !draft.failed && !missing.length && !!ids.length && source && <p role="status" className={styles.alert}>
    {preview.status === "failed" ? preview.error.message : "Checking defenses…"}
    {preview.status === "failed" && preview.reason === "run" && <button type="button" onClick={controller.refreshRun}>Refresh combat</button>}
    {(preview.status === "ready" || preview.status === "failed" && !["access", "session", "run"].includes(preview.reason)) &&
      <button type="button" onClick={preview.refresh}>Refresh defenses</button>}
  </p>;
  const defensesChanged = !!changed.length && <div role="alert" className={styles.alert}>
    Defenses changed · {recipients.filter(m => changed.includes(m.instanceId)).map(label).join(", ")}
    <button type="button" onClick={() => targets.rememberFacts(facts)}>Use updated defenses</button>
  </div>;
  const unkept = again.length > 0 && !draft.failed && <div role="alert" className={styles.alert}>
    Your {asked ? "" : "final "}amount for {again.map(label).join(", ")} could not be kept. {draft.damage?.resolved ? "Choose a share" : "Set it again"} in Adjust damage.
    <button type="button" onClick={targets.settleAgain}>Use the {asked ? "common amount" : "calculated damage"}</button>
  </div>;
  const whole = unchecked && !draft.failed && !pending && <div role="alert" className={styles.alert}>
    The question changed. {parseAmount(draft.input, true) === null ? "Enter the whole amount." : <>
      Is {draft.input} the whole amount? <RecoveryButton onClick={targets.confirmAmount}>Use {draft.input}</RecoveryButton></>}
  </div>;
  const notes = <>{slots}{defensesChanged}{whole}{unkept}{waiting}<Recovery targets={targets} /></>;
  const done = () => show({ before: undefined, basis: undefined });
  // Numbers of someone whose HP this player may not read stay out of the text and out of every name.
  const outcome = (member: DnD5eEntity) => {
    const id = member.instanceId;
    const exact = hpDisplayForEntity(member) === "exact";
    const row = plan?.rows.find(entry => entry.id === id);
    if (row) return parsed === null ? "" : exact ? `HP ${row.old} → ${row.after}${row.over > 0 ? ` · ${row.over} overhealing` : ""}` : `${parsed} healing`;
    return "";
  };
  // What someone takes other than the rest: nothing, their own amount agreed at the table, or half.
  const apart = (id: number) => {
    if (skipped(id)) return " (skip)";
    const answer = asked ? draft.damage?.answers?.[id] : undefined;
    const typed = parseAmount(draft.input, true);
    if (answer && answer.settledAmount !== (typed === null ? undefined : portionShare(typed, shareOf(id)))) return ` (${answer.settledAmount ?? "—"})`;
    return damage && shareOf(id) === "half" ? " (half)" : "";
  };
  const named = recipients.slice(0, 3).map(member => `${label(member)}${several ? apart(member.instanceId) : ""}`)
    .concat(recipients.length > 3 ? [`${recipients.length - 3} more`] : []).join(", ");

  return (
    <form ref={form} className={styles.form} aria-label={damage ? "Damage" : "Heal"} data-titled={titled || undefined}
      onKeyDown={draftKeys(targets)} onClickCapture={closesList(targets, press)}
      onSubmit={event => {
        event.preventDefault();
        if (invalid || !actions || !source) return;
        const facts = entries();
        const scope = controller.boardScope;
        const included = affected.map(member => member.instanceId);
        void targets.submit(async (memberIds, _, key) => {
          const applied = damage
            ? hit?.request ? await actions.hp.reviewDamage(hit.request, targets.version, key) : false
            : await actions.hp.applyBatch(memberIds.filter(id => included.includes(id)), { type: "heal", actionSource: source, amount: parsed ?? 0 }, key);
          const operation = controller.lastSendOperation();
          if (applied && facts.length && !operation?.replayed) announce?.(facts, scope, operation);
          return applied;
        });
      }}>
      {!titled && <h2 className={styles.title}>{draftTitle({ ...draft, before })}</h2>}
      {!adjusting && <>
        <p className={styles.names} aria-live="polite">{several
          ? <><strong>{targetCount(ids.length + missing.length)}</strong>{named && ` · ${named}`}{missing.length > 0 && " · Unavailable"}</>
          : <strong>{recipients[0] ? label(recipients[0]) : missing.length ? "Unavailable target" : "No target"}</strong>}</p>
        {!damage && own && <button type="button" className={styles.link} disabled={pending}
          onClick={() => targets.switchTo("setTempHp")}>Temporary HP instead</button>}
        <DraftNotes targets={targets} lost={lost} hitsSelf={hitsSelf ? sourceName : undefined} />
        <label className={styles.amount}>
          <span>{asked ? "Amount agreed at the table" : damage ? "Damage amount" : "Healing amount"}</span>
          <AmountField brief data-amount aria-label={asked ? "Amount agreed at the table" : "Amount"} amount={parsed}
            placeholder="0" value={draft.input} readOnly={pending || choosing}
            onChange={event => {
              if (damage) targets.restart({ table: asked, input: event.target.value });
              else targets.enter(event.target.value);
            }} />
        </label>
        {asked && <p className={styles.hint}>Enter the amount settled at the table, after any defenses.</p>}
        <div className={styles.info}>
          <div role="status">
            {several || !affected.length && recipients.length ? parsed !== null && (!affected.length ? "Choose at least one recipient."
              : `${targetCount(affected.length)}${recipients.length > affected.length ? ` · ${recipients.length - affected.length} skipped` : ""}`) : null}
            {recipients.length <= 3 && affected.map(member => {
              if (hpDisplayForEntity(member) !== "exact" || parsed === null) return null;
              const amount = amountOf(member.instanceId);
              if (damage && amount === undefined) return null;
              const after = damage ? applyDamage(member, amount!)
                : { currentHp: plan!.rows.find(row => row.id === member.instanceId)!.after, tempHp: member.tempHp };
              return <p key={member.instanceId} className={styles.result}>
                {label(member)} · {member.currentHp} → {after.currentHp} HP
                {damage && member.tempHp > after.tempHp && ` · ${member.tempHp - after.tempHp} absorbed`}
              </p>;
            })}
          </div>
          <SourceControl targets={targets} actors={sourceCombatants} fixed={fixed} selfInflicted={damage && !several && !!self} />
        </div>
      </>}
      {choosing && <SourceOptions targets={targets} actors={sourceCombatants} selfInflicted={damage && !several ? recipients[0]?.instanceId : undefined} />}
      {(hit || adjusting && damage) && <DamageFields targets={targets} hit={hit} before={before} notes={notes}
        setBefore={edits => show({ before: edits, basis: edits && basis })}
        display={{ label: id => label(members.find(candidate => candidate.instanceId === id)!),
          hp: id => hpDisplayForEntity(members.find(candidate => candidate.instanceId === id)!),
          common: !!asked, blocked: missing.length > 0 }} />}
      {!damage && (several || !affected.length && recipients.length > 0) && !adjusting && <button type="button" className={styles.adjust} disabled={pending}
        onClick={() => show({ before: { choices: draft.choices }, basis })}>{missing.length ? "Review targets" : "Choose who receives healing"}</button>}
      {!damage && adjusting && <>
        <p className={styles.meta}>{parsed === null ? "Amount pending" : `${parsed} healing`} · {targetCount(ids.length + missing.length)}</p>
        {recipients.map(member => {
          const out = skipped(member.instanceId);
          const include = (use?: false) => () => targets.decide([member.instanceId], { use });
          return <div key={member.instanceId} className={styles.portion}>
            <div className={styles.recipient}>{label(member)}<small>{out ? "Skipped" : outcome(member)}</small></div>
            <div role="group" aria-label={`Healing for ${label(member)}`} className={styles.segments}>
              <button type="button" aria-pressed={!out} onClick={include()}>Include</button>
              <button type="button" aria-pressed={out} onClick={include(false)}>Skip</button>
            </div>
          </div>;
        })}
        {notes}
        <div className={styles.controls}>
          <button type="button" className={styles.cancel} onClick={targets.back}>Back</button>
          <button type="button" data-done className={styles.primary} disabled={missing.length > 0} onClick={done}>Done</button>
        </div>
      </>}
      {!adjusting && <>
        {notes}
        <ChangeTargets targets={targets} />
        {!choosing && <div className={styles.controls}>
          <button type="button" className={styles.cancel} disabled={pending} onClick={targets.cancel}>Cancel</button>
          <button type="submit" className={styles.primary} disabled={invalid} onClick={preventSecondPress}>
            Apply{several && affected.length > 0 && ` to ${targetCount(affected.length)}`}{targets.turned && sourceName && ` · ${sourceName}`}</button>
        </div>}
        <HeldDraft board={board} />
      </>}
    </form>
  );
}

/**
 * Temporary HP and a deliberate current HP, for one character the player runs with exact HP.
 * Temporary HP keeps the higher balance unless the player chooses to replace it, and zero clears.
 * Current HP stays within the maximum and asks once before it reaches zero.
 */
function PlayerVitalsForm({ controller, board, targets, titled, onHealing }: {
  controller: LiveEncounterController; board: Board; targets: CombatTargets; titled?: boolean; onHealing?: () => void;
}) {
  const { actions, viewer, hpDisplayForEntity, sourceCombatants } = controller;
  const draft = targets.draft!;
  const current = draft.action === "setCurrentHp";
  const announce = useAnnounce();
  const form = useRef<HTMLFormElement>(null);
  const press = useFormFocus(targets, form);
  const { ids, members, missing } = targets;
  const member = ids.length === 1 ? members.find(candidate => candidate.instanceId === ids[0]) : undefined;
  const eligible = !!member && controlsEntity(viewer, member) && hpDisplayForEntity(member) === "exact";
  // Both ways in keep the higher balance. Lowering one is a deliberate choice, and zero clears without it.
  // Either choice, like the zero review, holds for the HP it was made on.
  const plan = planVitals(current ? "setCurrentHp" : "setTempHp", draft.input, member ? [member] : [], draft);
  const row = plan.rows.at(0);
  const replace = !!member && !!draft.choices?.[member.instanceId]?.use;
  const parsed = plan.amount;
  const pending = !!draft.pending;
  const stale = current && targets.outdated;
  const failed = draft.failed || missing.length > 0 || stale;
  // A grant whose source is gone waits for another choice. Exact HP credits nobody.
  const { source, name: sourceName, lost } = useDraftSource(targets, sourceCombatants);
  const choosing = !current && draft.search !== undefined;
  const next = parsed === null ? undefined : row?.after;
  const old = row?.old ?? 0;
  // Whether to lower the balance was chosen on one that was not kept.
  const again = !!draft.again?.length;
  const tooHigh = current && !!member && parsed !== null && parsed > fullHpOf(member);
  const crossing = current && next === 0 && old > 0;
  const confirmed = crossing && !!row?.reviewed;
  const lapsed = !!member && draft.lapsed?.includes(member.instanceId);
  const invalid = targets.paused || !eligible || next === undefined || next === old || tooHigh || failed || pending || choosing || !current && lost || again;
  const name = member ? label(member) : missing.length ? "Unavailable target" : ids.length ? targetCount(ids.length) : "No target";

  return (
    <form ref={form} className={styles.form} aria-label={current ? "Set current HP" : "Temporary HP"} data-titled={titled || undefined}
      onKeyDown={draftKeys(targets)} onClickCapture={closesList(targets, press)}
      onSubmit={event => {
        event.preventDefault();
        if (invalid || !actions || !member || next === undefined || !current && !source) return;
        if (crossing && !confirmed) {
          targets.decide([member.instanceId], { reviewed: true });
          return;
        }
        const entry: NoticeEntry = { id: member.instanceId, kind: current ? "hp" : "temp", from: old, to: next };
        const scope = controller.boardScope;
        const credited = source ?? { kind: "unknown" as const };
        void targets.submit(async (memberIds, expectedVersion, key) => {
          const applied = await actions.hp.applyBatch(memberIds, current
            ? { type: "setCurrentHp", actionSource: credited, hp: next, expectedVersion }
            : { type: "setTempHp", actionSource: credited, tempHp: next, expectedVersion }, key);
          const operation = controller.lastSendOperation();
          if (applied && !operation?.replayed) announce?.([entry], scope, operation);
          return applied;
        });
      }}>
      {!titled && <h2 className={styles.title}>{draftTitle(draft)}</h2>}
      <p className={styles.names} aria-live="polite"><strong>{name}</strong></p>
      {onHealing && <button type="button" className={styles.link} disabled={pending} onClick={onHealing}>Healing instead</button>}
      <DraftNotes targets={targets} lost={!current && lost} />
      <label className={styles.amount}>
        <span>{current ? "New current HP" : "Temporary HP to grant"}</span>
        <AmountField brief data-amount aria-label={current ? "Current HP" : "Temporary HP"} amount={parsed}
          placeholder="0" value={draft.input} readOnly={pending || choosing}
          onChange={event => {
            targets.enter(event.target.value);
            if (replace) targets.decide([member.instanceId], { use: true });
          }} />
      </label>
      {!current && <fieldset className={styles.choices} disabled={pending}>
        <legend className="visually-hidden">How the amount applies</legend>
        <label><input type="radio" name="temp-mode" checked={!replace && !again} onChange={() => { if (member) targets.decide([member.instanceId], { use: undefined }); }} /> Keep the higher</label>
        <label><input type="radio" name="temp-mode" checked={replace} onChange={() => { if (member) targets.decide([member.instanceId], { use: true }); }} /> Replace the balance</label>
      </fieldset>}
      {again && !failed && <p role="alert">Your choice about the balance could not be kept. Choose it again.</p>}
      {!eligible && <p role="alert">{current ? "Current HP" : "Temporary HP"} can be changed for one character you run with exact HP.</p>}
      {tooHigh && member && <p role="alert">At most {fullHpOf(member)} HP.</p>}
      {member && eligible && next !== undefined && !tooHigh && <p className={styles.result}>
        {name} · {current ? `${old} → ${next} HP` : next === 0 && old > 0 ? `Temporary HP ${old} → cleared`
          : next === old && parsed !== null && parsed < old ? `Keeps ${old} temporary HP, the higher balance`
          : `Temporary HP ${old} → ${next}`}
      </p>}
      {lapsed && member && !failed && <p role="status">{name}’s HP changed to {member.currentHp}/{fullHpOf(member)}{member.tempHp > 0 && ` + ${member.tempHp} temp`}. Your choice was cleared, choose again.</p>}
      {crossing && confirmed && member && <p role="alert">
        This drops {name} to 0 HP. Apply again to confirm. It may start death saves or end concentration.
      </p>}
      {!current && <div className={styles.info}><SourceControl targets={targets} actors={sourceCombatants} /></div>}
      {choosing && <SourceOptions targets={targets} actors={sourceCombatants} />}
      <LostTargets targets={targets} />
      <Recovery targets={targets} stale={stale} />
      {!choosing && <div className={styles.controls}>
        <button type="button" className={styles.cancel} disabled={pending} onClick={targets.cancel}>Cancel</button>
        <button type="submit" className={styles.primary} disabled={invalid} onClick={preventSecondPress}>
          {crossing && !confirmed ? "Review" : crossing ? "Set to 0 HP" : "Apply"}{!current && targets.turned && sourceName && ` · ${sourceName}`}
        </button>
      </div>}
      <HeldDraft board={board} />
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
        <span>Initiative {shownScore(member.initiativeEntered === false ? null : member.initiative)}</span>
      </div>
    </div>
    {display === "exact" && <div className={styles.vitals}>
      <div>{!phone && <span>Hit points</span>}<strong>{member.currentHp} / <FullHp fullHp={fullHpOf(member)} card={member.hpCard} />{member.tempHp > 0 && ` (+${member.tempHp} temp)`}</strong></div>
      <div><span>{phone ? "AC " : "Armor class"}</span><strong><ArmorValue ac={member.ac} card={member.armorCard} /></strong></div>
    </div>}
    {display === "status" && <strong>{HP_STATUS_LABEL[getHpStatus(member)]}</strong>}
  </div>;
}
