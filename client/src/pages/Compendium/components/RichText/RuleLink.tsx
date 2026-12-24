import React, { useId } from "react";
import type { RuleDefinition, RuleKind } from "shared/DTO/dnd5eLibrary/types.js";
import type { RuleFailure } from "../../hooks/useRuleResolver.js";
import { ReferencePreview, RetryButton } from "./ReferencePreview.js";
import { RichText } from "./RichText.js";
import previewStyles from "./ReferencePreview.module.css";
import styles from "./RecordPreview.module.css";

const KIND_LABELS: Readonly<Record<RuleKind, string>> = {
  condition: "Condition", status: "Status", action: "Action", skill: "Skill", sense: "Sense", hazard: "Hazard",
  itemProperty: "Item property", itemMastery: "Weapon mastery", term: "Rules term",
};

type RuleLinkProps = {
  kind: RuleKind;
  name: string;
  rule?: RuleDefinition | null;
  failure?: RuleFailure;
  children: React.ReactNode;
};

/** A mention of a printed rule (an action, a skill, a term…) with its whole text (see ReferencePreview). */
export const RuleLink: React.FC<RuleLinkProps> = ({ kind, name, rule, failure, children }) => (
  <ReferencePreview
    inText
    label={name}
    closeLabel="Close rule preview"
    prefetch={() => undefined}
    preview={<RulePreview heading={name} subtitle={KIND_LABELS[kind]} rule={rule} failure={failure} />}
  >
    {children}
  </ReferencePreview>
);

type RulePreviewProps = {
  heading: React.ReactNode;
  subtitle: string;
  rule?: RuleDefinition | null;
  /** Shown where the printed text is missing. */
  reminder?: string;
  failure?: RuleFailure;
};

/** A rule as its book prints it. Its own mentions are words: previews never nest. */
export const RulePreview: React.FC<RulePreviewProps> = ({ heading, subtitle, rule, reminder, failure }) => {
  const headingId = useId();
  return (
    <article className={styles.preview} aria-labelledby={headingId}>
      <header>
        <h3 id={headingId} className={styles.name}>{heading}</h3>
        <p className={styles.subtitle}>{rule?.detail ? `${subtitle} (${rule.detail})` : subtitle}</p>
        {rule && <p className={styles.source}>{rule.page === undefined ? rule.source : `${rule.source}, page ${rule.page}`}</p>}
      </header>
      {rule ? <div className={styles.description}><RichText text={rule.body} /></div> : reminder && <p className={styles.facts}>{reminder}</p>}
      {failure && (failure.message === undefined
        ? <p className={styles.status}>Loading…</p>
        : <p className={styles.status} role="alert">{failure.message}</p>)}
      <div className={failure && previewStyles.footer} hidden={!failure}>
        <RetryButton shown={failure !== undefined} busy={failure?.message === undefined} onRetry={() => failure?.retry()}>Retry rule</RetryButton>
      </div>
    </article>
  );
};
