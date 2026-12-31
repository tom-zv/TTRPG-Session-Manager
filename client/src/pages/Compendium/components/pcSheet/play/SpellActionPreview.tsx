import { createContext, useContext, type ReactNode } from "react";
import type { PcSpellView } from "shared/DTO/pcSheets/types.js";
import { catalogSpellRef, type PcCastingLookup, type PcCastingRef } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { usePrefetchSpell } from "../../../api/query/useSpellQueries.js";
import { useSpellResolver } from "../../../hooks/useSpellResolver.js";
import { RichText } from "../../RichText/RichText.js";
import { SpellPreview } from "../../spells/SpellLink.js";
import { usePcSheetAdapter } from "../adapter.js";
import { SheetPreview } from "./SheetPreview.js";
import styles from "./PlayTab.module.css";

/** A catalog preview for a sheet spell, or undefined to use the sheet's own text. */
type PcSpellCatalogPreview = (spell: PcCastingRef) => { preview: ReactNode; prefetch?: () => void; casting: ReturnType<PcCastingLookup> } | undefined;

export const SpellCatalogContext = createContext<PcSpellCatalogPreview | null>(null);
const SpellCatalogLoading = createContext(false);

/**
 * Hosts inside the signed-in app wrap the sheet in this so spell actions preview the catalog spell
 * through the existing `SpellLink` preview (surfaces U5). Without it, or when a name matches no spell
 * the viewer can read, the preview shows the sheet's own spell text.
 */
export function CatalogSpellPreviews({ children }: { children: ReactNode }) {
  const { resolve, isLoading } = useSpellResolver();
  const prefetch = usePrefetchSpell();
  const lookup: PcSpellCatalogPreview = spell => {
    const summary = resolve(catalogSpellRef(spell));
    if (!summary) return undefined;
    return { preview: <SpellPreview summary={summary} note={spell.note} />, prefetch: () => prefetch(summary.id), casting: summary };
  };
  return (
    <SpellCatalogLoading.Provider value={isLoading}>
      <SpellCatalogContext.Provider value={lookup}>{children}</SpellCatalogContext.Provider>
    </SpellCatalogLoading.Provider>
  );
}

export function useCatalogCasting(): PcCastingLookup | undefined {
  const lookup = useContext(SpellCatalogContext);
  return lookup ? spell => lookup(spell)?.casting : undefined;
}

/** Casting time from the catalog, for a sheet spell that records none. */
export function useCatalogCastingTime(): ((spell: PcSpellView) => string | undefined) | undefined {
  const catalog = useCatalogCasting();
  return catalog ? spell => catalog(spell)?.castingTime : undefined;
}

/** Whether the catalog is still being read, so what it does not name now may yet be known. */
export const useSpellCatalogPending = () => useContext(SpellCatalogLoading);

/** Whether the catalog may still name a casting time this sheet does not record. */
export const useCastingTimePending = (spell: PcSpellView | undefined) => useSpellCatalogPending() && !!spell && !spell.details?.castingTime;

/** The spell as this sheet records it: level, source, casting details and text. */
export function SheetSpellText({ spell }: { spell: PcSpellView }) {
  const { sheet } = usePcSheetAdapter();
  const source = sheet.build.spellSources.find(entry => entry.id === spell.sourceId)?.origin.name;
  const details = spell.details;
  const facts = details
    ? [details.castingTime, details.range, details.components, details.concentration ? `Concentration, ${details.duration}` : details.duration]
    : [];
  return (
    <article className={`${styles.featurePreview} ${styles.featurePreviewCard}`}>
      <header className={styles.featurePreviewHeader}>
        <strong className={styles.featurePreviewName}>{spell.name}</strong>
        <span className={styles.muted}>{[spell.level === 0 ? "Cantrip" : `Level ${spell.level}`, source].filter(Boolean).join(" · ")}</span>
      </header>
      {facts.length > 0 && <p className={styles.muted}>{facts.filter(Boolean).join(" · ")}</p>}
      {spell.potentSpellcasting !== undefined && <p>Potent Spellcasting · add {spell.potentSpellcasting} to damage.</p>}
      {details?.paragraphs.map((text, index) => <p key={index}><RichText inline text={text} /></p>)}
      {details?.higherLevels?.map((text, index) => <p key={`higher-${index}`}><RichText inline text={text} /></p>)}
      {!details && <p className={styles.muted}>This sheet has no rules text for this spell.</p>}
      {spell.note && <p className={styles.muted}>Cast as: {spell.note}</p>}
    </article>
  );
}

/** A spell action's name with its rules preview: the catalog spell when available, else `fallback` or the sheet's text. */
export function SpellActionName({ spell, children, fallback, preferSide }: { spell: PcSpellView; children: ReactNode; fallback?: ReactNode; preferSide?: boolean }) {
  const catalog = useContext(SpellCatalogContext)?.(spell);
  return (
    <SheetPreview label={spell.name} closeLabel={`Close ${spell.name}`} prefetch={catalog?.prefetch} preferSide={preferSide} preview={catalog?.preview ?? fallback ?? <SheetSpellText spell={spell} />}>
      {children}
    </SheetPreview>
  );
}
