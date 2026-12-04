import type { PcFeatureGrant, PcGrantId } from "shared/DTO/pcSheets/types.js";
import { ReferencePreview } from "../../RichText/ReferencePreview.js";
import { GrantPreview } from "./GrantPreview.js";
import styles from "./PlayTab.module.css";

const GROUPS: { label: string; categories: PcFeatureGrant["category"][] }[] = [
  { label: "Class & subclass", categories: ["class", "subclass"] },
  { label: "Species", categories: ["species"] },
  { label: "Background", categories: ["background"] },
  { label: "Feats", categories: ["feat"] },
  { label: "Items", categories: ["item"] },
  { label: "Custom", categories: ["other"] },
];

/** Every acquired grant: structured features, then legacy stat-block rows (shown under Custom). */
export function acquiredGrants(features: PcFeatureGrant[], legacy: PcFeatureGrant[]): PcFeatureGrant[] {
  return [...features, ...legacy];
}

type AcquiredNamesProps = {
  grants: PcFeatureGrant[];
  onOpenInFeatures?: (grantId: PcGrantId) => void;
};

/** Names only, grouped and counted; each name previews its full text (surfaces U4 item 5). */
export function AcquiredNames({ grants, onOpenInFeatures }: AcquiredNamesProps) {
  if (grants.length === 0) return <p className={styles.muted}>No features or traits recorded.</p>;
  return (
    <div className={styles.acquired}>
      {GROUPS.map(group => {
        const entries = grants.filter(grant => group.categories.includes(grant.category));
        if (entries.length === 0) return null;
        return (
          <div key={group.label} className={styles.acquiredGroup}>
            <h4 className={styles.subheading}>
              {group.label} <span className={styles.count}>{entries.length}</span>
            </h4>
            <ul className={styles.nameList}>
              {entries.map(grant => (
                <li key={grant.id} className={styles.nameChip}>
                  <ReferencePreview
                    label={grant.name}
                    closeLabel={`Close ${grant.name}`}
                    prefetch={() => {}}
                    preview={<GrantPreview grant={grant} onOpenInFeatures={onOpenInFeatures} />}
                  >
                    {grant.name}
                  </ReferencePreview>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
