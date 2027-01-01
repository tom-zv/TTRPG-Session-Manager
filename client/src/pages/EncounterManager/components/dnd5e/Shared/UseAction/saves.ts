import type { UseAbility } from "shared/domain/dnd5e/useRules.js";
import { creatureRolls } from "shared/domain/encounters/dnd5e/combat/rollsNow.js";
import { rollText, withCalls, withoutCover, type RollCard } from "shared/domain/dnd5e/rollNumbers.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { isIncapacitatingCondition } from "shared/domain/encounters/dnd5e/pcConditions.js";
import type { RollMode, UseOutcome } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { ChangeDice } from "shared/domain/dnd5e/statChange.js";
import { rollDie, rollExtra, type Die } from "../dice.js";

export interface SaveReasons {
  restrained?: boolean;
  resistant?: boolean;
  heightened?: boolean;
  player?: boolean;
}

/** Count sides, never sources. Even several reasons on one side cancel a single opposing one. */
export function rollChoice({ restrained, resistant, heightened, player }: SaveReasons, mode?: RollMode) {
  const higher = resistant || mode === "higher", lower = restrained || heightened || mode === "lower";
  const keep: RollMode | undefined = higher === lower ? undefined : higher ? "higher" : "lower";
  const sources = [restrained && "Restrained", resistant && "Magic Resistance", heightened && "Heightened", mode && "GM"].filter(Boolean);
  const how = keep === "higher" ? "Advantage" : keep === "lower" ? "Disadvantage" : sources.length ? "Normal (cancel)" : "";
  return { keep, text: [player && "Player rolls", how, sources.join(", ")].filter(Boolean).join(" · ") };
}
export interface D20 { bonus: number; keep?: RollMode; dice?: readonly ChangeDice[] }

export const signed = (value: number) => `${value < 0 ? "−" : "+"}${Math.abs(value)}`;

/** An edited prompt names the ability to use, even if the original check was Constitution. */
export const saveCard = (rolls: DnD5eEntity["rolls"], ability: UseAbility, concentration: boolean) =>
  concentration && ability === "con" ? rolls?.concentration : rolls?.saves[ability];

/**
 * What the GM should know before marking a save. `dice` is there when the stat block says enough to roll it here, `outcome`
 * when nothing is rolled.
 * Magic Resistance counts by itself against a spell alone: whether anything else is magical is the GM's to say.
 */
export function savingThrow(member: DnD5eEntity, ability: UseAbility, spell: boolean, {
  concentration = false, ignoreCover = false, heightened = false, mode,
}: { concentration?: boolean; ignoreCover?: boolean; heightened?: boolean; mode?: RollMode } = {}): {
  detail: string; reasons?: SaveReasons; rule?: string; dice?: D20; outcome?: UseOutcome; card?: RollCard;
} {
  const has = (names: RegExp) => member.conditions?.some(row => names.test(row.name.trim()));
  if ((ability === "str" || ability === "dex") && has(/^(paralyzed|petrified|stunned|unconscious)$/i)) return { detail: "Fails automatically", outcome: "landed" };
  const restrained = ability === "dex" && has(/^restrained$/i);
  const resists = !!member.traits?.some(trait => /^magic resistance$/i.test(trait.name.trim())), resistant = resists && spell;
  const player = member.role === "pc";
  const reasons = { restrained, resistant, heightened, player };
  const { keep, text } = rollChoice(reasons, mode);
  const rule = resists && !spell ? "Magic Resistance if this is magical" : undefined;
  const rolls = member.rolls ?? (!player ? creatureRolls(member, [], member.exhaustion) : undefined);
  const listed = saveCard(rolls, ability, concentration);
  const card = listed && ignoreCover ? withoutCover(listed) : listed;
  const detail = [text, card ? `Save ${rollText(card)}` : !player && "Check the save bonus", rule].filter(Boolean).join(" · ");
  return { detail, reasons, rule, card, ...(!player && card && { dice: saveDice(card, [], keep) }) };
}

export function saveDice(card: RollCard, ticked: readonly string[], keep?: RollMode): D20 {
  const { total: bonus, dice } = withCalls(card, ticked);
  return { bonus, keep, ...(dice.length && { dice }) };
}

const EVASION = /^evasion$/i;
/** What Evasion makes of a Dexterity save for half damage. `features`: those of a character, whose stat block has none. */
export const evasionText = ({ traits = [], conditions }: Pick<DnD5eEntity, "traits" | "conditions">, features: readonly { name: string }[] = []) =>
  [...traits, ...features].some(({ name }) => EVASION.test(name.trim())) && !conditions?.some(isIncapacitatingCondition)
    ? "Evasion · no damage on a success, half on a failure" : undefined;

/** How a rolled save went. Without a DC nobody knows yet. */
export const saveOutcome = (total: number, dc: number | undefined) => dc === undefined ? undefined : total >= dc ? "resisted" : "landed";

export function rollD20({ bonus, keep, dice = [] }: D20, die: Die = rollDie) {
  const first = die(20), second = keep && die(20);
  const natural = second ? (keep === "lower" ? Math.min : Math.max)(first, second) : first;
  const more = rollExtra(dice, die), total = natural + bonus + more.total;
  return { natural, total, keep, text: `${second ? `${first}, ${second} → ` : ""}${natural} ${signed(bonus)}${more.text} = ${total}` };
}
