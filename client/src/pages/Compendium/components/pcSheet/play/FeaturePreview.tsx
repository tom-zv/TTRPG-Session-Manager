import { createContext, useContext, type ReactNode } from "react";
import type { PcFeature, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { entrySpell } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { pcFeatureNumbers } from "shared/domain/encounters/dnd5e/pcFeatureValues.js";
import { pcSectionText } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { Button } from "src/components/Button/Button.js";
import { LinkedText } from "../../RichText/LinkedText.js";
import { RichText } from "../../RichText/RichText.js";
import { useTextLinks } from "../../RichText/useTextLinks.js";
import { usePcSheetAdapter } from "../adapter.js";
import { UseInEncounter } from "../ui/UseInEncounter.js";
import { ItemPick } from "./ItemPick.js";
import { useNamedReaction } from "./ReactionUse.js";
import { FeatureReaction } from "../monk/MonkActions.js";
import { poolCounter, ResourceCounter } from "./ResourceCounter.js";
import { useCloseSheetPreview } from "./SheetPreview.js";
import styles from "./PlayTab.module.css";

export const FEATURE_CATEGORY_LABELS: Record<PcFeature["category"], string> = {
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
export function featureSourceLine(feature: PcFeature): string {
  const source = [feature.source.name, feature.level].filter(part => part !== undefined && part !== "").join(" ");
  return [FEATURE_CATEGORY_LABELS[feature.category], source].filter(Boolean).join(" · ");
}

const MINOR_WORDS = new Set(["a", "an", "and", "as", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "with"]);

/**
 * Catalog text joins a section title to its body ("Luck Points. You have…"). A short title-case lead
 * before the first full stop is shown as a run-in heading; any other paragraph is left as written.
 */
export function splitRunIn(text: string): { title: string; body: string } | null {
  const match = /^([^.!?:\n]{2,40})\.(?: |\n[ \t]*\n)(\S[\s\S]*)$/.exec(text);
  if (!match) return null;
  const words = match[1].trim().split(/\s+/);
  if (words.length > 6) return null;
  const titled = words.every((word, index) => /^[A-Z0-9(]/.test(word) || (index > 0 && MINOR_WORDS.has(word)));
  return titled ? { title: match[1].trim(), body: match[2] } : null;
}

/** The links of one feature's paragraphs, looked up together. */
const FeatureLinks = createContext<ReturnType<typeof useTextLinks> | undefined>(undefined);

function WithFeatureLinks({ texts, children }: { texts: string[]; children: ReactNode }) {
  return <FeatureLinks.Provider value={useTextLinks(texts)}>{children}</FeatureLinks.Provider>;
}

/** One kept paragraph of rules text, which may hold lists and tables. */
export function FeatureParagraph({ text, linked }: { text: string; linked: boolean }) {
  const runIn = splitRunIn(text);
  const source = runIn ? pcSectionText({ title: runIn.title, text: runIn.body }, true) : text;
  const links = useContext(FeatureLinks);
  return linked && links ? <RichText text={source} {...links} /> : <LinkedText block text={source} linked={linked} />;
}

/** Use for a feature that is a named reaction itself. One that only names a spell attack is cast from its row. */
export function FeatureUse({ feature }: { feature: PcFeature }) {
  const { sheet } = usePcSheetAdapter();
  const reaction = useNamedReaction(entry => entry.kind !== "spell" && entry.timing === "reaction" && entry.feature?.id === feature.id);
  return reaction && !entrySpell(sheet, reaction) ? <FeatureReaction entry={reaction} inline /> : null;
}

/**
 * The body shared by the Play preview and step 09's Features detail: uses, choices and full text.
 * The full detail and the Features tab's peek link what the text mentions; Play's short preview does not.
 */
export function FeatureDetail({ feature, configureUses, editChoices, full = false, linked = full }: {
  feature: PcFeature; configureUses?: ReactNode; editChoices?: ReactNode; full?: boolean; linked?: boolean;
}) {
  const { sheet } = usePcSheetAdapter();
  const pools = (feature.poolIds ?? []).flatMap(id => sheet.calculated.pools.filter(pool => pool.id === id));
  const timing = feature.timing ? [TIMING_LABELS[feature.timing], feature.actionLabel].filter(Boolean).join(" · ") : feature.actionLabel;
  const counters = pools.map(pool => (
    <div key={pool.id} className={styles.featurePool}>
      <ResourceCounter label={pool.label} {...poolCounter(pool.id)} />
    </div>
  ));
  const choices = feature.choices.map(choice => (
    <ul key={choice.key}>
      {choice.selections.map(selection => (
        <li key={selection.key}>
          {selection.label}
          {selection.paragraphs?.map((text, index) => <FeatureParagraph key={index} text={text} linked={linked} />)}
        </li>
      ))}
    </ul>
  ));
  const rules = feature.paragraphs.map((text, index) => <FeatureParagraph key={index} text={text} linked={linked} />);

  // Text without a mention needs none of the app's providers, as with LinkedText.
  const mentions = linked
    ? [...feature.choices.flatMap(choice => choice.selections.flatMap(selection => selection.paragraphs ?? [])), ...feature.paragraphs]
      .filter(text => text.includes("{@"))
    : [];
  const detail = (
    <div className={full ? styles.fullFeatureDetail : styles.featureDetail}>
      {timing && <p className={styles.muted}>{timing}</p>}
      <FeatureUse feature={feature} />
      <UseInEncounter match={({ source }) => source.kind === "pcFeature" && source.featureId === feature.id} />
      <ItemPick feature={feature} editable={linked} />
      {full ? (
        <>
          {counters.length > 0 && (
            <section aria-label="Limited uses" className={styles.fullFeatureSection}>
              <header><h4>Limited uses</h4>{configureUses}</header>
              {counters}
            </section>
          )}
          {rules.length > 0 && <div className={styles.fullFeatureRules}>{rules}</div>}
          {(choices.length > 0 || editChoices) && (
            <section aria-label="Choices" className={`${styles.fullFeatureSection} ${styles.featureChoice}`}>
              <header><h4>Choices</h4>{editChoices}</header>
              {choices}
            </section>
          )}
        </>
      ) : (
        <>
          {counters}
          {choices.map(list => (
            <div key={list.key} className={styles.featureChoice}>
              <span className={styles.muted}>Chosen</span>
              {list}
            </div>
          ))}
          {rules}
        </>
      )}
    </div>
  );
  return mentions.length > 0 ? <WithFeatureLinks texts={mentions}>{detail}</WithFeatureLinks> : detail;
}

type FeaturePreviewProps = {
  feature: PcFeature;
  /** Full sheet only: shows Open in Features, which closes the preview first. */
  onOpenInFeatures?: (featureId: PcFeatureId) => void;
};

/** Source after the category, without repeating the feature's own name ("Feat", "Class feature · Wizard 1"). */
function previewSource(feature: PcFeature): string | undefined {
  const sourceName = feature.source.name.trim().toLowerCase() === feature.name.trim().toLowerCase() ? undefined : feature.source.name;
  const source = [sourceName, feature.level].filter(part => part !== undefined && part !== "").join(" ");
  return source || undefined;
}

/** Preview content for an acquired feature (surfaces U5). Play's previews never change the character. */
export function FeaturePreview({ feature, onOpenInFeatures }: FeaturePreviewProps) {
  const close = useCloseSheetPreview();
  const source = previewSource(feature);
  const { sheet } = usePcSheetAdapter();
  return (
    <article className={`${styles.featurePreview} ${styles.featurePreviewCard}`} data-feature-preview>
      <header className={styles.featurePreviewHeader}>
        <strong className={styles.featurePreviewName}>{feature.name}</strong>
        <span className={styles.featurePreviewMeta}>
          <span className={styles.featureCategory} data-category={feature.category}>{FEATURE_CATEGORY_LABELS[feature.category]}</span>
          {source && <span className={styles.muted}>{source}</span>}
          {pcFeatureNumbers(feature, sheet.build, sheet.calculated).map(text => <strong key={text} className={styles.featureNumber}>{text}</strong>)}
        </span>
      </header>
      <FeatureDetail feature={feature} />
      {onOpenInFeatures && (
        <footer className={styles.featurePreviewFooter}>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              close();
              onOpenInFeatures(feature.id);
            }}
          >
            Open in Features
          </Button>
        </footer>
      )}
    </article>
  );
}
