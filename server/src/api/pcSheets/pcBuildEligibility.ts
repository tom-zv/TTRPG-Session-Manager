import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireRequest, PcBuild, PcFeatureChoice, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { parsePcOriginRef } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { isPcStyleFamily, repeatsPcFreePick, type PcFreePick, type PcHeldPick } from "shared/domain/encounters/dnd5e/pcPrerequisites.js";
import { repeatsDiscipline } from "shared/domain/encounters/dnd5e/pcMonk/disciplineChanges.js";
import { ValidationError } from "src/api/HttpErrors.js";
import type { BuildResolver } from "./pcBuildResolver.js";

// ─── Repeated free picks (D5) ─────────────────────────────────────────────────
// The only catalog-eligibility refusal on a build write. An unmet prerequisite is never refused here: the picker
// tags it and the save stores it like any other pick, with no marker. A free pick of an elemental discipline that
// repeats one the same owner holds at another key of the same progression is refused, as is a Fighting Style already
// held or a maneuver the same subclass already asked for, in any printing, whichever path stored it
// (explicit answer, acquisition, nested feature answer, refresh). Which picks are new is followed through each stage of
// the write (`FreePickTracker`); the check itself runs once on the final build, so same-save picks and swaps are judged
// as they end up.

interface Answer {
  owner: PcOriginRef;
  optionId: number;
  /** Where the answers live in the resolved build. */
  path: string;
  choices: readonly PcFeatureChoice[];
}

function answersOf(build: PcBuild): Answer[] {
  const answers: Answer[] = [];
  build.classes.forEach((entry, index) => {
    const at = `build.classes.${index}`;
    if (entry.origin.catalogId !== undefined) {
      answers.push({ owner: `class:${entry.id}`, optionId: entry.origin.catalogId, path: `${at}.origin.choices`, choices: entry.origin.choices });
    }
    if (entry.subclass?.catalogId !== undefined) {
      answers.push({ owner: `subclass:${entry.id}`, optionId: entry.subclass.catalogId, path: `${at}.subclass.choices`, choices: entry.subclass.choices });
    }
  });
  if (build.species?.catalogId !== undefined) {
    answers.push({ owner: "species", optionId: build.species.catalogId, path: "build.species.choices", choices: build.species.choices });
  }
  if (build.background?.catalogId !== undefined) {
    answers.push({ owner: "background", optionId: build.background.catalogId, path: "build.background.choices", choices: build.background.choices });
  }
  build.features.forEach((feature, index) => {
    if (feature.source.catalogId === undefined) return;
    answers.push({ owner: `feature:${feature.id}`, optionId: feature.source.catalogId, path: `build.features.${index}.choices`, choices: feature.choices });
  });
  return answers;
}

const pickKey = (owner: PcOriginRef, optionId: number, key: string, targetId: number) => `${owner} ${optionId} ${key} ${targetId}`;

/** Every resolved pick of the build, by `pickKey`. */
function picksOf(build: PcBuild): Set<string> {
  return new Set(answersOf(build).flatMap(({ owner, optionId, choices }) => choices.flatMap(choice =>
    choice.selections.flatMap(pick => pick.catalogId === undefined ? [] : [pickKey(owner, optionId, choice.key, pick.catalogId)]))));
}

/**
 * Which picks of a write are new (D5), followed through every stage of it. A pick is held, and never judged, while the
 * locked stored build holds the same target under the same owner (same local ref and catalog option) and choice key
 * and every stage since has kept it: a held repeat from before this rule survives unrelated saves and refresh, and
 * replaying a slot's own pick is no repeat. A pick a stage releases or replaces is new once any later stage takes it
 * again, even in the same write (04-R1). Each new pick remembers the stage that last introduced it, so a collision of
 * two new picks is reported at the later one (04-R3).
 */
export class FreePickTracker {
  private readonly held: Set<string>;
  private alive: Set<string>;
  private readonly introduced = new Map<string, number>();
  private stage = 0;

  constructor(stored: PcBuild | null) {
    this.held = stored ? picksOf(stored) : new Set();
    this.alive = new Set(this.held);
  }

  /** Records the build as one stage of the write left it: resolution, the releases, each acquisition in order. */
  see(build: PcBuild): void {
    this.stage += 1;
    const now = picksOf(build);
    for (const pick of this.held) if (!now.has(pick)) this.held.delete(pick);
    for (const pick of now) if (!this.alive.has(pick)) this.introduced.set(pick, this.stage);
    this.alive = now;
  }

  /**
   * Refuses a new or changed free pick that repeats a discipline, style or maneuver (D5), with the neutral
   * field-level 400 every other unavailable target gets. `build` is the write's final build (recorded as its last
   * stage). Every surviving pick of the owner counts as accepted, including picks made earlier in the same write.
   * Both sides of the comparison read each owner's definition once, through the write's player-scoped resolver, so a
   * visibility change committed during the write cannot set them apart (04-R2). An owner it cannot read was refused
   * (or held unchanged) before this runs. `acquire`: the save's requests, to report a pick at the request that sent it.
   */
  async refuse(resolver: BuildResolver, build: PcBuild, acquire: readonly PcAcquireRequest[] = []): Promise<void> {
    this.see(build);
    const answers = answersOf(build);
    const fresh = answers.flatMap((answer, a) => answer.choices.flatMap((choice, c) => choice.selections.flatMap((pick, s) => {
      const targetId = pick.catalogId;
      if (targetId === undefined) return [];
      const id = pickKey(answer.owner, answer.optionId, choice.key, targetId);
      return this.held.has(id) ? []
        : [{ answer, key: choice.key, targetId, order: [this.introduced.get(id) ?? 0, a, c, s], path: `${answer.path}.${c}.selections.${s}.catalogId` }];
    })));
    if (!fresh.length) return;

    // A style can be repeated from any owner; the rest only by picks of the owner that took something new.
    const targets = new Map<number, PcCatalogOptionDetail | null>();
    const target = async (id: number) => {
      if (!targets.has(id)) targets.set(id, await resolver.option(id));
      return targets.get(id) ?? undefined;
    };
    const freshOwners = new Set(fresh.map(({ answer }) => answer.owner));
    const styles = (await Promise.all(fresh.map(entry => target(entry.targetId)))).some(option => option?.families?.some(isPcStyleFamily));
    const accepted: PcFreePick[] = [];
    for (const { owner, optionId, choices } of answers) {
      if (!styles && !freshOwners.has(owner)) continue;
      const option = await resolver.option(optionId);
      for (const { key, selections } of choices) {
        const choice = option?.choices.find(entry => entry.key === key);
        if (choice) for (const pick of selections) {
          if (pick.catalogId !== undefined) accepted.push({ owner, choice, targetId: pick.catalogId, target: await target(pick.catalogId) });
        }
      }
    }
    const held: PcHeldPick[] = [];
    if (styles) for (const { from, source } of build.features) {
      const found = from || source.catalogId === undefined ? undefined : await target(source.catalogId);
      if (found) held.push(found);
    }
    // Two new picks that repeat each other are reported at the one taken later: the earlier one was legal when made.
    let refused: (typeof fresh)[number] | undefined;
    for (const candidate of fresh) {
      const option = await resolver.option(candidate.answer.optionId);
      const choice = option?.choices.find(entry => entry.key === candidate.key);
      if (!choice) continue;
      const pick = { owner: candidate.answer.owner, choice, targetId: candidate.targetId, target: await target(candidate.targetId) };
      if (!(repeatsDiscipline(option, pick, accepted) ?? repeatsPcFreePick(pick, accepted, held))) continue;
      if (!refused || later(candidate.order, refused.order)) refused = candidate;
    }
    if (!refused) return;
    throw new ValidationError("Invalid character build.", [{
      path: requestPath(acquire, refused.answer, refused.key, refused.targetId) ?? refused.path, message: "The option is not available.",
    }]);
  }
}

/** Whether `order` sorts after `than`, compared entry by entry. */
function later(order: readonly number[], than: readonly number[]): boolean {
  const i = order.findIndex((value, index) => value !== than[index]);
  return i >= 0 && order[i] > than[i];
}

/** The `acquire.N.selections.M.selections.S.catalogId` path of the request that sent this pick, if one did. */
function requestPath(acquire: readonly PcAcquireRequest[], answer: Answer, key: string, targetId: number): string | undefined {
  const { kind, id } = parsePcOriginRef(answer.owner);
  // The last request that sent it set the final answer.
  for (const [r, request] of [...acquire.entries()].reverse()) {
    if (request.optionId !== answer.optionId) continue;
    if ((kind === "class" || kind === "subclass") && request.classId !== undefined && request.classId !== id) continue;
    if (kind === "feature" && request.featureId !== undefined && request.featureId !== id) continue;
    for (const [m, sent] of (request.selections ?? []).entries()) {
      if (sent.key !== key) continue;
      const s = sent.selections.findIndex(pick => pick.catalogId === targetId);
      if (s >= 0) return `acquire.${r}.selections.${m}.selections.${s}.catalogId`;
    }
  }
  return undefined;
}
