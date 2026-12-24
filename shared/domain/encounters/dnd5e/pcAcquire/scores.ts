import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcAcquireEntity, PcAcquireLine, PcBuild, PcFeatureChoice, PcOrigin, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { pcSaveOf } from "../pcTraining.js";
import { inSelected, isCastingAbilityChoice, pcSelectedBranches } from "./branches.js";
import { abilityOf, updateOwnerOrigin } from "./origins.js";
import { pcParentGrants, replacedMark } from "./lineage.js";
import { isPcCappedMarkOf, pcCappedPoints } from "./marks.js";

// ─── Ability scores ───────────────────────────────────────────────────────────

/** The awards with one indivisible answer, including authored ceilings on plain increases. */
export function pcAbilityAward(option: PcCatalogOptionDetail, key: string): Extract<PcCatalogChoice, { ceiling?: number }> | undefined {
  const choice = option.choices.find(entry => entry.key === key);
  if (choice?.kind === "ability" && (choice.linkedSave || choice.ceiling)) return choice;
  if (choice?.kind === "weightedAbility" && (choice.ceiling || option.kind === "feat")) return choice;
  return undefined;
}

/** The points of an increase that fit under its maximum. A score raised past it by hand stays. */
export const pcFittingPoints = (score: number, points: number, ceiling: number): number => Math.min(points, Math.max(0, ceiling - score));

/**
 * The placements of one distribution that waste the fewest points, in the order of its weights, when none of them fits
 * whole under the choice's maximum: the maximum then wastes the point, it does not forbid the answer. Empty while one
 * fits, so an ability with room is never passed over.
 */
export function pcWastingPlacements(
  { values, ceiling }: Pick<Extract<PcCatalogChoice, { kind: "weightedAbility" }>, "values" | "ceiling">, weights: readonly number[],
  scores: Partial<PcAcquireEntity["abilityScores"]>,
): PcAbility[][] {
  if (ceiling === undefined) return [];
  const abilities = values.flatMap(value => abilityOf(value.value) ?? []);
  let least = Infinity;
  let found: PcAbility[][] = [];
  const place = (placed: PcAbility[], wasted: number) => {
    if (wasted > least) return;
    if (placed.length === weights.length) {
      if (wasted < least) [least, found] = [wasted, []];
      found.push(placed);
      return;
    }
    const weight = weights[placed.length];
    for (const ability of abilities) {
      if (!placed.includes(ability)) place([...placed, ability], wasted + weight - pcFittingPoints(scores[ability] ?? 0, weight, ceiling));
    }
  };
  place([], 0);
  return least > 0 ? found : [];
}

/**
 * A save's per-ability decrease of the scores it sends below the held ones (`held − sent`, below 0 for a raise), which the
 * releases of that save consume: points the request lowered already are not taken again, the points of a penalty it gave
 * back already are not given again, and each point counts once, across the background's and every feature's releases
 * (14-R1, Q51). An ability it does not name was not sent.
 */
export type PcScoreDecrease = Map<PcAbility, number>;

/** Lowers one ability by the points released, less what the save's decrease already took (consumed here). */
function releasePoints(scores: Record<PcAbility, number>, build: PcBuild, ability: PcAbility, amount: number, decrease?: PcScoreDecrease) {
  const moved = decrease?.get(ability) ?? 0;
  // Only a raise in the request stands for a penalty, and only a lowering for an increase.
  const taken = amount < 0 ? Math.max(amount, Math.min(0, moved)) : Math.min(amount, Math.max(0, moved));
  if (taken !== 0) decrease!.set(ability, moved - taken);
  if (amount < 0) {
    scores[ability] = clampScore(scores[ability] - (amount - taken));
    return;
  }
  const score = scores[ability];
  const floor = Math.min(build.originScores?.base[ability] ?? 1, score);
  scores[ability] = Math.max(floor, score - (amount - taken));
}

/** The points one picked ability stands for. */
const pickedAmount = (pick: PcFeatureChoice["selections"][number], definition: PcCatalogChoice | undefined) =>
  pick.weight ?? (definition?.kind === "ability" ? definition.amount : undefined) ?? 1;

export interface AppliedIncrease { mark: string; ability: PcAbility; amount: number }

/**
 * The points `origin` applied for these stored answers (their `choice.<key>.<ability>` marks), by the weights stored. A
 * refresh can remove their definitions entirely. `all`: every ability answer (a direct removal, 14b), else only awards
 * and linked saves.
 */
export function pcAnsweredIncreases(origin: PcOrigin, answers: readonly PcFeatureChoice[], option: PcCatalogOptionDetail, all = true): AppliedIncrease[] {
  return answers.flatMap(answer => {
    const definition = option.choices.find(entry => entry.key === answer.key);
    const plain = all && (definition ? (definition.kind === "ability" && !isCastingAbilityChoice(definition)) || definition.kind === "weightedAbility" : true);
    if (!plain && !pcAbilityAward(option, answer.key) && !answer.distribution && answer.category !== "save" && answer.key !== "dragonmark-ability") return [];
    return answer.selections.flatMap(pick => {
      const ability = pcSaveOf(pick.key);
      const mark = `choice.${answer.key}.${ability}`;
      return ability && origin.applied?.includes(mark)
        ? [{ mark, ability, amount: pcCappedPoints(origin.applied, mark) ?? pickedAmount(pick, definition) }] : [];
    });
  });
}

/** Every increase `origin`'s marks applied: by its stored `answers` (their weights), and a mark no answer names as its option names it now. */
export function pcAppliedIncreases(origin: PcOrigin, answers: readonly PcFeatureChoice[], option: PcCatalogOptionDetail): AppliedIncrease[] {
  const named = new Set(answers.flatMap(answer => answer.selections.map(pick => `choice.${answer.key}.${pcSaveOf(pick.key)}`)));
  return [...pcAnsweredIncreases(origin, answers, option), ...standardIncreases(origin, option).filter(({ mark }) => !named.has(mark))];
}

/** `state` less these increases of `owner`, their marks (and what a maximum left of them) with them. */
function releaseIncreases(
  state: { build: PcBuild; entity: PcAcquireEntity }, owner: PcOriginRef, origin: PcOrigin, increases: readonly AppliedIncrease[], decrease?: PcScoreDecrease,
) {
  if (!increases.length) return state;
  const abilityScores = { ...state.entity.abilityScores };
  for (const { ability, amount } of increases) releasePoints(abilityScores, state.build, ability, amount, decrease);
  const remove = new Set(increases.flatMap(({ mark }) => [mark, `prior.save:${mark}`,
    ...(origin.applied ?? []).filter(entry => isPcCappedMarkOf(entry, mark))]));
  return { build: withoutMarks(state.build, owner, origin, remove), entity: { ...state.entity, abilityScores } };
}

/** Release only points actually applied by these answers (`pcAnsweredIncreases`, with its `all`). */
export function pcReleaseAbilityAnswers(
  state: { build: PcBuild; entity: PcAcquireEntity }, owner: PcOriginRef, origin: PcOrigin,
  option: PcCatalogOptionDetail, dropped: readonly PcFeatureChoice[], decrease?: PcScoreDecrease, all = false,
) {
  return releaseIncreases(state, owner, origin, pcAnsweredIncreases(origin, dropped, option, all), decrease);
}

/** The owner without these marks, while it still links the same option. */
function withoutMarks(build: PcBuild, owner: PcOriginRef, origin: PcOrigin, remove: ReadonlySet<string>): PcBuild {
  return updateOwnerOrigin(build, owner, current => {
    if (current.catalogId !== origin.catalogId) return current;
    const next = { ...current, applied: current.applied?.filter(mark => !remove.has(mark)) };
    if (!next.applied?.length) delete next.applied;
    return next;
  });
}

/** Releases every increase an owner the save removed outright applied (design §1, 14b, `pcAppliedIncreases`). */
export function pcReleaseIncreaseMarks(
  state: { build: PcBuild; entity: PcAcquireEntity }, owner: PcOriginRef, origin: PcOrigin, option: PcCatalogOptionDetail,
  answers: readonly PcFeatureChoice[], decrease?: PcScoreDecrease,
) {
  return releaseIncreases(state, owner, origin, pcAppliedIncreases(origin, answers, option), decrease);
}

/**
 * `state`, a save of `previous`, less what the features it no longer holds, and the answers its features dropped, had
 * applied, as the server releases them. An option missing from `options` releases nothing here. `decrease`: what the save
 * lowers each score by itself.
 */
export function pcReleaseDroppedIncreases(
  previous: PcBuild, state: { build: PcBuild; entity: PcAcquireEntity }, options: ReadonlyMap<number, PcCatalogOptionDetail>, decrease?: PcScoreDecrease,
) {
  return pcDroppedIncreaseOwners(previous, state.build).reduce((current, { feature, held, dropped }) => {
    const option = options.get(feature.source.catalogId!);
    if (!option) return current;
    return held
      ? pcReleaseAbilityAnswers(current, `feature:${feature.id}`, feature.source, option, dropped, decrease, true)
      : pcReleaseIncreaseMarks(current, `feature:${feature.id}`, feature.source, option, feature.choices, decrease);
  }, state);
}

/** The features of `previous` whose applied increases `next` may give up: gone from it, relinked, or with a dropped answer. */
function pcDroppedIncreaseOwners(previous: PcBuild, next: PcBuild) {
  return previous.features.flatMap(feature => {
    const { source } = feature;
    if (source.catalogId === undefined || !source.applied?.some(mark => mark.startsWith("choice.") || mark.startsWith("fixed."))) return [];
    const held = next.features.find(entry => entry.id === feature.id && entry.source.catalogId === source.catalogId);
    const dropped = feature.choices.filter(answer => !held?.choices.some(entry => entry.key === answer.key));
    return held && !dropped.length ? [] : [{ feature, held, dropped }];
  });
}

/**
 * One accepted answer spends the entire award. A player cannot tick just one point or just the save. With the `scores`
 * they are added to, a chosen increase fits under its ceiling on top of the option's other increases taken with it.
 */
export function pcAbilityIssue(
  option: PcCatalogOptionDetail, answers: readonly PcFeatureChoice[], lines: readonly PcAcquireLine[], selected: ReadonlySet<string>,
  scores?: PcAcquireEntity["abilityScores"],
): { key: string; message: string } | undefined {
  for (const answer of answers) {
    const choice = pcAbilityAward(option, answer.key);
    if (!choice) continue;
    const linked = choice.kind === "ability" && choice.linkedSave;
    const required = answer.selections.flatMap(pick => {
      const mark = `choice.${answer.key}.${pcSaveOf(pick.key)}`;
      return [`${option.id}:abilityIncrease:${mark}`, ...(linked ? [`${option.id}:save:${mark}`] : [])];
    });
    const over = scores && choice.ceiling && answer.selections.some(pick => {
      const ability = pcSaveOf(pick.key);
      const taken = lines.filter(line => line.apply?.kind === "abilityIncrease" && line.apply.ability === ability && selected.has(line.key) && !line.alreadyPresent);
      return ability && taken.some(line => required.includes(line.key) && line.apply?.kind === "abilityIncrease" && line.apply.amount > 0)
        && taken.reduce((sum, { apply }) => sum + (apply?.kind === "abilityIncrease" ? apply.amount : 0), scores[ability]) > choice.ceiling!;
    });
    if (over || !required.length || required.some(key => !lines.some(line => line.key === key && line.apply))) {
      const limit = choice.ceiling ? ` The increase cannot take a score above ${choice.ceiling}.` : "";
      return { key: answer.key, message: `Choose an eligible ability.${limit}` };
    }
    if (required.some(key => !selected.has(key) && !lines.some(line => line.key === key && line.alreadyPresent))) {
      return { key: answer.key, message: linked ? "Take the increase and its saving throw together." : "Take every point of the chosen increase." };
    }
  }
  return undefined;
}

export const clampScore = (score: number) => Math.min(30, Math.max(1, score));

/**
 * The increase each of a background's standard ability marks stands for (`fixed.<ability>`, `choice.<key>.<ability>`),
 * as the sheet reads them: a split gives its weights in the order the abilities were chosen.
 */
function standardIncreases(origin: PcOrigin, option: PcCatalogOptionDetail): { mark: string; ability: PcAbility; amount: number }[] {
  const marks = origin.applied ?? [];
  return marks.flatMap(mark => {
    const fixed = /^fixed\.(\w+)$/.exec(mark);
    if (fixed) {
      const ability = abilityOf(fixed[1]);
      // The points a maximum left of it are recorded, whatever the option says now.
      const capped = ability && pcCappedPoints(marks, mark);
      if (ability && capped !== undefined) return [{ mark, ability, amount: capped }];
      // Less what a lineage replaced and what another alternative holds (14b).
      const replaced = new Set(marks.flatMap(entry => replacedMark(entry)?.id ?? []));
      const selected = pcSelectedBranches(option, [], origin.choices ?? []);
      const ids = pcParentGrants(option).increases;
      const amount = (option.metadata.abilityIncreases ?? []).reduce((sum, entry, index) => abilityOf(entry.ability) === ability
        && inSelected(selected)(entry) && !(ids.length === option.metadata.abilityIncreases?.length && replaced.has(ids[index].id)) ? sum + entry.amount : sum, 0);
      return ability ? [{ mark, ability, amount }] : [];
    }
    const picked = /^choice\.(.+)\.(\w+)$/.exec(mark);
    const choice = picked ? option.choices.find(entry => entry.key === picked[1]) : undefined;
    const ability = abilityOf(picked?.[2]);
    if (!picked || !ability || !choice || (choice.kind !== "weightedAbility" && (choice.kind !== "ability" || isCastingAbilityChoice(choice)))) return [];
    const capped = pcCappedPoints(marks, mark);
    if (capped !== undefined) return [{ mark, ability, amount: capped }];
    if (choice.kind !== "weightedAbility") return [{ mark, ability, amount: "amount" in choice ? choice.amount ?? 1 : 1 }];
    const ofChoice = marks.filter(entry => entry.startsWith(`choice.${picked[1]}.`));
    const weights = choice.distributions.find(distribution => distribution.length === ofChoice.length) ?? [];
    return [{ mark, ability, amount: weights[ofChoice.indexOf(mark)] ?? 1 }];
  });
}
