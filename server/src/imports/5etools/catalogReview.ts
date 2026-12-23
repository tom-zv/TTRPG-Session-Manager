import { isDeepStrictEqual } from "node:util";
import { validRoles, type CreatureCatalog, type RoleEvidence } from "shared/domain/encounters/dnd5e/catalog.js";
import { catalogIcons } from "shared/domain/encounters/dnd5e/catalogIcons.js";
import { isPublicIconKey } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import type { UpdateEntityRequest } from "shared/domain/encounters/dnd5e/entityValidation.js";
import { dnd5eEntityWriteDbToOfficial } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { importedAsWords } from "shared/domain/dnd5e/richText.js";
import type { DnD5eEntityDB } from "src/api/compendium/entities/dnd5e/types.js";
import type { EntityProvenanceWrite } from "./5eToolsEntityImportModel.js";
import { sha256 } from "./fidelity/digest.js";

/** `cites` is the exact name, description, speed or spell in the block that supports the role. `evidence` is the reason the GM reads. */
export interface ReviewedRole extends RoleEvidence { cites: string }

/** Offline reviewer output keyed by import key. Omit each category until independently approved.
 * Every role cites the reviewed block. Raw pilot rows (including their legacy digest) are never input. */
export interface CatalogReview {
  importKey: string;
  source: string;
  importRevision: string;
  statBlockHash: string;
  approvedIcon?: string;
  approvedRoles?: ReviewedRole[];
}

// Live reads sort senses and add local spell IDs. Keep spell names, sources and list order
// bound to the review, but exclude library links, the GM's independently retained portrait and the
// printed lines, which say more about numbers the review already holds.
export function statBlockHash(block: UpdateEntityRequest): string {
  const stats = { ...block, imageUrl: undefined, printedDetails: undefined, senses: block.senses?.slice().sort() };
  return sha256(JSON.stringify(stats, (key, value: unknown) => {
    if (key === "spellId") return undefined;
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  }));
}

/** The texts of a stat block that a role may cite, as printed: a link the import adds is no other text. */
export function citations(block: UpdateEntityRequest) {
  return new Set([
    ...[...(block.actions ?? []), ...(block.traits ?? [])].flatMap(entry => [entry.name, importedAsWords(entry.description)]),
    ...Object.entries(block.speeds ?? {}).map(([mode, speed]) => `${mode} ${speed}`),
    ...(block.spellcasting ?? []).flatMap(casting => [
      ...casting.descriptions.map(text => importedAsWords(text)),
      ...[...(casting.levels ?? []), ...(casting.frequencyGroups ?? [])].flatMap(group => group.spells.map(spell => spell.name)),
    ]),
  ]);
}

function suggestions(review: CatalogReview, live: DnD5eEntityDB, provenance: EntityProvenanceWrite): Omit<CreatureCatalog, "revision"> {
  const { importKey, source, importRevision, statBlockHash: hash, approvedIcon, approvedRoles } = review;
  if (!source?.trim() || source.toLowerCase() === "homebrew" || !importKey?.trim() ||
      !importRevision?.trim() || importRevision !== provenance.revision || importRevision !== live.import_revision ||
      importKey !== provenance.importKey || importKey !== live.import_key || source !== provenance.source || source !== live.source ||
      !live.imported || live.role !== "creature" || live.locally_edited || live.deleted_at || live.derived_from_id != null ||
      hash !== statBlockHash(provenance.official) || hash !== statBlockHash(dnd5eEntityWriteDbToOfficial(live))) return {};

  const binding = { kind: "suggested", importKey, source, importRevision, statBlockHash: hash } as const;
  const result: Omit<CreatureCatalog, "revision"> = {};
  if (isPublicIconKey(approvedIcon) && catalogIcons.has(approvedIcon)) result.icon = { ...binding, value: approvedIcon };
  const value = approvedRoles?.map(({ role, evidence }) => ({ role, evidence: evidence.trim() }));
  if (approvedRoles && validRoles(value)) {
    const quotes = citations(provenance.official);
    if (approvedRoles.every(({ cites }) => quotes.has(cites))) result.roles = { ...binding, value };
  }
  return result;
}

/** Absence of a current review withdraws suggestions, including on an official-only refresh. */
export function catalogChange(
  saved: CreatureCatalog | null | undefined,
  provenance: EntityProvenanceWrite,
  review?: CatalogReview,
  live?: DnD5eEntityDB | null,
): CreatureCatalog | undefined {
  const next = review && live ? suggestions(review, live, provenance) : {};
  if (saved?.icon && saved.icon.kind !== "suggested") next.icon = saved.icon;
  if (saved?.roles && saved.roles.kind !== "suggested") next.roles = saved.roles;
  if (isDeepStrictEqual(next.icon, saved?.icon) && isDeepStrictEqual(next.roles, saved?.roles)) return;
  return { ...next, revision: (saved?.revision ?? 0) + 1 };
}
