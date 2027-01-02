import { canQuicken } from "shared/domain/encounters/dnd5e/pcCastingTime.js";
import { markForChange, spellOptions } from "shared/domain/encounters/dnd5e/useAction/spellOptions.js";
import { castOptionsOf, sameChoice, twoMetamagicAllowed } from "shared/domain/encounters/dnd5e/useAction/castOptions.js";
import { useEffect, useRef, useState } from "react";
import type { ProposalCommand } from "shared/DTO/actionProposals.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { STAT_CHANGE_LIMITS } from "shared/domain/dnd5e/statChange.js";
import type { UseResult } from "shared/domain/dnd5e/useRules.js";
import { unmetText } from "shared/domain/dnd5e/useRulesText.js";
import { sameJson } from "shared/domain/sameJson.js";
import { earlierSingle } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { heldConcentration, recipientEffect, sameConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { ownerBehind } from "shared/domain/encounters/dnd5e/combat/followUps.js";
import { quickenedWarning, spellTurn, QUICKENED, inThisTurn, metKind, isSpent, spendChoice, spendSeen, spendStatus, spentOn, spentText, TURN_SLOT } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { turnOccurrence } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { isIncapacitatingCondition } from "shared/domain/encounters/dnd5e/pcConditions.js";
import { controlsEntity } from "shared/domain/encounters/dnd5e/view.js";
import { castingFocus } from "shared/domain/encounters/dnd5e/artificer/casting.js";
import { addedStep, targetLimit } from "shared/domain/encounters/dnd5e/useAction/amounts.js";
import { attackAddsOf, bindCreatureUse, bindLaterStep, bindUse, effectOf, extrasOf, heldUses, lentSpell, offeredUses, oneMultiattack, paymentOptions, payerOf, payersOf, besideSlot, unpricedIssue, usableRows, type BoundUse, type HeldUse, type PaymentOption, dcAt } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { NUMBER_NAMES, paymentsFor, ungivenIssue } from "shared/domain/encounters/dnd5e/useAction/creatureSpells.js";
import { itemPrice } from "shared/domain/encounters/dnd5e/useAction/itemUses.js";
import { priceOf, priceText } from "shared/domain/encounters/dnd5e/useAction/price.js";
import { castingFeatures, isCountedAlready, useNotes as notesOn, type NotedMember } from "shared/domain/encounters/dnd5e/useAction/notes.js";
import { isForWeapon, hitsOfUse, type DealtResult, type UseHitter } from "shared/domain/encounters/dnd5e/useAction/hits.js";
import { creatureQuestion, printedKinds } from "shared/domain/encounters/dnd5e/combat/creatureHits.js";
import { sheetNumber, spellAttackId } from "shared/domain/encounters/dnd5e/pcHits.js";
import { ABILITY_KEYS } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { reachesNow } from "shared/domain/encounters/dnd5e/useAction/later.js";
import { allows, appliesDirectly, effectAt, extraAt, gets, isConditional, isDerived, isFriend, ownSteps, partOf, playerMaySend, resolveUse, startsWith, stepsOf, variantsOf, type OpenAnswer, type ResolvedRow } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import { GIVEN_RANGES, type GivenNumbers, type UseActionRequest, type UseExtra, type UseIntent, type UseMember, type UseOutcome, type UsePayment, type UseSource } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { useDamagePreview } from "../../../../api/dnd5e/encounters/query/useDamagePreview.js";
import { useSendProposal } from "../../../../api/dnd5e/encounters/query/useProposals.js";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import { memberLabel, replacedHold, shownSpellName, type Board } from "../Effects/useEffectPicker.js";
import { reactionConditionIssue } from "shared/domain/encounters/dnd5e/pcConditions.js";
import { reactionRestriction } from "../Reactions/reactionRestriction.js";
import { parseAmount } from "../amount.js";
import { getVitalStatus } from "../DnD5eEntityRow/vitalStatus.js";
import { changedEnds, outcomeOf, defaultEnds, type Outcome } from "./outcomes.js";
import { pinned } from "./pins.js";
import { withRulings } from "./rulings.js";
import { saveOutcome, savingThrow } from "./saves.js";
import { addedSlot, answersOf, raisesAt, readyExtras, recordOf, sameExtra, settleDraft, settleExtras, sourceOf, targetsOf, tickedOf, totalKey, unique, withoutExtra, type ActionDraft, type RowDraft, type ReadRecords, type UsePick } from "./useDraft.js";

/** Who acts and with what. The sheet or the stat block is read before the form opens. */
export interface FormProps {
  board: Board;
  targets: CombatTargets;
  actor: DnD5eEntity;
  pick: UsePick;
  /** Absent for a creature, whose stat block says it all. */
  sheet?: PcSheet;
  /** For a later step of a character: what changes their attacks now. The rest is as it was when the use was made. */
  reasonsOf?: PcSheet;
  /** The spell, option or item behind it. Neither for a creature's action, a later step, which has its own, and a sheet's copy without a spell. */
  records: ReadRecords;
}

const copyOf = ({ instanceId, templateId }: UseMember): UseMember => ({ instanceId, templateId });
const OPEN: Record<OpenAnswer["kind"], string> = {
  outcome: "Mark how each target fared.", amount: "Enter the amount.", damageType: "Choose the damage type.", variant: "Choose the effect.",
};

/** A way to pay as the form lists it, with what it sends. */
export type FormPayment = Omit<PaymentOption, "casting"> & { payment: UsePayment };
const asCasts = (options: PaymentOption[]): FormPayment[] => options.map(({ casting, ...option }) => ({ ...option, payment: { kind: "cast", casting } }));
/** Whether both are paid by the same thing, marked before or not. */
export const samePayer = (a: UsePayment, b: UsePayment) => a.kind === "cast" && b.kind === "cast" ? sameJson(a.casting, b.casting)
  : a.kind === "pool" && b.kind === "pool" && a.poolId === b.poolId;

const heldOf = (pick: UsePick, sheet: PcSheet | undefined) => pick.kind === "feature" && sheet
  ? heldUses(sheet).find(({ feature, use }) => feature.id === pick.featureId && use.key === pick.use) : undefined;

const isRitual = ({ payment }: FormPayment) => payment.kind === "cast" && payment.casting.kind === "ritual";
/** A ritual takes ten minutes more, so nobody means it by default, also not once the slots are gone. */
function firstOf(options: readonly FormPayment[]): UsePayment {
  const first = options.find(row => row.available && !isRitual(row)) ?? options.find(row => !isRitual(row)) ?? options.at(0);
  return first?.payment ?? { kind: "none" };
}

function paymentsOf({ board, actor, pick, sheet, records }: FormProps, held: HeldUse | undefined): { options: FormPayment[]; first: UsePayment; spell?: PcSheet["calculated"]["spells"][number] } {
  if (pick.kind === "creatureSpell") {
    const options = asCasts(paymentsFor(actor, pick, records.spell).map(({ casting, label, castLevel, counter }): PaymentOption => {
      if (!counter) return { casting, label, castLevel, available: true };
      const current = Math.max(0, counter.capacity - spendStatus(board, actor, counter.kind, counter.capacity).count);
      return { casting, label, castLevel, available: current > 0, current, capacity: counter.capacity };
    }));
    return { options, first: firstOf(options) };
  }
  const entry = pick.kind === "spell" ? sheet?.calculated.spells.find(row => row.sourceId === pick.sourceId && row.id === pick.entryId) : undefined;
  if (sheet && entry) {
    const options = asCasts(paymentOptions(sheet, entry));
    return { options, first: firstOf(options), spell: entry };
  }
  // An item's spell is always paid with the item, also when the item asks nothing for it.
  if (sheet && (pick.kind === "itemSpell" || pick.kind === "item" && itemPrice(sheet, pick))) return { options: [], first: { kind: "item" } as const };
  const payer = sheet && held && payerOf(sheet, held);
  const beside = sheet && held && besideSlot(sheet, held);
  const options = sheet && held?.use.slot ? payersOf(sheet, held).map(({ id, label, slotLevel, kind, current, capacity }): FormPayment => ({
    payment: { kind: "pool", poolId: id }, castLevel: slotLevel ?? 0, current, capacity, available: current > 0 && (!beside || beside.enough),
    label: [kind === "slot" ? `Level ${slotLevel} slot` : label, beside && `${beside.amount > 1 ? `${beside.amount} of ` : ""}${beside.pool.label}`].filter(Boolean).join(" and "),
  })) : [];
  return { options, first: payer ? { kind: "pool", poolId: payer.id } : { kind: "none" } };
}

/** What was typed for the numbers that a stat block leaves out. A field that cannot be read gives nothing and is named. */
function givenOf(typed: ActionDraft["given"] = {}) {
  const given: GivenNumbers = {};
  let unread: string | undefined;
  for (const [name, text] of Object.entries(typed)) {
    const key = name as keyof GivenNumbers;
    if (!text.trim()) continue;
    const value = /^\s*[+-]?\d{1,3}\s*$/.test(text) ? Number(text) : NaN, [least, most] = GIVEN_RANGES[key];
    if (value >= least && value <= most) given[key] = value;
    else unread ??= `The ${NUMBER_NAMES[key]} is a whole number from ${least} to ${most}.`;
  }
  return { given: Object.keys(given).length ? given : undefined, unread };
}

/** What was rolled or decided for an effect. A field that cannot be read stays open. */
export function typedOf(fields: ActionDraft["typed"] = {}) {
  const typed = Object.fromEntries(Object.entries(fields).flatMap(([ask, text]) => {
    const value = parseAmount(text, true);
    return value !== null && value <= STAT_CHANGE_LIMITS.amount ? [[ask, value]] : [];
  }));
  return Object.keys(typed).length ? typed : undefined;
}

/** What a note may say of somebody. Another's HP stays with the GM. */
function vitalsOf(board: Board, member: DnD5eEntity): Pick<NotedMember, "vitals" | "incapacitated"> {
  const status = getVitalStatus(member), told = member.inGrave || board.hpDisplay(member) === "exact";
  return { incapacitated: member.conditions?.some(isIncapacitatingCondition),
    ...(told && { vitals: member.inGrave ? "dead" : status === "stable" ? "dying" : status ?? "up" }) };
}

/** The spell on the sheet that this is made with. What an effect keeps of it can name the spell alone, and the character can have it twice. */
function copiesOf({ sheet, reasonsOf = sheet, pick, records }: FormProps, { owner, attackOf }: BoundUse) {
  if (pick.kind === "feature") {
    const feature = pick.spell !== undefined && records.spell && sheet?.build.features.find(({ id }) => id === pick.featureId), copy = feature && lentSpell(sheet!, feature, records.spell!);
    return copy ? [copy] : [];
  }
  return reasonsOf?.calculated.spells.filter(row => pick.kind === "spell" ? row.sourceId === pick.sourceId && row.id === pick.entryId
    : pick.kind === "laterStep" && (attackOf !== undefined ? spellAttackId(row.sourceId, row.id) === attackOf : owner?.kind === "spell" && row.spellId === owner.id)) ?? [];
}

/** A later attack keeps the number of the cast, with what changes that spell on the sheet now in place of what did so then. */
function attackNow(props: FormProps, bound: BoundUse) {
  const { attack, attackAdds } = bound;
  const [adds, other] = attack === undefined || attackAdds === undefined || props.pick.kind !== "laterStep" ? [] : unique(copiesOf(props, bound).map(attackAddsOf));
  return adds === undefined || other !== undefined ? bound : { ...bound, attack: attack! - attackAdds! + adds };
}

/** What changes the attacks of whoever acts: a character's sheet says it, and for a creature the board. */
function hitterOf(props: FormProps, bound: BoundUse, isSpell: boolean): UseHitter | undefined {
  const { actor, sheet, reasonsOf = sheet, pick } = props;
  if (reasonsOf) {
    const { hits } = reasonsOf.calculated;
    const copies = copiesOf(props, bound), known = unique(copies.flatMap(({ ability }) => ability ?? [])), [copy] = copies;
    return { reasons: hits, number: sheetNumber(reasonsOf.calculated),
      abilities: known.length ? known : ABILITY_KEYS, isSpell, ...(copies.length === 1 && { id: spellAttackId(copy.sourceId, copy.id) }), ...(isSpell && bound.attack !== undefined && { told: true as const }) };
  }
  if (!actor.hits?.length) return undefined;
  const text = pick.kind === "creatureAction" ? usableRows(actor).find(row => row.section === pick.section && row.name === pick.name)?.description : undefined;
  const { reasons, number, attack: { abilities } } = creatureQuestion(actor, actor.hits, []);
  return { reasons, number, abilities, isSpell, ...(text && { printed: printedKinds(text) }) };
}

/** Everything the form shows and may do, worked out anew from the draft, the sheet and the board. */
export function useForm(props: FormProps) {
  const { board, targets, actor, pick, sheet } = props;
  const { viewer: { isGm, campaignId }, encounterId, reads: { run } } = board;
  const draft = targets.draft!;
  const { proposal } = draft.use!;
  /** The GM decides about somebody's request. Its actor, source and payment stay the player's. */
  const reviewing = isGm && !!proposal;
  const main = heldOf(pick, sheet), offered = sheet && main ? extrasOf(sheet, main) : [];
  const stored = reviewing || !main ? draft.use! : settleExtras(draft.use!, main, offered);
  const send = useSendProposal({ campaignId, encounterId, runId: run });
  const [problem, setProblem] = useState<string>();
  const people = [...targets.members, ...targets.buried];
  const memberOf = (id: number) => people.find(member => member.instanceId === id);
  const nameOf = (id: number) => { const member = memberOf(id); return member ? memberLabel(member, isGm) : "Unavailable target"; };

  const { pins } = stored;
  /** The extras this can be made with, in the order of the sheet. */
  const extras = offered.map(held => {
    const id = { featureId: held.feature.id, use: held.use.key, option: held.option };
    return { ...id, held, chosen: stored.with?.find(row => sameExtra(row, id)) };
  });
  const { options, first, spell } = paymentsOf(props, main);
  const later = pick.kind === "laterStep";
  const app = later ? ownerBehind(board.effects, pick) : undefined;
  const picked: UsePayment = reviewing ? proposal.intent.payment : stored.payment ?? first;
  /** The focus that an Artificer's cast is made with: prefilled as on the sheet, and sent with the payment. */
  const focus = sheet && spell && picked.kind === "cast" && !picked.marked ? castingFocus(sheet, spell, picked.artificer?.focus) : undefined;
  const payment: UsePayment = focus && !reviewing ? { ...picked as Extract<UsePayment, { kind: "cast" }>, artificer: { focus: focus.focus } } : picked;
  const paidLevel = payment.kind === "cast" ? options.find(row => samePayer(row.payment, payment))?.castLevel : undefined;
  const read = sourceOf(pick, props.records, paidLevel, actor);
  const source: UseSource = reviewing ? proposal.intent.source
    : read.kind === "spell" && stored.options?.length ? { ...read, with: stored.options }
    : read.kind === "feature" && stored.with?.length ? { ...read, with: stored.with } : read;
  const { given, unread } = givenOf(stored.given), typed = typedOf(stored.typed);
  const unanswered: UseIntent = { runId: run ?? "", actor: copyOf(actor), source, payment, ...(given && { given }), ...(typed && { typed }), rows: [], totals: [], added: [], effect: null };
  const bind = (paid: UsePayment, answered = unanswered) => later ? bindLaterStep(app, unanswered) : read.kind === "creatureAction" || read.kind === "creatureSpell" ? bindCreatureUse(actor, { ...answered, payment: paid }, props.records)
    : sheet ? bindUse(sheet, { ...answered, payment: paid }, props.records) : { ok: false, message: "Read the character sheet again." } as const;
  const paid = bind(payment);
  // A spent slot or counter still shows what the use would do.
  const shown = paid.ok || payment.kind === "none" ? paid : bind({ ...payment, marked: true });
  const bound = shown.ok ? shown.use : undefined;
  const rules = bound?.rules ?? { steps: [] };
  /** Nothing is rolled here while a number is missing that the stat block leaves out. */
  const waits = !!bound && !!ungivenIssue(bound, unanswered);
  const choice = variantsOf(partOf(rules, -1));
  const base: UseIntent = { ...unanswered, effect: rules.effect ? { kind: "own", ...(choice && stored.variant !== undefined && { variant: stored.variant }) } : null };
  const scale: BoundUse = bound ? attackNow(props, bound) : { name: "", rules, level: 0, castLevel: 0, characterLevel: 0, modifier: 0, concentration: false, command: null, spends: null };
  /** What it takes of the turn: as printed until somebody says otherwise. */
  const takes = stored.spends === undefined ? scale.spends : stored.spends;

  const isSpell = bound?.owner?.kind === "spell" || pick.kind === "spell" || pick.kind === "itemSpell";
  const { limit } = scale, turnMember = board.roster && inThisTurn(board.roster, actor);

  const innateRunning = !!board.effects?.applications.some(app => /^innate sorcery$/i.test(app.snapshot.name)
    && app.recipients.some(row => row.instanceId === actor.instanceId && !row.dormant));
  const castOptions = sheet && spell && payment.kind === "cast" ? {
    choices: spellOptions(castOptionsOf(sheet, spell, paidLevel ?? spell.level), props.records.spell, paidLevel ?? spell.level, {
      brief: bound?.brief, quick: canQuicken(spell, { payment: payment.casting, castLevel: paidLevel ?? spell.level }, { printed: props.records.spell ?? undefined }),
      payment: payment.casting, spell,
    }), picks: stored.options ?? [], spell, payment: payment.casting, marked: payment.marked,
    twoMetamagic: twoMetamagicAllowed(sheet, innateRunning),
  } : undefined;
  const quickWarning = turnMember && isSpell && !later && bound?.command
    ? quickenedWarning(spellTurn(board, turnMember), bound.level, limit === QUICKENED) : undefined;
  const steps = stepsOf(rules, source);
  const fits = (place: number, id: number) => !app || !rules.steps[place] || reachesNow(app, rules.steps[place], id);
  const leaves = steps.filter(step => step < ownSteps(rules)).flatMap(step => rules.steps[step].results.filter(result => result.kind === "effect"));
  const effect = leaves.length ? base.effect : null;
  /** What the board answers by itself: its HP against a limit, or a save that nobody rolls. */
  const boardAnswer = ({ step, target, mark }: RowDraft): UseOutcome | undefined => {
    const test = rules.steps[step].test, member = memberOf(target);
    if (!isGm || !member) return undefined;
    if (mark === "careful" && test?.kind === "save") return "resisted";
    return test?.kind === "hp" ? member.currentHp <= test.atMost ? "landed" : "resisted" : test?.kind === "save" ? savingThrow(member, test.ability, isSpell).outcome : undefined;
  };
  /** The board answers something else since this was filled in. */
  const answerMoved = (row: RowDraft) => !row.outcome && row.known !== undefined && row.known !== boardAnswer(row);
  /** What counts for a row: its mark, or what the GM can read off the board. */
  const markOf = (row: RowDraft) => row.outcome ?? (answerMoved(row) ? undefined : boardAnswer(row));
  const use = settleDraft(stored, targets.ids, { rules, scale, steps, actorId: actor.instanceId, outcomeOf: markOf });
  // What costs something is never chosen by itself.
  const endsFor = (id: number, result: UseResult) => scale.cost?.per?.condition && result.kind === "end" && result.conditions ? [] : defaultEnds(board, id, result);
  const hitter = hitterOf(props, scale, isSpell);
  /** The damage that a row gets, or while nobody has marked it all that it could. */
  const dealsOn = (row: RowDraft) => rules.steps[row.step].results.flatMap((result, at): DealtResult[] => {
    const own = row.results?.[at], outcome = markOf(row);
    if (result.kind !== "damage" || !(rules.steps[row.step].test && !outcome ? result.if === undefined ? own?.applies !== false : own?.applies : gets(result, outcome, own?.applies, row.mark))) return [];
    return [{ result: at, type: own?.damageType ?? use.totals[totalKey(row.step, at)]?.damageType ?? (result.damageTypes.length === 1 ? result.damageTypes[0] : undefined) }];
  });
  const hitsOn = (row: RowDraft, ticked = tickedOf(row)) => hitter && hitsOfUse(rules.steps[row.step], hitter, { target: row.target, ticked, deals: dealsOn(row) });
  /** The attack bonus against one target as it is rolled, dice aside. */
  const attackOn = (row: RowDraft) => scale.attack === undefined ? undefined : scale.attack + (hitsOn(row)?.attack.bonus ?? 0);
  /** The same for a whole step, as long as it is one number for everybody. */
  const attackAt = (step: number) => {
    const all = unique(use.rows.filter(row => row.step === step).map(attackOn));
    return all.length > 1 ? undefined : all.length ? all[0] : scale.attack === undefined ? undefined : scale.attack + (hitter ? hitsOfUse(rules.steps[step], hitter, { deals: [] }).attack.bonus : 0);
  };
  /** Every line that the reasons have for a row, whatever it gets and whatever type is chosen. */
  const namedFor = ({ step, target }: RowDraft) => {
    const { counts, calls } = (hitter && hitsOfUse(rules.steps[step], hitter, { target, deals: rules.steps[step].results.flatMap((result, at): DealtResult[] =>
      result.kind === "damage" ? [{ result: at, type: result.damageTypes.length === 1 ? result.damageTypes[0] : undefined }] : []) }))?.damage ?? { counts: [], calls: [] };
    return new Map([...counts, ...calls].map(({ key, source }) => [key, source]));
  };
  const extrasFor = (row: RowDraft) => readyExtras({ ready: row.ready, outcome: markOf(row) }, { counts: hitsOn(row)?.damage.counts ?? [], deals: dealsOn(row), named: namedFor(row), fresh: !proposal });
  /** An effect on a weapon reaches this row, and somebody has to say which one it is. */
  const asksWeapon = (row: RowDraft) => !!bound && rules.steps[row.step].results.some((result, at) => {
    if (result.kind !== "effect" || !gets(result, markOf(row), row.results?.[at]?.applies)) return false;
    const extra = extraAt(rules, row.step), variant = result.variant ?? (extra < 0 ? stored.variant : rules.extras?.[extra].variant) ?? undefined;
    const left = effectOf(bound, variant, extra < 0 ? undefined : extra);
    return !!left && isForWeapon(left);
  });
  // The other one on a creature out of sight would tell a player of it, so only the GM reads whom it leaves.
  const earlier = scale.single === undefined ? [] : earlierSingle(board.effects, actor.instanceId, scale.single);
  const filledIn = answersOf(use, { rules, scale, steps, effect, outcomeOf: markOf, extrasFor, asksWeapon, endsFor, memberOf: id => { const member = memberOf(id); return member && copyOf(member); } });

  const endsHeld = scale.concentration || !!scale.endsConcentration;
  const held = board.effects && endsHeld ? heldConcentration(board.effects, actor.instanceId) : undefined;
  const holds = held && (held.manual || held.applications.length > 0) ? held : undefined;
  const replaces = reviewing ? proposal.intent.replaces : holds;
  const rolled = resolveUse(rules, { ...base, ...filledIn.answers });

  const hurt = unique((rolled.ok ? rolled.steps : []).flatMap(step => step.rows).filter(row => row.damage.length).map(row => row.target.instanceId));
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
  const ruled = withRulings(use, filledIn, rolled.ok ? rolled.steps : [], rules.steps.length, preview);
  const { answers } = ruled;
  const intent: UseIntent = { ...base, ...answers, ...(takes && { spends: spendChoice(board, actor, takes) }),
    ...(limit !== undefined && turnMember && { limit: spendSeen(board, turnMember, limit) }), ...(replaces && { replaces }) };
  const resolution = resolveUse(rules, intent);
  const resolved = resolution.ok ? resolution.steps : [];
  const open = resolution.ok ? resolution.open : [];
  /** The parts that the results name, as far as they are left by now. Before that the effect itself speaks, if it says how long. */
  const leftNow = (): (string | undefined)[] => {
    if (choice || !rules.effect?.variants) return [stored.variant ?? undefined];
    const named = unique(resolved.flatMap(({ rows }) => rows).flatMap(row => row.effects).flatMap(row => row.kind === "own" && row.extra === undefined ? [row.variant] : []));
    return named.length || rules.effect.duration.kind === "manual" ? named : [undefined];
  };
  /** Whether the effect lands on somebody, or still can. Before anybody is chosen it says what the use would leave. */
  const lands = leaves.length > 0 && steps.filter(step => step < ownSteps(rules)).some(step => {
    const found = use.rows.filter(row => row.step === step);
    return rules.steps[step].results.some((result, at) => result.kind === "effect" && (!found.length || found.some(row => {
      const outcome = markOf(row), applies = row.results?.[at]?.applies;
      return rules.steps[step].test && !outcome ? result.if === undefined || !!applies : gets(result, outcome, applies, row.mark);
    })));
  });
  /** What fits how somebody fared and does not land on them, as nobody ticked that its own condition is met. */
  const unmet = steps.flatMap(step => {
    const { test, results } = rules.steps[step], found = use.rows.filter(row => row.step === step && (!test || markOf(row)));
    const left = results.flatMap((result, at) => {
      const names = result.if === undefined ? [] : unique(found.filter(row => allows(result, markOf(row)) && !row.results?.[at]?.applies).map(row => nameOf(row.target)));
      return names.length ? [{ result, names }] : [];
    });
    return [...Map.groupBy(left, ({ result, names }) => JSON.stringify([result.if, names])).values()].map(all => unmetText(all.map(({ result }) => result), all[0].names, effectAt(rules, step)));
  });
  /** Worked out as the server does, from the same answers. */
  const price = scale.cost && priceOf(scale.cost, resolved.filter(({ step }) => step < ownSteps(rules)));
  const charged = paid.ok && price?.amount ? bind(payment, intent) : paid;
  const refusal = charged.ok ? undefined : charged.message;
  const rowsAt = (step: number): ResolvedRow[] => resolved.find(row => row.step === step)?.rows ?? [];
  /** Attacks land one after the other. In any other step everything on one creature lands together. */
  const outcome = (rows: ResolvedRow[]): Outcome | undefined => {
    const member = rows.length ? memberOf(rows[0].target.instanceId) : undefined;
    const now = resolved.findIndex(step => step.rows.includes(rows[0]));
    const before = resolved.slice(0, now + 1).map(({ test, rows: all }, at) => at < now ? all : test?.kind === "attack" ? all.slice(0, all.indexOf(rows[0])) : []);
    return member && outcomeOf(rows, member, { board, use: scale, preview,
      earlier: before.slice(0, -1).flat().filter(row => row.target.instanceId === member.instanceId), hits: before.flat().filter(row => row.target.instanceId === member.instanceId) });
  };
  const outcomes = resolved.flatMap(({ step, test, rows }) => test?.kind === "attack" ? rows.map(row => outcome([row]))
    : unique(rows.map(row => row.target.instanceId)).map(id => outcome(rowsAt(step).filter(row => row.target.instanceId === id))));

  const friend = ({ instanceId }: UseMember) => {
    const member = memberOf(instanceId);
    // A player's board carries the public name in its place, which would read as a disguise.
    return !!member && !member.identity?.disguised && isFriend({ ...member, displayName: undefined }, member);
  };
  // An area nobody was named for is the GM's to fill in.
  const unnamed = steps.some(step => !isDerived(rules, step) && !use.rows.some(row => row.step === step) && (rules.steps[step].test || rules.steps[step].results.some(result => result.kind === "damage")));
  const sending = !isGm && (!!proposal || unnamed || !appliesDirectly(rules, resolved, actor, friend, ({ instanceId }) => { const member = memberOf(instanceId); return !!member && controlsEntity(board.viewer, member); }));

  // Its own extras are offered above, a better version already is what this shows, and its counter stands beside the price.
  const related = new Set([...castOptions?.choices.map(row => row.name) ?? [], ...extras.map(({ held }) => held.feature.name), ...(payment.kind === "pool" ? sheet?.calculated.pools.flatMap(pool => pool.id === payment.poolId ? [pool.label] : []) ?? [] : []), ...(main?.use.replaces === undefined || !sheet ? [] : offeredUses(sheet).flatMap(({ use: { key }, feature, inPlaceOf }) => feature.id === main.feature.id && key === main.use.key && inPlaceOf ? [inPlaceOf.name] : []))]);
  const endedHere = new Set(intent.replaces?.applications.map(({ id }) => id));
  const notes = bound && resolution.ok ? notesOn(bound, intent, resolved, people.map(member => ({
    instanceId: member.instanceId, name: memberLabel(member, isGm), ...(isGm && { creatureType: member.creatureType }),
    ...vitalsOf(board, member), ...(later && turnMember && { met: steps.filter(step => isSpent(board, turnMember, metKind(pick.applicationId, step, member.instanceId))) }),
    effects: unique((board.effects?.applications ?? []).filter(left => !endedHere.has(left.id) && left.recipients.some(row => row.instanceId === member.instanceId && !row.dormant && !isCountedAlready(recipientEffect(left, row))))
      .map(left => shownSpellName(board.viewer, board.members, left))) })), sheet ? castingFeatures(sheet.build, bound).filter(name => !related.has(name)) : [], turnMember && spentText(board, turnMember, TURN_SLOT)) : [];

  const counted = steps.some(step => { const { targets: who } = rules.steps[step]; return who.who === "creatures" && who.count; });
  // The cast itself can reach nobody yet. A later step is only for somebody.
  const targetless = (counted || later && !sending) && !use.rows.some(row => !counted || rules.steps[row.step].targets.who !== "self") && !use.added.length;
  const changed = !reviewing ? undefined
    : proposal.controllerRevision !== (actor.controllerRevision ?? 0) ? "Control of this character changed. Send it back."
    : bound && bound.castLevel !== proposal.castLevel ? "The chosen slot changed. Send it back for another choice."
    : (holds ? !replaces || !sameConcentration(holds, replaces) : replaces) ? "Concentration changed since this was sent. Send it back." : undefined;
  /** What the answers rested on and is gone or changed. Each is said where it belongs, and asked again there. */
  const paymentIssue = reviewing || !stored.payment ? undefined : refusal
    ?? (pins?.castLevel !== undefined && (payment.kind === "cast" || payment.kind === "pool") && bound && bound.castLevel !== pins.castLevel
      ? `This ${payment.kind === "cast" ? "casts" : "is paid"} at level ${bound.castLevel} now. It was filled in for level ${pins.castLevel}.` : undefined);
  const holdMoved = !reviewing && endsHeld && pins?.replaces !== undefined
    && !(holds && pins.replaces ? sameConcentration(holds, pins.replaces) : !holds && !pins.replaces);
  const endsMoved = (row: RowDraft) => Object.values(row.results ?? {}).some(({ ends }) => ends && changedEnds(board, row.target, ends))
    && filledIn.answers.rows[filledIn.rowDrafts.indexOf(row)]?.results?.some(result => result.ends);
  const moved = paymentIssue ?? (holdMoved ? "Concentration changed. Confirm what this ends." : use.rows.some(endsMoved)
    || use.added.some(group => group.ends?.some(end => changedEnds(board, end.target, [end]))) ? "Choose the effect to end again." : undefined);
  const blocked = !targets.ready || !run || !sending && !targets.actions ? "Waiting for the board." : changed ?? moved ?? refusal
    ?? (takes === "reaction" || scale.spends === "reaction" ? reactionRestriction(board.effects, actor.instanceId) : undefined)
    ?? (scale.spends === "reaction" ? reactionConditionIssue(actor.conditions) : undefined)
    ?? (!resolution.ok ? resolution.message : targetless ? "Choose a target." : bound ? unread ?? ungivenIssue(bound, intent) ?? unpricedIssue(bound, resolved) : undefined)
    ?? (targetless ? "Choose a target." : use.rows.some(row => steps.includes(row.step) && !fits(row.step, row.target)) ? app && "instanceIds" in app ? "Leave out whoever is not on the notice." : "Leave out whoever is not under this effect." : filledIn.problem ?? ruled.problem)
    ?? (sending ? !playerMaySend(rules, intent) ? "Leave this answer to the GM." : undefined
      : open.length ? OPEN[open[0].kind] : hurt.length && !preview ? defenses.status === "failed" ? "Could not read the defenses." : "Checking defenses…"
      : outcomes.find(row => row?.issue)?.issue);

  /** What belongs to one Multiattack comes here one by one. */
  const further = (pick.kind === "creatureAction" || pick.kind === "creatureSpell") && takes === "action" && oneMultiattack(actor, [scale.name, ...spentOn(board, actor, takes)]);
  const { counter } = scale;
  const empty = counter && spendStatus(board, actor, counter.kind, counter.capacity).spent
    ? `${options.find(row => samePayer(row.payment, payment))?.label ?? "This"}: none left` : undefined;
  /** Only what is told. It is applied on the present turn or goes back. */
  const turn = board.roster && turnOccurrence(board.roster)?.id, sent = reviewing ? proposal.turn : undefined;
  const late = sent && sent.id !== turn ? [
    `Sent on ${sent.memberIds.length ? `${sent.memberIds.map(nameOf).join(" and ")}’s turn` : "a turn"}, which is over.`,
    actor.lastStart !== sent.start && `${nameOf(actor.instanceId)} has started a new turn since. This takes from that one.`,
  ].filter(Boolean).join(" ") : undefined;

  const edit = (patch: Partial<ActionDraft>) => { setProblem(undefined); targets.editUse({ ...use, refused: undefined, lost: undefined, ...patch }); };
  const editRows = (patch: (row: RowDraft) => Partial<RowDraft> | undefined) => edit({ rows: use.rows.map(row => ({ ...row, ...patch(row) })) });
  /** A type chosen for a multi-type roll must not override the new list after a swap. Keep the rolls. */
  const tick = (options: NonNullable<ActionDraft["options"]>) => {
    const before = stored.options ?? [];
    const swap = (picks: typeof options) => picks.find(row => row.swap)?.swap;
    const takes = (picks: typeof options) => castOptions?.choices.some(row => row.rule.takes && picks.some(pick => sameChoice(row.pick, pick)));
    const clear = <T extends { damageType?: string }>(values: Record<string, T>) =>
      Object.fromEntries(Object.entries(values).map(([key, entry]) => [key, { ...entry, damageType: undefined }]));
    const swapped = !sameJson(swap(before) ?? null, swap(options) ?? null);
    const selected = castOptions?.choices.filter(choice => options.some(pick => sameChoice(choice.pick, pick))).map(choice => markForChange(choice.rule.change));
    const rows = use.rows.flatMap(row => {
      if (row.step === rules.markStep && !selected?.includes("heightened")) return [];
      const removed = row.mark && !selected?.includes(row.mark);
      return [{ ...row, ...(removed && { mark: undefined, known: undefined }), ...(swapped && row.results && { results: clear(row.results) }) }];
    });
    edit({ options, rows, ...(takes(before) !== takes(options) && { spends: undefined }),
      ...(pins && { pins: { ...pins, castLevel: undefined } }),
      ...(swapped && { totals: clear(use.totals) }) });
  };
  /** A number the stat block leaves out. The saves rolled here are judged by the DC as it is now. */
  const give = (key: keyof GivenNumbers, text: string) => {
    const given = { ...use.given, [key]: text }, { dc } = givenOf(given).given ?? {};
    edit({ given, ...(key === "dc" && { rows: use.rows.map(row => row.rolled && rules.steps[row.step].test?.kind === "save" ? { ...row, outcome: saveOutcome(row.rolled.total, dcAt({ rules, dc }, row.step)) } : row) }) });
  };
  /** A place whose result brings back to life. Only there the GM can choose from the Grave. */
  const raises = (place: number) => isGm && raisesAt(use, place);
  /** Gives the board's choice to another place, which keeps its own targets. */
  const moveTo = (place: number | undefined, patch: Partial<ActionDraft> = {}) => {
    edit({ ...patch, active: place });
    if (place === undefined) targets.replace([]);
  };
  /** The same for a step or added result that is opened. With nobody of its own it starts with those already chosen, where they can be meant again. */
  const activate = (place: number, patch: Partial<ActionDraft> = {}) => {
    const next = { ...use, ...patch };
    if (targetsOf(next, place).length) return moveTo(place, patch);
    const step = rules.steps[place], earlier = use.active === undefined ? undefined : rules.steps[use.active];
    const ids = step && (earlier ? !startsWith(step, earlier) : isConditional(step)) ? [] : (use.active === undefined ? targets.ids : targetsOf(use, use.active)).filter(id => raisesAt(next, place) || !memberOf(id)?.inGrave);
    moveTo(place, { ...patch, ...(place < 0 ? { added: next.added.map((group, index) => addedSlot(index) === place ? { ...group, targets: ids } : group) }
      : { rows: [...next.rows, ...ids.map(target => ({ step: place, target }))] }) });
  };
  const placesOf = (added: ActionDraft["added"]) =>
    [...steps.filter(step => rules.steps[step].targets.who !== "self"), ...added.map((_, index) => addedSlot(index))];
  /** Another payment, or the same at its present level. The level is pinned anew. */
  const pay = (next: UsePayment) => edit({ payment: next, ...(pins && { pins: { ...pins, castLevel: undefined } }) });
  const removeAdded = (index: number) => {
    const added = use.added.filter((_, at) => at !== index), at = use.active === undefined || use.active >= 0 ? undefined : -1 - use.active;
    if (at === undefined || at < index) edit({ added });
    else moveTo(at > index ? addedSlot(at - 1) : placesOf(added).at(0), { added });
  };

  // As soon as it is shown the draft says what it was shown on, however it was opened.
  const settled = !draft.pending && shown.ok && targets.ready
    ? pinned(use, { rules, payment, castLevel: scale.castLevel, record: recordOf(source), replaces: endsHeld ? holds ?? null : undefined, boardAnswer, endsFor, basis: ruled.basis, from: filledIn }) : undefined;
  const { pinUse } = targets;
  // Written over the draft as it is held: `stored` is another object once extras were ticked or lost by themselves.
  useEffect(() => { if (settled && !sameJson(settled, draft.use)) pinUse(draft.use!, settled); });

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
    void targets.submit(async (_, version, key) => { await actions.combat.useAction(request, version, key); return true; }, { runId: run, useId: use.useId });
  };
  return {
    ...props, owner: bound?.owner, use, stored, isGm, reviewing, proposal, bound, refusal, scale, rules, steps, payment, options, focus, takes, late, itemPrice: sheet && (pick.kind === "item" || pick.kind === "itemSpell") ? itemPrice(sheet, pick) : undefined, spent: [empty, takes && !further ? spentText(board, actor, takes) : undefined, limit !== undefined && turnMember && isSpent(board, turnMember, limit) && `${limit} already used this turn`].filter(Boolean).join(" · ") || undefined, intent, notes, blocked, sending, open,
    extras, castOptions, tick, quickWarning, paidLevel, priced: !!scale.cost, price: price?.amount ? priceText(price) : undefined,
    /** One more comes last, so everything filled in keeps its place. It is free, so the payment stays too. */
    chooseExtra: ({ featureId, use: key, option }: UseExtra, next: Pick<UseExtra, "variant"> | undefined) => {
      const id = { featureId, use: key, option }, chosen = stored.with ?? [], at = chosen.findIndex(row => sameExtra(row, id));
      edit(at < 0 ? { with: [...chosen, { ...id, ...next }] } : next ? { with: chosen.with(at, { ...id, ...next }) } : withoutExtra(stored, at, main!, offered));
    },
    pending: !!draft.pending, choice: leaves.length ? choice : undefined,
    unmet: unique(unmet),
    left: effect && bound && lands ? leftNow().flatMap(variant => effectOf(bound, variant) ?? []) : [],
    ends: holds && (replacedHold(board, actor.instanceId)?.description
      ?? ([...unique(holds.applications.flatMap(({ id }) => board.effects!.applications.filter(held => held.id === id).map(held => shownSpellName(board.viewer, board.members, held)))),
        ...(holds.manual ? ["the current concentration"] : [])].join(" and "))),
    endsEarlier: lands && earlier.length > 0 ? `Ends your earlier ${[unique(earlier.map(app => shownSpellName(board.viewer, board.members, app))).join(" and "),
      isGm && unique(earlier.flatMap(app => app.recipients.map(row => nameOf(row.instanceId)))).join(", ")].filter(Boolean).join(" on ")}` : undefined,
    addedIndex: addedStep(rules),
    problem: problem ?? (refusedAt === undefined ? stored.refused : undefined), refusedAt, memberOf, nameOf, rowsAt, outcome, markOf, dealsOn, hitsOn, attackOn, attackAt, extrasFor, asksWeapon, isSpell, answerMoved, endsMoved, paymentIssue, holdMoved, raises, fits, limitOf: (step: number) => targetLimit(rules.steps[step], scale),
    mayMark: (row: RowDraft) => isGm || playerMaySend(rules, { ...intent, rows: [{ step: row.step, target: copyOf(actor), outcome: "landed" }] }),
    mayOverrule: (row: RowDraft, result: number) => isGm || playerMaySend(rules, { ...intent, rows: [{ step: row.step, target: copyOf(actor), results: [{ result, applies: true }] }] }),
    rulingOf: (row: RowDraft) => ruled.rowRuling(filledIn.rowDrafts.indexOf(row)),
    /** What one added result gives a target, and the ruling on it. */
    addedTo: (group: number, target: number) => {
      const index = filledIn.addedFrom.findIndex(entry => entry.group === group && entry.target === target);
      return index < 0 ? undefined : { ruling: ruled.addedRuling(index) };
    },
    waits, give, edit, editRows, activate, pay, removeAdded,
    confirmHold: () => edit({ pins: pins && { ...pins, replaces: undefined } }),
    submit: () => {
      if (draft.pending || blocked) return;
      if (!sending) return apply();
      void finish({ kind: "send", useId: use.useId, revision: proposal?.revision ?? 0, controllerRevision: actor.controllerRevision ?? 0, intent,
        turn: turn ? { id: turn, start: actor.lastStart } : null });
    },
    sendBack: () => proposal && void finish({ kind: "return", useId: proposal.useId, revision: proposal.revision,
      note: use.note?.trim() || "Check the action and send it again.", review: { ...answers, ...(typed && { typed }) } }),
    withdraw: () => proposal && void finish({ kind: "withdraw", useId: proposal.useId, revision: proposal.revision }),
  };
}

export type Form = ReturnType<typeof useForm>;
