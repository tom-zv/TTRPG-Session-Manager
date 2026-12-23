import { PC_ROLL_BONUS_VALUES, type PcRollBonus } from "shared/DTO/pcCatalog/types.js";
import { PC_EFFECT_MARK, type PcAbility, type PcFeatureChoice, type PcGrantedBonus, type PcSkill } from "shared/DTO/pcSheets/types.js";
import { pcSkillOf } from "./pcTraining.js";
import { ABILITY_KEYS } from "./playerCharacter.js";

// ─── Bonuses to saves, checks, initiative and passive scores ──────────────────
// An owner holds each as one `effect.bonus=<id>:<value>[.<number>]:<target+target>` mark. The sheet reads the marks of the
// owners that remain and works the number out each time, so it follows scores, level and attunement and goes with its owner.

const PREFIX = `${PC_EFFECT_MARK}bonus=`;
const isAbility = (value: string): value is PcAbility => (ABILITY_KEYS as readonly string[]).includes(value);
const isValue = (value: string): value is PcRollBonus["value"] => (PC_ROLL_BONUS_VALUES as readonly string[]).includes(value);

export function isPcRollTarget(target: unknown): target is string {
  if (typeof target !== "string") return false;
  if (target === "saves" || target === "initiative" || target === "passive.perception") return true;
  const [kind, name = ""] = target.split(/\.(.*)/s);
  if (kind === "save" || kind === "check") return isAbility(name);
  if (kind === "skill") return pcSkillOf(name) !== undefined;
  return kind === "picked" && /^[a-z0-9-]+$/i.test(name);
}

export function pcRollBonusMark({ id, value, amount, minimum, to }: PcRollBonus): string {
  const number = isAbility(value) ? minimum ?? 0 : amount;
  return `${PREFIX}${id}:${value}${number === undefined ? "" : `.${number}`}:${to.join("+")}`;
}

/** A bonus a held owner gives. */
export interface PcHeldBonus extends PcRollBonus {
  source: string;
}

/** The bonus of an owner's mark, or none. A picked skill becomes the skills the owner's answer names. */
export function pcHeldBonus(mark: string, source: string, choices: readonly PcFeatureChoice[] = []): PcHeldBonus | undefined {
  if (!mark.startsWith(PREFIX)) return undefined;
  const match = /^([^:]+):([a-zA-Z]+)(?:\.(\d{1,2}))?:(.+)$/.exec(mark.slice(PREFIX.length));
  if (!match || !isValue(match[2])) return undefined;
  const [, id, value, number, targets] = match;
  const to = targets.split("+").filter(isPcRollTarget).flatMap(target => {
    if (!target.startsWith("picked.")) return [target];
    const answer = choices.find(choice => choice.key === target.slice("picked.".length));
    return (answer?.selections ?? []).flatMap(({ key }) => {
      const skill = pcSkillOf(key.replace(/^skill:/i, ""));
      return skill ? [`skill.${skill}`] : [];
    });
  });
  const amount = number === undefined ? undefined : Number(number);
  return { id, source, value, to, ...(isAbility(value) ? { minimum: amount ? 1 : 0 } : { amount }) };
}

export const pcSaveTargets = (ability: PcAbility): string[] => ["saves", `save.${ability}`];
export const pcSkillTargets = (ability: PcAbility, skill: PcSkill): string[] => [`check.${ability}`, `skill.${skill}`];
export const PC_INITIATIVE_TARGETS: readonly string[] = ["initiative", "check.dex"];
export const PC_PASSIVE_PERCEPTION_TARGETS: readonly string[] = ["passive.perception"];

export interface PcBonusContext {
  modifiers: Readonly<Record<PcAbility, number>>;
  proficiency: number;
  attuned: number;
}

/** What the held bonuses give one number. */
export interface PcNumberBonus {
  bonuses: PcGrantedBonus[];
  /** Half proficiency for a check that does not otherwise use it, 0 for none. */
  half: number;
  /** The whole proficiency bonus, for a number that does not have it yet (`calculatePcModifier`). */
  full?: PcGrantedBonus;
}

/**
 * The same printed rule counts once, at its largest; different rules add up. The proficiency bonus is the exception: whoever
 * gives it, one number has it only once (PHB p173, XPHB p13).
 */
export function pcNumberBonus(held: readonly PcHeldBonus[], targets: readonly string[], context: PcBonusContext): PcNumberBonus {
  const byId = new Map<string, PcGrantedBonus>();
  let half = 0;
  let full: PcGrantedBonus | undefined;
  for (const { id, source, value, amount = 0, minimum = 0, to } of held) {
    if (!to.some(target => targets.includes(target))) continue;
    if (value === "halfUp" || value === "halfDown") {
      half = Math.max(half, (value === "halfUp" ? Math.ceil : Math.floor)(context.proficiency / 2));
      continue;
    }
    if (value === "proficiency") {
      full ??= { source, amount: context.proficiency };
      continue;
    }
    const bonus = value === "flat" ? amount
      : value === "attunedItems" ? amount * context.attuned
      : Math.max(context.modifiers[value], minimum);
    if (bonus > (byId.get(id)?.amount ?? 0)) byId.set(id, { source, amount: bonus });
  }
  return { bonuses: [...byId.values()], half, ...(full ? { full } : {}) };
}
