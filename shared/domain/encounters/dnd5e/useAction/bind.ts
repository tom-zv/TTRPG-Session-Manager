import { changedRules, effectiveLevel } from "./spellOptions.js";
import { activeFeatures, chosenUse, heldUses, type HeldSheet, type HeldUse } from "./heldUses.js";
export { heldUses, type HeldUse } from "./heldUses.js";
import { slotPayers } from "../pcUseRestore.js";
import type { EffectPreset } from "../../../../DTO/effects/types.js";
import type { PcCastTerms } from "../../../../DTO/pcCatalog/types.js";
import type { PcCastingPayment, PcFeature, PcInventoryRowId, PcPoolView, PcSheet, PcSheetCommand, PcLentSpell, PcPoolId, PcSpellView } from "../../../../DTO/pcSheets/types.js";
import type { ActionUse } from "../../../dnd5e/actionUse.js";
import { castIssue, needsClassLevel, printedNeeds, slotText, type CastFromList, type FeatureUse, type UseCost } from "../../../dnd5e/featureUse.js";
import { leftPreset } from "../../../dnd5e/leftEffect.js";
import type { Spell } from "../../../dnd5e/spell.js";
import { canonicalJson, sameJson } from "../../../sameJson.js";
import { briefly, highest, castAt } from "../../../dnd5e/spellEffect.js";
import type { Amount, Growing, UseResult, UseRules, UseStep, UseTest } from "../../../dnd5e/useRules.js";
import { readActionChecks, readActionFacts, type ActionDamagePart } from "../actionFacts.js";
import type { ActiveUse, EffectApplication, UseOwner } from "../combat/effectsState.js";
import { endsWithMore } from "../combat/followUps.js";
import { timingSpends, type TurnKind } from "../combat/turnSpends.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { markCopy } from "../pcRangerMark.js";
import { castCandidates } from "../pcCastCandidates.js";
import { castTiming } from "../pcConcentration.js";
import { optionTerms, castTermsOf, castTermsText, pcCastTiming } from "../pcCastingTime.js";
import { pcFeaturePrint, type PcFeaturePrint } from "../pcFeatureValues.js";
import { sheetNumber, spellAttackId } from "../pcHits.js";
import { calculatePcSheetPreview, previewPcSheetCommand } from "../pcResources.js";
import { LENT, lend, withLentSpell } from "../pcLentSpell.js";
import { linkedPayer } from "../pcSpellGrants.js";
import { answeredEffect, askedNumbers, heldEffect, plainAmount, type HolderNumbers, type UseScale } from "./amounts.js";
import { PC_LIMITS } from "../pcSheet.js";
import { bindCreatureSpell, type AskedNumber, type SpellCreature, type UseCounter } from "./creatureSpells.js";
import { carriedSpell, carriedUses, castCommandOf } from "./itemUses.js";
import type { SelectedOption } from "./castOptions.js";
import { priceOf } from "./price.js";
import { laterMoments, ownSteps, partOf, resolveUse, stepsOf, type ExtraPart, type ResolvedStep, type WholeRules } from "./resolve.js";
import type { UseExtra, UseIntent, UsePayment, UseSource } from "./types.js";

/** What a use rests on: the rules to fill in, the numbers they grow with, and what it takes from the sheet. */
export interface BoundUse extends UseScale {
  name: string;
  /** With every number that the slot or the feature's card decides filled in, and the extras chosen with it. */
  rules: WholeRules;
  /** Absent for a sheet's copy of a spell that the Compendium does not have. */
  owner?: UseOwner;
  /** Made from a stat block. */
  byCreature?: true;
  /** Of the whole use. A creature's prints one for each save instead, which stands on the step. */
  dc?: number;
  attack?: number;
  /** How much of `attack` comes from what changes attacks. Absent where nobody noted it. */
  attackAdds?: number;
  /** The spell on the sheet that it was made with, which the character can have twice. */
  attackOf?: string;
  /** Whether this use starts concentration. A later step never does. */
  concentration: boolean;
  /** Whether it ends the concentration its user holds, without starting another. */
  endsConcentration?: true;
  /** A minute without concentration by the terms of its grant. Made again, it ends the one before. */
  brief?: true;
  /** For replacement and history only. The locked grant can know this even if the viewer cannot. */
  briefSpellId?: number;
  /** What its user has one of at a time. Once it leaves its effect, the one before ends. */
  single?: string;
  /** Null when nothing is taken: a creature's action, a later step, or one marked before. */
  command: PcSheetCommand | null;
  /** The spell that `command` casts where the sheet does not have it. */
  lent?: PcLentSpell;
  /** What it takes of a turn, as printed. Null for a longer casting, one whose time is unknown, and one marked before. */
  spends: TurnKind | null;
  /** The name it is remembered by where a turn allows it once. Absent for one marked before. */
  limit?: string;
  /** The cast spends a spell slot, of which the character's rules allow one a turn. */
  turnSlot?: true;
  options?: SelectedOption[];
  heightened?: number[];
  /** The slot paid where the spell takes effect at a different level. */
  paidLevel?: number;
  /** What a creature's spell marks as used on the board. Absent for one that costs nothing, or that was marked before. */
  counter?: UseCounter;
  /** The numbers that the stat block leaves out, to be typed. */
  asks?: AskedNumber[];
  /** What was rolled or decided at the table and its effect rests on, in words. Each may stay empty. */
  asksFor?: string[];
  /** What the stat block adds to the spell, as words. */
  remark?: string;
  /** Where its price follows from what is entered. `priceOf` works it out, here and for the form. */
  cost?: UseCost;
}

export type Binding = { ok: true; use: BoundUse } | { ok: false; message: string };
type Source<K extends UseSource["kind"]> = Extract<UseSource, { kind: K }>;

const refuse = (message: string) => ({ ok: false, message }) as const;
const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });

/** The use with the numbers that the table typed for its effects, and what of them it asks for. */
function answered(bound: Binding, { typed = {} }: UseIntent): Binding {
  if (!bound.ok) return bound;
  const { rules } = bound.use, { effect, extras } = rules;
  const asksFor = [...new Set([effect, ...(extras ?? []).map(part => part.effect)].flatMap(askedNumbers))];
  return !asksFor.length ? bound : { ok: true, use: { ...bound.use, asksFor, rules: { ...rules,
    ...(effect && { effect: answeredEffect(effect, typed) }),
    ...(extras && { extras: extras.map(part => part.effect ? { ...part, effect: answeredEffect(part.effect, typed) } : part) }) } } };
}

const PARTED = "parted" as PcInventoryRowId;

/**
 * Asks the sheet itself. For one marked before that is a rehearsal on a copy with every counter and item full, so whatever the use costs can be paid again. Nothing is written, so a copy that parts from its stack needs no ID of its own.
 */
function askSheet(sheet: PcSheet, command: PcSheetCommand, marked = false, spell?: Spell | null) {
  const rules = spell !== undefined ? { spell, ...(spell && { printed: spell }) } : undefined;
  if (!marked) return previewPcSheetCommand(sheet, command, rules, PARTED);
  const items = sheet.inventory.items.map(row => row.chargeRoll ? { ...row, copy: { ...row.copy, charges: { current: PC_LIMITS.charges, max: PC_LIMITS.charges } } }
    : row.copy?.charges ? { ...row, copy: { ...row.copy, charges: undefined } } : row);
  return previewPcSheetCommand({ ...sheet, play: { ...sheet.play, spent: {} }, inventory: { ...sheet.inventory, items } }, command, rules, PARTED);
}

/** Why the sheet does not take a payment, in its own words. */
const refusedBy = (result: ReturnType<typeof askSheet>, otherwise: string) =>
  refuse((result.ok ? undefined : result.issue.kind === "conflict" ? result.issue.message : result.issue.issues[0]?.message) ?? otherwise);

const poolOf = (sheet: PcSheet, payment: PcCastingPayment) =>
  "poolId" in payment ? sheet.calculated.pools.find(pool => pool.id === payment.poolId) : undefined;
const castCommand = (sheet: PcSheet, { sourceId, id }: PcSpellView, casting: PcCastingPayment) =>
  ({ kind: "cast", sourceId, spellId: id, payment: casting, expected: expected(sheet) }) as const;

export interface PaymentOption {
  casting: PcCastingPayment;
  label: string;
  castLevel: number;
  /** False when only an earlier use can have been paid this way. */
  available: boolean;
  current?: number;
  capacity?: number;
}

/** What the sheet's own Cast offers for this spell, spent counters included. */
export function paymentOptions(sheet: PcSheet, spell: PcSpellView): PaymentOption[] {
  return castCandidates(sheet, spell).flatMap(({ payment: casting, label }): PaymentOption[] => {
    const pool = poolOf(sheet, casting);
    const now = askSheet(sheet, castCommand(sheet, spell, casting));
    const result = now.ok ? now : askSheet(sheet, castCommand(sheet, spell, casting), true);
    if (!result.ok || !result.cast) return [];
    return [{ casting, label, castLevel: result.cast.castLevel, available: now.ok,
      ...(pool && { current: pool.current, capacity: pool.capacity }) }];
  });
}

/** What the payment takes from the sheet and the level it casts at. The sheet's own command decides both. */
function pay(sheet: PcSheet, spell: PcSpellView, payment: UsePayment, options?: Source<"spell">["with"], printed?: Spell) {
  if (payment.kind !== "cast") return refuse("Choose what pays for this spell.");
  const { casting, hitDice, artificer, marked } = payment;
  // One marked before needs no focus in hand now.
  const command: PcSheetCommand = { ...castCommand(sheet, spell, casting), ...(options && { options }), ...(hitDice && { hitDice }), ...(artificer && !marked && { artificer }) };
  const result = askSheet(sheet, command, marked, printed ?? null);
  if (result.ok && result.cast) return { ok: true, casting, options: result.cast.options, turnSlot: result.turnSlot, castLevel: result.cast.castLevel, command: marked ? null : command } as const;
  const pool = poolOf(sheet, casting);
  if (pool && !marked && pool.current < 1) {
    // The sheet's own words are about any counter. Here it is one person's slot.
    const past = askSheet(sheet, command, true, printed ?? null);
    return refuse(`${sheet.entity.name} has no ${casting.kind === "slot" && past.ok && past.cast ? `level ${past.cast.castLevel} slot` : `use of ${pool.label}`} left.`);
  }
  return refusedBy(result, "The sheet refuses this cast.");
}

/** How much of a spell's attack on the sheet comes from what changes attacks, dice aside. */
export const attackAddsOf = ({ attackCard }: Pick<PcSpellView, "attackCard">) => (attackCard?.counts ?? []).reduce((sum, { amount }) => sum + (typeof amount === "number" ? amount : 0), 0);

/**
 * A spell's rules as the terms of its cast leave them. The spell and its slot decide about concentration, never the part that
 * one target gets. `sustained`: whether a copy without a Compendium spell takes it.
 */
function onTerms(known: ReturnType<typeof spellUse> | undefined, terms: PcCastTerms | undefined, sustained: boolean): Pick<BoundUse, "rules" | "owner" | "concentration" | "brief"> {
  const { owner, rules = { steps: [] } } = known ?? {}, text = castTermsText(terms);
  const concentration = !terms?.brief && (owner ? owner.concentration : sustained), note = [rules.note, text].filter(Boolean).join(" ");
  const lasting = terms?.brief ? briefly(rules, terms.brief) : rules;
  return { rules: { ...terms?.highest ? highest(lasting) : lasting, ...(note && { note }) }, ...(owner && { owner: { ...owner, concentration } }), concentration,
    ...(terms?.brief === true && { brief: true }) };
}

function bindSpell(sheet: PcSheet, source: Source<"spell">, { payment, rows }: UseIntent, spell: Spell | null): Binding {
  const [copy, other] = sheet.calculated.spells.filter(entry => entry.sourceId === source.sourceId && entry.id === source.entryId);
  if (!copy || other) return refuse("This spell is no longer on the sheet.");
  if (markCopy(sheet.huntersMarks, { sourceId: copy.sourceId, spellId: copy.id })) return refuse("Use Cast on the encounter sheet to choose a quarry or say it is off the board.");
  if (source.spell && (copy.spellId !== source.spell.id || spell?.id !== source.spell.id || spell.revision !== source.spell.revision)) {
    return refuse("This spell changed in the Compendium. Open it again.");
  }
  const printed = source.spell && spell ? spell : undefined;
  const paid = pay(sheet, copy, payment, source.with, printed);
  if (!paid.ok) return paid;
  const { casting, castLevel, command, turnSlot, options } = paid;
  const timing = optionTerms(copy, { payment: casting, castLevel }, options, { printed });
  const effective = effectiveLevel(printed, castLevel, options);
  const terms = castTermsOf(copy, casting, timing), limit = options?.find(choice => choice.limit)?.limit;
  const heightened = options?.some(row => row.rule.change === "heightened")
    ? [...new Set(rows.filter(row => row.mark === "heightened").map(row => row.target.instanceId))] : [];
  const cast = onTerms(printed && spellUse(printed, effective), terms, !!copy.details?.concentration);
  return { ok: true, use: {
    ...(cast.brief && copy.spellId !== undefined && { briefSpellId: copy.spellId }),
    name: copy.name, command, ...cast, rules: changedRules(cast.rules, options, sheet.calculated.abilities.cha.modifier, printed, effective),
    ...(heightened.length && { heightened }),
    level: copy.level, castLevel: effective, ...(effective !== castLevel && { paidLevel: castLevel }), characterLevel: sheet.calculated.level, modifier: copy.abilityModifier ?? 0, dc: copy.dc, attack: copy.attack,
    ...(copy.attack !== undefined && { attackAdds: attackAddsOf(copy), attackOf: spellAttackId(copy.sourceId, copy.id) }),
    spends: command && pcCastTiming(copy, { payment: casting, castLevel }, timing).spends,
    ...(options && { options }), ...(command && limit && { limit }),
    ...(command && turnSlot && { turnSlot }),
  } };
}

/** A spell as the owner of a use at this level, and its rules as that slot casts them. */
export function spellUse(spell: Spell, castLevel = spell.level): { owner: UseOwner; rules: UseRules } {
  const { id, revision, name, source, origin, school } = spell;
  const { rules, concentration } = castAt(spell, castLevel);
  return { owner: { kind: "spell", id, revision, name, source, origin, school, concentration }, rules };
}

/** A catalog option as the viewer reads it, for its uses. */
export interface UsesOption {
  id: number;
  revision: number;
  uses?: FeatureUse[];
}

/** What can be chosen by itself, each with the feature whose earlier version it takes the place of. */
export function offeredUses(sheet: HeldSheet): (HeldUse & { inPlaceOf?: PcFeature })[] {
  return heldUses(sheet).filter(({ use }) => !use.onCast && use.with === undefined).map(held => {
    const earlier = held.use.replaces === undefined ? undefined : activeFeatures(sheet.build).find((feature, _, active) => {
      const id = feature.source.catalogId;
      return feature.classId === held.feature.classId && id !== undefined && !!sheet.featureCatalog?.[id]?.uses?.some(use => use.key === held.use.replaces && chosenUse(active, feature, use));
    });
    return earlier ? { ...held, inPlaceOf: earlier } : held;
  });
}

/** What a better version is also known as, for the extras of the one that it replaces. */
const keysOf = ({ key, replaces }: FeatureUse) => [key, ...replaces === undefined ? [] : [replaces]];
const isExtraOf = (extra: Pick<HeldUse, "feature" | "use">, main: Pick<HeldUse, "feature" | "use">) =>
  extra.use.with !== undefined && keysOf(main.use).includes(extra.use.with) && extra.feature.classId === main.feature.classId;
/** The extras that can be chosen with a use. */
export const extrasOf = (sheet: HeldSheet, main: Pick<HeldUse, "feature" | "use">) => heldUses(sheet).filter(held => isExtraOf(held, main));

/** The die beside an effect's name: "d8", or in full "2d6+3". */
const diceText = ({ count, faces, plus }: NonNullable<PcFeaturePrint["dice"]>) => !count ? String(plus) : `${count > 1 || plus ? count : ""}d${faces}${plus > 0 ? `+${plus}` : plus || ""}`;

/** What a slot of this level makes of an amount that grows with it. The lowest slot gives the base. */
function atSlot({ dice, flat, ...amount }: Amount, slot = 1): Amount {
  const full = ({ base, perLevel = 0, most = Infinity }: Growing) => ({ base: Math.min(most, base + perLevel * (slot - 1)) });
  return { ...amount, ...(dice && { dice: { sides: dice.sides, ...(dice.orSides && { orSides: dice.orSides }), ...full(dice) } }), ...(flat && { flat: full(flat) }) };
}

/** The rules with every number of the card, its holder and the slot that pays filled in. A later step keeps those of the use. */
const withNumbers = ({ steps, effect, note }: FeatureUse, numbers: HolderNumbers, slot?: number): UseRules => ({
  ...(effect && { effect: heldEffect(effect, numbers) }), ...(note !== undefined && { note }),
  steps: steps.map(step => ({ ...step, results: step.results.map(result =>
    "amount" in result && typeof result.amount === "object" ? { ...result, amount: plainAmount(atSlot(result.amount, slot), numbers) } : result) })),
});

/** The feature's own counter that a use takes from. A better version is paid as the one that it replaces, whose feature brought the counter. */
export function counterOf(sheet: PcSheet, { feature, use: { cost, replaces } }: Pick<HeldUse, "feature" | "use">): PcPoolView | undefined {
  if (!cost) return undefined;
  const own = linkedPayer(sheet, feature, cost.pool);
  if (own || replaces === undefined) return own;
  const [payer, ...others] = sheet.build.features.flatMap(other => other.classId === feature.classId && linkedPayer(sheet, other, cost.pool) || []);
  return others.every(({ id }) => id === payer.id) ? payer : undefined;
}

/** Whether this has enough left for the fixed price of a use: one of a slot, or as many of its counter as it says. */
const paysNow = ({ cost }: FeatureUse, pool: PcPoolView) => pool.unlimited || pool.current >= (pool.slotLevel ? 1 : cost?.amount ?? 1);

/** What can be named to pay for a use, spent ones too. Where a counter and a slot are both taken that is the slot.
 * Where either pays, no slot can be named while the counter still pays. */
export function payersOf(sheet: PcSheet, held: Pick<HeldUse, "feature" | "use">): PcPoolView[] {
  const { cost, slot } = held.use, counter = counterOf(sheet, held), own = counter ? [counter] : [];
  if (!slot || cost && !counter || slot.either && counter && paysNow(held.use, counter)) return own;
  return [...slot.either ? own : [], ...slotPayers(slot, sheet.calculated.pools).filter(({ capacity, current }) => capacity || current)];
}

/** What stands first: the lowest one that has something left. */
export function payerOf(sheet: PcSheet, held: Pick<HeldUse, "feature" | "use">): PcPoolView | undefined {
  const payers = payersOf(sheet, held);
  return payers.find(pool => paysNow(held.use, pool)) ?? payers.at(0);
}

/** The counter that goes with the slot, where a use takes both, how much of it and whether that is there. */
export function besideSlot(sheet: PcSheet, held: Pick<HeldUse, "feature" | "use">) {
  const { slot, cost } = held.use, pool = slot && !slot.either ? counterOf(sheet, held) : undefined;
  return pool && { pool, amount: cost?.amount ?? 1, enough: paysNow(held.use, pool) };
}

/** A use as the sheet and the Compendium have it now, with the numbers of its card, or why it cannot be made. */
function readUse(sheet: PcSheet, { featureId, use: key, option: read }: Omit<UseExtra, "variant">, options: readonly UsesOption[], payment?: UsePayment) {
  const { build, calculated } = sheet;
  const active = activeFeatures(build);
  const feature = active.find(entry => entry.id === featureId);
  if (!feature || feature.source.catalogId !== read.id) return refuse("This feature is no longer on the sheet.");
  const use = options.find(({ id, revision }) => id === read.id && revision === read.revision)?.uses?.find(entry => entry.key === key);
  if (!use) return refuse("This feature changed in the Compendium. Open it again.");
  if (!chosenUse(active, feature, use)) return refuse("This option is no longer selected on the feature.");
  const print = pcFeaturePrint(feature, build, calculated), needs = printedNeeds(use);
  if ((["dice", "dc", "attack"] as const).some(kind => needs[kind] && print[kind] === undefined)) return refuse(`The sheet shows no number for ${use.name}. Update the feature on the sheet, or choose the class it follows.`);
  const classLevel = build.classes.find(({ id }) => id === feature.classId)?.level;
  if (classLevel === undefined && needsClassLevel(use)) return refuse(`${use.name} goes by the level of a class. Choose the class it follows on the sheet.`);
  const number: HolderNumbers["number"] = of => of === "classLevel" ? classLevel : sheetNumber(calculated)(of);
  const shown = use.effect?.shows && print.dice ? ` ${diceText(print.dice)}` : "";
  const owner: UseOwner = { kind: "feature", ...read, key, name: `${use.name}${shown}`, concentration: !!use.concentration };
  const payer = payment?.kind === "pool" && use.slot ? payersOf(sheet, { feature, use }).find(({ id }) => id === payment.poolId) : undefined;
  return { ok: true, feature, use, print, needs, owner, slotLevel: payer?.slotLevel, rules: withNumbers(use, { dice: print.dice, number, classId: feature.classId }, payer?.slotLevel) } as const;
}

/** A form already authorized and paid for by the cast. Freeze its rules on this effect for the later steps. */
export function castForm(sheet: PcSheet, feature: PcFeature, option: UsesOption, cast: NonNullable<FeatureUse["onCast"]>) {
  const use = option.uses?.find(row => row.onCast === cast);
  if (!use) return;
  const main = readUse(sheet, { featureId: feature.id, use: use.key, option: { id: option.id, revision: option.revision } }, [option]);
  if (!main.ok) return;
  const preset = effectOf(main);
  const active = activeUse({ owner: main.owner, name: use.name, rules: main.rules, command: null, spends: null,
    level: 0, castLevel: 0, characterLevel: sheet.calculated.level, modifier: 0, concentration: false });
  return preset && active && { preset, active };
}

/** A spell that is not on the sheet, as the class with this feature would cast it: with its ability and all that changes its DC and its attack. */
export function lentSpell(sheet: PcSheet, { classId }: Pick<PcFeature, "classId">, spell: Spell): PcSpellView | undefined {
  return classId && calculatePcSheetPreview(withLentSpell({ ...sheet, lent: lend(classId, spell) })).spells.find(row => row.sourceId === LENT.sourceId && row.id === LENT.spellId);
}

/** The list that a use which casts a spell chooses from: that of the class with the feature. */
export const castListOf = ({ build }: Pick<PcSheet, "build">, { classId }: Pick<PcFeature, "classId">) => build.classes.find(({ id }) => id === classId)?.origin?.catalogId;

/** What the chosen spell makes of a use that casts one. Its limits are judged here, for the form and for the server. */
function castChosen(sheet: PcSheet, { feature, use }: Pick<HeldUse, "feature" | "use">, casts: CastFromList, chosen: Source<"feature">["spell"], { spell, lists = [] }: UseRecords) {
  if (!chosen) return refuse(`Choose the spell that ${use.name} casts.`);
  if (!spell || spell.id !== chosen.id || spell.revision !== chosen.revision) return refuse("This spell changed in the Compendium. Open it again.");
  const list = castListOf(sheet, feature), issue = castIssue(casts, spell, list !== undefined && lists.includes(list));
  if (issue) return refuse(issue);
  const copy = lentSpell(sheet, feature, spell);
  if (!copy) return refuse(`${use.name} goes by a class. Choose the class it follows on the sheet.`);
  const takes = use.timing === "action" || use.timing === "bonus action" ? use.timing : undefined, terms = { ...casts.terms, ...(takes && { takes }) }, known = onTerms(spellUse(spell), terms, false);
  const note = [known.rules.note, use.note].filter(Boolean).join(" ");
  return { ok: true, lend: (poolId?: PcPoolId) => lend(feature.classId!, spell, terms, poolId), cast: { ...known, rules: { ...known.rules, ...(note && { note }) }, name: spell.name, level: spell.level, castLevel: spell.level,
    modifier: copy.abilityModifier ?? 0, dc: copy.dc, attack: copy.attack, ...(copy.attack !== undefined && { attackAdds: attackAddsOf(copy) }) } } as const;
}

function bindFeature(sheet: PcSheet, source: Source<"feature">, intent: UseIntent, records: UseRecords): Binding {
  const { options = [] } = records, { payment } = intent, { with: picked = [] } = source;
  const main = readUse(sheet, source, options, payment);
  if (!main.ok) return main;
  const { use, print, owner } = main;
  if (use.onCast) return refuse(use.onCast === "huntersMark" ? "Choose this form when casting Hunter’s Mark on the encounter sheet." : "Choose this option when casting a spell.");
  if (use.with !== undefined) return refuse(`${use.name} goes with another use. Choose it there.`);
  if (!use.casts && source.spell) return refuse(`${use.name} casts no spell.`);
  const chosen = use.casts && castChosen(sheet, main, use.casts, source.spell, records);
  if (chosen && !chosen.ok) return chosen;
  const rules: WholeRules = { ...chosen ? chosen.cast.rules : main.rules, ...(use.cost?.per?.hp && { paidByContent: true }) }, parts: ExtraPart[] = [];
  const numbers = { dc: print.dc, attack: print.attack };
  for (const pick of picked) {
    const extra = readUse(sheet, pick, options);
    if (!extra.ok) return extra;
    if (!isExtraOf(extra, main) || parts.some(part => part.owner.id === extra.owner.id && part.name === extra.use.name)) return refuse(`${extra.use.name} does not go with ${use.name}. Open it again.`);
    // One DC and one attack bonus are reviewed for the whole use.
    for (const kind of ["dc", "attack"] as const) {
      if (!extra.needs[kind]) continue;
      if (main.needs[kind] && numbers[kind] !== extra.print[kind]) return refuse(`${extra.use.name} has another ${kind === "dc" ? "DC" : "attack bonus"} than ${use.name}. Record it on its own.`);
      numbers[kind] = extra.print[kind];
    }
    parts.push({ name: extra.use.name, first: rules.steps.length, owner: extra.owner, ...(extra.rules.effect && { effect: extra.rules.effect }), ...(pick.variant !== undefined && { variant: pick.variant }) });
    rules.steps = [...rules.steps, ...extra.rules.steps];
    if (extra.rules.note) rules.note = [rules.note, `${extra.use.name}: ${extra.rules.note}`].filter(Boolean).join(" ");
  }
  if (parts.length) rules.extras = parts;

  const marked = "marked" in payment && !!payment.marked;
  let command: PcSheetCommand | null = null, pays: PcPoolId | undefined;
  if (use.cost || use.slot) {
    const payers = payersOf(sheet, main), pool = payment.kind === "pool" ? payers.find(({ id }) => id === payment.poolId) : undefined;
    if (!payers.length) return refuse(use.slot ? `${sheet.entity.name} has nothing that pays for ${use.name}. It takes ${slotText(use.slot)}.` : `No counter on the sheet pays for ${use.name}.`);
    if (!pool) return refuse(payers.length > 1 ? `Choose what pays for ${use.name}.` : `Choose ${payers[0].label} to pay for this.`);
    const beside = besideSlot(sheet, main);
    const resolved = resolveUse(rules, intent);
    pays = pool.id;
    const { amount } = main.slotLevel || !use.cost ? { amount: 1 } : priceOf(use.cost, resolved.ok ? resolved.steps.filter(({ step }) => step < ownSteps(rules)) : []);
    if (amount) {
      const spend = { kind: "spendPool", poolId: pool.id, amount, ...(beside && { also: { poolId: beside.pool.id, amount: beside.amount } }), expected: expected(sheet) } as const;
      const short = marked ? undefined : beside && !beside.enough ? beside : !pool.unlimited && pool.current < amount ? { pool, amount } : undefined;
      if (short) {
        const { label, current, slotLevel } = short.pool;
        return refuse(current ? `${use.name} takes ${short.amount} of ${label}, and ${sheet.entity.name} has ${current}.` : `${sheet.entity.name} has no ${slotLevel ? `level ${slotLevel} slot` : `use of ${label}`} left.`);
      }
      const result = chosen ? undefined : askSheet(sheet, spend, marked);
      if (result && !result.ok) return refuse(result.issue.kind === "conflict" ? result.issue.message : "The sheet refuses this use.");
      command = marked ? null : spend;
    } else if (!marked && !pool.unlimited && !pool.current) return refuse(`${sheet.entity.name} has no use of ${pool.label} left.`);
  } else if (payment.kind !== "none") return refuse(`${use.name} costs nothing.`);
  // The same question as for a spell on the sheet, with the feature's counter as its free use.
  const lent = chosen?.lend(pays);
  let spends = timingSpends(use.timing);
  if (lent) {
    const cast: PcSheetCommand = { kind: "cast", ...LENT, payment: pays ? { kind: "freeUse", poolId: pays } : { kind: "atWill" }, expected: expected(sheet) };
    const result = askSheet({ ...sheet, lent }, cast, marked);
    if (!result.ok) return refusedBy(result, "The sheet refuses this cast.");
    spends = result.spends ?? null;
    command = marked ? null : cast;
  }
  return { ok: true, use: {
    name: use.name, rules, command, ...numbers, owner, ...(lent && { lent }),
    level: 0, castLevel: main.slotLevel ?? 0, characterLevel: sheet.calculated.level, modifier: 0, concentration: owner.concentration,
    spends: marked ? null : spends, ...(use.endsConcentration && { endsConcentration: true }), ...(use.single !== undefined && { single: use.single }),
    ...(use.limit && !marked && { limit: use.limitName ?? use.name }), ...(use.cost?.per && { cost: use.cost }),
    ...(chosen && { ...chosen.cast, rules }),
  } };
}

/** A use of something carried, paid with its charges or with one of it. */
function bindItem(sheet: PcSheet, { rowId, use: key, item: read }: Source<"item">, { payment }: UseIntent): Binding {
  const held = carriedUses(sheet).find(({ row, use }) => row.rowId === rowId && use.key === key);
  if (!held) return refuse("Nothing carried offers this now.");
  const { use, use: { name, steps, effect, note, cost, timing, limit, dc, attack }, item, title } = held, concentration = !!use.concentration;
  if (!sameJson(item, read)) return refuse("This item changed in the Compendium. Open it again.");
  const needs = printedNeeds(use);
  if (needs.dc && dc === undefined || needs.attack && attack === undefined) return refuse(`The item has no ${needs.dc && dc === undefined ? "save DC" : "attack bonus"} for ${name}. Enter it in the Compendium.`);
  const marked = "marked" in payment && !!payment.marked;
  let command: PcSheetCommand | null = null;
  if (payment.kind !== (cost ? "item" : "none")) return refuse(cost ? `${name} is paid with the item.` : `${name} costs nothing.`);
  if (cost) {
    const pays: PcSheetCommand = cost.one ? { kind: "consumeItem", rowId, amount: 1, used: true, expected: { inventory: sheet.revisions.inventory } }
      : { kind: "spendCharge", rowId, amount: cost.charges, expected: { inventory: sheet.revisions.inventory } };
    const result = askSheet(sheet, pays, marked);
    if (!result.ok) return refusedBy(result, "The sheet refuses this use.");
    if (!marked) command = pays;
  }
  return { ok: true, use: {
    name: title, rules: { steps, ...(effect && { effect }), ...(note !== undefined && { note }) }, command, dc, attack,
    owner: { kind: "item", id: 0, revision: 0, ...(item && (item.family ?? { id: item.id, revision: item.revision })), key, name: title, concentration }, concentration,
    level: 0, castLevel: 0, characterLevel: sheet.calculated.level, modifier: 0,
    spends: marked ? null : timingSpends(timing), ...(limit && !marked && { limit: title }),
  } };
}

/** A spell that something carried casts: the spell's own rules, at the item's level and price and with its numbers. */
function bindItemSpell(sheet: PcSheet, source: Source<"itemSpell">, { payment }: UseIntent, spell: Spell | null): Binding {
  const held = carriedSpell(sheet, source);
  if (!held) return refuse("The item no longer offers this spell at this cost.");
  const { spell: copy, item, dc, attack, modifier, direct } = held;
  if (!sameJson(item, source.item)) return refuse("This item changed in the Compendium. Open it again.");
  const named = spell && (copy.spellId === undefined ? spell.name.toLowerCase() === copy.name.toLowerCase() : spell.id === copy.spellId);
  if (source.spell && (!named || spell.id !== source.spell.id || spell.revision !== source.spell.revision)) return refuse("This spell changed in the Compendium. Open it again.");
  if (payment.kind !== "item") return refuse(`${copy.name} is paid with the item.`);
  const command = castCommandOf(sheet, source), result = askSheet(sheet, command, !!payment.marked);
  if (!result.ok) return refusedBy(result, "The sheet refuses this cast.");
  const printed = source.spell && spell ? spell : undefined, castLevel = copy.level ?? printed?.level ?? 0, known = printed && spellUse(printed, castLevel);
  const concentration = !!known?.owner.concentration && !direct && !copy.noConcentration;
  const note = [known?.rules.note, copy.note].filter(Boolean).join(" ");
  return { ok: true, use: {
    name: printed?.name ?? copy.name, rules: { steps: [], ...known?.rules, ...(note && { note }) }, ...(known && { owner: { ...known.owner, concentration } }),
    command: payment.marked ? null : command,
    level: printed?.level ?? castLevel, castLevel, characterLevel: sheet.calculated.level, modifier, dc, attack, concentration,
    spends: payment.marked ? null : direct ? direct === "etherealArmor" ? "action" : null : castTiming(sheet, command, { printed })?.spends ?? null,
  } };
}

/** Why a use whose price follows from what is entered cannot be made yet. */
export const unpricedIssue = ({ cost, rules }: BoundUse, steps: readonly ResolvedStep[]) =>
  cost && !priceOf(cost, steps.filter(({ step }) => step < ownSteps(rules))).amount
    ? `Enter ${[cost.per?.hp && "the Hit Points", cost.per?.condition && "a condition to end"].filter(Boolean).join(" or ")}.` : undefined;

/** The dice as printed, `2d6+4`, or the flat number. */
function printedAmount({ dice, average = 0 }: ActionDamagePart) {
  const [, count, sides, flat = "0"] = /^(\d+)d(\d+)([+-]\d+)?$/.exec(dice ?? "") ?? [];
  if (!count) return { flat: { base: average } };
  return { dice: { base: Number(count), sides: Number(sides) }, ...(Number(flat) > 0 && { flat: { base: Number(flat) } }) };
}

export type UseCreature = Pick<DnD5eEntityDetails, "templateId" | "name" | "role" | "actions" | "traits">;
/** One row of a stat block that can be used. */
export type UsableRow = { name: string; description: string; use?: ActionUse };

type Printed = UseStep & { test: UseTest };
const FNV = { start: 0x811c9dc5, prime: 0x01000193 };
/** Which version of a row a form was filled from: a number from all that decides its use. A stat block has no revision for it. */
export function rowState({ description, use }: UsableRow): number {
  let hash = FNV.start;
  for (const char of canonicalJson([description, use ?? null])) hash = Math.imul(hash ^ char.codePointAt(0)!, FNV.prime);
  return hash >>> 0;
}

/** The save DC a step is rolled against and its effect is left with. */
export const dcAt = ({ rules, dc }: Pick<BoundUse, "rules" | "dc">, step: number) => rules.steps.at(step)?.dc ?? dc;

const sameTest = (one: UseTest, other: UseTest) => one.kind === other.kind && (one.kind !== "save" || other.kind !== "save" || one.ability === other.ability);

/** The attack and the saves a stat block prints, each with the damage that can be read from it. */
function printedSteps({ name, description }: UsableRow): { attack?: number; steps: Printed[] } {
  const { attack, hit, saves } = readActionFacts({ name, text: description });
  const damage = (parts: readonly ActionDamagePart[], half?: true) => parts.map((part): UseResult =>
    ({ on: "landed", kind: "damage", damageTypes: [part.type], amount: printedAmount(part), ...(half && { half }) }));
  return { attack: attack?.bonus, steps: [
    ...(attack ? [{ targets: { who: "creatures", count: { base: 1 } } as const, test: { kind: "attack", reach: /\branged\b/i.test(description) ? "ranged" : "melee" } as const, results: damage(hit?.parts ?? []) }] : []),
    ...readActionChecks(description).map(({ ability, dc, span }) => {
      const save = saves.find(row => row.span.start === span.start);
      return { targets: { who: "creatures", count: null } as const, test: { kind: "save", ability } as const, ...(dc !== undefined && { dc }),
        results: save ? damage(save.damage.parts, save.onSuccess === "half" ? true : undefined) : [] };
    }),
  ] };
}

/**
 * What an action does: the attack and damage its text prints, together with what it leaves. A step of `use` goes on the first
 * printed one with the same test that no step before it took, and any other stands alone. What the text prints and nobody
 * reviewed is an added result. Each step keeps the DC of its own save. A save that is only repeated, by those under the
 * effect or at the end of their turns, is the printed one of that ability. Without a number the table marks it.
 */
export function creatureRules(action: UsableRow): Pick<BoundUse, "rules" | "attack"> {
  const { attack, steps: printed } = printedSteps(action), { steps: left = [], effect, note } = action.use ?? {};
  const taken = new Set<Printed>();
  const printedDc = (ability: string) => {
    const all = new Set(printed.flatMap(({ test, dc }) => test.kind === "save" && test.ability === ability ? [dc] : []));
    return all.size === 1 ? [...all][0] : undefined;
  };
  const repeatedDc = ({ targets, test, results }: UseStep) => {
    if (test?.kind === "save") return targets.who === "affected" ? printedDc(test.ability) : undefined;
    const ability = results.flatMap(result => result.kind === "effect" ? savesOf(effect, result.variant) : []).find(({ dc }) => dc.kind === "sourceDC")?.ability;
    return ability && printedDc(ability);
  };
  const joined = left.map((step): UseStep => {
    const found = step.test && printed.find(row => !taken.has(row) && sameTest(row.test, step.test!));
    const dc = found && step.test?.kind === "save" ? found.dc : repeatedDc(step), known = dc !== undefined && { dc };
    if (!found) return { ...step, ...known };
    taken.add(found);
    // A step with damage of its own says it in place of the text. One with a condition does so for the same damage, and is more beside any other.
    const own = step.results.filter(({ kind }) => kind === "damage");
    const says = (one: UseResult, other: UseResult) => one.kind === "damage" && other.kind === "damage" && sameJson([one.damageTypes, one.amount], [other.damageTypes, other.amount]);
    const dealt = own.some(result => result.if === undefined) ? [] : found.results.filter(result => !own.some(other => says(result, other)));
    return { ...step, test: found.test, results: [...dealt, ...step.results], ...known };
  });
  const rest = printed.filter(row => !taken.has(row) && (row.test.kind === "attack" || row.results.length > 0));
  return { attack, rules: {
    steps: [...rest.filter(({ test }) => test.kind === "attack"), ...joined, ...rest.filter(({ test }) => test.kind !== "attack")],
    ...(effect && { effect }), ...(note !== undefined && { note }),
  } };
}

const savesOf = (effect: UseRules["effect"], variant?: string) => (effect?.variants?.find(({ key }) => key === variant)?.rules.saves ?? effect?.saves) ?? [];

/** Its rows by the section they are used from. A trait has none of its own on the turn. */
export const TRAIT_SECTION = "trait";
export const usableRows = ({ actions = [], traits = [] }: Pick<UseCreature, "actions" | "traits">): (UsableRow & { section: string })[] => [
  ...actions.map(row => ({ ...row, section: row.actionType })), ...traits.filter(({ use }) => use).map(row => ({ ...row, section: TRAIT_SECTION })),
];

/** The source of one of its rows as it is now. */
export function creatureSource(creature: Pick<UseCreature, "actions" | "traits">, { section, name }: { section: string; name: string }): Source<"creatureAction"> {
  const row = usableRows(creature).find(other => other.section === section && other.name === name);
  return { kind: "creatureAction", section, name, state: row ? rowState(row) : 0 };
}

/** "Fire Breath" of "Fire Breath (Recharge 5–6)": how often it can be used is not what its effect is called. */
const calledName = (name: string) => name.replace(/(?:\s*\([^()]*\))+$/, "") || name;

const spaced = (text: string) => ` ${text.replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
/** Whether the Multiattack of a creature names all of these, so that they are one action. */
export function oneMultiattack({ actions }: Pick<UseCreature, "actions">, names: readonly (string | undefined)[]) {
  const text = actions?.find(({ name }) => /^multiattack\b/i.test(name))?.description;
  return text !== undefined && names.every(name => name !== undefined && spaced(text).includes(spaced(calledName(name))));
}

export function bindCreature({ templateId, role, ...rows }: UseCreature, { section, name, state }: Source<"creatureAction">): Binding {
  const [action, other] = usableRows(rows).filter(row => row.section === section && row.name === name);
  if (role === "pc" || !action || other) return refuse("This action is no longer on the stat block.");
  if (rowState(action) !== state) return refuse("This action was changed. Open it again.");
  const concentration = action.use?.concentration === true;
  const owner: UseOwner = { kind: "creature", id: templateId, key: `${section}/${name}`, name: calledName(name), concentration };
  return { ok: true, use: { name, owner, ...creatureRules(action), level: 0, castLevel: 0, characterLevel: 0, modifier: 0, concentration, command: null, spends: timingSpends(section) } };
}

/** Whatever a stat block offers. The same reading on both sides. */
export function bindCreatureUse(creature: UseCreature & SpellCreature, { source, ...intent }: UseIntent, { spell = null }: UseRecords): Binding {
  const bound: Binding = source.kind === "creatureSpell" ? bindCreatureSpell(creature, source, intent, spell) : source.kind === "creatureAction" ? bindCreature(creature, source)
    : refuse("Choose something on the stat block.");
  return bound.ok ? { ok: true, use: { ...bound.use, byCreature: true } } : bound;
}

/**
 * What an effect keeps of the use that left it. Nothing where there is no more to do or to say. The later steps of one part
 * go with that part alone. `common`: this effect also keeps those of the whole use, which one effect of it does.
 */
export function activeUse({ owner, byCreature, heightened, rules: whole, level, castLevel, paidLevel, characterLevel, modifier, dc, attack, attackAdds, attackOf }: BoundUse, variant?: string, common = true): ActiveUse | undefined {
  // An extra says nothing about later moments.
  const { effect, steps: all } = partOf(whole, -1);
  const own = all.some(({ part }) => part !== undefined && part === variant);
  if (!common && !own) return undefined;
  const steps = all.filter(({ when = ["cast"], part }) => part === undefined ? common || when.includes("cast") : part === variant);
  const rules: UseRules = { steps, ...(effect && { effect }), ...(whole.note !== undefined && { note: whole.note }) };
  if (!owner || !laterMoments(rules).length && !endsWithMore(rules)) return undefined;
  return { ...structuredClone({ owner, rules, ...(heightened && { heightened }) }), ...(byCreature && { byCreature }), level, castLevel, ...(paidLevel !== undefined && { paidLevel }), characterLevel, modifier,
    ...(dc !== undefined && { dc }), ...(attack !== undefined && { attack }), ...(attackAdds !== undefined && { attackAdds }), ...(attackOf !== undefined && { attackOf }) };
}

/** A later step. The effect, or the notice that it ended, says all of it, so neither the sheet nor the Compendium is read again. */
export function bindLaterStep(app: Pick<EffectApplication, "active" | "source"> | undefined, { actor, source, payment }: UseIntent): Binding {
  const { active } = app ?? {};
  if (!active || app?.source !== actor.instanceId) return refuse("This is no longer active.");
  if (payment.kind !== "none" || !stepsOf(active.rules, source).length) return refuse("The effect does not do this. Open it again.");
  return { ok: true, use: { ...active, name: active.owner.name, concentration: false, command: null, spends: timingSpends(source.kind === "laterStep" ? source.moment : undefined) } };
}

/** What the source names in the Compendium, as this viewer may read it. */
export interface UseRecords {
  spell?: Spell | null;
  /** Of the feature and of the extras chosen with it. */
  options?: readonly UsesOption[];
  /** The class options with that spell on their list, for a use that casts one. */
  lists?: readonly number[];
}

/** The same reading on both sides. */
export function bindUse(sheet: PcSheet, intent: UseIntent, records: UseRecords): Binding {
  const { source } = intent, { spell = null } = records;
  return answered(source.kind === "spell" ? bindSpell(sheet, source, intent, spell) : source.kind === "feature" ? bindFeature(sheet, source, intent, records)
    : source.kind === "item" ? bindItem(sheet, source, intent) : source.kind === "itemSpell" ? bindItemSpell(sheet, source, intent, spell)
    : refuse("Choose an action on the sheet."), intent);
}

/**
 * Who owns the effect of a use or of one of its extras, and that effect. A creature's leaves out what follows its end: every
 * player reads the effect, and the notice of the end tells the GM.
 */
export function effectSource({ owner, rules, byCreature }: Pick<BoundUse, "owner" | "rules" | "byCreature">, extra?: number): { owner?: UseOwner; effect?: UseRules["effect"] } {
  if (extra !== undefined) return { owner: rules.extras?.[extra]?.owner, effect: rules.extras?.[extra]?.effect };
  return { owner, effect: byCreature && rules.effect ? { ...rules.effect, afterwards: undefined } : rules.effect };
}

/** What the effects of each owner are filed under. */
export const OWNER_CATEGORY = { spell: "Spell", feature: "Feature", item: "Item", creature: "Monster" } as const satisfies Record<UseOwner["kind"], string>;

/** What the use, or one of its extras, leaves for one variant, or nothing. */
export function effectOf(use: Pick<BoundUse, "owner" | "rules" | "byCreature">, variant?: string, extra?: number): EffectPreset | undefined {
  const { owner, effect } = effectSource(use, extra);
  return owner && leftPreset({ ...owner, category: OWNER_CATEGORY[owner.kind] }, effect, variant);
}
