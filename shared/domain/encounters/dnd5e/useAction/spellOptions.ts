import type { PcCastTerms } from "../../../../DTO/pcCatalog/types.js";
import type { EffectDuration } from "../../../../DTO/effects/types.js";
import { TRANSMUTABLE, type PcCastingPayment, type PcCastOption, type PcClassId, type PcSpellView } from "../../../../DTO/pcSheets/types.js";
import type { CastOption } from "../../../dnd5e/featureUse.js";
import { HOMEBREW_SPELL_SOURCE, type Spell } from "../../../dnd5e/spell.js";
import { castAt } from "../../../dnd5e/spellEffect.js";
import type { LastingRules, UseRules } from "../../../dnd5e/useRules.js";
import { variantsOf, type WholeRules } from "./resolve.js";
import type { TargetMark } from "./types.js";
import type { CastChoice, SelectedOption } from "./castOptions.js";

const gainsCreature = (rules: UseRules) => rules.steps.some(({ targets }) =>
  targets.who === "creatures" && !targets.repeat && !!targets.count?.perLevel);

/** Whether the cast's own steps target only one creature at this cast level. */
function oneCreature(rules: UseRules, baseLevel: number, castLevel: number) {
  const castSteps = rules.steps.filter(({ when }) => !when || when.includes("cast"));
  if (!castSteps.length) return false;
  return castSteps.every(({ targets }) => {
    if (targets.who !== "creatures" || targets.repeat || !targets.count) return false;
    return targets.count.base + (targets.count.perLevel ?? 0) * Math.max(0, castLevel - baseLevel) === 1;
  });
}

function hasAttackOrSave(printed: Spell, rules: UseRules | null | undefined) {
  return !!printed.attack || !!printed.saves.length
    || !!rules?.steps.some(step => step.test?.kind === "attack" || step.test?.kind === "save")
    || !!rules?.effect?.saves?.length || !!rules?.effect?.variants?.some(part => part.rules.saves?.length);
}

const bareHomebrew = (printed: Spell, rules: UseRules | null | undefined) =>
  (printed.origin === "homebrew" || printed.source === HOMEBREW_SPELL_SOURCE) && !rules?.steps.length;

/** True only when the loaded spell is known to roll no damage dice (unlinked or unmodeled homebrew stays offered). */
function lacksDamageRoll(printed: Spell, rules: UseRules | null | undefined) {
  const stepDamage = rules?.steps.flatMap(step => step.results.filter(result => result.kind === "damage")) ?? [];
  if (stepDamage.some(result => typeof result.amount !== "object" || !!result.amount.dice)) return false;
  const effectDamage = [rules?.effect, ...rules?.effect?.variants?.map(part => part.rules) ?? []].some(part =>
    part?.changes?.some(change => change.kind === "add" && change.to === "damage"));
  if (effectDamage) return false;
  return !(!stepDamage.length && (printed.damageTypes.length > 0 || bareHomebrew(printed, rules)));
}

/** True only when the loaded spell is known to make no spell attack roll. */
function lacksSpellAttack(printed: Spell, rules: UseRules | null | undefined) {
  if (printed.attack || rules?.steps.some(step => step.test?.kind === "attack")) return false;
  return !(bareHomebrew(printed, rules) && !printed.saves.length);
}

/** Which row mark a cast option's change controls, if any. */
export const markForChange = (change?: CastOption["change"]): TargetMark | undefined =>
  change === "heightened" ? "heightened" : change === "careful" || change === "sculpt" ? "careful" : undefined;

/** A recurring save belongs to the creature receiving the effect, even when the initial step has no test. */
function hasSaveTarget({ steps, effect }: UseRules) {
  return steps.some(({ targets, test, results }) => {
    if (targets.who === "self") return false;
    return test?.kind === "save" || results.some(result => result.kind === "effect" &&
      (effect?.saves?.length || effect?.variants?.some(part => part.rules.saves?.length)));
  });
}

/** Only the initial save can carry a Careful mark. A later save can still justify paying for the option. */
function canChooseTarget(rules: UseRules, mark: TargetMark) {
  return mark === "heightened" ? hasSaveTarget(rules) : rules.steps.some(({ targets, test, when }) =>
    targets.who !== "self" && test?.kind === "save" && (!when || when.includes("cast")));
}

export function extended(duration: EffectDuration): EffectDuration {
  if (duration.kind !== "rounds" && duration.kind !== "minutes") return duration;
  const minute = duration.kind === "minutes" ? 1 : 10;
  if (duration.count < minute || duration.count >= 1440 * minute) return duration;
  return { ...duration, count: Math.min(1440 * minute, duration.count * 2) };
}

export interface SpellOptionContext {
  brief?: PcCastTerms["brief"];
  quick: boolean;
  payment?: PcCastingPayment;
  spell?: Pick<PcSpellView, "name" | "level" | "magic" | "details">;
  classId?: PcClassId;
}

/**
 * Only offer what the spell and payment can use. Shared across the encounter form, sheet cast dialog and server.
 * A spell can name a type in a later step alone. An instantaneous spell has no duration to extend, whatever it leaves behind.
 */
export function spellOptions(choices: CastChoice[], printed: Spell | null | undefined, level: number, { brief, quick, payment, spell, classId }: SpellOptionContext) {
  if (!choices.length) return choices;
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
  const spellName = printed?.name ?? spell?.name;
  const school = (printed?.school ?? spell?.magic?.school)?.toLowerCase();
  const baseLevel = printed?.level ?? spell?.level ?? level;
  const range = (printed?.range ?? spell?.details?.range ?? "").trim();
  return choices.flatMap((choice): CastChoice[] => {
    const { rule } = choice;
    if (rule.spells && (!spellName || !rule.spells.some(name => name.toLowerCase() === spellName.toLowerCase()))) return [];
    if (rule.ownClass && (!choice.classId || !classId || choice.classId !== classId)) return [];
    if (rule.school && school !== rule.school) return [];
    if (rule.slot && payment?.kind !== "slot") return [];
    if (rule.minLevel !== undefined && baseLevel < rule.minLevel) return [];
    if (rule.noAttackOrSave && (printed ? hasAttackOrSave(printed, rules) : !spell?.magic || !!spell.magic.attack || !!spell.magic.save)) return [];
    if (rule.rollsDamage && printed && lacksDamageRoll(printed, rules)) return [];
    if (rule.spellAttack && printed && lacksSpellAttack(printed, rules)) return [];
    if (rule.notSelf && /^self\b/i.test(range)) return [];
    switch (rule.change) {
      case "careful":
      case "sculpt":
      case "heightened": {
        const mark: TargetMark = rule.change === "heightened" ? "heightened" : "careful";
        if (!rules || canChooseTarget(rules, mark)) return [choice];
        // A printed save can be missing from the steps. A save explicitly on the caster alone does not qualify.
        const modeled = hasSaveTarget(rules);
        if (!modeled && (!printed?.saves?.length || rules.steps.some(step => step.test?.kind === "save"))) return [];
        const note = mark === "heightened"
          ? "Choose one creature at the table. The GM gives it Disadvantage on saves against this spell."
          : "When the save comes, the table decides who is protected. " + (modeled
            ? "The GM marks them Saved and turns off any half damage under Adjust."
            : "The GM counts them as Saved with no half damage.");
        return [{ ...choice, note: [choice.note, note].filter(Boolean).join(" ") }];
      }
      case "twin": return rules && gainsCreature(rules) ? [choice] : [];
      case "level": return [choice];
      case "secondTarget": return rules ? oneCreature(rules, printed!.level, level) ? [choice] : [] : rule.spells ? [choice] : [];
      case "extend": {
        const duration = rules?.effect?.duration;
        return brief || /\b\d+ (minutes?|hours?)\b/i.test(printed?.duration ?? "") && (!duration || extended(duration) !== duration) ? [choice] : [];
      }
      case "transmute": return eligible.length ? [{ ...choice, types: eligible }] : [];
      default: return rule.takes && !quick ? [] : [choice];
    }
  });
}

export function effectiveLevel(spell: Spell | undefined, level: number, options: SelectedOption[] = []) {
  const extra = options.filter(({ rule: { change } }) =>
    change === "level" || change === "twin" && !!spell && gainsCreature(spell.cast)).length;
  return level + extra;
}

function changeEffect<T extends LastingRules>(effect: T, extend: boolean, swap: PcCastOption["swap"], lines: string[]): T {
  const { changes, duration } = effect;
  return { ...effect, ...(extend && duration && { duration: extended(duration) }),
    ...(lines.length && { reminders: [...effect.reminders ?? [], ...lines.map(text => ({ context: "active" as const, text }))] }),
    ...(swap && changes && { changes: changes.map(change => change.kind !== "add" || change.to !== "damage" ? change : {
      ...change, ...(change.type?.toLowerCase() === swap.from && { type: swap.to }),
      ...(change.types && { types: replace(change.types, swap) }),
    }) }) };
}

const replace = (types: string[], { from, to }: NonNullable<PcCastOption["swap"]>) =>
  [...new Set(types.map(type => type.toLowerCase() === from ? to : type))];

/** Apply once, before the steps are resolved or frozen for a later use. Never mutate a catalog spell. */
export function changedRules(rules: UseRules, options: SelectedOption[] = [], charisma = 0, printed?: Spell, castLevel = 0): WholeRules {
  if (!options.length) return rules;
  const has = (change: CastChoice["rule"]["change"]) => options.some(row => row.rule.change === change);
  const swap = options.find(row => row.rule.change === "transmute")?.pick.swap;
  const extend = has("extend"), second = has("secondTarget");
  const { effect } = rules;
  // A sheet copy without Compendium data has no steps. Keep the paid option's note even there.
  const canMarkNow = (mark: TargetMark) => !printed && !rules.steps.length || canChooseTarget(rules, mark);
  const rawMarks = options.flatMap(({ name, rule: { change } }): NonNullable<WholeRules["marks"]> => {
    const mark = markForChange(change);
    if (!mark || !canMarkNow(mark)) return [];
    const limit = change === "heightened" ? 1 : change === "sculpt" ? 1 + castLevel : Math.max(1, charisma);
    return [{ name, mark, limit }];
  });
  // Careful and Sculpt share one protection mark on a target row. Combine their limits into one control when both are ticked.
  const protect = rawMarks.filter(row => row.mark === "careful");
  const marks: NonNullable<WholeRules["marks"]> = [
    ...rawMarks.filter(row => row.mark !== "careful"),
    ...(protect.length === 1 ? protect : protect.length > 1 ? [{ mark: "careful" as const, name: "Protected", limit: protect.reduce((sum, row) => sum + row.limit, 0) }] : []),
  ];
  const steps = rules.steps.map(step => {
    const { targets } = step;
    const atCast = !step.when || step.when.includes("cast");
    return { ...step, ...(second && atCast && targets.who === "creatures" && targets.count && { targets: {
      ...targets, count: { ...targets.count, base: targets.count.base + 1 },
    } }), ...(swap && { results: step.results.map(result => result.kind === "damage"
      ? { ...result, damageTypes: replace(result.damageTypes, swap) } : result) }) };
  });
  const laterSave = steps.some(step => step.test?.kind === "save" && step.when?.some(when => when !== "cast"));
  const area = marks.some(row => row.mark === "heightened") && laterSave;
  // Some areas start on the caster alone. Give the chosen creature a row without applying the area to it now.
  const choose = area && !steps.some(step => step.targets.who !== "self" && (!step.when || step.when.includes("cast")));
  if (choose) steps.push({ targets: { who: "creatures", count: null }, test: null, results: [] });
  const lines = [
    ...options.flatMap(({ rule }) => rule.adds ?? []),
    ...(swap ? [`Transmuted: ${swap.from} → ${swap.to}`] : []),
    ...(area ? ["Heightened: Disadvantage on saves only for the creature chosen at casting. No change to checks or other creatures."] : []),
  ];
  // Adding a reminder to an otherwise empty base would make it another selectable variant.
  const bare = variantsOf(rules)?.itself === false;
  return { ...rules, steps, ...(choose && { markStep: steps.length - 1 }), ...(marks.length && { marks }),
    ...(effect && { effect: {
      ...changeEffect(effect, extend, swap, bare ? [] : lines),
      ...(effect.variants && { variants: effect.variants.map(part => ({ ...part,
        rules: changeEffect(part.rules, extend, swap, bare || part.rules.reminders ? lines : []),
      })) }),
    } }),
  };
}
