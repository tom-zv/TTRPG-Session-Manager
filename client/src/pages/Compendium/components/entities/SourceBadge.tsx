import React from "react";
import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import { Badge } from "src/components/Badge/Badge.js";
import { OriginBadge, originOf } from "../provenance/OriginBadge.js";

/** Where an entity comes from: Official, Edited (an import changed in the app) or Homebrew, and its source book, with the page where one is stored. */
export const SourceBadge: React.FC<{
  entity: Pick<DnD5eEntitySummary, "source" | "imported" | "locallyEdited"> & Pick<DnD5eEntityDetails, "page">;
  className?: string;
}> = ({ entity, className }) => {
  const origin = originOf(entity);
  return (
    <>
      {origin !== "homebrew" && <Badge appearance="outline" className={className}>{entity.source}{entity.page !== undefined && ` ${entity.page}`}</Badge>}
      <OriginBadge origin={origin} className={className} />
    </>
  );
};
