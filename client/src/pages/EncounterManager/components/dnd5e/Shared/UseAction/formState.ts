import { useEffect, useRef, useState } from "react";
import type { ProposalCommand } from "shared/DTO/actionProposals.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { Spell } from "shared/domain/dnd5e/spell.js";
import { heldConcentration, sameConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { controlsEntity } from "shared/domain/encounters/dnd5e/view.js";
import { addedStep, targetLimit } from "shared/domain/encounters/dnd5e/useAction/amounts.js";
import { bindCreature, bindUse, effectOf, paymentOptions, usableFeatures, type BoundUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { castingFeatures, useNotes as notesOn } from "shared/domain/encounters/dnd5e/useAction/notes.js";
import { appliesDirectly, isFriend, namesParts, playerMaySend, resolveUse, type OpenAnswer, type ResolvedRow } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { UseActionRequest, UseIntent, UseMember, UsePayment, UseSource } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { useDamagePreview } from "../../../../api/dnd5e/encounters/query/useDamagePreview.js";
import { useSendProposal } from "../../../../api/dnd5e/encounters/query/useProposals.js";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import { memberLabel, replacedHold, shownEffectName, type Board } from "../Effects/useEffectPicker.js";
import { outcomeOf, defaultEnds, type Outcome } from "./outcomes.js";
import { answersOf, settleDraft, targetsOf, unique, type ActionDraft, type RowDraft, type UsePick } from "./useDraft.js";

/** Who acts and with what. The sheet or the stat block is read before the form opens. */
export interface FormProps {
  board: Board;
  targets: CombatTargets;
  actor: DnD5eEntity;
  pick: UsePick;
  /** Absent for a creature, whose stat block says it all. */
  sheet?: PcSheet;
  /** The Compendium spell, null when the sheet's copy has none. */
  spell: Spell | null;
}

const copyOf = ({ instanceId, templateId }: UseMember): UseMember => ({ instanceId, templateId });
const OPEN: Record<OpenAnswer["kind"], string> = {
  outcome: "Mark how each target fared.", amount: "Enter the amount.", damageType: "Choose the damage type.", variant: "Choose the effect.",
};

function paymentsOf({ pick, sheet }: FormProps) {
  const entry = pick.kind === "spell" ? sheet?.calculated.spells.find(row => row.sourceId === pick.sourceId && row.id === pick.entryId) : undefined;
  if (sheet && entry) {
    const options = paymentOptions(sheet, entry);
    // A ritual takes ten minutes more, so nobody means it by default.
    const first = options.find(row => row.available && row.casting.kind !== "ritual") ?? options.find(row => row.available) ?? options.at(0);
    return { options, first: first ? { kind: "cast", casting: first.casting } as const : { kind: "continues", castLevel: entry.level } as const };
  }
  const feature = pick.kind === "feature" && sheet ? usableFeatures(sheet).find(row => row.id === pick.featureId) : undefined;
  return { options: [], first: feature ? { kind: "pool", poolId: feature.poolId } as const : { kind: "none" } as const };
}

/** Everything the form shows and may do, worked out anew from the draft, the sheet and the board. */
export function useForm(props: FormProps) {
  const { board, targets, actor, pick, sheet, spell } = props;
  const { viewer: { isGm, campaignId }, encounterId, reads: { run } } = board;
  const draft = targets.draft!;
  const stored = draft.use!;
  const { proposal } = stored;
  /** The GM decides about somebody's request. Its actor, source and payment stay the player's. */
  const reviewing = isGm && !!proposal;
  const send = useSendProposal({ campaignId, encounterId, runId: run });
  const [problem, setProblem] = useState<string>();
  const memberOf = (id: number) => targets.members.find(member => member.instanceId === id);
  const nameOf = (id: number) => { const member = memberOf(id); return member ? memberLabel(member, isGm) : "Unavailable target"; };

  const { options, first } = paymentsOf(props);
  // A later step belongs to what the spell left. Two of the same spell leave open which one is meant.
  const parts = [spell?.name, ...(spell?.cast.effect?.variants ?? []).map(row => row.name)];
  const earlier = (board.effects?.applications ?? []).filter(({ source: by, snapshot }) =>
    by === actor.instanceId && parts.includes(snapshot.name));
  const chosen = stored.payment ?? first;
  const payment: UsePayment = reviewing ? proposal.intent.payment
    : chosen.kind === "continues" ? { kind: chosen.kind, castLevel: chosen.castLevel, ...(earlier.length === 1 && { applicationId: earlier[0].id }) } : chosen;
  const source: UseSource = proposal ? proposal.intent.source
    : pick.kind === "spell" ? { ...pick, spell: spell && { id: spell.id, revision: spell.revision } } : pick;
  // Where results name their parts, nobody chooses one.
  const variants = spell && !namesParts(spell.cast) ? spell.cast.effect?.variants : undefined;
  const base: UseIntent = { runId: run ?? "", actor: copyOf(actor), source, payment, rows: [], totals: [], added: [],
    effect: spell?.cast.effect ? { kind: "spell", ...(variants && stored.variant && { variant: stored.variant }) } : null };
  const bind = (paid: UsePayment) => pick.kind === "creatureAction" ? bindCreature(actor, pick)
    : sheet ? bindUse(sheet, { ...base, payment: paid }, spell) : { ok: false, message: "Read the character sheet again." } as const;
  const paid = bind(payment);
  // A spent slot still shows what the spell would do.
  const shown = paid.ok || payment.kind !== "cast" ? paid : bind({ ...payment, marked: true });
  const bound = shown.ok ? shown.use : undefined;
  const refusal = paid.ok ? undefined : paid.message;
  const cast = bound?.cast ?? { steps: [] };
  const scale: BoundUse = bound ?? { name: "", cast, level: 0, castLevel: 0, characterLevel: 0, modifier: 0, concentration: false, command: null };

  // A later step of an earlier cast is never part of this one, and the other way round.
  const later = payment.kind === "continues";
  const steps = cast.steps.flatMap(({ when }, index) => (later ? !!when : !when || when.includes("cast")) ? [index] : []);
  const leaves = steps.flatMap(step => cast.steps[step].results.filter(result => result.kind === "effect"));
  const effect = leaves.length ? base.effect : null;
  const use = settleDraft(stored, targets.ids, { cast, scale, steps, actorId: actor.instanceId });

  const hpAnswer = ({ step, target }: RowDraft) => {
    const test = cast.steps[step].test, member = memberOf(target);
    return isGm && test?.kind === "hp" && member ? member.currentHp <= test.atMost ? "landed" : "resisted" : undefined;
  };
  const { answers, problem: unread } = answersOf(use, { cast, scale, steps, effect, outcomeOf: hpAnswer,
    memberOf: id => { const member = memberOf(id); return member && copyOf(member); }, endsFor: (id, result) => defaultEnds(board, id, result) });

  const held = board.effects && scale.concentration ? heldConcentration(board.effects, actor.instanceId) : undefined;
  const holds = held && (held.manual || held.applications.length > 0) ? held : undefined;
  const replaces = reviewing ? proposal.intent.replaces : holds;
  const intent: UseIntent = { ...base, ...answers, ...(replaces && { replaces }) };
  const resolution = resolveUse(cast, intent);
  const resolved = resolution.ok ? resolution.steps : [];
  const open = resolution.ok ? resolution.open : [];
  const rowsAt = (step: number): ResolvedRow[] => resolved.find(row => row.step === step)?.rows ?? [];

  const hurt = unique(resolved.flatMap(step => step.rows).filter(row => row.damage.length).map(row => row.target.instanceId));
  const defenses = useDamagePreview(isGm && hurt.length ? { campaignId, encounterId, runId: run,
    source: { kind: "combatant", instanceId: actor.instanceId }, targetIds: hurt, access: { actors: [], sheetTemplateIds: [] } } : null);
  // Defenses can change with the board while the targets stay the same.
  const { refresh } = defenses;
  const seen = useRef(targets.version);
  useEffect(() => {
    if (seen.current === targets.version) return;
    seen.current = targets.version;
    refresh();
  }, [targets.version, refresh]);
  const preview = defenses.status === "ready" ? defenses.preview : undefined;
  const outcome = (rows: ResolvedRow[]): Outcome | undefined => {
    const member = rows.length ? memberOf(rows[0].target.instanceId) : undefined;
    return member && outcomeOf(rows, member, { board, use: scale, preview });
  };
  /** Attacks are settled one by one. In any other step, all that reaches one creature counts together. */
  const outcomes = resolved.flatMap(({ step, test, rows }) => test?.kind === "attack" ? rows.map(row => outcome([row]))
    : unique(rows.map(row => row.target.instanceId)).map(id => outcome(rowsAt(step).filter(row => row.target.instanceId === id))));

  const friend = ({ instanceId }: UseMember) => {
    const member = memberOf(instanceId);
    return !!member && isFriend(member, member.identity ? { ...member, displayName: undefined } : member);
  };
  // An area nobody was named for is the GM's to fill in.
  const unnamed = steps.some(step => !use.rows.some(row => row.step === step) && (cast.steps[step].test || cast.steps[step].results.some(result => result.kind === "damage")));
  const sending = !isGm && (!!proposal || unnamed || !appliesDirectly(cast, resolved, friend, ({ instanceId }) => { const member = memberOf(instanceId); return !!member && controlsEntity(board.viewer, member); }));

  const notes = bound && resolution.ok ? notesOn(bound, intent, resolved, targets.members.map(member => ({
    instanceId: member.instanceId, name: memberLabel(member, isGm), ...(isGm && { creatureType: member.creatureType }),
    effects: unique((board.effects?.applications ?? []).filter(app => app.recipients.some(row => row.instanceId === member.instanceId && !row.dormant))
      .map(app => shownEffectName(board.viewer, board.members, app))) })), sheet ? castingFeatures(sheet.build, bound) : []) : [];

  const counted = steps.some(step => { const { targets: who } = cast.steps[step]; return who.who === "creatures" && who.count; });
  const targetless = counted && !use.rows.some(row => cast.steps[row.step].targets.who !== "self") && !use.added.length;
  const nothing = !cast.steps.length && later && !use.added.length;
  const changed = !reviewing ? undefined
    : proposal.controllerRevision !== (actor.controllerRevision ?? 0) ? "Control of this character changed. Send it back."
    : bound && bound.castLevel !== proposal.castLevel ? "The chosen slot changed. Send it back for another choice."
    : (holds ? !replaces || !sameConcentration(holds, replaces) : replaces) ? "Concentration changed since this was sent. Send it back." : undefined;
  const blocked = !targets.ready || !run || !sending && !targets.actions ? "Waiting for the board." : changed ?? refusal
    ?? (!resolution.ok ? resolution.message : targetless ? "Choose a target." : nothing ? "Add what it does now." : unread)
    ?? (sending ? !playerMaySend(cast, intent) ? "Leave this answer to the GM." : undefined
      : open.length ? OPEN[open[0].kind] : hurt.length && !preview ? defenses.status === "failed" ? "Could not read the defenses." : "Checking defenses…"
      : outcomes.find(row => row?.issue)?.issue);

  const edit = (patch: Partial<ActionDraft>) => { setProblem(undefined); targets.editUse({ ...use, refused: undefined, ...patch }); };
  const editRows = (patch: (row: RowDraft) => Partial<RowDraft> | undefined) => edit({ rows: use.rows.map(row => ({ ...row, ...patch(row) })) });
  /** Gives the board's choice to another step or added result. One that has nobody starts with those already chosen. */
  const activate = (place: number, patch: Partial<ActionDraft> = {}) => {
    const next = { ...use, ...patch };
    const own = targetsOf(next, place);
    edit({ ...patch, active: place });
    targets.replace(own.length ? own : use.active === undefined ? targets.ids : targetsOf(use, use.active));
  };

  /** Whom the server's refusal names, by the name every player reads. The longest one, as Goblin is also in Goblin 2. */
  const refusedAt = unique(use.rows.map(row => row.target)).flatMap(id => {
    const member = memberOf(id), name = member && memberLabel(member, false);
    return name && stored.refused?.includes(name) ? [{ id, name }] : [];
  }).toSorted((a, b) => b.name.length - a.name.length).at(0)?.id;

  const finish = async (command: ProposalCommand) => {
    setProblem(undefined);
    await targets.handOff(async () => {
      const answer = await send(command);
      if (!answer.ok) setProblem(answer.message);
      return answer.ok;
    });
  };
  const apply = () => {
    const { actions } = targets;
    if (!actions || !run) return;
    const hits = resolved.flatMap(({ step, rows }) => unique(rows.filter(row => row.damage.length).map(row => row.target.instanceId)).flatMap(id => {
      const facts = preview?.recipients.find(row => row.recipient.instanceId === id)?.facts;
      return facts?.status === "known" ? [{ step, facts }] : [];
    }));
    const saves = resolved.some(({ test }) => test?.kind === "save");
    const request: UseActionRequest = { useId: use.useId, intent, controllerRevision: proposal?.controllerRevision ?? actor.controllerRevision ?? 0,
      ...(saves && scale.dc !== undefined && { saveDc: scale.dc }), ...(isGm && hits.length && { defenses: hits }), ...(proposal && { proposalRevision: proposal.revision }) };
    void targets.submit(async (_, version) => { await actions.combat.useAction(request, version); return true; }, { runId: run, useId: use.useId });
  };
  return {
    ...props, use, stored, isGm, reviewing, proposal, bound, scale, cast, steps, later, payment, options, intent, notes, blocked, sending, open,
    pending: !!draft.pending, variants: leaves.length ? variants : undefined,
    left: effect && bound ? effectOf(bound, stored.variant) : undefined,
    ends: holds && (replacedHold(board, actor.instanceId)?.description
      ?? ([...holds.applications.flatMap(({ id }) => board.effects!.applications.filter(app => app.id === id).map(app => shownEffectName(board.viewer, board.members, app))),
        ...(holds.manual ? ["the current concentration"] : [])].join(" and "))),
    laterSteps: pick.kind === "spell" && (!spell || cast.steps.some(({ when }) => when)), addedIndex: addedStep(cast),
    problem: problem ?? (refusedAt === undefined ? stored.refused : undefined), refusedAt, memberOf, nameOf, rowsAt, outcome, hpAnswer, limitOf: (step: number) => targetLimit(cast.steps[step], scale),
    mayMark: (row: RowDraft) => isGm || playerMaySend(cast, { ...intent, rows: [{ step: row.step, target: copyOf(actor), outcome: "landed" }] }),
    mayOverrule: (row: RowDraft, result: number) => isGm || playerMaySend(cast, { ...intent, rows: [{ step: row.step, target: copyOf(actor), results: [{ result, applies: true }] }] }),
    edit, editRows, activate,
    submit: () => {
      if (draft.pending || blocked) return;
      if (!sending) return apply();
      void finish({ kind: "send", useId: use.useId, revision: proposal?.revision ?? 0, controllerRevision: actor.controllerRevision ?? 0, intent });
    },
    sendBack: () => proposal && void finish({ kind: "return", useId: proposal.useId, revision: proposal.revision,
      note: use.note?.trim() || "Check the action and send it again.", review: answers }),
    withdraw: () => proposal && void finish({ kind: "withdraw", useId: proposal.useId, revision: proposal.revision }),
  };
}

export type Form = ReturnType<typeof useForm>;
