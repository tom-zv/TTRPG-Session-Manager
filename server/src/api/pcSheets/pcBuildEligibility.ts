import type { PoolConnection } from "mysql2/promise";
import type { PcAcquireRequest, PcBuild, PcFeatureChoice, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import type { PcEligibilityPick } from "shared/DTO/pcCatalog/eligibility.js";
import { parsePcOriginRef } from "shared/domain/encounters/dnd5e/pcAcquire.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { pcFreePickCheck } from "src/api/compendium/pcCatalog/pcEligibilityService.js";
import type { BuildResolver } from "./pcBuildResolver.js";

// ─── Repeated free picks (D5) ─────────────────────────────────────────────────
// The only catalog-eligibility refusal on a build write. An unmet prerequisite is never refused here: the picker
// tags it and the save stores it like any other pick, with no marker. A free pick of an elemental discipline that
// repeats one the same owner holds at another key of the same progression is refused, whichever path stored it
// (explicit answer, acquisition, nested feature answer, refresh). The check runs once on the resolved build, after
// every release and acquisition of the write, so same-save picks, swaps and released slots are judged as they end up.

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

/**
 * Refuses a new or changed free pick that repeats a discipline in the same progression (D5), with the neutral
 * field-level 400 every other unavailable target gets. A pick is retained, and never judged, when the locked `stored`
 * build holds the same target under the same owner (same local ref and catalog option) and choice key: a held repeat
 * from before this rule survives unrelated saves and refresh, and replaying a slot's own pick is no repeat. Every
 * surviving pick of the owner counts as accepted, including picks made earlier in the same write. Definitions come
 * from the write's player-scoped resolver; an owner it cannot read was refused (or held unchanged) before this runs.
 * `acquire`: the save's requests, to report a pick at the request path that sent it.
 */
export async function refuseRepeatedFreePicks(
  connection: PoolConnection, resolver: BuildResolver, campaignId: number, stored: PcBuild | null, build: PcBuild,
  acquire: readonly PcAcquireRequest[] = [],
): Promise<void> {
  const held = new Set(stored ? answersOf(stored).flatMap(({ owner, optionId, choices }) => choices.flatMap(choice =>
    choice.selections.flatMap(pick => pick.catalogId === undefined ? [] : [pickKey(owner, optionId, choice.key, pick.catalogId)]))) : []);
  const answers = answersOf(build);
  const fresh = answers.flatMap(answer => answer.choices.flatMap((choice, c) => choice.selections.flatMap((pick, s) =>
    pick.catalogId === undefined || held.has(pickKey(answer.owner, answer.optionId, choice.key, pick.catalogId)) ? []
      : [{ answer, choice, targetId: pick.catalogId, path: `${answer.path}.${c}.selections.${s}.catalogId` }])));
  if (!fresh.length) return;

  // Only picks of the owners that took something new can be repeated by it.
  const owners = new Set(fresh.map(({ answer }) => answer.owner));
  const accepted: PcEligibilityPick[] = answers.filter(answer => owners.has(answer.owner)).flatMap(({ owner, optionId, choices }) =>
    choices.flatMap(({ key, selections }) => selections.flatMap(pick =>
      pick.catalogId === undefined ? [] : [{ owner, optionId, key, targetId: pick.catalogId }])));
  const repeats = await pcFreePickCheck(connection, campaignId, accepted);
  for (const { answer, choice, targetId, path } of fresh) {
    const definition = (await resolver.option(answer.optionId))?.choices.find(entry => entry.key === choice.key);
    if (!definition || !repeats({ owner: answer.owner, choice: definition, targetId })) continue;
    throw new ValidationError("Invalid character build.", [{ path: requestPath(acquire, answer, choice.key, targetId) ?? path, message: "The option is not available." }]);
  }
}

/** The `acquire.N.selections.M.selections.S.catalogId` path of the request that sent this pick, if one did. */
function requestPath(acquire: readonly PcAcquireRequest[], answer: Answer, key: string, targetId: number): string | undefined {
  const { kind, id } = parsePcOriginRef(answer.owner);
  for (const [r, request] of acquire.entries()) {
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
