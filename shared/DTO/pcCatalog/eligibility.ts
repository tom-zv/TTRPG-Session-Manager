import type { PcClassId, PcLevelRecord, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { parsePcOriginRef } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import type { WriteValidation } from "shared/domain/writeValidation.js";
import { PC_CATALOG_KINDS, PC_CATALOG_ORIGINS, type PcCatalogPage, type PcCatalogQuery } from "./types.js";
import { PC_CATALOG_LIMITS as limits } from "./validation.js";

export interface PcEligibilityClass {
  id: PcClassId;
  level: number;
  catalogId?: number;
  /** Absent for no subclass, null for an unresolved or manual one. */
  subclassId?: number | null;
}

export interface PcEligibilityChoice {
  owner: PcOriginRef;
  optionId: number;
  key: string;
}

export interface PcEligibilityPick extends PcEligibilityChoice {
  targetId: number;
}

export interface PcEligibilityHeld {
  id: number;
  /** As the sheet names it: judged by this where the campaign no longer shows the option. */
  name: string;
}

export interface PcEligibilityRequest extends PcCatalogQuery {
  campaignId: number;
  classes: PcEligibilityClass[];
  levels?: Pick<PcLevelRecord, "level" | "classId">[];
  choice?: PcEligibilityChoice & {
    /** The class/subclass choice or fixed progression link that awarded a nested feature. */
    from?: { owner: PcOriginRef; key?: string };
  };
  /** Current answers including pending selections, after releases. */
  picks?: PcEligibilityPick[];
  /** The features the character holds from the catalog, without the answer being chosen: what `takenIds` is judged by. */
  held?: PcEligibilityHeld[];
  /** Intersect an explicit list in printed order. An empty list matches nothing. */
  ids?: number[];
  excludeIds?: number[];
  families?: string[];
  sources?: string[];
  /** Set for typed search or checking a held/opened target by ID. */
  includeUnmet?: boolean;
}

export interface PcEligibilityPage extends PcCatalogPage {
  unmetIds: number[];
  unmetHidden: boolean;
  /** Rows the character has already ("Already taken", D2): marked, and still selectable. Absent when none is. */
  takenIds?: number[];
  /** Rows printed as repeatable: one question can take each more than once. Absent when none is. */
  repeatableIds?: number[];
}

type Body = Omit<PcEligibilityRequest, "campaignId">;
type Check = (value: unknown) => boolean;
const optional = (check: Check): Check => value => value === undefined || check(value);
const integer = (max: number, min = 1): Check => value =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
const text = (max: number): Check => value =>
  typeof value === "string" && value.length > 0 && value.length <= max && value.trim() === value;
const list = (check: Check, max: number): Check => value =>
  Array.isArray(value) && value.length <= max && value.every(check);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const object = (shape: Record<string, Check>): Check => value => record(value)
  && Object.keys(value).every(key => Object.hasOwn(shape, key))
  && Object.entries(shape).every(([key, check]) => check(value[key]));

const id = integer(limits.id);
const localId: Check = value => typeof value === "string" && text(PC_LIMITS.localId)(value) && !/[\p{Cc}]/u.test(value);
const level = integer(PC_LIMITS.level);
const owner: Check = value => {
  if (value === "species" || value === "background") return true;
  if (typeof value !== "string") return false;
  const ref = parsePcOriginRef(value);
  return ["class", "subclass", "feature", "spellSource", "pool"].includes(ref.kind) && localId(ref.id);
};
const key = text(limits.name);
const choice = { owner, optionId: id, key };
const shape: { [K in keyof Body]-?: Check } = {
  classes: list(object({
    id: localId, level, catalogId: optional(id), subclassId: optional(value => value === null || id(value)),
  }), PC_LIMITS.level),
  levels: optional(list(object({ level, classId: localId }), PC_LIMITS.level)),
  choice: optional(object({ ...choice, from: optional(object({ owner, key: optional(key) })) })),
  picks: optional(list(object({ ...choice, targetId: id }), PC_LIMITS.entries)),
  held: optional(list(object({ id, name: text(limits.name) }), PC_LIMITS.entries)),
  ids: optional(list(id, PC_LIMITS.entries)),
  excludeIds: optional(list(id, PC_LIMITS.entries)),
  families: optional(list(text(limits.name), limits.entries)),
  sources: optional(list(text(limits.source), limits.entries)),
  includeUnmet: optional(value => typeof value === "boolean"),
  q: optional(text(limits.query)), match: optional(value => value === "name"),
  kind: optional(value => PC_CATALOG_KINDS.some(kind => kind === value)),
  origin: optional(value => PC_CATALOG_ORIGINS.some(origin => origin === value)),
  edition: optional(value => value === "2014" || value === "2024"),
  source: optional(text(limits.source)), family: optional(text(limits.name)), parentId: optional(id),
  level: optional(level), limit: optional(integer(limits.pageSize)), offset: optional(integer(limits.offset, 0)),
};

export function validatePcEligibility(value: unknown): WriteValidation<Body> {
  const invalid = (path: string): WriteValidation<Body> =>
    ({ ok: false, issues: [{ path, message: "Invalid PC option preview input." }] });
  if (!record(value)) return invalid("");
  for (const field of Object.keys(value)) if (!Object.hasOwn(shape, field)) return invalid(field);
  for (const [field, check] of Object.entries(shape)) if (!check(value[field])) return invalid(field);

  const body = value as Body;
  const counts = new Map(body.classes.map(entry => [entry.id, entry.level]));
  const total = body.classes.reduce((sum, entry) => sum + entry.level, 0);
  if (counts.size !== body.classes.length || total > PC_LIMITS.level) return invalid("classes");
  // The same reconciliation as build.levels, with only the two fields needed for the award prefix.
  if (body.levels && (body.levels.length !== total || body.levels.some(({ classId, level }, index) => {
    const left = counts.get(classId) ?? 0;
    counts.set(classId, left - 1);
    return level !== index + 1 || left <= 0;
  }))) return invalid("levels");
  return { ok: true, value: body };
}
