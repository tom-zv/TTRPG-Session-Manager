import { useEffect, useRef, useState } from "react";
import { FiZap } from "react-icons/fi";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import { resolveDamage } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { halfDamageTraits } from "shared/domain/encounters/dnd5e/useAction/modifiers.js";
import { reviewUse } from "shared/domain/encounters/dnd5e/useAction/review.js";
import { actionBoardFacts } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import type { UseIntent, UseSaveMark } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import { useDamagePreview } from "../../../../api/dnd5e/encounters/query/useDamagePreview.js";
import { useSendProposal } from "../../../../api/dnd5e/encounters/query/useProposals.js";
import { parseAmount } from "../amount.js";
import { rollDice, rollDie } from "../dice.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { ActionReview, type Mark, type Recipient } from "./ActionReview.js";
import type { ChoiceProps } from "./UseActionEditor.js";
import { privateReview, returnCommand } from "./returnRequest.js";
import { newUseId } from "./useIds.js";

const copy = ({ instanceId, templateId }: DnD5eEntity) => ({ instanceId, templateId });
const shown: Record<UseSaveMark, Mark> = { pass: "Pass", fail: "Fail" };
const signed = (value: number) => `${value < 0 ? "−" : "+"} ${Math.abs(value)}`;

/**
 * A use that asks everyone it reaches for a saving throw. A player gives targets and the damage total and sends it to
 * the GM. The GM records the saves, for a request or for a use of their own, and applies the whole of it once.
 */
export function SaveReview({ actor, entry, subject, targets, board }: ChoiceProps) {
  const { viewer, encounterId, roster, reads: { run } } = board;
  const { isGm, campaignId } = viewer;
  const draft = targets.draft!;
  const use = draft.use!;
  const { proposal } = use;
  const send = useSendProposal({ campaignId, encounterId, runId: run });
  const [sendId] = useState(newUseId);
  const [problem, setProblem] = useState<string>();
  const { payments, definition, fingerprint } = entry;
  const pool = payments.find(option => option.payment.poolId === use.poolId);
  const picked = targets.ids.flatMap(id => targets.members.filter(row => row.instanceId === id));
  const name = (row: DnD5eEntity) => memberLabel(row, isGm);
  const factsOnBoard = roster && run ? actionBoardFacts(roster, run, isGm, actor, targets.members,
    id => targets.members.find(member => member.templateId === id)) : undefined;
  const damage = parseAmount(draft.input, true);
  const marks = isGm ? picked.flatMap(({ instanceId }) => {
    const mark = use.marks?.[instanceId];
    return mark ? [{ instanceId, mark }] : [];
  }) : [];
  const unavailable = !!pool && !pool.available && !use.prior;
  const intent: UseIntent | undefined = definition && fingerprint && pool && factsOnBoard?.turn ? {
    version: 1, source: entry.source, definition, fingerprint, actor: copy(actor), turn: factsOnBoard.turn,
    targets: picked.map(copy), rolls: { kind: "save", ...(damage !== null && { damage }), marks },
    payment: { ...pool.payment, marked: !!use.prior },
  } : undefined;
  // Keep the roll and the saves in view without the slot. Only the earlier mark can enable Apply.
  const reviewed = intent && factsOnBoard && reviewUse(unavailable
    ? { ...intent, payment: { ...pool!.payment, marked: true } } : intent, subject, factsOnBoard);
  const preview = reviewed?.ok ? reviewed.preview : undefined;
  const resolution = preview?.use.resolution;
  const save = resolution?.kind === "save" ? resolution : undefined;

  const defenses = useDamagePreview(isGm && run && picked.length ? {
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

  const rulings: number[] = [];
  let specialSave: string | undefined;
  const outcomeOf = (member: DnD5eEntity, index: number) => {
    const traits = halfDamageTraits(member);
    if (traits.length) {
      specialSave ??= `${name(member)} has ${traits.join(", ")}. Use the sheet and Damage to resolve this cast.`;
      return "Needs a ruling on the save";
    }
    const outcome = preview?.outcomes.find(row => row.instanceId === member.instanceId);
    if (!outcome) return undefined;
    if (outcome.effect.kind !== "damage") return "Saved · no damage";
    const known = facts[index];
    if (!known) return undefined;
    const hit = resolveDamage({ ...outcome.effect, mode: "rolled", targetId: known.targetId, defenses: known.defenses });
    if (hit.status === "pending") {
      rulings.push(member.instanceId);
      return "Needs a ruling on its defenses";
    }
    const amount = hit.status === "zero" ? 0 : hit.amount;
    return [outcome.result === "pass" && "Save halves", amount ? `${amount} damage` : "No damage"].filter(Boolean).join(" · ");
  };
  const recipient = (member: DnD5eEntity, index?: number): Recipient => {
    const { instanceId } = member;
    const pc = member.role === "pc";
    const mark = use.marks?.[instanceId];
    const bonus = member.saves?.[save?.ability ?? "dex"] ?? (member.abilityScores && scoreModifier(member.abilityScores[save?.ability ?? "dex"]));
    const detail = pc ? mark ? "Player’s save" : "Ask the player for the save" : bonus !== undefined ? `Save ${signed(Number(bonus))}` : undefined;
    return {
      instanceId, name: name(member),
      ...(isGm && { affiliation: member.affiliation ?? (pc ? "party" : "enemy") }),
      ...(isGm ? {
        detail: member.hidden ? ["GM only", detail].filter(Boolean).join(" · ") : detail,
        noRoll: pc || bonus === undefined,
        mark: mark && shown[mark], rolled: use.rolled?.[instanceId],
        outcome: index === undefined ? undefined : outcomeOf(member, index),
      } : { detail: pc ? "Rolls at the table" : undefined }),
    };
  };
  const listed = picked.map((member, index) => recipient(member, index));

  const turned = !!proposal && !!factsOnBoard?.turn && !sameJson(proposal.intent.turn, factsOnBoard.turn);
  const timing = turned && factsOnBoard?.turn ? JSON.stringify(factsOnBoard.turn) : undefined;
  const untimed = isGm && timing !== undefined && use.timedTurn !== timing;
  const slotGone = pool && `No ${pool.label.toLowerCase()} left.`;
  const priorLabel = "I already used this slot";
  // A player leaves every save to the GM, so a missing mark holds nothing back.
  const issue = preview?.issues.find(row => isGm || !(row.code === "unanswered" && row.instanceId !== undefined));
  const known = facts.every(Boolean);
  let blocked = !targets.ready || isGm && !targets.actions ? "Waiting for the board." :
    !run || !factsOnBoard?.turn ? "Waiting for the current fight." :
    isGm && proposal && proposal.controllerRevision !== (actor.controllerRevision ?? 0) ? "Control changed. Send it back for the player to review." :
    isGm && proposal && save && proposal.dc !== save.dc ? "The save DC changed. Send it back before recording new saves." :
    isGm && proposal && (!pool || pool.castLevel !== proposal.castLevel) ? "The chosen slot changed. Send it back for the player to choose again." :
    !pool ? "Choose a spell slot." :
    reviewed && !reviewed.ok ? reviewed.refusal.message :
    unavailable ? isGm
      ? proposal ? `${slotGone} Send it back so ${name(actor)} can choose again. Your saves stay here.` : `${slotGone} Mark it as already used, or choose another.`
      : `${slotGone} If you marked one for ${entry.name}, check “${priorLabel}”. Otherwise choose another level.` :
    issue?.message ??
    (untimed ? "Check the new turn before applying." : undefined);
  if (isGm && !blocked && preview) {
    if (specialSave) blocked = specialSave;
    else if (!known) blocked = defenses.status === "failed" ? "Could not check defenses. Use Damage to resolve it." : "Checking defenses…";
    else if (rulings.length) blocked = "A defense needs a ruling. Use the sheet and Damage to resolve this cast.";
  }

  const change = (patch: Partial<typeof use>, input?: string) => targets.editUse({ ...use, ...patch }, input);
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
  const roll = (id: number) => {
    const member = picked.find(row => row.instanceId === id);
    if (!member || !save) return;
    const bonus = Number(member.saves?.[save.ability] ?? scoreModifier(member.abilityScores[save.ability]));
    const die = rollDie(20);
    mark(id, die + bonus >= save.dc ? "Pass" : "Fail", `${die} ${signed(bonus)} = ${die + bonus}`);
  };
  const finish = async (command: Parameters<typeof send>[0]) => {
    setProblem(undefined);
    await targets.handOff(async () => {
      const answer = await send(command);
      if (!answer.ok) setProblem(answer.message);
      return answer.ok;
    });
  };

  const picking = !!use.picking;
  const returning = !!use.returning;
  const apply = () => {
    if (picking) return change({ picking: false });
    if (draft.pending) return;
    if (returning && proposal) return void finish(returnCommand(proposal, use.note ?? "", privateReview(picked, use, draft.input)));
    if (blocked || !preview) return;
    if (!isGm) {
      return void finish({ kind: "send", useId: proposal?.useId ?? sendId, revision: proposal?.revision ?? 0,
        controllerRevision: actor.controllerRevision ?? 0, intent: preview.intent });
    }
    if (!targets.actions || !save || preview.status !== "ready" || unavailable) return;
    const useId = proposal?.useId ?? use.retryId ?? sendId;
    // An approval is of the request as it was sent, whoever has been given the character since.
    const request = { useId, intent: preview.intent, controllerRevision: proposal?.controllerRevision ?? actor.controllerRevision ?? 0,
      saveDc: save.dc, saveDefenses: facts.map(row => row!), ...(proposal && { proposalRevision: proposal.revision }) };
    void targets.submit((_, version) => targets.actions!.combat.useAction(request, version), { runId: preview.intent.turn.runId, useId });
  };

  const dice = save?.damage?.roll;
  const enter = (value: string) => change({}, value);
  const level = pool ? payments.indexOf(pool) : undefined;
  // What a request chose is the player's to change, not the GM's.
  const locked = isGm && !!proposal;
  return <ActionReview actor={name(actor)} action={entry.name} icon={<FiZap />} source={preview?.use.timing ?? entry.timing}
    subtitle={save ? `${save.ability.toUpperCase()} save · DC ${save.dc}${save.damage?.onPass === "half" ? " · Half on a save" : ""}` : "Saving throw"}
    mode={picking ? "pick" : returning ? "return" : proposal && isGm ? "review" : "prepare"}
    onBack={picking ? () => change({ picking: false }) : returning ? () => change({ returning: false })
      : proposal ? undefined : () => targets.editUse({ actor: use.actor, retryId: use.retryId }, "")}
    onPark={!targets.held && !returning ? () => targets.dismiss(undefined, true) : undefined}
    onClose={returning ? undefined : targets.cancel}
    targets={listed} roster={targets.members.map(member => recipient(member))}
    onClear={() => targets.replace([])} onPick={id => targets.toggle(id)}
    onEditTargets={() => change({ picking: true })}
    marks={isGm ? ["Pass", "Fail"] : undefined} onMark={isGm ? (id, answer) => mark(id, answer) : undefined} onRoll={isGm ? roll : undefined}
    amount={dice && { label: `${save.damage!.damageType[0].toUpperCase()}${save.damage!.damageType.slice(1)} damage`, dice: dice.text,
      value: draft.input, hint: "One total", change: enter, roll: () => enter(String(rollDice(dice.text).total)) }}
    resource={pool && [locked && `Level ${preview?.use.castLevel ?? proposal.castLevel} slot`, `${pool.current} of ${pool.capacity} left`,
      locked && use.prior && "Already marked"].filter(Boolean).join(" · ")}
    levels={locked ? undefined : payments.map((option, index) => ({ value: index, label: `${option.label} · ${option.current} left` }))}
    level={level}
    onLevel={index => change({ poolId: payments[index].payment.poolId, prior: false }, "")}
    priorUse={locked || !pool ? undefined : { label: priorLabel, checked: !!use.prior, change: prior => change({ prior }) }}
    check={save && `${save.ability.toUpperCase()} save · DC ${save.dc}`}
    timing={preview?.use.coverage.status === "assisted" ? preview.use.coverage.byHand.join(" ") : undefined}
    alert={problem ?? (returning ? undefined : !isGm && proposal?.note ? `GM returned · ${proposal.note}`
      : untimed ? "The turn has moved since this was sent. Apply only if the timing still holds, or send it back."
      : isGm && proposal && save && proposal.dc !== save.dc ? `The save DC was ${proposal.dc} when this was sent.` : undefined)}
    reason={picking || returning ? undefined : isGm ? undefined : use.prior ? "The GM records every save. Your slot is already marked." : "The GM records every save. Your slot stays available until it is applied."}
    blocked={picking || returning ? undefined : blocked} handoff={!isGm && !picking}
    submit={picking ? "Done" : returning ? "Return to player" : draft.pending ? isGm ? "Applying…" : "Sending…" : isGm ? "Apply" : proposal ? "Send again" : "Send to GM"}
    onSubmit={apply}
    returnNote={use.note} onNote={note => change({ note })}
    secondary={picking || returning ? undefined : isGm && proposal ? "Send back" : proposal ? "Withdraw" : undefined}
    onSecondary={isGm && proposal ? () => change({ returning: true })
      : proposal ? () => void finish({ kind: "withdraw", useId: proposal.useId, revision: proposal.revision }) : undefined}
    confirm={untimed && !picking && !returning ? { label: "Timing checked for this turn", press: () => change({ timedTurn: timing }) } : undefined} />;
}
