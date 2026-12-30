import { useEffect, useId, useRef } from "react";
import { FiZap } from "react-icons/fi";
import { resolveDamage } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { saveOf, spellDefinition, targetType } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { halfDamageTraits, matchesType } from "shared/domain/encounters/dnd5e/useAction/modifiers.js";
import { reviewUse } from "shared/domain/encounters/dnd5e/useAction/review.js";
import { usesDeathSaves } from "shared/domain/encounters/dnd5e/settings.js";
import { spellRiders } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { actionBoardFacts, type UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import type { UseIntent, UseRolls, UseSaveMark } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { useDamagePreview } from "../../../../api/dnd5e/encounters/query/useDamagePreview.js";
import { parseAmount } from "../amount.js";
import { rollDice } from "../dice.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { ActionReview, type Mark, type Recipient } from "./ActionReview.js";
import { actionKind, affectedLabel, conditionList, lastingNote, needsSlot, passedLabel, tableFacts } from "./actionKinds.js";
import { CastChoice } from "./CastChoice.js";
import { concentrationConsent } from "./concentrationConsent.js";
import { conditionImmunity, conditionPreview } from "./conditionImmunity.js";
import { rollSave, savingThrow } from "./savingThrows.js";
import { StrikeRows } from "./StrikeRows.js";
import { attackOn, signedTotal, strikeRolls } from "./strikes.js";
import type { ChoiceProps } from "./UseActionEditor.js";
import { useHandoff } from "./useHandoff.js";
import s from "./ActionReview.module.css";

const copy = ({ instanceId, templateId }: DnD5eEntity) => ({ instanceId, templateId });
const damageLabel = (type: string) => `${type[0].toUpperCase()}${type.slice(1)} damage`;
const shown: Record<UseSaveMark, Mark> = { pass: "Pass", fail: "Fail" };

/**
 * A use that asks everyone it reaches for a saving throw. A player gives targets and any damage total and sends it to
 * the GM. The GM records the saves, for a request or for a use of their own, and applies the whole of it once. A use that
 * attacks one of them first asks for that attack above the saves.
 */
export function SaveReview(props: ChoiceProps) {
  const { actor, entry, subject, targets, board } = props;
  const { viewer, encounterId, roster, reads: { run } } = board;
  const { isGm, campaignId } = viewer;
  const draft = targets.draft!;
  const use = draft.use!;
  const handoff = useHandoff(props);
  const { proposal, change, picking, returning, untimed } = handoff;
  const { payments, definition, fingerprint } = entry;
  const chooseCondition = definition?.key === "xphb/blindness-deafness";
  const castChoice = definition && spellDefinition(definition.key)?.choice;
  const group = useId();
  const slot = needsSlot(entry);
  const pool = payments.find(option => option.payment.poolId === use.poolId);
  const picked = targets.ids.flatMap(id => targets.members.filter(row => row.instanceId === id));
  const name = (row: DnD5eEntity) => memberLabel(row, isGm);
  const factsOnBoard = roster && run ? actionBoardFacts(roster, run, isGm, actor, targets.members,
    id => targets.members.find(member => member.templateId === id)) : undefined;
  const damage = parseAmount(draft.input, true);
  const otherTotals = use.otherTotals ?? [];
  const others = otherTotals.map(text => parseAmount(text, true));
  const marks = isGm ? picked.flatMap(({ instanceId }) => {
    const mark = use.marks?.[instanceId];
    return mark ? [{ instanceId, mark }] : [];
  }) : [];
  const attacks = !!definition && actionKind(definition.key) === "attackSave";
  const ids = (rows: { instanceId: number }[] = []) => new Set(rows.map(row => row.instanceId));
  const hexed = ids(factsOnBoard?.participants.filter(row => row.hexed));
  const wards = new Map(factsOnBoard?.participants.map(row => [row.instanceId, row.bladeWard]));
  const guided = ids(attacks ? picked.filter(member => spellRiders(roster?.effects, member.instanceId, "guidingBolt").length) : []);
  const [entered] = attackOn(use.strikes, picked);
  // An attack rolled before Blade Ward came or went is rolled again.
  const wardChanged = entered.instanceId !== undefined && wards.get(entered.instanceId) !== entered.bladeWard;
  const strike = wardChanged ? { instanceId: entered.instanceId } : entered;
  const rolls: UseRolls = attacks
    ? { kind: "attackSave", strike: strikeRolls([strike], picked, hexed)[0], marks, ...(damage !== null && { damage }) }
    : { kind: "save", marks, ...(use.agonizing !== undefined && { agonizing: use.agonizing }),
      ...(damage !== null && { damage, ...(use.wounded !== undefined && { wounded: use.wounded }) }),
      ...(others.some(total => total !== null) && { others }) };
  const unavailable = !!pool && !pool.available && !use.prior;
  const consent = definition && concentrationConsent({ board, definition: definition.key,
    held: factsOnBoard?.held, use, actorName: name(actor), change: replaces => change({ replaces }) });
  const intent: UseIntent | undefined = definition && fingerprint && (pool || !slot) && factsOnBoard?.turn ? {
    version: 1, source: entry.source, definition, fingerprint, actor: copy(actor), turn: factsOnBoard.turn,
    targets: picked.map(copy), rolls,
    payment: pool ? { ...pool.payment, marked: !!use.prior } : { kind: "none" },
    ...(use.impairment && { impairment: use.impairment }),
    ...(use.damageType && { damageType: use.damageType }),
    ...(use.choice && { choice: use.choice }),
    ...(consent?.replaces && { replaces: consent.replaces }),
  } : undefined;
  // Keep the roll and the saves in view without the slot. Only the earlier mark can enable Apply.
  const reviewed = intent && factsOnBoard && reviewUse(unavailable
    ? { ...intent, payment: { ...pool.payment, marked: true } } : intent, subject, factsOnBoard);
  const preview = reviewed?.ok ? reviewed.preview : undefined;
  const resolution = preview?.use.resolution;
  const save = saveOf(resolution);
  const conditions = save?.lasting?.conditions ?? [];
  const choosesType = !!save?.damage?.choice;

  const defenses = useDamagePreview(isGm && run && picked.length && save?.damage ? {
    campaignId, encounterId, runId: run, source: { kind: "combatant", instanceId: actor.instanceId },
    targetIds: picked.map(member => member.instanceId), access: { actors: [], sheetTemplateIds: [] },
  } : null);
  // Defenses can change with the board while the targets stay the same.
  const { refresh } = defenses;
  const read = useRef(targets.version);
  useEffect(() => {
    if (read.current === targets.version) return;
    read.current = targets.version;
    refresh();
  }, [targets.version, refresh]);
  const facts = picked.map(member => {
    const row = defenses.status === "ready" ? defenses.preview.recipients.find(entry => entry.recipient.instanceId === member.instanceId
      && entry.recipient.templateId === member.templateId) : undefined;
    return row?.facts.status === "known" ? row.facts : undefined;
  });

  // The attack is settled whole before anyone saves, so what it leaves decides whether its target still takes the rest.
  const hits: NonNullable<UseActionRequest["attackDefenses"]> = [];
  const struck = isGm ? preview?.outcomes.find(row => row.strike !== undefined) : undefined;
  let attackIssue: string | undefined, attackResult: string | undefined, fell = false;
  if (struck) {
    const index = picked.findIndex(member => member.instanceId === struck.instanceId);
    const member = picked[index], known = facts[index];
    if (member.currentHp <= 0) attackIssue = `${name(member)} is at 0 HP. Attack another target or use Damage.`;
    else if (struck.effect.kind === "damage" && known) {
      hits.push(known);
      const hit = resolveDamage({ ...struck.effect, mode: "rolled", targetId: known.targetId, defenses: known.defenses });
      if (hit.status === "pending") attackIssue = "The attack’s damage needs a ruling. Use Damage to resolve this cast.";
      else if (struck.result === "critical" && known.criticalProtection) attackIssue = "Review critical hit protection.";
      else {
        const amount = hit.status === "zero" ? 0 : hit.amount;
        fell = amount >= member.currentHp + member.tempHp;
        attackResult = [amount ? `${amount} damage` : "No damage", fell && "Drops before its save"].filter(Boolean).join(" · ");
        if (fell && usesDeathSaves(member)) {
          attackIssue = `The attack drops ${name(member)}, who makes death saves. Cast from the sheet and use Damage, so the table can rule on the save.`;
        }
      }
    }
  }

  const rulings: number[] = [];
  let specialSave: string | undefined;
  const outcomeOf = (member: DnD5eEntity, index: number) => {
    const traits = save?.damage?.onPass === "half" ? halfDamageTraits(member, save.ability) : [];
    if (traits.length) {
      specialSave ??= `${name(member)} has ${traits.join(", ")}. Use the sheet and Damage to resolve this cast.`;
      return "Needs a ruling on the save";
    }
    const outcome = preview?.outcomes.find(row => row.strike === undefined && row.instanceId === member.instanceId);
    if (!outcome || choosesType && !use.damageType) return undefined;
    if (!save?.damage) {
      if (!outcome.affected) return "Saved · unaffected";
      if (outcome.result === "pass") return `Saved · ${passedLabel(definition!.key, entry.name)}`;
      if (chooseCondition && !use.impairment) return "Failed · Choose a condition";
      // Without a condition there is nothing for an immunity to stop.
      if (!conditions.length) return `Failed · ${affectedLabel(definition!.key, entry.name)}`;
      const { label, ruling } = conditionPreview(member, conditions);
      if (ruling) specialSave ??= `${name(member)} has a conditional immunity. Resolve this action manually.`;
      if (!save?.lasting?.keepsImmune) return `Failed · ${label}${label === "Immune" && save?.lastingOnPass ? " · Nothing stays on it" : ""}`;
      // The spell still takes this target, so immunity to the condition is not the whole result.
      return `Failed · ${affectedLabel(definition!.key, entry.name)} · ${label === "Immune" ? `Immune to ${conditionList(conditions)}` : label}`;
    }
    if (outcome.effect.kind !== "damage") return "Saved · no damage";
    if (fell && member.instanceId === struck?.instanceId) return "Dropped by the attack · takes no more";
    const known = facts[index];
    if (!known) return undefined;
    const { portions, share } = outcome.effect;
    const resolve = (rows: typeof portions) => resolveDamage({ portions: rows, share, mode: "rolled", targetId: known.targetId, defenses: known.defenses });
    const hit = resolve(portions);
    if (hit.status === "pending") {
      rulings.push(member.instanceId);
      return "Needs a ruling on its defenses";
    }
    const amount = hit.status === "zero" ? 0 : hit.amount;
    // Each type meets its own defenses, so the GM sees what is left of both.
    const split = portions.length > 1 ? ` (${portions.map(row => {
      const part = resolve([row]);
      return `${part.status === "damage" ? part.amount : 0} ${row.damageType}`;
    }).join(", ")})` : "";
    // Immunity to the condition leaves the damage alone.
    const condition = outcome.affected && conditions.length ? conditionPreview(member, conditions) : undefined;
    if (condition?.ruling) specialSave ??= `${name(member)} has a conditional immunity. Resolve this action manually.`;
    return [outcome.result === "pass" && "Save halves", amount ? `${amount} damage${split}` : "No damage",
      outcome.affected && (condition?.label ?? affectedLabel(definition!.key, entry.name))].filter(Boolean).join(" · ");
  };
  const recipient = (member: DnD5eEntity, index?: number): Recipient => {
    const { instanceId } = member;
    const pc = member.role === "pc";
    const mark = use.marks?.[instanceId];
    const check = isGm && save && definition ? savingThrow(member, definition.key, save, !!mark) : undefined;
    return {
      instanceId, name: name(member),
      ...(isGm && { affiliation: member.affiliation ?? (pc ? "party" : "enemy") }),
      ...(isGm ? {
        detail: [member.hidden && "GM only", check?.detail, conditionImmunity(member, conditions)].filter(Boolean).join(" · ") || undefined,
        noRoll: !check?.dice,
        cancelWith: check?.dice?.keep === "lower" ? "Advantage" : check?.dice?.keep === "higher" ? "Disadvantage" : undefined,
        mark: mark && shown[mark], rolled: use.rolled?.[instanceId],
        outcome: index === undefined ? undefined : outcomeOf(member, index),
      } : { detail: pc ? "Rolls at the table" : undefined }),
    };
  };
  const role = ({ instanceId }: DnD5eEntity) => !attacks || strike.instanceId === undefined ? undefined
    : instanceId === strike.instanceId ? "Attacked · Also saves" : "Only saves";
  const listed = picked.map((member, index) => {
    const row = recipient(member, index);
    return { ...row, detail: [role(member), row.detail].filter(Boolean).join(" · ") || undefined };
  });

  const slotGone = pool && (pool.current > 0 ? "This slot is unavailable for a new cast." : `No ${pool.label.toLowerCase()} left.`);
  const priorLabel = "I already used this slot";
  // A player leaves every save to the GM, so a missing mark holds nothing back.
  const issue = preview?.issues.find(row => isGm || !(row.code === "unanswered" && row.instanceId !== undefined));
  const known = !save?.damage || facts.every(Boolean);
  const dcChanged = isGm && !!proposal && !!save && proposal.dc !== save.dc;
  let blocked = !targets.ready || isGm && !targets.actions ? "Waiting for the board." :
    !run || !factsOnBoard?.turn ? "Waiting for the current fight." :
    handoff.stale(pool?.castLevel, slot && !pool) ??
    (dcChanged ? "The save DC changed. Send it back before recording new saves." :
    slot && !pool ? "Choose a spell slot." :
    consent?.blocked ??
    (reviewed && !reviewed.ok ? reviewed.refusal.message :
    unavailable ? isGm
      ? proposal ? `${slotGone} Send it back so ${name(actor)} can choose again. Your saves stay here.` : `${slotGone} Mark it as already used, or choose another.`
      : `${slotGone} If you marked one for ${entry.name}, check “${priorLabel}”. Otherwise choose another level.` :
    issue?.message ??
    (untimed ? "Check the new turn before applying." : undefined)));
  if (attacks && strike.attackTotal?.trim() && signedTotal(strike.attackTotal) === null) blocked ??= "Attack: enter a whole attack total or leave it blank.";
  // Said before the rest of the answers are in: it can end the cast as an app action.
  if (attackIssue && (!blocked || issue?.code === "unanswered")) blocked = attackIssue;
  if (isGm && !blocked && preview) {
    if (specialSave) blocked = specialSave;
    else if (!known) blocked = defenses.status === "failed" ? "Could not check defenses. Use Damage to resolve it." : "Checking defenses…";
    else if (rulings.length) blocked = "A defense needs a ruling. Use the sheet and Damage to resolve this cast.";
  }

  const mark = (id: number, answer: Mark, rolled?: string) => {
    const next: UseSaveMark = answer === "Pass" ? "pass" : "fail";
    const marked = { ...use.marks };
    const notes = { ...use.rolled };
    delete notes[id];
    if (!rolled && marked[id] === next) delete marked[id];
    else marked[id] = next;
    if (rolled) notes[id] = rolled;
    change({ marks: marked, rolled: notes });
  };
  const roll = (id: number, cancel = false) => {
    const member = picked.find(row => row.instanceId === id);
    if (!isGm || !member || !save || !definition) return;
    const { dice } = savingThrow(member, definition.key, save, false);
    if (!dice) return;
    const { total, note } = rollSave(cancel ? { bonus: dice.bonus } : dice);
    mark(id, total >= save.dc ? "Pass" : "Fail", note);
  };

  const apply = () => {
    if (!targets.actions || !save || preview?.status !== "ready" || unavailable) return;
    // An approval is of the request as it was sent, whoever has been given the character since.
    const request = { useId: handoff.useId, intent: preview.intent, controllerRevision: proposal?.controllerRevision ?? actor.controllerRevision ?? 0,
      saveDc: save.dc, ...(save.damage && { saveDefenses: facts.map(row => row!) }), ...(attacks && { attackDefenses: hits }), ...(proposal && { proposalRevision: proposal.revision }) };
    void targets.submit((_, version) => targets.actions!.combat.useAction(request, version), { runId: preview.intent.turn.runId, useId: handoff.useId });
  };

  const wounded = save?.damage?.woundedRoll && isGm && picked.length === 1
    ? factsOnBoard?.participants.find(row => row.instanceId === picked[0].instanceId)?.wounded : undefined;
  const dice = save?.damage?.woundedRoll
    ? wounded === undefined ? undefined : wounded ? save.damage.woundedRoll : save.damage.roll
    : save?.damage?.roll;
  const enter = (value: string) => change({ wounded: value ? wounded : undefined }, value);
  const further = (save?.damage?.others ?? []).map(({ damageType, roll }, index, all) => {
    const fill = (value: string) => change({ otherTotals: all.map((_, i) => i === index ? value : otherTotals[i] ?? "") });
    const open = choosesType && !use.damageType && index === all.length - 1;
    return { label: open ? "Radiant or Necrotic damage" : damageLabel(damageType), dice: roll.text, value: otherTotals[index] ?? "",
      hint: "One total", change: fill, roll: () => fill(String(rollDice(roll.text).total)) };
  });
  const level = pool ? payments.indexOf(pool) : undefined;
  // What a request chose is the player's to change, not the GM's.
  const locked = isGm && !!proposal;
  const max = preview?.use.targeting.max;
  const onSave = save?.damage?.onPass === "half" ? " · Half on a save" : save?.damage ? " · No damage on a save" : "";
  const decided = isGm && definition ? spellDefinition(definition.key)?.typeDecides : undefined;
  const only = decided && picked.length === 1 && matchesType(picked[0].creatureType, decided.type) === "yes" ? shown[decided.mark] : undefined;
  const who = preview && targetType(preview.use.targeting.who) || "creature";
  return <ActionReview actor={name(actor)} action={entry.name} icon={<FiZap />} source={preview?.use.timing ?? entry.timing}
    subtitle={[(attacks ? "Ranged spell attack, then " : "") + (save ? `${save.ability.toUpperCase()} save · DC ${save.dc}${onSave}` : attacks ? "a save" : "Saving throw"),
      max != null && `Up to ${max} ${who}${max === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}
    {...handoff.frame({ picked, handoff: !isGm, blocked, apply, intent: preview?.intent,
      onBack: () => targets.editUse({ actor: use.actor, retryId: use.retryId }, "") })}
    targets={listed} roster={targets.members.map(member => recipient(member))}
    onClear={() => targets.replace([])} onPick={id => targets.toggle(id)}
    onEditTargets={() => change({ picking: true })}
    marks={isGm ? only ? [only] : ["Pass", "Fail"] : undefined} onMark={isGm ? (id, answer) => mark(id, answer) : undefined} onRoll={isGm ? roll : undefined}
    agonizing={save?.agonizing !== undefined
      ? { modifier: save.agonizing, selected: use.agonizing, change: agonizing => change({ agonizing, wounded: undefined }, "") } : undefined}
    amount={dice && save?.damage && { label: damageLabel(save.damage.damageType), dice: dice.text,
      value: draft.input, hint: wounded === undefined ? "One total" : wounded ? "Missing HP" : "Full HP", change: enter, roll: () => enter(String(rollDice(dice.text).total)) }}
    extraAmounts={further}
    resource={pool && [locked && `Level ${preview?.use.castLevel ?? proposal.castLevel} slot`, `${pool.current} of ${pool.capacity} left`,
      locked && use.prior && "Already marked"].filter(Boolean).join(" · ")}
    levels={!slot || locked ? undefined : payments.map((option, index) => ({ value: index, label: `${option.label} · ${option.current} left` }))}
    level={level}
    onLevel={index => change({ poolId: payments[index].payment.poolId, prior: false, otherTotals: undefined }, "")}
    priorUse={locked || !pool ? undefined : { label: priorLabel, checked: !!use.prior, change: prior => change({ prior }) }}
    consent={consent?.consent}
    modifiers={resolution?.kind === "attackSave" && picked.length ? <>
      {wardChanged && (entered.grade || entered.attackTotal) && <p className={s.alert}>Blade Ward changed. Enter the attack again.</p>}
      <StrikeRows resolution={resolution.attack} rows={[strike]} targets={picked.map(member => recipient(member))}
        outcomes={new Map(attackResult === undefined ? [] : [[0, attackResult]])} mocked={!!factsOnBoard?.actor.mocked} guided={guided} hexed={hexed} wards={wards}
        change={strikes => change({ strikes })} />
    </> : castChoice ? <CastChoice choice={castChoice} value={use.choice} locked={locked}
        change={choice => change({ choice, ...(use.choice && { marks: {}, rolled: {} }) })} />
      : chooseCondition && <div className={s.cost} role="group" aria-label="Condition on a failed save">
      <span>On a failed save</span>
      {locked && use.impairment ? <strong>{conditionList([use.impairment])}</strong> :
        (["blinded", "deafened"] as const).map(impairment => <label key={impairment} className={s.tick}>
          <input type="radio" name={group} checked={use.impairment === impairment}
            onChange={() => change({ impairment, ...(use.impairment && { marks: {}, rolled: {} }) })} />
          {conditionList([impairment])}
        </label>)}
    </div> || choosesType && <div className={s.cost} role="group" aria-label="Second damage type">
      <span>Second damage type</span>
      {locked && use.damageType ? <strong>{conditionList([use.damageType])}</strong> :
        (["radiant", "necrotic"] as const).map(damageType => <label key={damageType} className={s.tick}>
          <input type="radio" name={group} checked={use.damageType === damageType} onChange={() => change({ damageType })} />
          {conditionList([damageType])}
        </label>)}
    </div>}
    check={save && `${save.ability.toUpperCase()} save · DC ${save.dc}`}
    timing={[preview?.use.coverage.status === "assisted" && preview.use.coverage.byHand.join(" "), definition && lastingNote(definition.key),
      preview && tableFacts(preview.use.targeting.facts)].filter(Boolean).join(" ") || undefined}
    alert={handoff.alert ?? (dcChanged && !returning ? `The save DC was ${proposal.dc} when this was sent.` : undefined)}
    reason={picking || returning || isGm ? undefined : !slot ? "The GM records every save." : use.prior ? "The GM records every save. Your slot is already marked."
      : "The GM records every save. Your slot stays available until it is applied."} />;
}
