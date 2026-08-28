import React from "react";
import { Badge } from "src/components/Badge/Badge.js";

/** Where a catalog record came from, as every family derives it: the importer, the importer then the app, or the app. */
export type RecordOrigin = "imported" | "edited" | "homebrew";

export const ORIGIN_LABELS: Record<RecordOrigin, string> = { imported: "Official", edited: "Edited", homebrew: "Homebrew" };

const ORIGIN_HINTS: Record<RecordOrigin, string> = {
  imported: "As the official import wrote it",
  edited: "Official, then changed in the app",
  homebrew: "Made in the app",
};

/** The origin of a record that an older answer describes only by its flags (entities). */
export const originOf = (record: { imported: boolean; locallyEdited: boolean }): RecordOrigin =>
  !record.imported ? "homebrew" : record.locallyEdited ? "edited" : "imported";

/** "Official", "Edited" or "Homebrew": the same label and look in all four Compendium browsers. */
export const OriginBadge: React.FC<{ origin: RecordOrigin; className?: string }> = ({ origin, className }) => (
  <Badge
    tone={origin === "edited" ? "warning" : origin === "homebrew" ? "accent" : "neutral"}
    appearance={origin === "imported" ? "outline" : "soft"}
    className={className}
    title={ORIGIN_HINTS[origin]}
  >
    {ORIGIN_LABELS[origin]}
  </Badge>
);
