import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";

/**
 * Whether the record of the subclass a character holds gives this feature by this class level: in its own progression, or
 * as a part of a feature there. A newer printing can list a feature whose parent is an older one, or a subclass of another
 * class, and what such a feature grants is then the subclass's own to give. `read` gives the record of a listed feature.
 */
export async function pcLendsFeature(
  subclass: PcCatalogOptionDetail | null | undefined, featureId: number, level: number,
  read: (optionId: number) => Promise<PcCatalogOptionDetail | null>,
): Promise<boolean> {
  const listed = (subclass?.references ?? []).filter(ref => ref.relation === "progression" && ref.level !== undefined && ref.level <= level);
  if (listed.some(({ option }) => option.id === featureId)) return true;
  const details = await Promise.all(listed.map(({ option }) => read(option.id)));
  return details.some(detail => detail?.references.some(ref => ref.relation === "feature" && ref.option.id === featureId));
}
