import { FiZap } from "react-icons/fi";
import { resolveDamage } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { reviewUse } from "shared/domain/encounters/dnd5e/useAction/review.js";
import { actionBoardFacts, deadForHealing, directBenefitTarget } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import type { UseIntent, UseRoll, UseRolls } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { useDamagePreview } from "../../../../api/dnd5e/encounters/query/useDamagePreview.js";
import { rollDice } from "../dice.js";
import { parseAmount } from "../amount.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { ActionReview, type Mark, type Recipient, type ReviewProps } from "./ActionReview.js";
import type { ChoiceProps } from "./UseActionEditor.js";
import s from "./ActionReview.module.css";

const marks = { hit: "Hit", miss: "Miss", critical: "Critical" } as const;
const copy = ({ instanceId, templateId }: DnD5eEntity) => ({ instanceId, templateId });

/** On a LAN address the browser may not expose randomUUID. */
function newUseId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return [...bytes].map((byte, index) => ([4, 6, 8, 10].includes(index) ? "-" : "") + byte.toString(16).padStart(2, "0")).join("");
}

export function ReviewUse({ actor, entry, subject, targets, board }: ChoiceProps) {
  const { viewer, encounterId, roster, reads: { run } } = board;
  const { isGm, campaignId } = viewer;
  const draft = targets.draft!;
  const use = draft.use!;
  const { payments, definition, fingerprint } = entry;
  const weapon = entry.source.kind === "creatureAction";
  const self = definition?.key === "xphb/second-wind";
  const slot = entry.source.kind === "pcSpell";
  const pool = payments.find(option => option.payment.poolId === use.poolId);
  const picked = targets.ids.flatMap(id => targets.members.filter(row => row.instanceId === id));
  const target = picked.length === 1 ? picked[0] : undefined;
  const name = (row: DnD5eEntity) => memberLabel(row, isGm);
  const recipient = (row: DnD5eEntity): Recipient => ({
    instanceId: row.instanceId, name: name(row), affiliation: row.affiliation ?? (row.role === "pc" ? "party" : "enemy"),
    ...(!isGm && (row.identity?.disguised || !directBenefitTarget(row, row)) && { issue: "Choose a friendly target." }),
  });
  const needsDamage = weapon && (use.attack === "hit" || use.attack === "critical");
  const defenses = useDamagePreview(isGm && target && needsDamage ? {
    campaignId, encounterId, runId: run, source: { kind: "combatant", instanceId: actor.instanceId },
    targetIds: [target.instanceId], access: { actors: [], sheetTemplateIds: [] },
  } : null);
  const row = defenses.status === "ready" ? defenses.preview.recipients[0] : undefined;
  const facts = row?.facts.status === "known" && row.recipient.instanceId === target?.instanceId &&
    row.recipient.templateId === target.templateId ? row.facts : undefined;
  const factsOnBoard = roster && run ? actionBoardFacts(roster, run, isGm, actor, targets.members,
    id => targets.members.find(member => member.templateId === id)) : undefined;
  const back = () => targets.editUse({ actor: use.actor, retryId: use.retryId }, "");
  const leave = () => targets.cancel();
  if (!definition || !fingerprint || !run || !factsOnBoard?.turn || (!weapon && !pool)) {
    return <div className={s.line}><p role="alert">{!run ? "Waiting for the current fight." :
      "The turn or selected use changed. Choose the action again."}</p><button onClick={back}>Back</button> <button onClick={leave}>Close</button></div>;
  }
  const inputs = [draft.input, ...use.otherTotals ?? []];
  const totals = inputs.map(text => parseAmount(text, true));
  const rolls: UseRolls = weapon
    ? { kind: "attack", ...(use.attack && { grade: use.attack }), ...(needsDamage && { damage: { by: "rolled", totals } }) }
    : { kind: "heal", ...(totals[0] !== null && { total: totals[0] }) };
  const unavailable = pool && !pool.available && !use.prior;
  const intent: UseIntent = {
    version: 1, source: entry.source, definition, fingerprint, actor: copy(actor), turn: factsOnBoard.turn,
    targets: picked.map(copy), rolls,
    payment: pool ? { ...pool.payment, marked: !!use.prior } : { kind: "none" },
  };
  // Keep the formula visible at zero. Only the player's explicit mark can enable Apply.
  const reviewed = reviewUse(unavailable && pool
    ? { ...intent, payment: { ...pool.payment, marked: true } } : intent, subject, factsOnBoard);
  const preview = reviewed.ok ? reviewed.preview : undefined;
  const resolution = preview?.use.resolution;
  const parts = resolution?.kind === "attack" ? resolution.damage : [];
  const actorName = name(actor);
  const issue = picked.map(recipient).find(person => person.issue)?.issue ??
    (!weapon && target && board.hpDisplay(target) === "exact" && roster && deadForHealing(roster, target) ? "Choose a living creature." : undefined);
  let blocked = !targets.ready || !targets.actions ? "Waiting for the board." :
    !reviewed.ok ? reviewed.refusal.message :
    issue ?? (unavailable ? "Unavailable. If already marked on your sheet, check the box above." :
      picked.length !== 1 ? "Choose one target." :
      preview?.route !== "direct" ? "The GM resolves this action." : preview.issues[0]?.message);
  const effect = preview?.outcomes[0]?.effect;
  let outcome: string | undefined;
  if (target && effect?.kind === "heal" && !issue) {
    const gain = Math.min(effect.amount, Math.max(0, target.maxHp - target.currentHp));
    outcome = board.hpDisplay(target) === "exact"
      ? `+${gain} HP · ${target.currentHp} → ${target.currentHp + gain}${gain < effect.amount ? " (at maximum)" : ""}`
      : "Healing applied up to maximum HP";
  } else if (needsDamage && effect?.kind === "damage") {
    if (!facts) blocked = defenses.status === "pending" ? "Checking defenses…" : "Review defenses using Damage.";
    else {
      const hit = resolveDamage({ ...effect, mode: "rolled", targetId: facts.targetId, defenses: facts.defenses });
      if (hit.status === "pending" || row?.masteryOffer) blocked = "This hit needs a ruling. Use Damage to resolve it.";
      else if (use.attack === "critical" && facts.criticalProtection) blocked = "Review critical hit protection.";
      else outcome = hit.status === "zero" ? "No damage" : hit.amount + " damage";
    }
  } else if (use.attack === "miss") outcome = "Miss · no damage";
  function field(label: string, roll: UseRoll, index: number): NonNullable<ReviewProps["amount"]> {
    const change = (value: string) => {
      const all = Array.from({ length: Math.max(1, parts.length) }, (_, i) => i === index ? value : inputs[i] ?? "");
      targets.editUse({ ...use, otherTotals: all.slice(1) }, all[0]);
    };
    return { label, dice: roll.text, value: inputs[index] ?? "", change,
      roll: () => change(String(roll.min === roll.max ? roll.min : rollDice(roll.text).total)) };
  }
  const fields = resolution?.kind === "heal" ? [field("Healing", resolution.roll, 0)] :
    needsDamage ? parts.map((part, i) => field(part.damageType + " damage", use.attack === "critical" ? part.critical : part.roll, i)) : [];
  const mark = (answer: Mark) => {
    const attack = answer === "Hit" ? "hit" : answer === "Critical" ? "critical" : "miss";
    if (attack !== use.attack) targets.editUse({ ...use, attack, otherTotals: parts.slice(1).map(() => "") }, "");
  };
  const attackDice = resolution?.kind === "attack" ? "1d20+" + resolution.bonus : undefined;
  const changeAttack = (attackTotal: string) =>
    targets.editUse({ ...use, attackTotal, attack: undefined, otherTotals: undefined }, "");
  const pick = (id: number) => targets.toggle(id);
  const picking = use.picking;
  const coverage = preview?.use.coverage;
  const apply = () => {
    if (picking) return targets.editUse({ ...use, picking: false });
    if (blocked || !preview || !targets.actions || draft.pending || preview.status !== "ready" || unavailable) return;
    const request = { useId: use.retryId ?? newUseId(), intent: preview.intent,
      controllerRevision: actor.controllerRevision ?? 0, ...(needsDamage && facts && { defenses: facts }) };
    void targets.submit((_, version) => targets.actions!.combat.useAction(request, version), { runId: intent.turn.runId, useId: request.useId });
  };
  return <ActionReview actor={actorName} action={entry.name} icon={<FiZap />} source={entry.timing}
    subtitle={self ? "Self" : weapon ? "One target · Check reach or range at the table. Creature uses are not tracked." : "Touch · One creature within reach"}
    mode={picking ? "pick" : "prepare"} onBack={picking ? () => targets.editUse({ ...use, picking: false }) : back}
    onPark={!targets.held ? () => targets.dismiss(undefined, true) : undefined} onClose={leave}
    targets={picked.map(member => ({ ...recipient(member), outcome, mark: use.attack ? marks[use.attack] : undefined }))}
    roster={targets.members.map(recipient)} onClear={() => targets.replace([])} onPick={pick}
    onEditTargets={self ? undefined : () => targets.editUse({ ...use, picking: true })}
    attack={attackDice ? { dice: attackDice, value: use.attackTotal ?? "", change: changeAttack,
      roll: () => changeAttack(String(rollDice(attackDice).total)) } : undefined}
    marks={weapon && target ? ["Hit", "Miss", "Critical"] : undefined} onMark={weapon ? (_, answer) => mark(answer) : undefined}
    amount={fields[0]} extraAmounts={fields.slice(1)}
    resource={pool && `${pool.current} of ${pool.capacity} left`}
    levels={slot ? payments.map((option, index) => ({ value: index, label: `${option.label} · ${option.current} left` })) : undefined}
    level={pool && payments.indexOf(pool)}
    onLevel={index => targets.editUse({ ...use, poolId: payments[index].payment.poolId, prior: false }, "")}
    priorUse={pool && { label: slot ? "I already used this slot" : "Already marked on my sheet", checked: !!use.prior,
      change: prior => targets.editUse({ ...use, prior }) }}
    timing={coverage?.status === "assisted" ? coverage.byHand.join(" ") :
      weapon ? undefined : "For extra healing from other effects or items, use Heal instead."}
    alert={draft.blocked ? "Both drafts have changes. Finish or cancel one before leaving." : undefined}
    submit={picking ? "Done" : draft.pending ? "Applying…" : "Apply"}
    blocked={picking ? undefined : blocked} onSubmit={apply} />;
}
