import React from "react";
import { OriginBadge, type RecordOrigin } from "./OriginBadge.js";
import styles from "./Provenance.module.css";

const WORDING: Record<RecordOrigin, (source: string) => string> = {
  imported: source => `From the official ${source} import.`,
  edited: source => `Changed in the app from the official ${source} version.`,
  homebrew: source => `Made in the app (source ${source}).`,
};

/** The origin line of a record's page: the badge and a sentence, for everyone who reads it. */
export const ProvenanceNote: React.FC<{
  origin: RecordOrigin;
  source: string;
  /** A renamed official record's upstream name; imported texts still use it. */
  formerly?: { name: string; source: string };
}> = ({ origin, source, formerly }) => (
  <p className={styles.note} data-testid="provenance-note">
    <OriginBadge origin={origin} />
    <span>{WORDING[origin](source)}</span>
    {formerly && <span>Formerly {formerly.name} ({formerly.source}).</span>}
  </p>
);
