import type { ReactNode } from "react";
import type { PcFeatureGrant, PcGrantId } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { poolCounter, ResourceCounter } from "./ResourceCounter.js";
import { useCloseSheetPreview } from "./SheetPreview.js";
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

const MINOR_WORDS = new Set(["a", "an", "and", "as", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "with"]);

/**
 * Catalog text joins a section title to its body ("Luck Points. You have…"). A short title-case lead
 * before the first full stop is shown as a run-in heading; any other paragraph is left as written.
 */
export function splitRunIn(text: string): { title: string; body: string } | null {
  const match = /^([^.!?:]{2,40})\. (\S[\s\S]*)$/.exec(text);
  if (!match) return null;
  const words = match[1].trim().split(/\s+/);
  if (words.length > 6) return null;
  const titled = words.every((word, index) => /^[A-Z0-9(]/.test(word) || (index > 0 && MINOR_WORDS.has(word)));
  return titled ? { title: match[1].trim(), body: match[2] } : null;
}

function Paragraph({ text }: { text: string }) {
  const runIn = splitRunIn(text);
  if (!runIn) return <p>{text}</p>;
  return <p><strong className={styles.runIn}>{runIn.title}.</strong> {runIn.body}</p>;
}

/** The body shared by the Play preview and step 09's Features detail: uses, choices and full text. */
export function GrantDetail({ grant, configureUses, editChoices, full = false }: {
  grant: PcFeatureGrant; configureUses?: ReactNode; editChoices?: ReactNode; full?: boolean;
}) {
  const { sheet } = usePcSheetAdapter();
  const pools = (grant.poolIds ?? []).flatMap(id => sheet.calculated.pools.filter(pool => pool.id === id));
  const timing = grant.timing ? [TIMING_LABELS[grant.timing], grant.actionLabel].filter(Boolean).join(" · ") : grant.actionLabel;
  const counters = pools.map(pool => (
    <div key={pool.id} className={styles.grantPool}>
      <ResourceCounter label={pool.label} {...poolCounter(pool.id)} />
    </div>
  ));
  const choices = grant.choices.map(choice => (
    <ul key={choice.key}>
      {choice.selections.map(selection => (
        <li key={selection.key}>
          {selection.label}
          {selection.paragraphs?.map((text, index) => <Paragraph key={index} text={text} />)}
        </li>
      ))}
    </ul>
  ));
  const rules = grant.paragraphs.map((text, index) => <Paragraph key={index} text={text} />);

  return (
    <div className={full ? styles.fullGrantDetail : styles.grantDetail}>
      {timing && <p className={styles.muted}>{timing}</p>}
      {full ? (
        <>
          {counters.length > 0 && (
            <section aria-label="Limited uses" className={styles.fullGrantSection}>
              <header><h4>Limited uses</h4>{configureUses}</header>
              {counters}
            </section>
          )}
          {rules.length > 0 && <div className={styles.fullGrantRules}>{rules}</div>}
          {(choices.length > 0 || editChoices) && (
            <section aria-label="Choices" className={`${styles.fullGrantSection} ${styles.grantChoice}`}>
              <header><h4>Choices</h4>{editChoices}</header>
              {choices}
            </section>
          )}
        </>
      ) : (
        <>
          {counters}
          {choices.map(list => (
            <div key={list.key} className={styles.grantChoice}>
              <span className={styles.muted}>Chosen</span>
              {list}
            </div>
          ))}
          {rules}
        </>
      )}
    </div>
  );
}

type GrantPreviewProps = {
  grant: PcFeatureGrant;
  /** Full sheet only: shows Open in Features, which closes the preview first. */
  onOpenInFeatures?: (grantId: PcGrantId) => void;
};

/** Source after the category, without repeating the grant's own name ("Feat", "Class feature · Wizard 1"). */
function previewSource(grant: PcFeatureGrant): string | undefined {
  const sourceName = grant.source.name.trim().toLowerCase() === grant.name.trim().toLowerCase() ? undefined : grant.source.name;
  const source = [sourceName, grant.level].filter(part => part !== undefined && part !== "").join(" ");
  return source || undefined;
}

/** Preview content for an acquired grant (surfaces U5). Previews never change the character. */
export function GrantPreview({ grant, onOpenInFeatures }: GrantPreviewProps) {
  const close = useCloseSheetPreview();
  const source = previewSource(grant);
  return (
    <article className={`${styles.grantPreview} ${styles.grantPreviewCard}`}>
      <header className={styles.grantPreviewHeader}>
        <strong className={styles.grantPreviewName}>{grant.name}</strong>
        <span className={styles.grantPreviewMeta}>
          <span className={styles.grantCategory} data-category={grant.category}>{GRANT_CATEGORY_LABELS[grant.category]}</span>
          {source && <span className={styles.muted}>{source}</span>}
        </span>
      </header>
      <GrantDetail grant={grant} />
      {onOpenInFeatures && (
        <footer className={styles.grantPreviewFooter}>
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
        </footer>
      )}
    </article>
  );
}
