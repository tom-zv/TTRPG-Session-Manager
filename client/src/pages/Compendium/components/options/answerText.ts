import type { PcCatalogBranch, PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";

/** The answer that grants a use or change. Keep the ID visible if its label is unavailable. */
export function answerText({ branch }: { branch?: PcCatalogBranch }, { groups = [] }: Pick<PcCatalogMetadata, "groups">): string | undefined {
  const group = branch && groups.find(({ id }) => id === branch.groupId);
  return branch && (group?.alternatives.find(({ id }) => id === branch.alternativeId)?.label ?? branch.alternativeId);
}

export function requirementsForUse(use: FeatureUse, metadata: Pick<PcCatalogMetadata, "groups">): string[] {
  const answer = answerText(use, metadata);
  return [...answer ? [`Only with ${answer}`] : [], ...use.onCast === "huntersMark" ? ["Only when casting Hunter's Mark"] : []];
}
