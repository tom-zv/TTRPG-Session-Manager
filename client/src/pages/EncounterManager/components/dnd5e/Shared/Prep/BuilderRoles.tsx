import { tacticalRoles } from "shared/domain/encounters/dnd5e/catalog.js";
import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import { Glyph } from "src/pages/Compendium/components/entities/art/Glyph.js";
import styles from "./BuilderRoles.module.css";

export function RoleFilter({ value, onChange }: { value: string; onChange: (role: string) => void }) {
  return <select className={styles.filter} aria-label="Filter by primary or secondary tactical role" value={value}
    onChange={event => onChange(event.target.value)}>
    <option value="">All roles</option>
    {tacticalRoles.map(role => <option key={role}>{role}</option>)}
  </select>;
}

export function matchesRole(template: EncounterPrepTemplate, filter: string) {
  return !filter || template.tacticalRoles?.some(role => role === filter);
}

export function PrepIdentity({ template, filter }: { template: EncounterPrepTemplate; filter?: string }) {
  return <>
    <span className={styles.glyph} aria-hidden="true"><Glyph iconKey={template.iconKey} /></span>
    <span className={styles.name}>
      <b>{template.name}</b>
      {!!template.tacticalRoles?.length && <small>{template.tacticalRoles.map((role, i) =>
        <span key={role}>{i > 0 && <i>·</i>}<span className={role === filter ? styles.match : undefined}>{role}</span></span>)}</small>}
    </span>
    <span className={styles.source}>{template.source}</span>
  </>;
}
