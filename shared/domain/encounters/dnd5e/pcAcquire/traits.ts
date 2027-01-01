import type { PcCatalogBranch, PcCatalogDefense, PcCatalogOptionDetail, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireEntity, PcAcquireLine, PcBuild, PcBuildPatch, PcOrigin, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { PC_REPLACED_MARK, TRAIT_MARK } from "./marks.js";
import { pcOriginAt, pcTrainingOwners, same, updateOwnerOrigin } from "./origins.js";
import { PC_BRANCH_CHOICE } from "./branches.js";
import { pcMarkSelected } from "../pcBranchMarks.js";
import { pcEffectMark, pcFixedSpeedMarks } from "../pcSheet.js";

// ─── Accepted defenses and senses ─────────────────────────────────────────────
// Each source records the actual grant, not a lookup into today's catalog. The first manual
// value travels with every overlapping claim, so removal order cannot turn a grant into a
// permanent manual entry. Item effects are calculated separately and never enter this list.

export const sensePattern = (sense: string) => new RegExp(`^\\s*${sense}\\b\\D*(\\d+)`, "i");
export const titleCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

// A sheet read can carry SQL NULL. A write accepts an omitted note or text.
const writableDefense = <T extends { conditionNote?: string }>({ conditionNote, ...row }: T) =>
  conditionNote == null ? row : { ...row, conditionNote };

/** The only stat-block fields a plan may carry through a build write. */
export function pcAcquireEntity({ abilityScores, speeds, senses, resistances, immunities, vulnerabilities, conditionImmunities }: PcAcquireEntity): PcAcquireEntity {
  return {
    abilityScores, speeds, ...(senses && { senses }),
    ...(resistances && { resistances: resistances.map(writableDefense) }), ...(immunities && { immunities: immunities.map(writableDefense) }),
    ...(vulnerabilities && { vulnerabilities: vulnerabilities.map(writableDefense) }),
    ...(conditionImmunities && { conditionImmunities: conditionImmunities.map(writableDefense) }),
  };
}
type Defense = Extract<PcBuildPatch, { kind: "defense" }>;
type Sense = Extract<PcBuildPatch, { kind: "sense" }>;
/** A fixed speed that only one alternative of a group gives. Every other speed is a plain line of the plan. */
type BranchSpeed = { kind: "speed"; mode: string; distance: number; branch: PcCatalogBranch };
export type Trait = Defense | Sense | BranchSpeed;
type AcceptedTrait = (Defense & { prior?: true }) | (Sense & { prior?: string }) | (BranchSpeed & { prior?: number });

/** The alternative that gives one of the option's fixed speeds, when only one does. */
export const branchOfSpeed = ({ metadata }: PcCatalogOptionDetail, mode: string): PcCatalogBranch | undefined =>
  Object.entries(metadata.speedBranches ?? {}).find(([name]) => name === mode)?.[1];

const defenseLabels: Record<PcCatalogDefense, string> = {
  resistances: "resistance", immunities: "immunity", vulnerabilities: "vulnerability", conditionImmunities: "immunity",
};

export function pcDefenseValue(value: PcCatalogValue): value is PcCatalogValue & { category: PcCatalogDefense } {
  return value.category !== undefined && Object.hasOwn(defenseLabels, value.category)
    && value.value.startsWith(`${value.category}:`) && value.value.length > value.category.length + 1;
}

export function pcTraitLabel(trait: Trait): string {
  if (trait.kind === "speed") return `${titleCase(trait.mode)} speed ${trait.distance} ft.`;
  const label = trait.kind === "sense" ? `${titleCase(trait.sense)} ${trait.mode === "add" ? "+" : ""}${trait.distance} ft.`
    : `${titleCase(trait.value)} ${defenseLabels[trait.category]}`;
  return trait.conditionNote ? `${label} (${trait.conditionNote})` : label;
}

const isTrait = (patch: PcBuildPatch | undefined): patch is Trait =>
  patch?.kind === "sense" || patch?.kind === "defense" || (patch?.kind === "speed" && !("relativeTo" in patch) && patch.branch !== undefined);

/** Only the server writes these marks. The wire validator bounds each applied mark. */
export function readTrait(mark: string): AcceptedTrait[] {
  if (!mark.startsWith(TRAIT_MARK)) return [];
  const trait: AcceptedTrait = JSON.parse(mark.slice(TRAIT_MARK.length));
  return [trait];
}

const sameDefense = (a: Defense, b: Defense) => a.category === b.category && same(a.value, b.value) && a.conditionNote === b.conditionNote;
const sameBranch = (a: { branch?: PcCatalogBranch }, b: { branch?: PcCatalogBranch }) =>
  a.branch?.groupId === b.branch?.groupId && a.branch?.alternativeId === b.branch?.alternativeId;
export function sameTrait(a: Trait, b: Trait): boolean {
  if (!sameBranch(a, b)) return false;
  if (a.kind === "speed") return b.kind === "speed" && a.mode === b.mode && a.distance === b.distance;
  if (b.kind === "speed") return false;
  if (a.grantId !== b.grantId) return false;
  if (a.kind === "sense") return b.kind === "sense" && a.sense === b.sense && a.distance === b.distance && a.mode === b.mode && a.conditionNote === b.conditionNote;
  return b.kind === "defense" && sameDefense(a, b) && a.choice === b.choice;
}

export function pcHasDefense(entity: PcAcquireEntity, grant: Defense): boolean {
  return !!entity[grant.category]?.some(entry => same("damageType" in entry ? entry.damageType : entry.conditionName, grant.value)
    && (entry.conditionNote ?? undefined) === grant.conditionNote);
}

function setDefense(entity: PcAcquireEntity, grant: Defense, give: boolean): PcAcquireEntity {
  const { category, value, conditionNote } = grant;
  if (pcHasDefense(entity, grant) === give) return entity;
  const note = conditionNote ? { conditionNote } : {};
  if (category === "conditionImmunities") {
    const rows = entity.conditionImmunities ?? [];
    return { ...entity, conditionImmunities: give ? [...rows, { conditionName: value, ...note }]
      : rows.filter(entry => !same(entry.conditionName, value) || (entry.conditionNote ?? undefined) !== conditionNote) };
  }
  const rows = entity[category] ?? [];
  return { ...entity, [category]: give ? [...rows, { damageType: value, ...note }]
    : rows.filter(entry => !same(entry.damageType, value) || (entry.conditionNote ?? undefined) !== conditionNote) };
}

export function pcAcceptedTraits(build: PcBuild, exceptHeldBy?: PcBuild) {
  return pcTrainingOwners(build).flatMap(({ ref, origin }) => {
    const marks = origin.applied ?? [];
    const other = exceptHeldBy && pcOriginAt(exceptHeldBy, ref);
    const retained = other?.catalogId === origin.catalogId ? other?.applied : undefined;
    return marks.filter(mark => !retained?.includes(mark)).flatMap(readTrait)
      .filter(grant => grant.kind === "speed" || !grant.grantId || !marks.includes(PC_REPLACED_MARK + grant.grantId))
      .map(grant => grant.kind === "speed" ? { ...grant, source: origin.name } : grant);
  });
}

const senseText = (entity: PcAcquireEntity, sense: string) => entity.senses?.find(text => sensePattern(sense).test(text));

export function recordTrait(build: PcBuild, ref: PcOriginRef, entity: PcAcquireEntity, grant: Trait): PcBuild {
  const others = pcAcceptedTraits(build);
  let prior: true | string | number | undefined;
  if (grant.kind === "defense") {
    const held = others.find(other => other.kind === "defense" && sameDefense(grant, other));
    prior = held ? held.prior : pcHasDefense(entity, grant) || undefined;
  } else if (grant.kind === "speed") {
    const held = others.find(other => other.kind === "speed" && other.mode === grant.mode);
    prior = held ? held.prior : entity.speeds[grant.mode];
  } else if (!grant.conditionNote) {
    const held = others.find(other => other.kind === "sense" && !other.conditionNote && other.sense === grant.sense);
    prior = held ? held.prior : senseText(entity, grant.sense);
  }
  const mark = TRAIT_MARK + JSON.stringify({ ...grant, prior });
  return updateOwnerOrigin(build, ref, origin => ({ ...origin, applied: [...new Set([...origin.applied ?? [], mark])] }));
}

/** The marks without the defenses the option prints above this class level: they go with a level taken back. */
export function pcTraitsThroughLevel<T extends PcOrigin>(origin: T, option: PcCatalogOptionDetail | undefined, level: number): T {
  const above = (option?.metadata.defenses ?? []).filter(entry => (entry.level ?? 0) > level);
  if (!above.length || !origin.applied) return origin;
  const applied = origin.applied.filter(mark => !readTrait(mark).some(trait => trait.kind === "defense"
    && above.some(entry => entry.category === trait.category && entry.value === trait.value && sameBranch(entry, trait))));
  return applied.length === origin.applied.length ? origin : { ...origin, applied };
}

/** An explicit refresh discards obsolete lines. Ordinary saves only release displaced answers, and the effects those gave. */
function retainedTraits(build: PcBuild, refresh?: { ref: PcOriginRef; lines: PcAcquireLine[] }): PcBuild {
  for (const { ref, origin, selections } of pcTrainingOwners(build)) {
    if (!origin.applied?.some(mark => mark.startsWith(TRAIT_MARK) || !pcMarkSelected(mark, selections))) continue;
    const picked = (key: string, value: string) => selections.some(answer => answer.key === key && answer.selections.some(pick => pick.key === value));
    const applied = origin.applied.filter(mark => {
      const [grant] = readTrait(mark);
      if (!grant) return pcMarkSelected(mark, selections);
      if (refresh?.ref === ref && !refresh.lines.some(({ apply }) => isTrait(apply) && sameTrait(grant, apply))) return false;
      if (grant.branch && !picked(PC_BRANCH_CHOICE + grant.branch.groupId, grant.branch.alternativeId)) return false;
      return grant.kind !== "defense" || !grant.choice || picked(grant.choice, `${grant.category}:${grant.value}`);
    });
    if (applied.length !== origin.applied.length) build = updateOwnerOrigin(build, ref, held => {
      const next = { ...held, applied };
      if (!applied.length) delete (next as PcOrigin).applied;
      return next;
    });
  }
  return build;
}

/** The greatest of a mode's own speed, the alternatives' and the fixed ones the build's owners give. None: no such speed. */
function bestSpeed(build: PcBuild | null, mode: string, entries: BranchSpeed[], prior: number | undefined): number | undefined {
  const fixed = build ? pcFixedSpeedMarks(build).filter(entry => entry.mode === mode) : [];
  const greatest = Math.max(prior ?? -1, ...entries.map(entry => entry.distance), ...fixed.map(entry => entry.distance));
  return greatest < 0 ? undefined : greatest;
}

/** Restore a manual line verbatim. Only replace the range, leaving any qualifications intact. */
function bestSense(sense: string, entries: Sense[], prior?: string): string | undefined {
  if (!entries.length) return prior;
  const pattern = sensePattern(sense);
  const baseline = prior && pattern.exec(prior)?.[1];
  let greatest = Number(baseline ?? 0);
  let bonus = 0;
  for (const grant of entries) {
    if (grant.mode === "add") bonus += grant.distance;
    else greatest = Math.max(greatest, grant.distance);
  }
  const range = greatest + bonus;
  return prior && baseline ? prior.replace(pattern, match => match.slice(0, -baseline.length) + range) : `${sense} ${range} ft.`;
}

/** Settle only affected values. A changed or removed manual line is never overwritten by a release. */
export function pcReconcileTraits(
  before: PcBuild | null, state: { build: PcBuild; entity: PcAcquireEntity }, refresh?: { ref: PcOriginRef; lines: PcAcquireLine[] },
): { build: PcBuild; entity: PcAcquireEntity } {
  const build = retainedTraits(state.build, refresh);
  let { entity } = state;
  const was = before ? pcAcceptedTraits(before) : [];
  const now = pcAcceptedTraits(build);
  for (const grant of was) {
    if (grant.kind === "defense" && !grant.prior && !now.some(other => other.kind === "defense" && sameDefense(grant, other))) {
      entity = setDefense(entity, grant, false);
    }
  }
  for (const grant of now) {
    if (grant.kind === "defense" && !was.some(other => other.kind === "defense" && sameDefense(grant, other))) {
      entity = setDefense(entity, grant, true);
    }
  }
  const ranges = (traits: AcceptedTrait[]) => traits.filter((grant): grant is Sense & { prior?: string } => grant.kind === "sense" && !grant.conditionNote);
  const oldRanges = ranges(was);
  const newRanges = ranges(now);
  for (const sense of new Set([...oldRanges, ...newRanges].map(entry => entry.sense))) {
    const old = oldRanges.filter(entry => entry.sense === sense);
    const next = newRanges.filter(entry => entry.sense === sense);
    const prior = (old[0] ?? next[0]).prior;
    const current = senseText(entity, sense);
    const target = bestSense(sense, next, prior);
    if (current === target || current !== bestSense(sense, old, prior)) continue;
    const senses = entity.senses ?? [];
    entity = { ...entity, senses: current === undefined ? [...senses, target!]
      : senses.flatMap(text => text === current ? target ?? [] : text) };
  }
  const speedsOf = (traits: AcceptedTrait[]) => traits.filter((grant): grant is BranchSpeed & { prior?: number } => grant.kind === "speed");
  const oldSpeeds = speedsOf(was);
  const newSpeeds = speedsOf(now);
  for (const mode of new Set([...oldSpeeds, ...newSpeeds].map(entry => entry.mode))) {
    const old = oldSpeeds.filter(entry => entry.mode === mode);
    const next = newSpeeds.filter(entry => entry.mode === mode);
    const { prior } = old[0] ?? next[0];
    const current = entity.speeds[mode];
    if (old.length > 0 && current !== bestSpeed(before, mode, old, prior)) continue;
    const target = bestSpeed(build, mode, next, prior);
    if (current === target) continue;
    const speeds = { ...entity.speeds };
    if (target === undefined) delete speeds[mode];
    else speeds[mode] = target;
    entity = { ...entity, speeds };
  }
  return build === state.build && entity === state.entity ? state : { build, entity };
}

/** The walking speed of a character no owner gave one and nobody typed one for. */
const DEFAULT_WALK = 30;

/** The distances these marks say their owners gave for a speed. */
function markedSpeeds(applied: readonly string[] = [], mode: string): number[] {
  const walk = "speed.walk.";
  if (mode === "walk") return applied.flatMap(mark => mark.startsWith(walk) ? [Number(mark.slice(walk.length))] : []);
  const fixed = pcEffectMark("fixedSpeed", `${mode}:`);
  return applied.flatMap(mark => mark.startsWith(fixed) ? [Number.parseInt(mark.slice(fixed.length), 10)]
    : readTrait(mark).flatMap(grant => grant.kind === "speed" && grant.mode === mode ? [grant.distance] : []));
}

/**
 * Whether the line of `ref`'s option would replace a value the player typed: one on the sheet that is not what the marks
 * say an owner gave, or one `ref` gave that the player took off the sheet. A line that leaves the value as it is does not.
 */
export function pcReplacesTyped(
  { build, entity }: { build: PcBuild; entity: PcAcquireEntity }, ref: PcOriginRef, { kind }: Pick<PcCatalogOptionDetail, "kind">, apply: PcBuildPatch,
): boolean {
  const own = pcOriginAt(build, ref);
  const ownTraits = (own?.applied ?? []).flatMap(readTrait);
  switch (apply.kind) {
    // The ranks under proficiency are set by hand alone.
    case "skill": return !apply.rank && build.skills[apply.skill]?.rank === "half";
    case "save": return build.saves[apply.ability]?.rank === "half";
    case "sense": {
      if (apply.conditionNote) return false;
      const range = (text: string | undefined) => Number(text && sensePattern(apply.sense).exec(text)?.[1]) || undefined;
      const grants = (traits: AcceptedTrait[]) => traits.filter((grant): grant is Sense & { prior?: string } =>
        grant.kind === "sense" && !grant.conditionNote && grant.sense === apply.sense);
      const current = range(senseText(entity, apply.sense));
      if (current === undefined) return grants(ownTraits).length > 0;
      const entries = grants(pcAcceptedTraits(build));
      const prior = entries[0]?.prior;
      // What the owners made of a typed range is theirs. The typed range itself, where it is the better one, is not.
      if (current !== range(prior) && current === range(bestSense(apply.sense, entries, prior))) return false;
      return current !== range(bestSense(apply.sense, entries)) && (apply.mode === "add" || current < apply.distance);
    }
    case "speed": {
      if ("relativeTo" in apply) return false;
      const { mode, distance } = apply;
      const given = pcTrainingOwners(build).flatMap(({ origin }) => markedSpeeds(origin.applied, mode));
      // A species or lineage sets the walk itself, also to a lower one. A lineage's own follows its species'.
      if (mode === "walk" && (kind === "species" || kind === "lineage")) {
        const [walk = DEFAULT_WALK] = [...markedSpeeds(own?.applied, mode), ...(kind === "lineage" ? markedSpeeds(build.species?.applied, mode) : [])];
        return (entity.speeds.walk ?? DEFAULT_WALK) !== walk;
      }
      const current = entity.speeds[mode] || undefined;
      if (current === undefined) return markedSpeeds(own?.applied, mode).length > 0;
      if (mode === "walk" && given.length === 0) given.push(DEFAULT_WALK);
      return current < distance && !given.includes(current);
    }
    default: return false;
  }
}
