import type { EffectPreset } from "../../../../DTO/effects/types.js";
import type { PcCastingPayment, PcFeature, PcSheet, PcSheetCommand, PcSpellView } from "../../../../DTO/pcSheets/types.js";
import type { Spell } from "../../../dnd5e/spell.js";
import type { CastResult, SpellCast } from "../../../dnd5e/spellCast.js";
import { spellEffectPreset } from "../../../dnd5e/spellEffect.js";
import { readActionFacts, type ActionDamagePart } from "../actionFacts.js";
import { castingTools } from "../artificer/casting.js";
import type { ActiveCast, CastSpell, EffectApplication } from "../combat/effectsState.js";
import { endsWithMore } from "../combat/followUps.js";
import { timingSpends, type TurnKind } from "../combat/turnSpends.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { castCandidates } from "../pcCastCandidates.js";
import { pcCastTiming } from "../pcCastingTime.js";
import { previewPcSheetCommand } from "../pcResources.js";
import type { CastScale } from "./amounts.js";
import { laterMoments, stepsOf } from "./resolve.js";
import type { UseIntent, UsePayment, UseSource } from "./types.js";

/** What a use rests on: the cast to fill in, the numbers it grows with, and what it takes from the sheet. */
export interface BoundUse extends CastScale {
  name: string;
  cast: SpellCast;
  /** Absent for a feature, a creature's action, and a sheet's copy of a spell that the Compendium does not have. */
  spell?: CastSpell;
  dc?: number;
  attack?: number;
  /** Whether this use starts concentration. A later step never does. */
  concentration: boolean;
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
  const known = source.spell ? spell ?? undefined : undefined;
  // The spell and its slot decide, never the part that one target gets.
  const preset = known && spellEffectPreset(known, { castLevel });
  return { ok: true, use: {
    name: copy.name, cast: known?.cast ?? { steps: [] }, ...(known && { spell: known }), command,
    level: copy.level, castLevel, characterLevel: sheet.calculated.level, modifier: copy.abilityModifier ?? 0, dc: copy.dc, attack: copy.attack,
    concentration: !!(preset ?? known ?? copy.details)?.concentration,
    spends: command && pcCastTiming(copy, { payment: casting, castLevel }, { printed: known }).spends,
  } };
}

/** Features that heal from a counter of their own, by that counter's key. */
const FEATURES: Record<string, (classLevel: number) => SpellCast> = {
  "second-wind": level => ({ steps: [{ targets: { who: "self" }, test: null, results: [
    { on: "always", kind: "heal", amount: { dice: { base: 1, sides: 10 }, flat: { base: level } } }] }] }),
};

const featurePool = ({ build }: PcSheet, feature?: PcFeature) =>
  build.pools.find(pool => pool.resourceKey !== undefined && pool.resourceKey in FEATURES && feature?.poolIds?.includes(pool.id));

/** The features a sheet can use here, with the counter each one takes from. */
export const usableFeatures = (sheet: PcSheet) => sheet.build.features.flatMap(feature => {
  const pool = featurePool(sheet, feature);
  return pool ? [{ id: feature.id, name: feature.name, poolId: pool.id }] : [];
});

function bindFeature(sheet: PcSheet, { featureId }: Source<"feature">, { payment }: UseIntent): Binding {
  const { build, calculated } = sheet;
  const feature = build.features.find(entry => entry.id === featureId);
  const owner = build.classes.find(entry => entry.id === feature?.classId);
  const row = featurePool(sheet, feature);
  const pool = calculated.pools.find(entry => entry.id === row?.id);
  if (!feature || !owner || !row?.resourceKey || !pool) return refuse("This feature is used from the sheet.");
  if (payment.kind !== "pool" || payment.poolId !== pool.id) return refuse(`Choose a use of ${pool.label}.`);
  const command: PcSheetCommand = { kind: "spendPool", poolId: pool.id, amount: 1, expected: expected(sheet) };
  const result = askSheet(sheet, command, payment.marked);
  if (!result.ok) return refuse(result.issue.kind === "conflict" ? result.issue.message : "The sheet refuses this use.");
  return { ok: true, use: { name: feature.name, cast: FEATURES[row.resourceKey](owner.level), command: payment.marked ? null : command,
    spends: payment.marked ? null : timingSpends(feature.timing), level: 0, castLevel: 0, characterLevel: calculated.level, modifier: 0, concentration: false } };
}

/** The dice as printed, `2d6+4`, or the flat number. */
function printedAmount({ dice, average = 0 }: ActionDamagePart) {
  const [, count, sides, flat = "0"] = /^(\d+)d(\d+)([+-]\d+)?$/.exec(dice ?? "") ?? [];
  if (!count) return { flat: { base: average } };
  return { dice: { base: Number(count), sides: Number(sides) }, ...(Number(flat) > 0 && { flat: { base: Number(flat) } }) };
}

export type UseCreature = Pick<DnD5eEntityDetails, "name" | "role" | "actions">;

/** The attack and damage a stat block prints. Whatever else the action does is an added result. */
export function creatureCast(action: { name: string; description: string }): Pick<BoundUse, "cast" | "dc" | "attack"> {
  const { attack, hit, saves } = readActionFacts({ name: action.name, text: action.description });
  const damage = (parts: readonly ActionDamagePart[], half?: true) => parts.map((part): CastResult =>
    ({ on: "landed", kind: "damage", damageTypes: [part.type], amount: printedAmount(part), ...(half && { half }) }));
  return {
    attack: attack?.bonus, dc: saves[0]?.dc,
    cast: { steps: [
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
  return { ok: true, use: { name, ...creatureCast(action), level: 0, castLevel: 0, characterLevel: 0, modifier: 0, concentration: false, command: null, spends: timingSpends(section) } };
}

/** What an effect keeps of the cast that left it. Nothing for a spell that has no more to do or to say. */
export function activeCast({ spell, castLevel, characterLevel, modifier, dc, attack }: BoundUse): ActiveCast | undefined {
  if (!spell || !laterMoments(spell.cast).length && !endsWithMore(spell.cast)) return undefined;
  const { id, revision, name, source, origin, level, school, concentration, cast } = spell;
  return { spell: structuredClone({ id, revision, name, source, origin, level, school, concentration, cast }), castLevel, characterLevel, modifier,
    ...(dc !== undefined && { dc }), ...(attack !== undefined && { attack }) };
}

/** A later step. The effect, or the notice that it ended, says all of it, so neither the sheet nor the spell is read again. */
export function bindLaterStep(app: Pick<EffectApplication, "active" | "source"> | undefined, { actor, source, payment }: UseIntent): Binding {
  const { active } = app ?? {};
  if (!active || app?.source !== actor.instanceId) return refuse("This spell is no longer active.");
  if (payment.kind !== "none" || !stepsOf(active.spell.cast, source).length) return refuse("The spell does not do this. Open it again.");
  const { spell, ...numbers } = active;
  return { ok: true, use: { ...numbers, name: spell.name, spell, cast: spell.cast, level: spell.level, concentration: false, command: null, spends: timingSpends(source.kind === "laterStep" ? source.moment : undefined) } };
}

/** The same reading on both sides. `spell` is the Compendium spell the source names, as this viewer may read it. */
export function bindUse(sheet: PcSheet, intent: UseIntent, spell: Spell | null): Binding {
  const { source } = intent;
  return source.kind === "spell" ? bindSpell(sheet, source, intent, spell) : source.kind === "feature" ? bindFeature(sheet, source, intent)
    : refuse("Choose an action on the sheet.");
}

/** What the cast leaves for one variant, or nothing. */
export const effectOf = ({ spell, castLevel }: BoundUse, variant?: string): EffectPreset | undefined =>
  spell && spellEffectPreset(spell, { castLevel, variant });
