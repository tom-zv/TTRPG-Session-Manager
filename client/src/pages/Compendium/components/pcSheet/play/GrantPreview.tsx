import type { PcFeatureGrant, PcGrantId } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { useClosePreview } from "../../RichText/ReferencePreview.js";
import { usePcSheetAdapter } from "../adapter.js";
import { poolCounter, ResourceCounter } from "./ResourceCounter.js";
import styles from "./PlayTab.module.css";

export const GRANT_CATEGORY_LABELS: Record<PcFeatureGrant["category"], string> = {
  class: "Class feature",
  subclass: "Subclass feature",
  species: "Species trait",
  background: "Background",
  feat: "Feat",
  item: "Item",
  other: "Custom",
};

const TIMING_LABELS = { action: "Action", "bonus action": "Bonus Action", reaction: "Reaction", other: "Other" } as const;

/** "Class feature · Wizard 1" */
export function grantSourceLine(grant: PcFeatureGrant): string {
  const source = [grant.source.name, grant.level].filter(part => part !== undefined && part !== "").join(" ");
  return [GRANT_CATEGORY_LABELS[grant.category], source].filter(Boolean).join(" · ");
}

/** The body shared by the Play preview and step 09's Features detail: uses, choices and full text. */
export function GrantDetail({ grant }: { grant: PcFeatureGrant }) {
  const { sheet } = usePcSheetAdapter();
  const pools = (grant.poolIds ?? []).flatMap(id => sheet.calculated.pools.filter(pool => pool.id === id));
  const timing = grant.timing ? [TIMING_LABELS[grant.timing], grant.actionLabel].filter(Boolean).join(" · ") : grant.actionLabel;
  return (
    <div className={styles.grantDetail}>
      {timing && <p className={styles.muted}>{timing}</p>}
      {pools.map(pool => (
        <ResourceCounter key={pool.id} label={pool.label} {...poolCounter(pool.id)} />
      ))}
      {grant.choices.map(choice => (
        <div key={choice.key} className={styles.grantChoice}>
          <span className={styles.muted}>Chosen</span>
          <ul>
            {choice.selections.map(selection => (
              <li key={selection.key}>
                {selection.label}
                {selection.paragraphs?.map((text, index) => <p key={index}>{text}</p>)}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {grant.paragraphs.map((text, index) => <p key={index}>{text}</p>)}
    </div>
  );
}

type GrantPreviewProps = {
  grant: PcFeatureGrant;
  /** Full sheet only: shows Open in Features, which closes the preview first. */
  onOpenInFeatures?: (grantId: PcGrantId) => void;
};

/** Preview content for an acquired grant (surfaces U5). Previews never change the character. */
export function GrantPreview({ grant, onOpenInFeatures }: GrantPreviewProps) {
  const close = useClosePreview();
  return (
    <article className={styles.grantPreview}>
      <header>
        <strong>{grant.name}</strong>
        <span className={styles.muted}>{grantSourceLine(grant)}</span>
      </header>
      <GrantDetail grant={grant} />
      {onOpenInFeatures && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            close();
            onOpenInFeatures(grant.id);
          }}
        >
          Open in Features
        </Button>
      )}
    </article>
  );
}
