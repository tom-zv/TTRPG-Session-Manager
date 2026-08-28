import React from "react";
import { ORIGIN_LABELS, type RecordOrigin } from "./OriginBadge.js";
import styles from "../browser/Browser.module.css";

export const ALL_ORIGINS: readonly RecordOrigin[] = ["imported", "edited", "homebrew"];

type OriginFilterProps = {
  /** Id of the origin select, for a visible label elsewhere. */
  id?: string;
  origin: RecordOrigin | "";
  onOriginChange: (origin: RecordOrigin | "") => void;
  /** The origins the list has; a chosen one stays listed. All three by default. */
  origins?: readonly RecordOrigin[];
  /** Both together show the source facet; leave them out for a family that filters its source elsewhere. */
  source?: string;
  onSourceChange?: (source: string) => void;
  sources?: readonly string[];
};

const withCurrent = <Value extends string>(values: readonly Value[], current: Value | "") =>
  current && !values.includes(current) ? [...values, current] : [...values];

/** The origin and source facets every browser offers: the same labels, the same order. */
export const OriginFilter: React.FC<OriginFilterProps> = ({
  id, origin, onOriginChange, origins = ALL_ORIGINS, source = "", onSourceChange, sources,
}) => (
  <>
    <select
      id={id}
      className={styles.select}
      aria-label="Origin"
      value={origin}
      onChange={event => onOriginChange(event.target.value as RecordOrigin | "")}
    >
      <option value="">Any origin</option>
      {withCurrent(origins, origin).map(value => <option key={value} value={value}>{ORIGIN_LABELS[value]}</option>)}
    </select>
    {onSourceChange && sources && (
      <select className={styles.select} aria-label="Source" value={source} onChange={event => onSourceChange(event.target.value)}>
        <option value="">Any source</option>
        {withCurrent(sources, source).map(value => <option key={value} value={value}>{value}</option>)}
      </select>
    )}
  </>
);
