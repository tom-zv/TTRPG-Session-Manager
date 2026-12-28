import type { PcCatalogChoice } from "shared/DTO/pcCatalog/types.js";
import type { PcClassId, PcLevelRecord, PcOriginRef } from "shared/DTO/pcSheets/types.js";

type Subject = { name: string; source?: string };
type Identity = { name: string; source: string; shortName?: string };

export type PcPrerequisiteClause =
  | { kind: "level"; minimum: number; class?: Subject; subclass?: Subject }
  // Keep each upstream field intact, including nested ability alternatives.
  | { kind: "guidance"; field: string; value: unknown }
  | { kind: "unsupported" };

/** One original alternative, independent of whether it produced a rendered section. */
export interface PcPrerequisiteBranch {
  requires: number[];
  clauses: PcPrerequisiteClause[];
}

export type PcPrerequisiteResult = "met" | "unknown" | "unmet";
type Alternative = readonly PcPrerequisiteClause[] | null;

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const named = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const subject = (value: unknown): value is Subject =>
  record(value) && named(value.name) && (value.source === undefined || named(value.source));

function isClause(value: unknown): value is PcPrerequisiteClause {
  if (!record(value)) return false;
  switch (value.kind) {
    case "unsupported": return true;
    case "guidance": return named(value.field) && "value" in value;
    case "level":
      return typeof value.minimum === "number" && Number.isSafeInteger(value.minimum) && value.minimum > 0
        && (value.class === undefined || subject(value.class))
        && (value.subclass === undefined || (value.class !== undefined && subject(value.subclass)));
    default: return false;
  }
}

/** Decode the private JSON field in player scope. Opaque alternatives expose no guard or clause data. */
export function decodePcPrerequisites(raw: unknown, visiblePositions: ReadonlySet<number>): Alternative[] {
  if (!Array.isArray(raw)) return [null];
  return raw.map((branch: unknown) => {
    if (!record(branch) || !Array.isArray(branch.requires)
      || !branch.requires.every((position: unknown) => typeof position === "number"
        && Number.isSafeInteger(position) && position >= 0 && visiblePositions.has(position))
      || !Array.isArray(branch.clauses) || !branch.clauses.length || !branch.clauses.every(isClause)) return null;
    return branch.clauses;
  });
}

/** Canonical linked identities only. Null means unresolved, absent subclass means known none. */
export interface PcPrerequisiteClass {
  id: PcClassId;
  level: number;
  identity: Identity | null;
  subclass?: Identity | null;
  /** First level with Spellcasting. Null is a known absence, undefined an unverified link. */
  spellcastingLevel?: number | null;
}

type Range = { min: number; max: number };
export interface PcPrerequisiteContext {
  total: Range;
  classes: (PcPrerequisiteClass & Range)[];
}

/** Use validated, reconciled records and the server-resolved award. Null denotes an unavailable award. */
export function pcPrerequisiteContext(
  classes: readonly PcPrerequisiteClass[],
  levels?: readonly Pick<PcLevelRecord, "classId">[],
  award?: { classId: PcClassId; level: number },
): PcPrerequisiteContext | null {
  const counts = new Map<PcClassId, number>();
  if (award) {
    const owner = classes.find(entry => entry.id === award.classId);
    if (!owner || !Number.isInteger(award.level) || award.level < 1 || award.level > owner.level) return null;
    if (levels) {
      for (const { classId } of levels) {
        const count = (counts.get(classId) ?? 0) + 1;
        counts.set(classId, count);
        if (classId === award.classId && count === award.level) break;
      }
      if (counts.get(award.classId) !== award.level) return null;
    }
  }

  const total = { min: 0, max: 0 };
  const prefix = classes.map(entry => {
    let min = entry.level, max = entry.level;
    if (award && levels) min = max = counts.get(entry.id) ?? 0;
    else if (award && entry.id === award.classId) min = max = award.level;
    else if (award) min = 0; // Other classes could have been taken before or after this award.
    total.min += min;
    total.max += max;
    return { ...entry, min, max };
  });
  return { total, classes: prefix };
}

function matches(identity: Identity, required: Subject): boolean {
  const name = required.name.trim().toLowerCase();
  return (identity.name.trim().toLowerCase() === name || identity.shortName?.trim().toLowerCase() === name)
    && (!required.source || identity.source.toLowerCase() === required.source.toLowerCase());
}

const minimumResult = ({ min, max }: Range, minimum: number): PcPrerequisiteResult =>
  min >= minimum ? "met" : max < minimum ? "unmet" : "unknown";

function evaluateClause(clause: PcPrerequisiteClause, context: PcPrerequisiteContext): PcPrerequisiteResult {
  if (clause.kind === "guidance" && clause.field === "spellcastingFeature" && clause.value === true) {
    let result: PcPrerequisiteResult = "unmet";
    for (const entry of context.classes) {
      if (entry.max === 0 || entry.spellcastingLevel === null) continue;
      const has = entry.spellcastingLevel === undefined ? "unknown" : minimumResult(entry, entry.spellcastingLevel);
      if (has === "met") return has;
      if (has === "unknown") result = has;
    }
    return result;
  }
  if (clause.kind !== "level") return "unknown";
  const { minimum, class: required, subclass } = clause;
  if (!required) return minimumResult(context.total, minimum);
  const candidates = context.classes.filter(entry => entry.max > 0 && (!entry.identity || matches(entry.identity, required)));
  if (!candidates.length) return "unmet";
  const [entry] = candidates;
  if (candidates.length > 1 || !entry.identity) return "unknown";
  if (entry.max < minimum) return "unmet";
  if (subclass) {
    if (entry.subclass === null) return "unknown";
    if (!entry.subclass || !matches(entry.subclass, subclass)) return "unmet";
  }
  return minimumResult(entry, minimum);
}

/** Picker information only. Even "unmet" can be selected and saved. */
export function evaluatePcPrerequisites(alternatives: readonly Alternative[], context: PcPrerequisiteContext): PcPrerequisiteResult {
  if (!alternatives.length) return "met";
  let result: PcPrerequisiteResult = "unmet";
  for (const branch of alternatives) {
    const outcomes = branch?.map(clause => evaluateClause(clause, context));
    if (outcomes?.includes("unmet")) continue;
    if (outcomes?.length && !outcomes.includes("unknown")) return "met";
    result = "unknown";
  }
  return result;
}

export interface PcFreePick {
  owner: PcOriginRef;
  choice: PcCatalogChoice;
  targetId: number;
}

function disciplineGroup({ choice }: PcFreePick): string | undefined {
  if (choice.kind !== "optionalFeature" || !choice.filter.families.includes("ED")) return undefined;
  return /^optionalfeatureProgression-(\d+)-\d+$/.exec(choice.key)?.[1];
}

/** Refuse a repeated free discipline. Include pending answers, keep outright grants separate. */
export function repeatsPcFreePick(pick: PcFreePick, accepted: readonly PcFreePick[]): boolean {
  const group = disciplineGroup(pick);
  return group !== undefined && accepted.some(other => other.owner === pick.owner && other.targetId === pick.targetId
    && other.choice.key !== pick.choice.key && disciplineGroup(other) === group);
}
