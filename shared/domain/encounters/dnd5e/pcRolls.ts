import type { PcAbility, PcCalculatedModifier, PcCalculatedSheet, PcInventoryRow, PcItemModifier, PcModifierInput, PcRank, PcSkill } from "shared/DTO/pcSheets/types.js";
import { applies, exhaustionRolls, rollNumber, rollReasons, type RollQuestion, type RollReason } from "shared/domain/dnd5e/rollNumbers.js";
import { settledHit } from "shared/domain/dnd5e/hitNumbers.js";
import { isRollChange, type RollChange } from "shared/domain/dnd5e/statChange.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import { pcSkillOf } from "./pcTraining.js";
import type { PcVitalEffects } from "./pcVitals.js";
import type { PcBoardChanges } from "./pcArmor.js";
import type { PcHitContext } from "./pcHits.js";
import { ABILITY_KEYS } from "./playerCharacter.js";

/** One reason per physical copy, with its own rows. A second copy competes by catalog ID or name. */
export function itemRolls(modifiers: readonly PcItemModifier[], accepts: (effect: RollChange, modifier: PcItemModifier) => boolean): RollReason[] {
  const copies = new Map<string, { source: string; id: string; rows: RollChange[] }>();
  for (const modifier of modifiers) {
    const { effect, item, rowId, itemId, featureId } = modifier;
    if (!isRollChange(effect) || !accepts(effect, modifier)) continue;
    const key = `${rowId} ${featureId ?? ""}`;
    const id = featureId ? `feature:${featureId}` : itemId ? `item:#${itemId}` : `item:${item.trim().toLowerCase()}`;
    const copy = copies.get(key) ?? { source: item, id, rows: [] };
    copy.rows.push(effect);
    copies.set(key, copy);
  }
  return [...copies.values()];
}

/** Read each choice and amount on the body wearing the items. A neighbour receives a number, never a reference to their own Charisma. */
export function heldRolls({ changes = [] }: PcVitalEffects, modifiers: readonly PcItemModifier[], items: readonly PcInventoryRow[],
  { abilities, proficiency }: PcHitContext): RollReason[] {
  const attuned = items.filter(item => item.copy?.attuned).length;
  const reasons: RollReason[] = changes.flatMap(({ source, id, choices, rows }) => {
    const held = rows.filter(isRollChange).flatMap((row): RollChange[] => {
      const picked = row.only?.picked;
      if (!picked) return [row];
      const answer = choices?.find(choice => choice.key === picked);
      const skills = answer?.selections.flatMap(({ key }) => pcSkillOf(key.replace(/^skill:/i, "")) ?? []) ?? [];
      return skills.length ? [{ ...row, only: { skills } }] : [];
    });
    return held.length ? [{ source, id, rows: held }] : [];
  });
  reasons.push(...itemRolls(modifiers, effect => effect.to !== "dc"));
  return reasons.map(reason => ({ ...reason, rows: reason.rows.map(row => {
    if (row.rank) return row;
    const amount = settledHit(row.amount, of => of === "proficiency" ? proficiency : of === "classLevel" ? 0 : abilities[of], {});
    if (typeof amount !== "number") return row;
    const { positive, perAttuned, ...rest } = row;
    return { ...rest, amount: (positive ? Math.max(0, amount) : amount) * (perAttuned ? attuned : 1) };
  }) }));
}

function legacyTotal(text: string): number | string {
  const trimmed = text.trim().replace("−", "-");
  const number = Number(trimmed);
  return /^[+-]?\d+$/.test(trimmed) && Number.isSafeInteger(number) ? number || 0 : text;
}

export function proficientCheck(sheet: PcCalculatedSheet, ability: PcAbility) {
  return rollNumber(sheet.abilities[ability].modifier + sheet.proficiency,
    { to: "check", ability, rank: "proficient" }, sheet.rolls, () => sheet.proficiency);
}

const RANKS: readonly PcRank[] = ["none", "half", "proficient", "expertise"];

/** Actual training and rank grants compete. Other reasons, including amounts based on proficiency, stack. */
export function calculatePcModifier(ability: PcAbility, score: number, bonus: number, input: PcModifierInput = {}, defaultRank: PcRank = "none",
  question: RollQuestion = { to: "check", ability }, reasons: readonly RollReason[] = []): PcCalculatedModifier {
  const ranks = reasons.flatMap(reason => reason.rows.flatMap(row => row.rank && applies(row, question) ? [row.rank] : []));
  const rank = RANKS[Math.max(RANKS.indexOf(input.rank ?? "none"), RANKS.indexOf(defaultRank), ranks.includes("full") ? 2 : ranks.length ? 1 : 0)];
  const proficiency = { none: 0, half: ranks.includes("halfUp") ? Math.ceil(bonus / 2) : Math.floor(bonus / 2), proficient: bonus, expertise: bonus * 2 }[rank];
  const abilityModifier = scoreModifier(score), adjustment = input.adjustment ?? 0;
  const own = abilityModifier + proficiency + adjustment;
  const derived = rollNumber(own, { ...question, rank }, reasons);
  const override = typeof input.totalOverride === "string" ? legacyTotal(input.totalOverride) : input.totalOverride ?? undefined;
  const card = override === undefined ? derived : rollNumber(typeof override === "number" ? override : 0, { ...question, rank, typed: true }, reasons);
  return { ability, abilityModifier, rank, proficiency, adjustment,
    conditional: input.conditional ?? [], derived: derived.total, total: override ?? derived.total, override, card,
    overrideText: typeof input.totalOverride === "string" ? input.totalOverride : undefined };
}

/** The body, including any higher printed bonuses, is known before adding temporary changes. */
export function applyLiveRolls(sheet: PcCalculatedSheet, board: PcBoardChanges | undefined, exhaustion: number) {
  const running = [...rollReasons(board?.changes ?? []), ...exhaustionRolls(exhaustion)];
  const reasons = [...sheet.rolls, ...running];
  const number = () => sheet.proficiency;
  function apply(row: PcCalculatedModifier, question: RollQuestion) {
    const typed = row.override !== undefined, own = typed ? typeof row.override === "number" ? row.override : 0
      : row.abilityModifier + row.proficiency + row.adjustment;
    const card = rollNumber(own, { ...question, typed, rank: row.rank }, reasons, number);
    row.card = card;
    row.derived = typed ? rollNumber(row.abilityModifier + row.proficiency + row.adjustment, { ...question, rank: row.rank }, reasons, number).total : card.total;
    if (typeof row.total === "number") row.total = card.total;
    return card;
  }
  for (const ability of ABILITY_KEYS) {
    apply(sheet.saves[ability], { to: "save", ability });
    apply(sheet.checks[ability], { to: "check", ability });
  }
  for (const [skill, row] of Object.entries(sheet.skills)) apply(row, { to: "check", ability: row.ability, skill: skill as PcSkill });
  apply(sheet.initiative, { to: "initiative", ability: "dex" });
  const con = sheet.saves.con;
  sheet.concentration = apply({ ...con }, { to: "save", ability: "con", purpose: "concentration" });
  sheet.death = rollNumber(0, { to: "save", purpose: "death" }, reasons, number);
  sheet.passivePerception.total = rollNumber(sheet.passivePerception.total, { to: "check", ability: "wis", skill: "perception",
    purpose: "passive", rank: sheet.skills.perception.rank }, running, number).total;
  sheet.rolls = reasons;
}
