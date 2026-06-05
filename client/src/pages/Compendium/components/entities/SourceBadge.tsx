import React from "react";
import type { DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import { Badge } from "src/components/Badge/Badge.js";

/** Where an entity comes from: its source book, Homebrew, and Edited once an import was changed in the app. */
export const SourceBadge: React.FC<{
  entity: Pick<DnD5eEntitySummary, "source" | "imported" | "locallyEdited">;
  className?: string;
}> = ({ entity, className }) => (
  <>
    <Badge appearance="outline" className={className}>{entity.imported ? entity.source : "Homebrew"}</Badge>
    {entity.locallyEdited && <Badge appearance="outline" className={className}>Edited</Badge>}
  </>
);
