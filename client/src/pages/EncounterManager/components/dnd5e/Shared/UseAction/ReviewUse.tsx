import { FiZap } from "react-icons/fi";
import { sameJson } from "shared/domain/sameJson.js";
import { spellRiders } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { resolveDamage } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { damagesOnMiss, selfOnly, spellDefinition } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { hexDice, hitDiceRoll } from "shared/domain/encounters/dnd5e/useAction/rolls.js";
import { drainedHealing, hexStays, reviewUse, wardRuling } from "shared/domain/encounters/dnd5e/useAction/review.js";
import { type UseActionRequest, actionBoardFacts, deadForHealing, directBenefitTarget } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import type { UseIntent, UseRoll, UseRolls } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { useDamagePreview } from "../../../../api/dnd5e/encounters/query/useDamagePreview.js";
import { rollBurst, rollDice } from "../dice.js";
import { parseAmount } from "../amount.js";
import { healAmounts } from "./healAmounts.js";
import { pickedDice } from "./hitDice.js";
import { HitDicePicker } from "./HitDicePicker.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { ActionReview, AttackModifiers, type Mark, type Recipient, type ReviewProps } from "./ActionReview.js";
import { actionKind, affectedLabel, conditionList, lastingNote, needsSlot, tableFacts } from "./actionKinds.js";
import { CastChoice } from "./CastChoice.js";
import { concentrationConsent } from "./concentrationConsent.js";
import { conditionImmunity, conditionPreview } from "./conditionImmunity.js";
import type { ChoiceProps } from "./UseActionEditor.js";
import { StrikeRows } from "./StrikeRows.js";
import { attackDice, attackFormula, attackNote, attackRoll, hexNote, signedTotal, strikeRolls, type StrikeDraft } from "./strikes.js";
import { useHandoff } from "./useHandoff.js";
import s from "./ActionReview.module.css";

const marks = { hit: "Hit", miss: "Miss", critical: "Critical" } as const;
const copy = ({ instanceId, templateId }: DnD5eEntity) => ({ instanceId, templateId });

// The player board fills displayName even for an automatic name. Its resolved identity
// already tells us whether that name is a disguise.
function canReceiveBenefit(member: DnD5eEntity) {
  if (member.identity?.disguised) return false;
  return directBenefitTarget(member.identity ? { ...member, displayName: undefined } : member, member);
}

/** A player applies a benefit to their own side, and the GM decides the rest. */
export function ReviewUse(props: ChoiceProps) {
  const { actor, entry, subject, targets, board } = props;
  const { viewer, encounterId, roster, reads: { run } } = board;
  const { isGm, campaignId } = viewer;
  const draft = targets.draft!;
  const stored = draft.use!;
  const handoff = useHandoff(props);
  const { proposal, change, picking, returning, untimed } = handoff;
  const { payments, definition, fingerprint } = entry;
  const kind = definition && actionKind(definition.key);
  const weapon = entry.source.kind === "creatureAction";
  const attacking = kind === "attack";
  const repeated = kind === "attacks";
  const buff = kind === "buff";
  const self = selfOnly(definition?.key);
  const slot = needsSlot(entry);
  const pool = payments.find(option => option.payment.poolId === stored.poolId);
  const picked = targets.ids.flatMap(id => targets.members.filter(row => row.instanceId === id));
  const target = picked.length === 1 ? picked[0] : undefined;
  const name = (row: DnD5eEntity) => memberLabel(row, isGm);
  const factsOnBoard = roster && run ? actionBoardFacts(roster, run, isGm, actor, targets.members,
    id => targets.members.find(member => member.templateId === id), kind === "restore" ? target?.instanceId : undefined) : undefined;
  const wards = new Map(factsOnBoard?.participants.map(row => [row.instanceId, row.bladeWard]));
  const cast = definition && spellDefinition(definition.key)?.resolution;
  const concentrates = cast?.kind === "attack" && !!cast.lasting?.concentration;
  const hexed = new Set(factsOnBoard?.participants.flatMap(row => hexStays(row, concentrates) ? [row.instanceId] : []));
  const ward = attacking && target ? wards.get(target.instanceId) : undefined;
  const bladeWard = typeof ward === "number" ? ward : undefined;
  const ruling = wardRuling(ward);
  // Never attach the current penalty to an answer entered before a target or ward changed.
  const changed = attacking && stored.bladeWard !== bladeWard && !!(stored.attack || stored.attackTotal);
  const use = changed ? { ...stored, attack: undefined, attackTotal: undefined, rolledAttack: undefined, otherTotals: undefined, hex: undefined } : stored;
  const missed = use.attack === "miss";
  const needsDamage = attacking && !!use.attack && (!missed || !!definition && damagesOnMiss(definition.key));
  const saved: StrikeDraft[] = (use.strikes ?? []).map(row => {
    const current = row.instanceId !== undefined && picked.some(t => t.instanceId === row.instanceId) ? wards.get(row.instanceId) : undefined;
    return current === row.bladeWard ? row : { instanceId: row.instanceId };
  });
  const hitIds = repeated ? picked.filter(t => saved.some(r => r.instanceId === t.instanceId && (r.grade === "hit" || r.grade === "critical")))
    .map(t => t.instanceId) : target && needsDamage ? [target.instanceId] : [];
  const defenses = useDamagePreview(isGm && hitIds.length ? {
    campaignId, encounterId, runId: run, source: { kind: "combatant", instanceId: actor.instanceId },
    targetIds: hitIds, access: { actors: [], sheetTemplateIds: [] },
  } : null);
  const row = defenses.status === "ready" ? defenses.preview.recipients[0] : undefined;
  const facts = row?.facts.status === "known" && row.recipient.instanceId === target?.instanceId &&
    row.recipient.templateId === target.templateId ? row.facts : undefined;
  const back = () => targets.editUse({ actor: use.actor, retryId: use.retryId }, "");
  const leave = () => targets.cancel();
  if (!definition || !fingerprint || !run || !factsOnBoard?.turn || ((slot || entry.source.kind === "pcFeature") && !pool && !proposal)) {
    return <div className={s.line}><p role="alert">{!run ? "Waiting for the current fight." :
      "The turn or selected use changed. Choose the action again."}</p><button onClick={back}>Back</button> <button onClick={leave}>Close</button></div>;
  }
  if (kind === "tempHp" && board.hpDisplay(actor) !== "exact") {
    return <div className={s.line}><p role="alert">Ask the GM to resolve temporary HP.</p>
      <button onClick={back}>Back</button> <button onClick={leave}>Close</button></div>;
  }
  const dividing = cast?.kind === "heal" && cast.by === "pool";
  const spendsDice = cast?.kind === "heal" && cast.by === "hitDice";
  const chooseTempHp = kind === "tempHp" && actor.tempHp > 0;
  const choice = chooseTempHp ? use.tempHpChoice : undefined;
  const inputs = [changed ? "" : draft.input, ...use.otherTotals ?? []];
  const totals = inputs.map(text => parseAmount(text, true));
  const rolls: UseRolls = repeated ? { kind: "attacks", attacks: strikeRolls(saved, picked, hexed) } : attacking
    ? { kind: "attack", ...attackNote(use), ...(use.attack && { grade: use.attack }), ...(needsDamage && { damage: { by: "rolled", totals },
      ...(use.agonizing !== undefined && { agonizing: use.agonizing }) }),
      ...hexNote({ grade: use.attack, hex: use.hex }, !!target && hexed.has(target.instanceId)) }
    : kind === "tempHp" ? { kind, expected: actor.tempHp, ...(totals[0] !== null && { total: totals[0] }), ...(choice && { choice }) }
    : kind === "restore" ? { kind, ...(use.cure && { cause: use.cure }) }
    : kind === "stabilize" || kind === "buff" ? { kind }
    : dividing ? { kind: "heal", ...healAmounts(use.amounts, picked) } : { kind: "heal", ...(totals[0] !== null && { total: totals[0] }), ...(spendsDice && pickedDice(use.hitDice)) };
  const unavailable = pool && !pool.available && !use.prior;
  const consent = concentrationConsent({ board, definition: definition.key,
    held: factsOnBoard.held, use, actorName: name(actor), change: replaces => change({ replaces }) });
  const intent: UseIntent = {
    version: 1, source: entry.source, definition, fingerprint, actor: copy(actor), turn: factsOnBoard.turn,
    targets: picked.map(copy), rolls,
    payment: pool ? { ...pool.payment, marked: !!use.prior } : { kind: "none" },
    ...(use.choice && { choice: use.choice }),
    ...(consent.replaces && { replaces: consent.replaces }),
  };
  // Keep the formula visible at zero. Only the player's explicit mark can enable Apply.
  const checking = unavailable && pool ? { ...intent, payment: { ...pool.payment, marked: true } } : intent;
  let reviewed = reviewUse(checking, subject, factsOnBoard);
  // The bound spell owns the count. Keep extra rows in the draft if the player tries a lower slot.
  const bound = reviewed.ok && reviewed.preview.use.resolution;
  const each = bound && bound.kind === "attacks" && !!bound.each;
  // One attack per target keeps each answer with its creature, whatever else is added or removed.
  const strikes = !bound || bound.kind !== "attacks" ? []
    : each ? picked.map(({ instanceId }) => saved.find(row => row.instanceId === instanceId) ?? { instanceId })
    : Array.from({ length: bound.count }, (_, i) => saved[i] ?? { instanceId: target?.instanceId });
  if (repeated && (each || strikes.length !== saved.length)) {
    reviewed = reviewUse({ ...checking, rolls: { kind: "attacks", attacks: strikeRolls(strikes, picked, hexed) } }, subject, factsOnBoard);
  }
  const preview = reviewed.ok ? reviewed.preview : undefined;
  const resolution = preview?.use.resolution;
  const parts = resolution?.kind === "attack" ? resolution.damage : [];
  const conditions = resolution && resolution.kind !== "heal" ? resolution.lasting?.conditions ?? [] : [];
  const actorName = name(actor);
  const unfriendly = !isGm && picked.some(member => (kind === "heal" || member.instanceId !== actor.instanceId) && !canReceiveBenefit(member));
  // A returned request still goes back to the GM even if its new targets are all allies.
  const benefit = buff || kind === "restore" || kind === "stabilize" || kind === "heal" && entry.source.kind === "pcSpell";
  const sending = !isGm && (!!proposal || attacking || repeated || benefit && (unfriendly || preview?.route === "gm"));
  const temporary = cast?.kind === "heal" && cast.by === "pool" && !!cast.temporary;
  const issue = kind === "heal" && roster && picked.some(member => board.hpDisplay(member) === "exact" && deadForHealing(roster, member))
    ? "Choose a living creature."
    : kind === "heal" && !temporary && !sending && picked.some(member => spellRiders(roster?.effects, member.instanceId, "chillTouch").length)
      ? "A target can’t regain HP until Chill Touch ends." : undefined;
  const slotHelp = isGm && proposal ? `Send it back so ${actorName} can choose again.` : "If already marked on your sheet, check the box above.";
  let blocked = !targets.ready || !sending && !targets.actions ? "Waiting for the board." :
    handoff.stale(pool?.castLevel, slot && !pool) ??
    consent.blocked ??
    (!reviewed.ok ? reviewed.refusal.message :
    issue ?? (unavailable ? `Unavailable. ${slotHelp}` :
      (attacking || self) && picked.length !== 1 ? "Choose one target." :
      !sending && preview?.route !== "direct" ? "The GM resolves this action." :
      preview?.issues[0]?.message ?? (untimed ? "Check the new turn before applying." : undefined)));
  if (attacking && use.attackTotal?.trim() && signedTotal(use.attackTotal) === null) blocked = "Enter a whole attack total or leave it blank.";
  const cause = target && factsOnBoard.participants.find(row => row.instanceId === target.instanceId)?.restoration;
  const sent = isGm && proposal?.intent.rolls.kind === "restore" ? proposal.intent.rolls.cause : undefined;
  const original = sent && target && proposal?.intent.targets[0]?.instanceId === target.instanceId;
  const mismatch = cause && sent && (cause.condition !== sent.condition || original && !sameJson(cause, sent));
  if (mismatch) blocked = "This target no longer matches the requested cure. Choose another or send it back.";
  const repeats = cause && roster?.effects?.applications.some(app => app.id === cause.applicationId && app.snapshot.saves.length);
  const cure = cause && !mismatch ? {
    label: `End ${conditionList([cause.condition])}${repeats ? " and its repeat saves" : ""}`,
    checked: sameJson(use.cure, cause),
    change: (checked: boolean) => change({ cure: checked ? cause : undefined }),
  } : undefined;
  const attackDefenses: NonNullable<UseActionRequest["attackDefenses"]> = [];
  const outcomes = new Map<number, string>();
  if (resolution?.kind === "attacks") {
    const invalid = strikes.findIndex(row => row.attackTotal?.trim() && signedTotal(row.attackTotal) === null);
    if (invalid >= 0) blocked ??= `${resolution.unit} ${invalid + 1}: enter a whole attack total or leave it blank.`;
    // Only the GM can see when an earlier hit leaves a later attack without a standing target.
    const hp = new Map(picked.map(t => [t.instanceId, t.currentHp > 0 ? t.currentHp + t.tempHp : 0]));
    if (isGm && preview) for (const { strike, instanceId, templateId, effect, result } of preview.outcomes) {
      if (strike === undefined) continue;
      if ((hp.get(actor.instanceId) ?? 1) <= 0) blocked ??= "The caster drops before all attacks finish. Resolve the cast with Damage.";
      const left = hp.get(instanceId) ?? 0;
      if (left <= 0) blocked ??= `${resolution.unit} ${strike + 1} targets a creature at 0 HP. Choose another target or use Damage.`;
      if (effect.kind !== "damage") continue;
      const read = defenses.status === "ready" && defenses.preview.recipients.find(r =>
        r.recipient.instanceId === instanceId && r.recipient.templateId === templateId)?.facts;
      if (!read || read.status !== "known" || read.targetId !== instanceId) {
        blocked ??= defenses.status === "pending" ? "Checking defenses…" : "Review defenses using Damage.";
        continue;
      }
      attackDefenses.push(read);
      const hit = resolveDamage({ ...effect, mode: "rolled", targetId: instanceId, defenses: read.defenses });
      if (hit.status === "pending") blocked ??= "This hit needs a ruling. Use Damage to resolve it.";
      else if (result === "critical" && read.criticalProtection) blocked ??= "Review critical hit protection.";
      else {
        outcomes.set(strike, hit.status === "zero" ? "No damage" : hit.amount + " damage");
        if (hit.status !== "zero") hp.set(instanceId, left - hit.amount);
      }
    }
  }
  const effect = preview?.outcomes[0]?.effect;
  let outcome: string | undefined;
  const healing = (member: DnD5eEntity) => {
    const heal = preview?.outcomes.find(row => row.instanceId === member.instanceId)?.effect;
    if (!issue && heal?.kind === "grant") {
      // Without exact HP the line must read the same whatever the target already has.
      if (board.hpDisplay(member) !== "exact") return `${heal.amount} temporary HP, unless it already has as many`;
      return member.tempHp >= heal.amount ? `Keeps its ${member.tempHp} temporary HP` : `Temporary HP: ${member.tempHp} → ${heal.amount}`;
    }
    if (issue || heal?.kind !== "heal") return undefined;
    if (board.hpDisplay(member) !== "exact") return heal.amount === "full" ? "Regains all its HP" : "Healing applied up to maximum HP";
    const missing = Math.max(0, member.maxHp - member.currentHp);
    const gain = heal.amount === "full" ? missing : Math.min(heal.amount, missing);
    return `+${gain} HP · ${member.currentHp} → ${member.currentHp + gain}${heal.amount !== "full" && gain < heal.amount ? " (at maximum)" : ""}`;
  };
  /** What the caster gets back from its own hit. Only the GM reads it, as it tells what the target's defenses left. */
  const regained = (heal: number) => {
    if (spellRiders(roster?.effects, actor.instanceId, "chillTouch").length) return `${actorName} can’t regain HP until Chill Touch ends`;
    const gain = Math.min(heal, Math.max(0, actor.maxHp - actor.currentHp));
    return `${actorName} regains ${gain} HP${gain < heal ? " (at maximum)" : ""}`;
  };
  if (kind === "tempHp") {
    outcome = effect?.kind === "tempHp" ? `Temporary HP: ${actor.tempHp} → ${effect.amount}` : `Current temporary HP: ${actor.tempHp}`;
  }
  if (effect?.kind === "stabilize" && preview?.status === "ready") {
    outcome = preview.route === "gm" ? "GM checks eligibility" : "Stable at 0 HP · Death saves reset";
  }
  if (isGm && needsDamage && effect?.kind === "damage") {
    if (!facts) blocked ??= defenses.status === "pending" ? "Checking defenses…" : "Review defenses using Damage.";
    else {
      const hit = resolveDamage({ ...effect, mode: "rolled", targetId: facts.targetId, defenses: facts.defenses });
      if (hit.status === "pending" || weapon && row?.masteryOffer) blocked ??= "This hit needs a ruling. Use Damage to resolve it.";
      else if (use.attack === "critical" && facts.criticalProtection) blocked ??= "Review critical hit protection.";
      else {
        const condition = target && conditions.length ? conditionPreview(target, conditions) : undefined;
        if (condition?.ruling) blocked ??= "A conditional immunity needs a ruling. Resolve this action manually.";
        const drained = effect.drained && preview ? drainedHealing(preview.outcomes[0], facts.defenses) : undefined;
        outcome = [missed && "Miss", hit.status === "zero" ? "No damage" : hit.amount + " damage", drained !== undefined && regained(drained), condition?.label ??
          (preview?.lasting ? affectedLabel(definition.key, entry.name) : undefined)].filter(Boolean).join(" · ");
      }
    }
  } else if (attacking && missed) {
    outcome = needsDamage ? "Miss · half damage" : preview?.lasting ? `Miss · no damage · ${affectedLabel(definition.key, entry.name)}` : "Miss · no damage";
  }
  const affected = new Set(buff ? preview?.lasting?.recipients.map(entry => entry.instanceId) : []);
  const recipient = (member: DnD5eEntity): Recipient => ({
    instanceId: member.instanceId, name: name(member),
    ...(isGm && { affiliation: member.affiliation ?? (member.role === "pc" ? "party" : "enemy"),
      detail: [member.hidden && "GM only", conditionImmunity(member, conditions)].filter(Boolean).join(" · ") || undefined }),
  });
  function field(label: string, roll: UseRoll, index: number): NonNullable<ReviewProps["amount"]> {
    const enter = (value: string, rolledDamage?: string) => {
      const all = Array.from({ length: Math.max(1, parts.length) }, (_, i) => i === index ? value : inputs[i] ?? "");
      change({ otherTotals: all.slice(1), tempHpChoice: undefined, rolledDamage }, all[0]);
    };
    // Equal faces decide whether the orb leaps.
    const faces = definition?.key === "xphb/chromatic-orb";
    return { label, dice: [roll.text, inputs[index] && use.rolledDamage].filter(Boolean).join(" · "), value: inputs[index] ?? "", change: value => enter(value),
      roll: () => {
        if (roll.min === roll.max) return enter(String(roll.min));
        if (roll.burst) return enter(String(rollBurst(roll.burst)));
        const { total, rolls } = rollDice(roll.text);
        enter(String(total), faces ? `d8s: ${rolls.join(", ")}` : undefined);
      } };
  }
  const hitDice = resolution?.kind === "heal" && resolution.by === "hitDice" ? resolution : undefined;
  const pick = hitDice && hitDiceRoll(hitDice, pickedDice(use.hitDice).dice);
  const vigor = pick && "roll" in pick ? [{ ...field("Healing", pick.roll, 0),
    roll: () => change({}, String(Math.max(0, pick.dice.reduce((sum, { count, sides }) => sum + rollDice(`${count}d${sides}`).total, hitDice!.modifier)))) }] : [];
  const fields = resolution?.kind === "heal" ? resolution.by === "roll" ? [field("Healing", resolution.roll, 0)] : vigor :
    // A fixed grant has nothing to enter.
    resolution?.kind === "tempHp" ? resolution.roll.min === resolution.roll.max ? [] : [field("Temporary HP", resolution.roll, 0)] :
    needsDamage ? parts.map((part, i) => field((part.damageType ? part.damageType + " damage" : "Damage") + (missed ? " before halving" : ""), use.attack === "critical" ? part.critical : part.roll, i)) : [];
  if (needsDamage && !missed && target && hexed.has(target.instanceId)) {
    const { text } = hexDice(use.attack);
    fields.push({ label: "Hex: necrotic damage", dice: text, value: use.hex ?? "", change: hex => change({ hex }),
      roll: () => change({ hex: String(rollDice(text).total) }) });
  }
  const mark = (answer: Mark) => {
    if (answer === "Keep" || answer === "Replace") return change({ tempHpChoice: answer === "Keep" ? "keep" : "replace" });
    const attack = answer === "Hit" ? "hit" : answer === "Critical" ? "critical" : "miss";
    if (attack !== use.attack) change({ attack, bladeWard, attackTotal: use.attackTotal, rolledAttack: use.rolledAttack, otherTotals: parts.slice(1).map(() => ""), hex: undefined }, "");
  };
  const mocked = !!factsOnBoard.actor.mocked;
  const guided = new Set((attacking || repeated ? picked : [])
    .filter(member => spellRiders(roster?.effects, member.instanceId, "guidingBolt").length)
    .map(member => member.instanceId));
  const dice = attackDice(!!target && guided.has(target.instanceId), mocked, use.canceled);
  const shocked = (attacking || repeated) && spellRiders(roster?.effects, actor.instanceId, "shockingGrasp").length > 0;
  const changeAttack = (attackTotal: string, rolledAttack?: string) => change({ attackTotal, rolledAttack, bladeWard, attack: undefined, otherTotals: undefined, hex: undefined }, "");
  const apply = () => {
    if (!targets.actions || preview?.status !== "ready" || unavailable) return;
    const request = { useId: handoff.useId, intent: preview.intent,
      controllerRevision: proposal?.controllerRevision ?? actor.controllerRevision ?? 0,
      ...(proposal && { proposalRevision: proposal.revision }), ...(needsDamage && facts && { defenses: facts }),
      ...(repeated && { attackDefenses }) };
    void targets.submit((_, version) => targets.actions!.combat.useAction(request, version), { runId: intent.turn.runId, useId: request.useId });
  };
  const locked = isGm && !!proposal;
  const castChoice = spellDefinition(definition.key)?.choice;
  const coverage = preview?.use.coverage;
  const max = preview?.use.targeting.max;
  const other = preview?.use.targeting.who === "other";
  // A caster already chosen on the board stays listed, so they can be taken off.
  const offered = (member: DnD5eEntity) => !other || member.instanceId !== actor.instanceId || picked.includes(member);
  const massHeal = kind === "heal" && max !== undefined && (max === null || max > 1);
  const pooled = resolution?.kind === "heal" && resolution.by === "pool" ? resolution.total : undefined;
  const left = pooled === undefined ? 0 : pooled - picked.reduce((sum, member) => sum + (parseAmount(use.amounts?.[member.instanceId] ?? "", true) ?? 0), 0);
  const share = (member: DnD5eEntity) => pooled === undefined ? undefined : {
    label: temporary ? "Temporary HP" : "Healing", value: use.amounts?.[member.instanceId] ?? "",
    change: (value: string) => change({ amounts: { ...use.amounts, [member.instanceId]: value } }),
  };
  const seen = resolution?.kind === "heal" && !!preview?.use.targeting.facts.includes("sight");
  const facing = preview && tableFacts(preview.use.targeting.facts);
  const notes = [changed && "Blade Ward changed. Enter the attack again.",
    bladeWard !== undefined && "Blade Ward: enter the final total after subtracting 1d4. Roll includes it.",
    shocked && "Shocking Grasp prevents this actor from making Opportunity Attacks.",
    chooseTempHp && (use.prior ? "Keep or replace your temporary HP. The slot is already marked." :
      "Temporary HP don’t stack. Keeping your current temporary HP still spends the slot."),
    coverage?.status === "assisted" && coverage.byHand.join(" "), lastingNote(definition.key),
    !weapon && kind !== "stabilize" && (kind !== "heal" || massHeal) && facing].filter(Boolean).join(" ");
  // Keep the phone drawer steady when the concentration warning clears. Otherwise
  // the previous-slot checkbox can slide under a second tap on the confirmation.
  const slotHint = !isGm && buff && consent.consent && pool?.castLevel
    ? use.prior ? "Already marked on your sheet." : `Apply uses a level ${pool.castLevel} slot.`
    : undefined;
  const subtitle = resolution?.kind === "attacks"
    ? resolution.each ? `Melee spell attack · One against each target, up to ${resolution.count} creatures`
      : `${resolution.count} ${resolution.unit.toLowerCase()}${resolution.count === 1 ? "" : "s"} · Assign each to a chosen target. Targets can repeat.`
    : resolution?.kind === "restore" ? `Touch · One creature${sent ? " · End " + conditionList([sent.condition]) : ""}`
    : resolution?.kind === "stabilize" ? `One creature at 0 HP that isn’t dead · Within ${resolution.range} feet · No healing`
    : self ? resolution?.kind === "tempHp" && !fields.length ? `Self · ${resolution.roll.min} temporary HP` : hitDice ? "Self · Spend unspent Hit Dice" : "Self" : weapon ? "One target · Check reach or range at the table. Creature uses are not tracked."
    : pooled !== undefined ? `${temporary ? `Up to ${max} creatures` : "Creatures"} you can see within 60 feet · ${pooled} ${temporary ? "temporary " : ""}HP to divide · ${left < 0 ? `${-left} too many` : `${left} left`}`
    : massHeal ? `Up to ${max} different creatures, including yourself · One healing total for all`
    : seen ? "One creature you can see within 60 feet" + (resolution.by === "fixed" ? ` · Restores ${resolution.amount} HP` : resolution.by === "full" ? " · Restores all its HP" : "")
    : other ? "One other creature"
    : buff ? max == null ? "Any number of creatures" : `Up to ${max} creature${max === 1 ? "" : "s"}` : attacking ?
      resolution?.kind === "attack" && resolution.melee ? "Melee spell attack · One creature" : "Ranged spell attack · One creature"
      : "Touch · One creature within reach";
  return <ActionReview actor={actorName} action={entry.name} icon={<FiZap />} source={preview?.use.timing ?? entry.timing}
    subtitle={subtitle}
    {...handoff.frame({ picked, handoff: sending, blocked, apply, intent: preview?.intent, onBack: back })}
    targets={picked.map(member => ({
      ...recipient(member),
      outcome: kind === "heal" ? healing(member) : affected.has(member.instanceId) ? affectedLabel(definition.key, entry.name) : outcome,
      amount: share(member),
      mark: attacking && use.attack ? marks[use.attack] : choice === "keep" ? "Keep" : choice === "replace" ? "Replace" : undefined,
    }))}
    roster={targets.members.filter(offered).map(recipient)} onClear={() => targets.replace([])} onPick={id => targets.toggle(id)}
    onEditTargets={self ? undefined : () => change({ picking: true })}
    strikes={resolution?.kind === "attacks" && <>
      {!resolution.each && saved.length > strikes.length && <p className={s.alert}>Only the first {strikes.length} attacks count at this level.</p>}
      <StrikeRows resolution={resolution} rows={strikes} targets={picked.map(recipient)} outcomes={outcomes} mocked={mocked} guided={guided} hexed={hexed} wards={wards}
        change={rows => change({ strikes: [...rows, ...resolution.each
          ? saved.filter(old => !rows.some(row => row.instanceId === old.instanceId)) : saved.slice(rows.length)] })} />
    </>}
    modifiers={<>
      {attacking && <AttackModifiers dice={dice} change={canceled => change({ canceled })} />}
      {castChoice && <CastChoice choice={castChoice} value={use.choice} locked={locked} change={choice => change({ choice })} />}
      {hitDice && <HitDicePicker resolution={hitDice} picks={use.hitDice} marked={!!use.prior} locked={locked} change={picks => change({ hitDice: picks }, "")} />}
    </>}
    attack={resolution?.kind === "attack" && !ruling ? {
      dice: [attackFormula(resolution.bonus, dice.rolling, bladeWard), use.rolledAttack].filter(Boolean).join(" · "),
      value: use.attackTotal ?? "", change: changeAttack,
      roll: target ? () => {
        const roll = attackRoll(resolution.bonus, dice.rolling, bladeWard);
        changeAttack(roll.attackTotal, roll.rolledAttack);
      } : undefined } : undefined}
    marks={attacking && target && !ruling ? ["Hit", "Miss", "Critical"] : chooseTempHp ? ["Keep", "Replace"] : undefined}
    onMark={(_, answer) => mark(answer)}
    agonizing={needsDamage && resolution?.kind === "attack" && resolution.agonizing !== undefined
      ? { modifier: resolution.agonizing, selected: use.agonizing, change: agonizing => change({ agonizing }, "") } : undefined}
    amount={fields[0]} extraAmounts={fields.slice(1)}
    resource={pool && [locked && slot && `Level ${preview?.use.castLevel ?? proposal.castLevel} slot`, `${pool.current} of ${pool.capacity} left`,
      locked && use.prior && "Already marked"].filter(Boolean).join(" · ")}
    levels={slot && !locked ? payments.map((option, index) => ({ value: index, label: `${option.label} · ${option.current} left` })) : undefined}
    level={pool && payments.indexOf(pool)}
    onLevel={index => change({ poolId: payments[index].payment.poolId, prior: false, tempHpChoice: undefined, otherTotals: undefined }, "")}
    priorUse={pool && !locked ? { label: hitDice ? "I already used this slot and the Hit Dice" : slot ? "I already used this slot" : "Already marked on my sheet", checked: !!use.prior,
      change: prior => change({ prior }) } : undefined}
    consent={cure ?? consent.consent}
    timing={notes || (weapon || kind !== "heal" ? undefined : "For extra healing from other effects or items, use Heal instead.")}
    alert={handoff.alert}
    reason={picking || returning ? undefined : !sending ? slotHint : !slot ? "The GM applies this." : use.prior ? "The GM applies this. Your slot is already marked."
      : "The GM applies this. Your slot stays available until then."} />;
}
