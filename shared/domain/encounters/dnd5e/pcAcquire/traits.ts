import type { PcCatalogDefense, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireEntity, PcAcquireLine, PcBuild, PcBuildPatch, PcOrigin, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { PC_REPLACED_MARK, TRAIT_MARK } from "./marks.js";
import { pcOriginAt, pcTrainingOwners, same, updateOwnerOrigin } from "./origins.js";
import { PC_BRANCH_CHOICE } from "./branches.js";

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
export type Trait = Defense | Sense;
type AcceptedTrait = (Defense & { prior?: true }) | (Sense & { prior?: string });

const defenseLabels: Record<PcCatalogDefense, string> = {
  resistances: "resistance", immunities: "immunity", vulnerabilities: "vulnerability", conditionImmunities: "immunity",
};

export function pcDefenseValue(value: PcCatalogValue): value is PcCatalogValue & { category: PcCatalogDefense } {
  return value.category !== undefined && Object.hasOwn(defenseLabels, value.category)
    && value.value.startsWith(`${value.category}:`) && value.value.length > value.category.length + 1;
}

export function pcTraitLabel(trait: Trait): string {
  const label = trait.kind === "sense" ? `${titleCase(trait.sense)} ${trait.mode === "add" ? "+" : ""}${trait.distance} ft.`
    : `${titleCase(trait.value)} ${defenseLabels[trait.category]}`;
  return trait.conditionNote ? `${label} (${trait.conditionNote})` : label;
}

/** Only the server writes these marks. The wire validator bounds each applied mark. */
export function readTrait(mark: string): AcceptedTrait[] {
  if (!mark.startsWith(TRAIT_MARK)) return [];
  const trait: AcceptedTrait = JSON.parse(mark.slice(TRAIT_MARK.length));
  return [trait];
}

const sameDefense = (a: Defense, b: Defense) => a.category === b.category && same(a.value, b.value) && a.conditionNote === b.conditionNote;
export function sameTrait(a: Trait, b: Trait): boolean {
  if (a.grantId !== b.grantId) return false;
  if (a.kind === "sense") return b.kind === "sense" && a.sense === b.sense && a.distance === b.distance && a.mode === b.mode && a.conditionNote === b.conditionNote;
  return b.kind === "defense" && sameDefense(a, b) && a.choice === b.choice
    && a.branch?.groupId === b.branch?.groupId && a.branch?.alternativeId === b.branch?.alternativeId;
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

export function pcAcceptedTraits(build: PcBuild, exceptHeldBy?: PcBuild): AcceptedTrait[] {
  return pcTrainingOwners(build).flatMap(({ ref, origin }) => {
    const marks = origin.applied ?? [];
    const other = exceptHeldBy && pcOriginAt(exceptHeldBy, ref);
    const retained = other?.catalogId === origin.catalogId ? other?.applied : undefined;
    return marks.filter(mark => !retained?.includes(mark)).flatMap(readTrait)
      .filter(grant => !grant.grantId || !marks.includes(PC_REPLACED_MARK + grant.grantId));
  });
}

const senseText = (entity: PcAcquireEntity, sense: string) => entity.senses?.find(text => sensePattern(sense).test(text));

export function recordTrait(build: PcBuild, ref: PcOriginRef, entity: PcAcquireEntity, grant: Trait): PcBuild {
  const others = pcAcceptedTraits(build);
  let prior: true | string | undefined;
  if (grant.kind === "defense") {
    const held = others.find(other => other.kind === "defense" && sameDefense(grant, other));
    prior = held ? held.prior : pcHasDefense(entity, grant) || undefined;
  } else if (!grant.conditionNote) {
    const held = others.find(other => other.kind === "sense" && !other.conditionNote && other.sense === grant.sense);
    prior = held ? held.prior : senseText(entity, grant.sense);
  }
  const mark = TRAIT_MARK + JSON.stringify({ ...grant, prior });
  return updateOwnerOrigin(build, ref, origin => ({ ...origin, applied: [...new Set([...origin.applied ?? [], mark])] }));
}

/** An explicit refresh discards obsolete lines. Ordinary saves only release displaced answers. */
function retainedTraits(build: PcBuild, refresh?: { ref: PcOriginRef; lines: PcAcquireLine[] }): PcBuild {
  for (const { ref, origin, selections } of pcTrainingOwners(build)) {
    if (!origin.applied?.some(mark => mark.startsWith(TRAIT_MARK))) continue;
    const picked = (key: string, value: string) => selections.some(answer => answer.key === key && answer.selections.some(pick => pick.key === value));
    const applied = origin.applied.filter(mark => {
      const [grant] = readTrait(mark);
      if (!grant) return true;
      if (refresh?.ref === ref && !refresh.lines.some(({ apply }) => (apply?.kind === "sense" || apply?.kind === "defense") && sameTrait(grant, apply))) return false;
      if (grant.kind === "sense") return true;
      if (grant.branch && !picked(PC_BRANCH_CHOICE + grant.branch.groupId, grant.branch.alternativeId)) return false;
      return !grant.choice || picked(grant.choice, `${grant.category}:${grant.value}`);
    });
    if (applied.length !== origin.applied.length) build = updateOwnerOrigin(build, ref, held => {
      const next = { ...held, applied };
      if (!applied.length) delete (next as PcOrigin).applied;
      return next;
    });
  }
  return build;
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
  return build === state.build && entity === state.entity ? state : { build, entity };
}
