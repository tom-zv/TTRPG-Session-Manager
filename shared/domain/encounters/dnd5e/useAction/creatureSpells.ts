import type { PcCastingPayment, PcManualPoolId } from "../../../../DTO/pcSheets/types.js";
import { printedNeeds } from "../../../dnd5e/featureUse.js";
import { scoreModifier } from "../../../dnd5e/scoreModifier.js";
import type { Spell } from "../../../dnd5e/spell.js";
import type { UseRules } from "../../../dnd5e/useRules.js";
import { counterKind, timingSpends } from "../combat/turnSpends.js";
import type { DnD5eEntityDetails, EntitySpellcasting, SpellcastingLevel, SpellEntry, SpellFrequency, SpellFrequencyGroup } from "../entity.js";
import { pcCastTiming } from "../pcCastingTime.js";
import { spellUse, type Binding } from "./bind.js";
import type { GivenNumbers, UseIntent, UseSource } from "./types.js";

/** The spells of a stat block as uses: what pays, at what level, with what numbers. Everything is read from the block, and nothing is written to it. */
export type SpellCreature = Pick<DnD5eEntityDetails, "role" | "abilityScores" | "spellcasting">;

/** A spell with the block and the list it stands in. A list is one of slots or of uses. */
export interface ListedSpell {
  block: EntitySpellcasting;
  /** Tells the block from the others: its name, and its place after another of the same name. */
  blockName: string;
  /** Names the list within its block. */
  list: string;
  entry: SpellEntry;
  level?: SpellcastingLevel;
  group?: SpellFrequencyGroup;
}

const PERIODS: Partial<Record<SpellFrequency, string>> = { rest: "rest", restLong: "long rest", daily: "day", weekly: "week", monthly: "month", yearly: "year" };
const FREE: Partial<Record<SpellFrequency, string>> = { will: "At will", constant: "Constant", ritual: "Ritual", legendary: "Legendary action" };

/** "At will", "2/day each", "1/long rest", "Recharge 5–6", "3 charges each", "Ritual" */
export function frequencyText({ frequency, count, each }: SpellFrequencyGroup): string {
  const suffix = each ? " each" : "", period = PERIODS[frequency];
  if (period) return count === undefined ? `Per ${period}` : `${count}/${period}${suffix}`;
  if (frequency === "recharge") return count === undefined || count >= 6 ? "Recharge 6" : `Recharge ${count}–6`;
  return FREE[frequency] ?? (count === undefined ? "Charges" : `${count} charge${count === 1 ? "" : "s"}${suffix}`);
}

const byLevel = ({ levels = [] }: EntitySpellcasting) => [...levels].sort((a, b) => a.level - b.level);

/** "Spellcasting", "Spellcasting (2)" */
function blockNames(blocks: readonly EntitySpellcasting[]): string[] {
  const names = new Set<string>();
  for (const { name } of blocks) {
    let own = name;
    for (let place = 2; names.has(own); place++) own = `${name} (${place})`;
    names.add(own);
  }
  return [...names];
}

/** Every spell of a stat block, in its order. */
export function listedSpells({ spellcasting = [] }: Pick<SpellCreature, "spellcasting">): ListedSpell[] {
  const names = blockNames(spellcasting);
  return spellcasting.flatMap((block, at) => [
    ...byLevel(block).flatMap(level => level.spells.map(entry => ({ block, blockName: names[at], list: `level:${level.level}`, entry, level }))),
    ...(block.frequencyGroups ?? []).flatMap(group => group.spells.map(entry => ({ block, blockName: names[at], list: `${group.frequency}:${group.count ?? ""}${group.each ? "e" : ""}`, entry, group }))),
  ]);
}

/** What a source names a listed spell by. */
export const sourceNames = ({ blockName, list, entry }: ListedSpell) => ({ block: blockName, list, name: entry.name });
/** "Level 3", "Cantrip", "2/day each" */
export const listLabel = ({ level, group }: ListedSpell) => group ? frequencyText(group) : level?.level ? `Level ${level.level}` : "Cantrip";

type SpellSource = Extract<UseSource, { kind: "creatureSpell" }>;
/** The one spell a source names, or nothing when it is gone or stands there twice. */
export function listedSpell(creature: Pick<SpellCreature, "spellcasting">, { block, list, name }: Pick<SpellSource, "block" | "list" | "name">) {
  const [found, other] = listedSpells(creature).filter(row => row.blockName === block && row.list === list && row.entry.name === name);
  return other ? undefined : found;
}

/** What a use takes on the board: one of so many, kept under this kind. */
export interface UseCounter {
  kind: string;
  capacity: number;
}

/** The counter of the list itself, before a higher slot is chosen in the form. */
export function listedCounter(row: ListedSpell) {
  return creaturePayments(row, row.level?.level ?? 1)[0]?.counter;
}

export interface CreaturePayment {
  casting: PcCastingPayment;
  label: string;
  castLevel: number;
  counter?: UseCounter;
}

const ordinal = String.raw`(\d+)(?:st|nd|rd|th)[-\s]+level`;
/** "level 5 version", "as a 5th-level spell", "at 5th level" */
const notedLevel = ({ note = "" }: SpellEntry) => {
  const [, words, number] = new RegExp(String.raw`\blevel (\d+)\b|\b${ordinal}\b`, "i").exec(note) ?? [];
  return words || number ? Number(words ?? number) : undefined;
};
/** "The mage is a 9th-level spellcaster." */
const casterLevelOf = ({ descriptions }: EntitySpellcasting) => {
  const [, level] = new RegExp(String.raw`\b${ordinal} (?:spell)?caster\b`, "i").exec(descriptions.join(" ")) ?? [];
  return level ? Number(level) : undefined;
};

/**
 * The numbers of a block. One that says it uses "the same spellcasting ability as Spellcasting" has those of that block beside its own.
 * The full name counts first, then the name without what stands in brackets. If several blocks fit, none does.
 */
function numbersOf({ spellcasting = [] }: Pick<SpellCreature, "spellcasting">, block: EntitySpellcasting) {
  const [, named] = /\bsame spellcasting ability as (?:its |the )?([^.,;(]+(?:\([^)]*\))?)/i.exec(block.descriptions.join(" ")) ?? [];
  const full = (name: string) => name.trim().toLowerCase(), short = (name: string) => full(name.replace(/\s*\(.*\)/, ""));
  const fitting = (read: typeof full) => named === undefined ? [] : spellcasting.filter(row => row !== block && read(row.name) === read(named));
  const exact = fitting(full), found = exact.length ? exact : fitting(short), other = found.length === 1 ? found[0] : undefined;
  return { ability: block.ability ?? other?.ability, dc: block.saveDc ?? other?.saveDc, attack: block.spellAttackBonus ?? other?.spellAttackBonus };
}

/** The ways the block has to pay for a spell. The ID of the counter is the kind it is kept under, so a payment names it. */
export function creaturePayments({ block, blockName, entry, level, group }: ListedSpell, own: number): CreaturePayment[] {
  const counted = (kind: "slot" | "freeUse", label: string, castLevel: number, capacity: number, { each = false, eachTurn = false } = {}): CreaturePayment => {
    const counter = { kind: counterKind([blockName, label, ...each ? [entry.name] : []].join(" · "), eachTurn), capacity };
    return { casting: { kind, poolId: counter.kind as PcManualPoolId }, label, castLevel, counter };
  };
  if (level) {
    // A list without a number is cast at will. With none left it is an empty pool.
    const slots = own === 0 ? [] : byLevel(block)
      .flatMap(row => row.slots !== undefined && row.level >= own ? [counted("slot", `Level ${row.level} slot`, row.level, row.slots)] : []);
    return level.slots !== undefined && slots.length ? slots : [{ casting: { kind: "atWill" }, label: "At will", castLevel: Math.max(own, level.level) }, ...slots];
  }
  if (!group) return [];
  const { frequency, count, each } = group, label = frequencyText(group), noted = notedLevel(entry);
  // A cantrip has no level to cast at. What its note says is the level of its caster.
  const castLevel = own > 0 && noted !== undefined && noted >= own && noted <= 9 ? noted : own;
  if (frequency === "recharge") return [counted("freeUse", label, castLevel, 1)];
  // It cannot be chosen again until the creature's next turn starts.
  if (frequency === "legendary") return [counted("freeUse", label, castLevel, 1, { each, eachTurn: true })];
  if (PERIODS[frequency] && count) return [counted("freeUse", label, castLevel, count, { each })];
  return [{ casting: { kind: frequency === "ritual" ? "ritual" : "atWill" }, label, castLevel }];
}

const ownLevel = ({ level }: ListedSpell, spell: Spell | null | undefined) => spell?.level ?? level?.level ?? 0;
/** What can pay for the spell of a source. */
export function paymentsFor(creature: Pick<SpellCreature, "spellcasting">, source: Pick<SpellSource, "block" | "list" | "name">, spell: Spell | null | undefined): CreaturePayment[] {
  const listed = listedSpell(creature, source);
  return listed ? creaturePayments(listed, ownLevel(listed, spell)) : [];
}

/** A number that the stat block does not print. `required`: the use cannot be made without it. */
export interface AskedNumber {
  key: keyof GivenNumbers;
  required?: true;
}

function growsWith({ steps }: UseRules) {
  const amounts = steps.flatMap(({ results }) => results.flatMap(result => "amount" in result && typeof result.amount === "object" ? [result.amount] : []));
  return { modifier: amounts.some(amount => amount.modifier),
    level: amounts.some(({ dice, flat }) => dice?.perLevel || flat?.perLevel) || steps.some(({ targets }) => targets.who === "creatures" && targets.count?.perLevel) };
}

const refuse = (message: string) => ({ ok: false, message }) as const;

export function bindCreatureSpell(creature: SpellCreature, source: SpellSource, { payment, given = {} }: Pick<UseIntent, "payment" | "given">, spell: Spell | null): Binding {
  const listed = listedSpell(creature, source);
  if (creature.role === "pc" || !listed) return refuse("This spell is no longer on the stat block.");
  const { block, entry } = listed;
  if (entry.spellId !== source.spell?.id || source.spell && (spell?.id !== source.spell.id || spell.revision !== source.spell.revision)) {
    return refuse("This spell changed in the Compendium. Open it again.");
  }
  const printed = source.spell && spell ? spell : undefined, level = ownLevel(listed, printed);
  const paid = payment.kind === "cast" ? creaturePayments(listed, level).find(({ casting }) =>
    casting.kind === payment.casting.kind && (!("poolId" in casting) || "poolId" in payment.casting && casting.poolId === payment.casting.poolId)) : undefined;
  if (!paid || payment.kind !== "cast") return refuse("Choose what pays for this spell.");
  if (paid.castLevel !== source.castLevel) return refuse(`This casts at level ${paid.castLevel} now. It was filled in for level ${source.castLevel}.`);
  const { castLevel, casting } = paid, marked = !!payment.marked;
  const known = printed && spellUse(printed, castLevel), rules = known?.rules ?? { steps: [] };
  const { ability, dc, attack } = numbersOf(creature, block);
  const score = creature.abilityScores[ability as keyof SpellCreature["abilityScores"]] as number | undefined;
  const has = { dc, attack, modifier: score === undefined ? undefined : scoreModifier(score),
    casterLevel: level === 0 ? notedLevel(entry) ?? casterLevelOf(block) : undefined };
  const needs = printedNeeds(rules), grows = growsWith(rules);
  // The GM marks a hit, so an attack bonus helps and nothing hangs on it.
  const asks: AskedNumber[] = [...needs.dc ? [{ key: "dc", required: true } as const] : [], ...needs.attack ? [{ key: "attack" } as const] : [],
    ...grows.modifier ? [{ key: "modifier", required: true } as const] : [], ...level === 0 && grows.level ? [{ key: "casterLevel", required: true } as const] : []]
    .filter(({ key }) => has[key] === undefined);
  const numberOf = (key: keyof GivenNumbers) => has[key] ?? (asks.some(ask => ask.key === key) ? given[key] : undefined);
  // A block among the actions is used as one, whatever its spells take by themselves. Elsewhere each takes its own time.
  const section = block.displayAs === undefined || block.displayAs === "trait"
    ? pcCastTiming({ name: entry.name, level }, { payment: casting, castLevel }, { printed }).spends : timingSpends(block.displayAs);
  return { ok: true, use: {
    name: printed?.name ?? entry.name, ...known, rules, command: null, level, castLevel, characterLevel: numberOf("casterLevel") ?? 0, modifier: numberOf("modifier") ?? 0,
    dc: numberOf("dc"), attack: numberOf("attack"), concentration: !!known?.owner.concentration, spends: marked ? null : section,
    ...(asks.length && { asks }), ...(paid.counter && !marked && { counter: paid.counter }), ...(entry.note !== undefined && { remark: entry.note }),
  } };
}

export const NUMBER_NAMES: Record<keyof GivenNumbers, string> = { dc: "save DC", attack: "attack bonus", modifier: "spellcasting modifier", casterLevel: "caster level" };
/** Why a spell whose stat block leaves out a number cannot be made yet. */
export function ungivenIssue({ asks = [] }: { asks?: readonly AskedNumber[] }, { given = {} }: Pick<UseIntent, "given">): string | undefined {
  const missing = asks.find(({ key, required }) => required && given[key] === undefined);
  return missing && `Enter the ${NUMBER_NAMES[missing.key]}. The stat block has none.`;
}
