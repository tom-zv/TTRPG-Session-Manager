import React, { useState } from "react";
import type { RecordUsage } from "shared/domain/dnd5e/references.js";
import type { CompendiumSection } from "../../hooks/useCompendiumUrl.js";
import { CATALOG_KIND_LABELS } from "../pcSheet/features/buildChanges.js";
import { CompendiumLink } from "../RichText/CompendiumLink.js";
import browserStyles from "../browser/Browser.module.css";
import styles from "./Provenance.module.css";

/** Entries a group shows before "Show all": a common spell is in hundreds of stat blocks. */
const SHORT_LIST = 12;

type UsagePanelProps = {
  /** Families a record cannot be used by are left out. */
  usage: Partial<RecordUsage> | undefined;
  loading: boolean;
  error?: string;
};

type Entry = { id: number; name: string; meta?: string };
type Group = { label: string; section: CompendiumSection; entries: Entry[] };

const groupsOf = (usage: Partial<RecordUsage>): Group[] => {
  const groups: Group[] = [
    { label: "Characters", section: "entities", entries: usage.characters ?? [] },
    { label: "Creatures", section: "entities", entries: usage.entities ?? [] },
    { label: "Classes and options", section: "options", entries: (usage.options ?? []).map(({ id, name, kind }) => ({ id, name, meta: CATALOG_KIND_LABELS[kind] })) },
    { label: "Items", section: "items", entries: (usage.items ?? []).map(({ id, name, source }) => ({ id, name, meta: source })) },
    { label: "Spells", section: "spells", entries: (usage.spells ?? []).map(({ id, name, source }) => ({ id, name, meta: source })) },
  ];
  return groups.filter(group => group.entries.length > 0);
};

/** GM only: the records that use this one, each a link to its page. */
export const UsagePanel: React.FC<UsagePanelProps> = ({ usage, loading, error }) => {
  const groups = usage ? groupsOf(usage) : [];
  return (
    <section className={styles.usage} aria-label="Used by">
      <h4>Used by</h4>
      {loading ? <p className={browserStyles.hint}>Loading…</p>
        : error !== undefined ? <p className={browserStyles.statusError} role="alert">{error}</p>
          : groups.length === 0 ? <p className={browserStyles.hint}>Nothing in this campaign uses it.</p>
            : groups.map(group => <UsageGroup key={group.label} group={group} />)}
    </section>
  );
};

const UsageGroup: React.FC<{ group: Group }> = ({ group: { label, section, entries } }) => {
  const [all, setAll] = useState(false);
  const shown = all ? entries : entries.slice(0, SHORT_LIST);
  return (
    <div className={styles.usageGroup}>
      <h5>{label}</h5>
      <ul aria-label={label}>
        {shown.map(entry => (
          <li key={entry.id}>
            <CompendiumLink section={section} id={entry.id}>{entry.name}</CompendiumLink>
            {entry.meta && <span className={styles.usageMeta}> {entry.meta}</span>}
          </li>
        ))}
      </ul>
      {shown.length < entries.length && (
        <button type="button" className={browserStyles.linkButton} onClick={() => setAll(true)}>Show all {entries.length}</button>
      )}
    </div>
  );
};
