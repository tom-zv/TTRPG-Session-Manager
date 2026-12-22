import { chosen, type CatalogChoice, type CreatureCatalog } from "shared/domain/encounters/dnd5e/catalog.js";
import { classIcons } from "shared/domain/encounters/dnd5e/catalogIcons.js";
import type { DnD5eEntityDB } from "./types.js";

type CatalogRow = Pick<DnD5eEntityDB, "catalog" | "role" | "class_build" | "source" |
  "import_key" | "import_revision" | "locally_edited" | "derived_from_id" | "deleted_at">;

function classIcon(row: CatalogRow) {
  if (row.role !== "pc" || !row.class_build) return;
  const build = typeof row.class_build === "string" ? JSON.parse(row.class_build) as NonNullable<CatalogRow["class_build"]> : row.class_build;
  const classes = build.classes;
  if (!classes?.length) return;
  const highest = Math.max(...classes.map(c => c.level));
  const tied = classes.filter(c => c.level === highest);
  const first = build.levels?.find(level => tied.some(c => c.id === level.classId));
  const { origin } = tied.find(c => c.id === first?.classId) ?? tied[0];
  return origin.catalogId ? classIcons.get(origin.name) : undefined;
}

/** The importer verifies the stat block hash. Don't show an old suggestion after a local edit. */
export function catalogFields(row: CatalogRow) {
  function current<T>(field?: CatalogChoice<T>) {
    if (field?.kind !== "suggested") return field;
    if (row.role === "creature" && !row.locally_edited && !row.derived_from_id && !row.deleted_at &&
        row.import_key === field.importKey && row.source === field.source && row.import_revision === field.importRevision) return field;
  }
  const saved = row.catalog;
  const catalog: CreatureCatalog | undefined = saved ? {
    revision: saved.revision, icon: current(saved.icon), roles: current(saved.roles),
  } : undefined;
  const iconKey = catalog?.icon ? chosen(catalog.icon) : classIcon(row);
  return { iconKey, catalog };
}
