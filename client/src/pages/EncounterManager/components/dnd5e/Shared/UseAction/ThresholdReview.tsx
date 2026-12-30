import { useEffect, useRef } from "react";
import { FiZap } from "react-icons/fi";
import { resolveDamage } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { saveOf } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { branchFor, reviewUse } from "shared/domain/encounters/dnd5e/useAction/review.js";
import { actionBoardFacts } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import type { UseBranch, UseIntent } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { useDamagePreview } from "../../../../api/dnd5e/encounters/query/useDamagePreview.js";
import { parseAmount } from "../amount.js";
import { rollDice } from "../dice.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { ActionReview, type Recipient } from "./ActionReview.js";
import { conditionList, needsSlot, tableFacts } from "./actionKinds.js";
import { conditionImmunity, conditionPreview } from "./conditionImmunity.js";
import type { ChoiceProps } from "./UseActionEditor.js";
import { useHandoff } from "./useHandoff.js";

const copy = ({ instanceId, templateId }: DnD5eEntity) => ({ instanceId, templateId });

/** A branch in general words, which a player may read too. */
const inWords = (branch: UseBranch) => branch.does === "dies" ? "it dies."
  : branch.does === "damage" ? `it takes ${branch.roll.text} ${conditionList([branch.damageType])} damage.`
  : [branch.lasting.conditions.length && `it is ${conditionList(branch.lasting.conditions)}.`, branch.lasting.reminder].filter(Boolean).join(" ");

/**
 * A use that goes by its target's current HP. A player names the target and sends it to the GM, and reads both branches in
 * general words only. The GM sees which one applies and why, confirms it or enters its damage, and applies the cast once.
 */
export function ThresholdReview(props: ChoiceProps) {
  const { actor, entry, subject, targets, board } = props;
  const { viewer, encounterId, roster, reads: { run } } = board;
  const { isGm, campaignId } = viewer;
  const draft = targets.draft!;
  const use = draft.use!;
  const handoff = useHandoff(props);
  const { proposal, change, picking, returning, untimed } = handoff;
  const { payments, definition, fingerprint } = entry;
  const slot = needsSlot(entry);
  const pool = payments.find(option => option.payment.poolId === use.poolId);
  const picked = targets.ids.flatMap(id => targets.members.filter(row => row.instanceId === id));
  const target = picked.length === 1 ? picked[0] : undefined;
  const name = (row: DnD5eEntity) => memberLabel(row, isGm);
  const facts = roster && run ? actionBoardFacts(roster, run, isGm, actor, targets.members,
    id => targets.members.find(member => member.templateId === id)) : undefined;
  const damage = parseAmount(draft.input, true);
  const unavailable = !!pool && !pool.available && !use.prior;
  const intent: UseIntent | undefined = definition && fingerprint && (pool || !slot) && facts?.turn ? {
    version: 1, source: entry.source, definition, fingerprint, actor: copy(actor), turn: facts.turn, targets: picked.map(copy),
    // A player has no answer to give, so none can leave with the request.
    rolls: { kind: "threshold", ...(isGm && use.branch && { branch: use.branch }), ...(isGm && use.branch && damage !== null && { damage }) },
    payment: pool ? { ...pool.payment, marked: !!use.prior } : { kind: "none" },
  } : undefined;
  // Keep the branch in view without the slot. Only the earlier mark can enable Apply.
  const reviewed = intent && facts && reviewUse(unavailable ? { ...intent, payment: { ...pool.payment, marked: true } } : intent, subject, facts);
  const preview = reviewed?.ok ? reviewed.preview : undefined;
  const bound = preview?.use.resolution;
  const resolution = bound?.kind === "threshold" ? bound : undefined;
  const save = saveOf(resolution);
  const standing = target && facts?.participants.find(row => row.instanceId === target.instanceId)?.standing;
  const key = resolution && standing && branchFor(resolution, standing.hp);
  const branch = key && resolution[key];

  const hurts = branch?.does === "damage";
  const defenses = useDamagePreview(isGm && run && target && hurts ? {
    campaignId, encounterId, runId: run, source: { kind: "combatant", instanceId: actor.instanceId },
    targetIds: [target.instanceId], access: { actors: [], sheetTemplateIds: [] },
  } : null);
  // Defenses can change with the board while the target stays the same.
  const { refresh } = defenses;
  const read = useRef(targets.version);
  useEffect(() => {
    if (read.current === targets.version) return;
    read.current = targets.version;
    refresh();
  }, [targets.version, refresh]);
  const row = defenses.status === "ready" ? defenses.preview.recipients.find(({ recipient }) =>
    recipient.instanceId === target?.instanceId && recipient.templateId === target.templateId) : undefined;
  const known = row?.facts.status === "known" ? row.facts : undefined;

  let ruling: string | undefined, outcome: string | undefined, immune = false;
  const effect = preview?.outcomes[0]?.effect;
  if (target && branch && standing) {
    if (branch.does === "dies") outcome = "Dies · Drops to 0 HP without damage";
    else if (branch.does === "lasting") {
      const { conditions } = branch.lasting;
      const { label, ruling: unclear } = conditionPreview(target, conditions);
      immune = conditions.length > 0 && label === "Immune";
      if (!conditions.length) outcome = branch.lasting.reminder;
      else if (unclear) ruling = `${name(target)} has a conditional immunity. Resolve this action manually.`;
      else outcome = immune ? `Immune to ${conditionList(conditions)} · Nothing stays on it, and the slot is still spent` : label;
    } else if (effect?.kind === "damage") {
      if (!known) ruling = defenses.status === "failed" ? "Could not check defenses. Use Damage to resolve it." : "Checking defenses…";
      else {
        const hit = resolveDamage({ ...effect, mode: "rolled", targetId: known.targetId, defenses: known.defenses });
        if (hit.status === "pending") ruling = "A defense needs a ruling. Use the sheet and Damage to resolve this cast.";
        else outcome = hit.status === "zero" ? "No damage" : `${hit.amount} damage`;
      }
    }
  }
  const why = resolution && standing && key && `${standing.hp} HP, ${key === "atMost" ? `${resolution.limit} or fewer` : `more than ${resolution.limit}`}`;

  const slotGone = pool && (pool.current > 0 ? "This slot is unavailable for a new cast." : `No ${pool.label.toLowerCase()} left.`);
  const priorLabel = "I already used this slot";
  // What only the GM can answer holds nothing back for the player.
  const issue = preview?.issues.find(entry => isGm || !(entry.code === "unanswered" && entry.instanceId !== undefined));
  const dcChanged = isGm && !!proposal && !!preview && proposal.dc !== save?.dc;
  const blocked = !targets.ready || isGm && !targets.actions ? "Waiting for the board." :
    !run || !facts?.turn ? "Waiting for the current fight." :
    handoff.stale(pool?.castLevel, slot && !pool) ??
    (dcChanged ? "The save DC changed. Send it back before applying." :
    slot && !pool ? "Choose a spell slot." :
    reviewed && !reviewed.ok ? reviewed.refusal.message :
    unavailable ? isGm
      ? proposal ? `${slotGone} Send it back so ${name(actor)} can choose again.` : `${slotGone} Mark it as already used, or choose another.`
      : `${slotGone} If you marked one for ${entry.name}, check “${priorLabel}”. Otherwise choose another level.` :
    // A cast that needs a ruling is not worth confirming first.
    (issue?.code === "unanswered" ? ruling : undefined) ?? issue?.message ?? ruling ??
    (untimed ? "Check the new turn before applying." : undefined));

  const apply = () => {
    if (!targets.actions || preview?.status !== "ready" || unavailable) return;
    // An approval is of the request as it was sent, whoever has been given the character since.
    const request = { useId: handoff.useId, intent: preview.intent, controllerRevision: proposal?.controllerRevision ?? actor.controllerRevision ?? 0,
      ...(save && { saveDc: save.dc }), ...(hurts && known && { defenses: known }), ...(proposal && { proposalRevision: proposal.revision }) };
    void targets.submit((_, version) => targets.actions!.combat.useAction(request, version), { runId: preview.intent.turn.runId, useId: handoff.useId });
  };

  const enter = (value: string) => change({ branch: value ? key : undefined }, value);
  const conditions = branch?.does === "lasting" ? branch.lasting.conditions : [];
  const recipient = (member: DnD5eEntity): Recipient => ({
    instanceId: member.instanceId, name: name(member),
    ...(isGm && { affiliation: member.affiliation ?? (member.role === "pc" ? "party" : "enemy"),
      detail: [member.hidden && "GM only", member === target && why, member === target && conditionImmunity(member, conditions)].filter(Boolean).join(" · ") || undefined }),
  });
  const refused = !!issue && issue.code !== "unanswered" && issue.code !== "range";
  // The answer for the other side of the limit can be given again. Any other refusal leaves nothing to confirm.
  const barred = refused && (use.branch === undefined || use.branch === key);
  const locked = isGm && !!proposal;
  const range = preview?.use.coverage.status === "assisted" ? preview.use.coverage.byHand.join(" ") : undefined;
  return <ActionReview actor={name(actor)} action={entry.name} icon={<FiZap />} source={preview?.use.timing ?? entry.timing}
    subtitle={["One creature", save ? "No attack or first save" : "No attack or save", save && `Repeats a ${save.ability.toUpperCase()} save · DC ${save.dc}`].filter(Boolean).join(" · ")}
    {...handoff.frame({ picked, handoff: !isGm, blocked, apply, intent: preview?.intent,
      onBack: () => targets.editUse({ actor: use.actor, retryId: use.retryId }, "") })}
    targets={picked.map(member => ({ ...recipient(member), outcome: member === target && !(refused && branch?.does === "dies") ? outcome : undefined }))}
    roster={targets.members.map(recipient)}
    onClear={() => targets.replace([])} onPick={id => targets.toggle(id)} onEditTargets={() => change({ picking: true })}
    amount={isGm && hurts ? { label: `${conditionList([branch.damageType])} damage`, dice: branch.roll.text, value: draft.input, hint: "One total",
      change: enter, roll: () => enter(String(rollDice(branch.roll.text).total)) } : undefined}
    resource={pool && [locked && `Level ${preview?.use.castLevel ?? proposal.castLevel} slot`, `${pool.current} of ${pool.capacity} left`,
      locked && use.prior && "Already marked"].filter(Boolean).join(" · ")}
    levels={!slot || locked ? undefined : payments.map((option, index) => ({ value: index, label: `${option.label} · ${option.current} left` }))}
    level={pool ? payments.indexOf(pool) : undefined}
    onLevel={index => change({ poolId: payments[index].payment.poolId, prior: false })}
    priorUse={locked || !pool ? undefined : { label: priorLabel, checked: !!use.prior, change: prior => change({ prior }) }}
    consent={isGm && target && branch && !hurts && !barred ? {
      label: `${name(target)} has ${why}: ${branch.does === "dies" ? "it dies outright" : immune ? "it is immune, so nothing stays on it" : conditions.length ? `it is ${conditionList(conditions)}` : "only the weaker effect"}`,
      checked: use.branch === key, change: checked => change({ branch: checked ? key : undefined }, ""),
    } : undefined}
    timing={[resolution && `At ${resolution.limit} HP or fewer: ${inWords(resolution.atMost)} With more: ${inWords(resolution.above)} Temporary HP do not count.`,
      range, preview && tableFacts(preview.use.targeting.facts)].filter(Boolean).join(" ") || undefined}
    alert={handoff.alert ?? (dcChanged && !returning ? `The save DC was ${proposal.dc} when this was sent.` : undefined)}
    reason={picking || returning || isGm ? undefined : use.prior ? "The GM works out the result. Your slot is already marked."
      : "The GM works out the result. Your slot stays available until it is applied."} />;
}
