import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { matchesType } from "shared/domain/encounters/dnd5e/useAction/modifiers.js";
import { spellDefinition } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import type { UseDefinitionKey, UseResolution } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { rollDie, type Die } from "../dice.js";

type Save = Pick<Extract<UseResolution, { kind: "save" }>, "ability">;
type SaveDice = { bonus: number; keep?: "higher" | "lower" };
const signed = (value: number) => `${value < 0 ? "−" : "+"} ${Math.abs(value)}`;

/** GM only. Keep the target's type, traits and dice out of the player's draft.
 * A mark records the final result after table choices such as Legendary Resistance. */
export function savingThrow(member: DnD5eEntity, key: UseDefinitionKey, { ability }: Save, marked: boolean): { detail: string; dice?: SaveDice } {
  const shatter = key === "xphb/shatter";
  const physical = ability === "str" || ability === "dex";
  if (physical && member.conditions?.some(row => /^(paralyzed|petrified|stunned|unconscious)$/i.test(row.name.trim()))) {
    return { detail: `Automatically fails ${ability.toUpperCase()}. Mark the final result after any exceptions.` };
  }
  const decided = spellDefinition(key)?.typeDecides;
  if (decided) {
    const fails = decided.mark === "fail";
    const matches = matchesType(member.creatureType, decided.type);
    if (matches === "yes") return { detail: `${decided.type} · Automatically ${fails ? "fails" : "passes"} ${ability.toUpperCase()}. ${decided.exception}` };
    if (matches === "unknown") return { detail: `Check the type at the table. ${decided.type}s automatically ${fails ? "fail" : "pass"}.` };
  }
  const construct = shatter && /\bconstruct\b/i.test(member.creatureType ?? "");
  const restrained = ability === "dex" && member.conditions?.some(row => /^restrained$/i.test(row.name.trim()));
  const penalty = construct ? "Construct" : restrained ? "Restrained" : undefined;
  const checksResistance = physical || shatter || !!spellDefinition(key)?.ordinaryClass;
  const resistance = checksResistance && member.traits?.some(trait => /^magic resistance$/i.test(trait.name.trim()));
  const keep = penalty && !resistance ? "lower" : resistance && !penalty ? "higher" : undefined;
  const rule = penalty && resistance ? `${penalty} and Magic Resistance cancel · 1d20`
    : penalty ? `${penalty} · Disadvantage` : resistance ? "Magic Resistance · Advantage" : undefined;
  if (member.role === "pc") return { detail: [rule, marked ? "Player’s save" : "Ask the player for the save"].filter(Boolean).join(" · ") };
  if (shatter && !member.creatureType?.trim()) return { detail: "Check creature type at the table. Constructs have Disadvantage." };
  const score = member.abilityScores?.[ability];
  const listed = member.saves?.[ability];
  const base = listed === undefined && Number.isFinite(score) ? scoreModifier(score) : Number(listed);
  if (!Number.isSafeInteger(base) || listed?.trim() === "") return { detail: [rule, "Check save bonus at the table"].filter(Boolean).join(" · ") };
  const exhaustion = (member.exhaustion ?? 0) * 2;
  const bonus = base - exhaustion;
  return { dice: { bonus, keep }, detail: [rule, `Save ${signed(bonus)}`, exhaustion && "Includes Exhaustion"].filter(Boolean).join(" · ") };
}

export function rollSave({ bonus, keep }: SaveDice, die: Die = rollDie) {
  const first = die(20);
  const second = keep && die(20);
  const rolled = second ? (keep === "lower" ? Math.min : Math.max)(first, second) : first;
  const total = rolled + bonus;
  const dice = second ? `${first} and ${second}, keep ${rolled}` : String(rolled);
  return { total, note: `${dice} ${signed(bonus)} = ${total}` };
}
