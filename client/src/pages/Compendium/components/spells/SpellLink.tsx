import React from "react";
import { Link } from "react-router-dom";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { usePrefetchSpell, useSpell } from "../../api/query/useSpellQueries.js";
import { useSpellResolver } from "../../hooks/useSpellResolver.js";
import { ReferencePreview, RetryButton, useClosePreview } from "../RichText/ReferencePreview.js";
import type { SpellTokenRenderer } from "../RichText/RichText.js";
import { SpellCard } from "./SpellCard.js";
import styles from "../RichText/ReferencePreview.module.css";

type SpellLinkProps = {
  name: string;
  source?: string;
  /** The catalog spell, where the mention stores it: it wins over the name. */
  spellId?: number;
  /** How the creature casts it, e.g. "level 5 version". */
  note?: string;
  /** Text to show; defaults to the name. */
  children?: React.ReactNode;
};

/**
 * A spell mention with a preview (see ReferencePreview). A name that matches no spell in the
 * viewer's campaign (missing, hidden from players there, or not in that campaign) renders as its
 * authored text.
 */
export const SpellLink: React.FC<SpellLinkProps> = ({ name, source, spellId, note, children }) => {
  const { resolve } = useSpellResolver();
  const prefetch = usePrefetchSpell();
  const summary = resolve({ name, source, spellId });
  const label = children ?? name;
  if (!summary) return <>{label}</>;
  return (
    <ReferencePreview
      label={summary.name}
      closeLabel="Close spell preview"
      prefetch={() => prefetch(summary.id)}
      preview={<SpellPreview summary={summary} note={note} />}
    >
      {label}
    </ReferencePreview>
  );
};

/** For RichText: renders {@spell} mentions as SpellLinks. */
export const renderSpellLink: SpellTokenRenderer = (token, key) => (
  <SpellLink key={key} name={token.name} source={token.source}>
    {token.display ?? token.name}
  </SpellLink>
);

const plainSpellText: SpellTokenRenderer = (token, key) => (
  <React.Fragment key={key}>{token.display ?? token.name}</React.Fragment>
);

type SpellPreviewProps = {
  summary: SpellSummary;
  note?: string;
};

/** The catalog spell card a SpellLink opens; the PC sheet reuses it for spell actions. */
export const SpellPreview: React.FC<SpellPreviewProps> = ({ summary, note }) => {
  const { data: spell, error, refetch, isFetching, isPending, errorUpdateCount } = useSpell(summary.id);
  const onNavigate = useClosePreview();
  // Retrying a first read clears the error until the next answer.
  const failed = error !== null || (isPending && errorUpdateCount > 0);

  return (
    <SpellCard
      summary={summary}
      spell={spell ?? undefined}
      error={error?.message ?? (spell === null ? "That spell is not available." : undefined)}
      variant="compact"
      renderSpell={plainSpellText}
      footer={
        <div className={styles.footer}>
          <RetryButton shown={failed} busy={isFetching} onRetry={() => void refetch()}>Retry spell</RetryButton>
          {note && <p className={styles.note}>Cast as: {note}</p>}
          <Link to={`/compendium?spell=${summary.id}`} className={styles.compendiumLink} onClick={onNavigate}>
            Open in Compendium
          </Link>
        </div>
      }
    />
  );
};
