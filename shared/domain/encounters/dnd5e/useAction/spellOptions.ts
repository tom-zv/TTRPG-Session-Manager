import type { EffectDuration } from "../../../../DTO/effects/types.js";
import { TRANSMUTABLE, type PcCastOption } from "../../../../DTO/pcSheets/types.js";
import type { Spell } from "../../../dnd5e/spell.js";
import { castAt } from "../../../dnd5e/spellEffect.js";
import type { LastingRules, UseRules } from "../../../dnd5e/useRules.js";
import type { CastChoice, SelectedOption } from "./castOptions.js";

const gainsCreature = (rules: UseRules) => rules.steps.some(({ targets }) =>
  targets.who === "creatures" && !targets.repeat && !!targets.count?.perLevel);

export function extended(duration: EffectDuration): EffectDuration {
  if (duration.kind !== "rounds" && duration.kind !== "minutes") return duration;
  const minute = duration.kind === "minutes" ? 1 : 10;
  if (duration.count < minute || duration.count >= 1440 * minute) return duration;
  return { ...duration, count: Math.min(1440 * minute, duration.count * 2) };
}

/**
 * Only offer what the spell can use. A spell can name a type in a later step alone. An instantaneous spell has no duration
 * to extend, whatever it leaves behind. `quick`: whether a shorter casting time would change this cast.
 */
export function spellOptions(choices: CastChoice[], printed: Spell | null | undefined, level: number, { brief, quick }: { brief?: boolean; quick: boolean }) {
  if (!choices.some(({ rule }) => rule.change || rule.takes)) return choices;
  const rules = printed && castAt(printed, level).rules;
  const types = new Set([...(printed?.damageTypes ?? []), ...rules?.steps.flatMap(step =>
    step.results.flatMap(result => result.kind === "damage" ? result.damageTypes : [])) ?? []].map(type => type.toLowerCase()));
  for (const part of [rules?.effect, ...rules?.effect?.variants?.map(row => row.rules) ?? []]) {
    for (const change of part?.changes ?? []) {
      if (change.kind === "add" && change.to === "damage") {
        if (change.type) types.add(change.type.toLowerCase());
        change.types?.forEach(type => types.add(type.toLowerCase()));
      }
    }
  }
  const eligible = TRANSMUTABLE.filter(type => types.has(type));
  return choices.flatMap((choice): CastChoice[] => {
    switch (choice.rule.change) {
      case "twin": return rules && gainsCreature(rules) ? [choice] : [];
      case "extend": {
        const duration = rules?.effect?.duration;
        return brief || /\b\d+ (minutes?|hours?)\b/i.test(printed?.duration ?? "") && (!duration || extended(duration) !== duration) ? [choice] : [];
      }
      case "transmute": return eligible.length ? [{ ...choice, types: eligible }] : [];
      default: return choice.rule.takes && !quick ? [] : [choice];
    }
  });
}

export const effectiveLevel = (spell: Spell | undefined, level: number, options: SelectedOption[] = []) =>
  spell && options.some(row => row.rule.change === "twin") && gainsCreature(spell.cast) ? level + 1 : level;

function changeEffect<T extends LastingRules>(effect: T, extend: boolean, swap: PcCastOption["swap"], variant = false): T {
  const { changes, duration } = effect;
  return { ...effect, ...(extend && duration && { duration: extended(duration) }),
    ...(swap && (!variant || effect.reminders) && { reminders: [...effect.reminders ?? [],
      { context: "active", text: `Transmuted: ${swap.from} → ${swap.to}` }] }),
    ...(swap && changes && { changes: changes.map(change => change.kind !== "add" || change.to !== "damage" ? change : {
      ...change, ...(change.type?.toLowerCase() === swap.from && { type: swap.to }),
      ...(change.types && { types: replace(change.types, swap) }),
    }) }) };
}

const replace = (types: string[], { from, to }: NonNullable<PcCastOption["swap"]>) =>
  [...new Set(types.map(type => type.toLowerCase() === from ? to : type))];

/** Apply once, before the steps are resolved or frozen for a later use. Never mutate a catalog spell. */
export function changedRules(rules: UseRules, options: SelectedOption[] = []): UseRules {
  if (!options.length) return rules;
  const has = (change: CastChoice["rule"]["change"]) => options.some(row => row.rule.change === change);
  const swap = options.find(row => row.rule.change === "transmute")?.pick.swap;
  const extend = has("extend"), second = has("secondTarget");
  const { effect } = rules;
  return { ...rules, steps: rules.steps.map(step => {
    const { targets } = step;
    return { ...step, ...(second && targets.who === "creatures" && targets.count && { targets: {
      ...targets, count: { ...targets.count, base: targets.count.base + 1 },
    } }), ...(swap && { results: step.results.map(result => result.kind === "damage"
      ? { ...result, damageTypes: replace(result.damageTypes, swap) } : result) }) };
  }), ...(effect && { effect: { ...changeEffect(effect, extend, swap),
    ...(effect.variants && { variants: effect.variants.map(part => ({ ...part, rules: changeEffect(part.rules, extend, swap, true) })) }) } }) };
}
