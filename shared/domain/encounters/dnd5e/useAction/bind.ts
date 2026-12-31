import type { EffectPreset } from "../../../../DTO/effects/types.js";
import type { PcCastingPayment, PcFeature, PcSheet, PcSheetCommand, PcSpellView } from "../../../../DTO/pcSheets/types.js";
import { printedNeeds, type FeatureUse } from "../../../dnd5e/featureUse.js";
import { leftPreset } from "../../../dnd5e/leftEffect.js";
import type { Spell } from "../../../dnd5e/spell.js";
import { castAt } from "../../../dnd5e/spellEffect.js";
import type { UseResult, UseRules } from "../../../dnd5e/useRules.js";
import { readActionFacts, type ActionDamagePart } from "../actionFacts.js";
import { castingTools } from "../artificer/casting.js";
import type { ActiveUse, EffectApplication, UseOwner } from "../combat/effectsState.js";
import { endsWithMore } from "../combat/followUps.js";
import { timingSpends, type TurnKind } from "../combat/turnSpends.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { castCandidates } from "../pcCastCandidates.js";
import { pcCastTiming } from "../pcCastingTime.js";
import { pcFeaturePrint, type PcFeaturePrint } from "../pcFeatureValues.js";
import { previewPcSheetCommand } from "../pcResources.js";
import { linkedPayer } from "../pcSpellGrants.js";
import type { UseScale } from "./amounts.js";
import { laterMoments, stepsOf } from "./resolve.js";
import type { UseIntent, UsePayment, UseSource } from "./types.js";

/** What a use rests on: the rules to fill in, the numbers they grow with, and what it takes from the sheet. */
export interface BoundUse extends UseScale {
  name: string;
  /** With every number that the slot or the feature's card decides filled in. */
  rules: UseRules;
  /** Absent for a creature's action, and a sheet's copy of a spell that the Compendium does not have. */
  owner?: UseOwner;
  dc?: number;
  attack?: number;
  /** Whether this use starts concentration. A later step never does. */
  concentration: boolean;
  /** Whether it ends the concentration its user holds, without starting another. */
  endsConcentration?: true;
  /** Null when nothing is taken: a creature's action, a later step, or one marked before. */
  command: PcSheetCommand | null;
  /** What it takes of a turn, as printed. Null for a longer casting, one whose time is unknown, and one marked before. */
  spends: TurnKind | null;
}

export type Binding = { ok: true; use: BoundUse } | { ok: false; message: string };
type Source<K extends UseSource["kind"]> = Extract<UseSource, { kind: K }>;

const refuse = (message: string) => ({ ok: false, message }) as const;
const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });

/**
 * Asks the sheet itself. For one marked before that is a rehearsal on a copy with every counter full, so whatever the cast costs can be paid again. Nothing is written.
 */
function askSheet(sheet: PcSheet, command: PcSheetCommand, marked = false) {
  if (!marked) return previewPcSheetCommand(sheet, command);
  return previewPcSheetCommand({ ...sheet, play: { ...sheet.play, spent: {} } }, command);
}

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
    return [{ casting, label, castLevel: result.cast.castLevel, available: now.ok && !castingTools(sheet, spell)?.artificer,
      ...(pool && { current: pool.current, capacity: pool.capacity }) }];
  });
}

/** What the payment takes from the sheet and the level it casts at. The sheet's own command decides both. */
function pay(sheet: PcSheet, spell: PcSpellView, payment: UsePayment) {
  if (payment.kind !== "cast") return refuse("Choose what pays for this spell.");
  const { casting, hitDice, marked } = payment;
  if (!marked && castingTools(sheet, spell)?.artificer) {
    return refuse("Cast on the sheet with your Artificer focus first. Then choose that it is already marked.");
  }
  const command: PcSheetCommand = { ...castCommand(sheet, spell, casting), ...(hitDice && { hitDice }) };
  const result = askSheet(sheet, command, marked);
  if (result.ok && result.cast) return { ok: true, casting, castLevel: result.cast.castLevel, command: marked ? null : command } as const;
  const pool = poolOf(sheet, casting);
  if (pool && !marked && pool.current < 1) {
    // The sheet's own words are about any counter. Here it is one person's slot.
    const past = askSheet(sheet, command, true);
    return refuse(`${sheet.entity.name} has no ${casting.kind === "slot" && past.ok && past.cast ? `level ${past.cast.castLevel} slot` : `use of ${pool.label}`} left.`);
  }
  const issue = result.ok ? undefined : result.issue.kind === "conflict" ? result.issue.message : result.issue.issues[0]?.message;
  return refuse(issue ?? "The sheet refuses this cast.");
}

function bindSpell(sheet: PcSheet, source: Source<"spell">, { payment }: UseIntent, spell: Spell | null): Binding {
  const [copy, other] = sheet.calculated.spells.filter(entry => entry.sourceId === source.sourceId && entry.id === source.entryId);
  if (!copy || other) return refuse("This spell is no longer on the sheet.");
  if (source.spell && (copy.spellId !== source.spell.id || spell?.id !== source.spell.id || spell.revision !== source.spell.revision)) {
    return refuse("This spell changed in the Compendium. Open it again.");
  }
  const paid = pay(sheet, copy, payment);
  if (!paid.ok) return paid;
  const { casting, castLevel, command } = paid;
  const printed = source.spell && spell ? spell : undefined, known = printed && spellUse(printed, castLevel);
  return { ok: true, use: {
    name: copy.name, rules: { steps: [] }, ...known, command,
    level: copy.level, castLevel, characterLevel: sheet.calculated.level, modifier: copy.abilityModifier ?? 0, dc: copy.dc, attack: copy.attack,
    // The spell and its slot decide, never the part that one target gets.
    concentration: known ? known.owner.concentration : !!copy.details?.concentration,
    spends: command && pcCastTiming(copy, { payment: casting, castLevel }, { printed }).spends,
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

export interface HeldUse {
  feature: PcFeature;
  use: FeatureUse;
  option: { id: number; revision: number };
}

/** The uses of the features on a sheet, by the options they are linked to. */
export const heldUses = ({ build, featureCatalog }: Pick<PcSheet, "build" | "featureCatalog">): HeldUse[] => build.features.flatMap(feature => {
  const id = feature.source.catalogId, option = id === undefined ? undefined : featureCatalog?.[id];
  return id === undefined || !option?.uses ? [] : option.uses.map(use => ({ feature, use, option: { id, revision: option.revision } }));
});

/** The die beside an effect's name: "d8", or in full "2d6+3". */
const diceText = ({ count, faces, plus }: NonNullable<PcFeaturePrint["dice"]>) => `${count > 1 || plus ? count : ""}d${faces}${plus > 0 ? `+${plus}` : plus || ""}`;

/** The rules with the card's dice in place of `printed`. */
const withPrinted = ({ steps, effect, note }: FeatureUse, dice: PcFeaturePrint["dice"]): UseRules => ({
  ...(effect && { effect }), ...(note !== undefined && { note }),
  steps: !dice ? steps : steps.map(step => ({ ...step, results: step.results.map(result =>
    "amount" in result && typeof result.amount === "object" && result.amount.printed
      ? { ...result, amount: { dice: { base: dice.count, sides: dice.faces }, ...(dice.plus && { flat: { base: dice.plus } }) } } : result) })),
});

/** The counter that pays for a use. */
export const payerOf = (sheet: PcSheet, { feature, use: { cost } }: Pick<HeldUse, "feature" | "use">) => cost && linkedPayer(sheet, feature, cost.pool);

function bindFeature(sheet: PcSheet, source: Source<"feature">, { payment }: UseIntent, option: UsesOption | null): Binding {
  const { build, calculated } = sheet;
  const feature = build.features.find(entry => entry.id === source.featureId);
  if (!feature || feature.source.catalogId !== source.option.id) return refuse("This feature is no longer on the sheet.");
  const use = option?.uses?.find(entry => entry.key === source.use);
  if (option?.id !== source.option.id || option.revision !== source.option.revision || !use) return refuse("This feature changed in the Compendium. Open it again.");
  const print = pcFeaturePrint(feature, build, calculated), needs = printedNeeds(use);
  if ((["dice", "dc", "attack"] as const).some(kind => needs[kind] && print[kind] === undefined)) return refuse(`The sheet shows no number for ${use.name}. Update the feature on the sheet, or choose the class it follows.`);
  let command: PcSheetCommand | null = null;
  if (use.cost) {
    const { amount } = use.cost, pool = payerOf(sheet, { feature, use });
    if (!pool) return refuse(`No counter on the sheet pays for ${use.name}.`);
    if (payment.kind !== "pool" || payment.poolId !== pool.id) return refuse(`Choose ${pool.label} to pay for this.`);
    command = { kind: "spendPool", poolId: pool.id, amount, expected: expected(sheet) };
    if (!payment.marked && !pool.unlimited && pool.current < amount) {
      return refuse(pool.current ? `${use.name} takes ${amount} of ${pool.label}, and ${sheet.entity.name} has ${pool.current}.` : `${sheet.entity.name} has no use of ${pool.label} left.`);
    }
    const result = askSheet(sheet, command, payment.marked);
    if (!result.ok) return refuse(result.issue.kind === "conflict" ? result.issue.message : "The sheet refuses this use.");
    if (payment.marked) command = null;
  } else if (payment.kind !== "none") return refuse(`${use.name} costs nothing.`);
  const shown = use.effect?.shows && print.dice ? ` ${diceText(print.dice)}` : "";
  return { ok: true, use: {
    name: use.name, rules: withPrinted(use, print.dice), command, dc: print.dc, attack: print.attack,
    owner: { kind: "feature", ...source.option, key: use.key, name: `${use.name}${shown}`, concentration: false },
    level: 0, castLevel: 0, characterLevel: calculated.level, modifier: 0, concentration: false,
    spends: "marked" in payment && payment.marked ? null : timingSpends(use.timing), ...(use.endsConcentration && { endsConcentration: true }),
  } };
}

/** The dice as printed, `2d6+4`, or the flat number. */
function printedAmount({ dice, average = 0 }: ActionDamagePart) {
  const [, count, sides, flat = "0"] = /^(\d+)d(\d+)([+-]\d+)?$/.exec(dice ?? "") ?? [];
  if (!count) return { flat: { base: average } };
  return { dice: { base: Number(count), sides: Number(sides) }, ...(Number(flat) > 0 && { flat: { base: Number(flat) } }) };
}

export type UseCreature = Pick<DnD5eEntityDetails, "name" | "role" | "actions">;

/** The attack and damage a stat block prints. Whatever else the action does is an added result. */
export function creatureRules(action: { name: string; description: string }): Pick<BoundUse, "rules" | "dc" | "attack"> {
  const { attack, hit, saves } = readActionFacts({ name: action.name, text: action.description });
  const damage = (parts: readonly ActionDamagePart[], half?: true) => parts.map((part): UseResult =>
    ({ on: "landed", kind: "damage", damageTypes: [part.type], amount: printedAmount(part), ...(half && { half }) }));
  return {
    attack: attack?.bonus, dc: saves[0]?.dc,
    rules: { steps: [
      ...(attack ? [{ targets: { who: "creatures", count: { base: 1 } } as const, test: { kind: "attack", reach: /\branged\b/i.test(action.description) ? "ranged" : "melee" } as const, results: damage(hit?.parts ?? []) }] : []),
      // One DC is reviewed for the whole use, so a save against another one stays with the table.
      ...saves.filter(save => save.dc === saves[0].dc).map(save => ({ targets: { who: "creatures", count: null } as const,
        test: { kind: "save", ability: save.ability } as const, results: damage(save.damage.parts, save.onSuccess === "half" ? true : undefined) })),
    ] },
  };
}

export function bindCreature({ role, actions = [] }: UseCreature, { section, name }: Source<"creatureAction">): Binding {
  const [action, other] = actions.filter(row => row.actionType === section && row.name === name);
  if (role === "pc" || !action || other) return refuse("This action is no longer on the stat block.");
  return { ok: true, use: { name, ...creatureRules(action), level: 0, castLevel: 0, characterLevel: 0, modifier: 0, concentration: false, command: null, spends: timingSpends(section) } };
}

/** What an effect keeps of the use that left it. Nothing where there is no more to do or to say. */
export function activeUse({ owner, rules, level, castLevel, characterLevel, modifier, dc, attack }: BoundUse): ActiveUse | undefined {
  if (!owner || !laterMoments(rules).length && !endsWithMore(rules)) return undefined;
  return { ...structuredClone({ owner, rules }), level, castLevel, characterLevel, modifier,
    ...(dc !== undefined && { dc }), ...(attack !== undefined && { attack }) };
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
  option?: UsesOption | null;
}

/** The same reading on both sides. */
export function bindUse(sheet: PcSheet, intent: UseIntent, { spell = null, option = null }: UseRecords): Binding {
  const { source } = intent;
  return source.kind === "spell" ? bindSpell(sheet, source, intent, spell) : source.kind === "feature" ? bindFeature(sheet, source, intent, option)
    : refuse("Choose an action on the sheet.");
}

/** What the use leaves for one variant, or nothing. */
export const effectOf = ({ owner, rules }: Pick<BoundUse, "owner" | "rules">, variant?: string): EffectPreset | undefined =>
  owner && leftPreset({ ...owner, category: owner.kind === "spell" ? "Spell" : "Feature" }, rules.effect, variant);
