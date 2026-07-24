import { useEffect, useId, useLayoutEffect, useRef } from "react";
import type { PcFeatureGrant, PcGrantId } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { usePcSheetFrameState } from "../PcSheetFrame.js";
import { acquiredGrants } from "../play/AcquiredNames.js";
import { GRANT_CATEGORY_LABELS, GrantDetail, grantSourceLine } from "../play/GrantPreview.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { isRedactedCatalogGrant } from "./buildChanges.js";
import { GrantEditor } from "./GrantEditor.js";
import styles from "./FeaturesTab.module.css";

export type AcquiredCategory = "all" | "class" | "species" | "background" | "feat" | "item" | "other";

const CATEGORY_FILTERS: { value: AcquiredCategory; label: string; categories: PcFeatureGrant["category"][] }[] = [
  { value: "all", label: "All categories", categories: [] },
  { value: "class", label: "Class & subclass", categories: ["class", "subclass"] },
  { value: "species", label: "Species", categories: ["species"] },
  { value: "background", label: "Background", categories: ["background"] },
  { value: "feat", label: "Feats", categories: ["feat"] },
  { value: "item", label: "Items", categories: ["item"] },
  { value: "other", label: "Custom", categories: ["other"] },
];

const isLegacy = (grant: PcFeatureGrant) => grant.id.startsWith("legacy:");

/** Where the grant's text comes from (surfaces U9 provenance). */
function provenance(grant: PcFeatureGrant): string {
  if (isLegacy(grant)) return "From the character's stat block";
  if (isRedactedCatalogGrant(grant)) return "Catalog entry hidden. The text below is the copy this character keeps.";
  if (grant.source.catalogId !== undefined) {
    return `From the catalog: ${[grant.source.book, grant.source.page !== undefined ? `page ${grant.source.page}` : undefined].filter(Boolean).join(", ")}`;
  }
  return `From ${grant.source.name}`;
}

function usesText(grant: PcFeatureGrant, pools: { id: string; current: number; capacity: number }[]): string | undefined {
  const own = pools.filter(pool => grant.poolIds?.includes(pool.id as never));
  return own.length ? own.map(pool => `${pool.current}/${pool.capacity}`).join(", ") : undefined;
}

/** Training & proficiencies (Play leaves them out at compact width). */
function TrainingSection() {
  const { sheet } = usePcSheetAdapter();
  const headingId = useId();
  const { training } = sheet.build;
  const rows: [string, string[]][] = [
    ["Armor", training.armor], ["Weapons", training.weapons], ["Tools", training.tools], ["Languages", training.languages],
  ];
  return (
    <section className={styles.section} aria-labelledby={headingId}>
      <h4 id={headingId} className={styles.subheading}>Training &amp; proficiencies</h4>
      <dl className={styles.facts}>
        {rows.map(([label, values]) => (
          <div key={label} className={styles.fact}>
            <dt>{label}</dt>
            <dd>{values.length > 0 ? values.join(", ") : "—"}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

type AcquiredReaderProps = {
  layout: PcSheetLayout;
  /** Select (and scroll to) this grant, e.g. from Play's "Open in Features". */
  focusGrantId?: PcGrantId;
  /** Reports the selected grant, so a host can keep it in the URL. */
  onSelect?: (grantId: PcGrantId | undefined) => void;
};

/** Every acquired grant with search, category filter and a full detail (surfaces U9 Acquired). */
export function AcquiredReader({ layout, focusGrantId, onSelect }: AcquiredReaderProps) {
  const { sheet } = usePcSheetAdapter();
  const searchId = useId();
  const categoryId = useId();
  const [q, setQ] = usePcSheetFrameState("features.q", "");
  const [category, setCategory] = usePcSheetFrameState<AcquiredCategory>("features.category", "all");
  const [selectedId, setSelectedId] = usePcSheetFrameState<PcGrantId | undefined>("features.selected", undefined);
  const rowRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const detailHeadingRef = useRef<HTMLHeadingElement>(null);
  const returnTo = useRef<string | null>(null);
  const selfSelectedRef = useRef<PcGrantId | undefined>(undefined);
  const compact = layout === "compact";

  const grants = acquiredGrants(sheet.build.features, sheet.legacyFeatures);
  const filter = CATEGORY_FILTERS.find(entry => entry.value === category) ?? CATEGORY_FILTERS[0];
  const needle = q.trim().toLowerCase();
  const shown = grants.filter(grant =>
    (filter.categories.length === 0 || filter.categories.includes(grant.category))
    && (!needle || grant.name.toLowerCase().includes(needle) || grant.paragraphs.some(text => text.toLowerCase().includes(needle))));
  const selected = grants.find(grant => grant.id === selectedId);

  const select = (id: PcGrantId | undefined) => {
    selfSelectedRef.current = id;
    setSelectedId(id);
    onSelect?.(id);
  };

  // An external "Open in Features" / deep-link focus wins over the previous selection and clears
  // filters that would hide it. Selecting a row from the current search keeps the search intact.
  useEffect(() => {
    if (!focusGrantId) return;
    if (selfSelectedRef.current === focusGrantId) {
      selfSelectedRef.current = undefined;
      return;
    }
    setSelectedId(focusGrantId);
    setQ("");
    setCategory("all");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per requested grant
  }, [focusGrantId]);

  useLayoutEffect(() => {
    if (!focusGrantId || selectedId !== focusGrantId) return;
    rowRefs.current.get(focusGrantId)?.scrollIntoView?.({ block: "nearest" });
    detailHeadingRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [focusGrantId, selectedId]);

  // Back at compact: return focus (and with it the scroll position) to the row that opened the detail.
  useLayoutEffect(() => {
    if (selected || !returnTo.current) return;
    const row = rowRefs.current.get(returnTo.current);
    returnTo.current = null;
    row?.focus();
    row?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);

  const list = (
    <div className={styles.listPane}>
      <div className={styles.fieldRow} role="search" aria-label="Find acquired features">
        <div className={styles.field}>
          <label htmlFor={searchId}>Search features</label>
          <input id={searchId} type="search" value={q} onChange={event => setQ(event.target.value)} />
        </div>
        <div className={styles.field}>
          <label htmlFor={categoryId}>Category</label>
          <select id={categoryId} value={category} onChange={event => setCategory(event.target.value as AcquiredCategory)}>
            {CATEGORY_FILTERS.map(entry => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
          </select>
        </div>
      </div>
      {shown.length === 0 ? (
        <p className={styles.muted}>{grants.length === 0 ? "No features or traits recorded." : "No features match."}</p>
      ) : (
        <ul className={styles.list} aria-label="Acquired features">
          {shown.map(grant => {
            const uses = usesText(grant, sheet.calculated.pools);
            return (
              <li key={grant.id}>
                <button
                  type="button"
                  ref={element => {
                    rowRefs.current.set(grant.id, element);
                  }}
                  className={styles.row}
                  aria-current={selected?.id === grant.id ? "true" : undefined}
                  onClick={() => {
                    returnTo.current = null;
                    select(grant.id);
                    if (compact) window.requestAnimationFrame(() => detailHeadingRef.current?.focus());
                  }}
                >
                  <span className={styles.rowName}>{grant.name}</span>{" "}
                  <span className={styles.muted}>
                    {[GRANT_CATEGORY_LABELS[grant.category], grant.level !== undefined ? `Level ${grant.level}` : undefined, uses ? `${uses} uses` : undefined]
                      .filter(Boolean).join(" · ")}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <TrainingSection />
    </div>
  );

  const detail = selected ? (
    <article className={styles.detail} aria-labelledby={`grant-${selected.id}`}>
      <header className={styles.detailHeader}>
        <h4 id={`grant-${selected.id}`} ref={detailHeadingRef} tabIndex={-1} className={styles.detailName}>{selected.name}</h4>
        <span className={styles.muted}>{grantSourceLine(selected)}</span>
        <span className={styles.provenance}>{provenance(selected)}</span>
      </header>
      <GrantDetail grant={selected} />
      <GrantEditor grant={selected} onRemoved={() => select(undefined)} />
    </article>
  ) : <p className={styles.muted}>Choose a feature to read it.</p>;

  if (compact) {
    return selected ? (
      <div className={styles.reader}>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            returnTo.current = selected.id;
            select(undefined);
          }}
        >
          Back to features
        </Button>
        {detail}
      </div>
    ) : <div className={styles.reader}>{list}</div>;
  }
  return (
    <div className={`${styles.reader} ${styles.split}`}>
      {list}
      <div className={styles.detailPane}>{detail}</div>
    </div>
  );
}
