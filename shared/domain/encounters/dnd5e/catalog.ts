import { catalogIcons } from "./catalogIcons.js";
import { isPublicIconKey } from "./publicIdentity.js";

export const tacticalRoles = ["Brute", "Defender", "Skirmisher", "Ambusher", "Artillery", "Controller", "Support"] as const;
export type TacticalRole = typeof tacticalRoles[number];
export interface RoleEvidence { role: TacticalRole; evidence: string }
export const evidenceLimit = 240;
export const iconByteLimit = 512 * 1024;

export type ManualChoice<T> = { kind: "manual"; value: T } | { kind: "clear" | "optOut" };
export type CatalogChoice<T> = ManualChoice<T> | {
  kind: "suggested";
  value: T;
  importKey: string;
  source: string;
  importRevision: string;
  statBlockHash: string;
};

/** Missing fields are unassigned. Clear and optOut are both durable decisions. */
export interface CreatureCatalog {
  revision: number;
  icon?: CatalogChoice<string>;
  roles?: CatalogChoice<RoleEvidence[]>;
}

export interface CatalogPatch {
  expectedRevision: number;
  /** Null releases a manual decision for future assignment. */
  icon?: ManualChoice<string> | null;
  roles?: ManualChoice<RoleEvidence[]> | null;
}

export function chosen<T>(choice?: CatalogChoice<T>): T | undefined {
  return choice && "value" in choice ? choice.value : undefined;
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const validChoice = (choice: unknown, valid: (value: unknown) => boolean) =>
  choice === null || (record(choice) && (choice.kind === "manual"
    ? Object.keys(choice).length === 2 && valid(choice.value)
    : (choice.kind === "optOut" || choice.kind === "clear") && Object.keys(choice).length === 1));

export function validRoles(value: unknown): value is RoleEvidence[] {
  return Array.isArray(value) && value.length >= 1 && value.length <= 2 &&
    value.every((entry: unknown) => record(entry) && Object.keys(entry).length === 2 &&
      tacticalRoles.some(role => role === entry.role) && typeof entry.evidence === "string" &&
      !!entry.evidence.trim() && entry.evidence.length <= evidenceLimit) &&
    new Set(value.map((entry: RoleEvidence) => entry.role)).size === value.length;
}

export function validCatalogPatch(input: unknown): input is CatalogPatch {
  return record(input) && typeof input.expectedRevision === "number" &&
    Number.isSafeInteger(input.expectedRevision) && input.expectedRevision >= 0 &&
    Object.keys(input).every(key => ["icon", "roles", "expectedRevision"].includes(key)) &&
    ("icon" in input || "roles" in input) &&
    (!("icon" in input) || validChoice(input.icon, key => isPublicIconKey(key) && catalogIcons.has(key))) &&
    (!("roles" in input) || validChoice(input.roles, validRoles));
}
