import { useState } from "react";
import { usePcCatalogAdapter } from "../../catalogAdapter.js";
import { OptionPreview } from "../OptionLibrary.js";
import { fitsFamilyChoice, type FamilyChoice } from "./fits.js";
import { linkedOptions, type Pick } from "./draft.js";
import { ToggleChips } from "./ChipChooser.js";
import { PickList, type PickRow } from "./PickList.js";
import { Button } from "src/components/Button/Button.js";
import { familyName } from "../familyNames.js";
import styles from "./Choosers.module.css";

/** One request reads this many; a list with fewer matches is whole, and pages only above it. */
const PAGE = 100;

function OptionDetail({ id }: { id: number }) {
  const catalog = usePcCatalogAdapter();
  const read = catalog?.useDetail(id);
  if (read?.data) return <OptionPreview detail={read.data} />;
  if (read?.status === "error") return <p className={styles.error}>Could not load this option.</p>;
  return <p className={styles.muted}>Reading the option…</p>;
}

type OptionChooserProps = {
  definition: FamilyChoice;
  picks: Pick[];
  onChange: (picks: Pick[]) => void;
  disabled?: boolean;
  /** The family listed first (a background's feat: Origin feats, with any feat further down). */
  firstGroup?: string;
  /** Options not offered, by ID (what the choice's owner grants outright); a pick already held stays. */
  exclude?: ReadonlySet<number>;
};

/**
 * Feats or optional features from the visible catalog, matching the server's predicates (kind, one of
 * the allowed families, one of the allowed sources), as one list: grouped by family when there are
 * several, each row openable to its text. Every match is listed without paging below 100.
 */
export function OptionChooser({ definition, picks, onChange, disabled = false, firstGroup, exclude }: OptionChooserProps) {
  const catalog = usePcCatalogAdapter();
  const { families } = definition.filter;
  const sources = definition.filter.sources ?? [];
  const [q, setQ] = useState("");
  const [family, setFamily] = useState<ReadonlySet<string>>(new Set());
  const [source, setSource] = useState<ReadonlySet<string>>(new Set());
  const [offset, setOffset] = useState(0);
  // The only allowed family or source, or the one pressed, goes to the server so its matches are not paged away;
  // with several allowed and none pressed, the save's predicate picks the rows from the page.
  const only = (set: ReadonlySet<string>, allowed: readonly string[]) => (set.size === 1 ? [...set][0] : allowed.length === 1 ? allowed[0] : undefined);
  const page = catalog?.useSearch(
    { q: q.trim() || undefined, kind: definition.kind, family: only(family, families), source: only(source, sources), limit: PAGE, offset },
    { enabled: !!catalog },
  );
  if (!catalog || !page) return <p className={styles.muted}>Option lookup is not available here. Record the pick as a custom feature.</p>;
  const restart = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setOffset(0);
  };
  const total = page.data?.total ?? 0;
  // The query pages on the server; the save predicate decides what is offered, and pressed chips narrow it (p4b-R6).
  // One hidden from players (a GM's search lists those) is not offered: the save takes only what players can see (P5-U6).
  const matches = (page.data?.rows ?? []).filter(row => !row.placement?.hidden && !exclude?.has(row.id) && fitsFamilyChoice(definition, row)
    && (family.size === 0 || (row.families ?? []).some(entry => family.has(entry)))
    && (source.size === 0 || source.has(row.source)));
  const grouped = new Map(matches.map(row => [row.id, row.families?.find(entry => families.includes(entry)) ?? row.families?.[0] ?? "Other"]));
  const candidates: Pick[] = matches.map(row => ({ key: `new-${row.id}`, label: row.name, catalogId: row.id }));
  const rows: PickRow[] = linkedOptions(candidates, picks).map(pick => {
    const id = pick.catalogId;
    const match = matches.find(row => row.id === id);
    const group = id === undefined || !match ? "Chosen" : grouped.get(id) ?? "Other";
    return {
      pick,
      name: pick.label,
      group: group === "Chosen" || group === "Other" ? group : familyName(group),
      groupOrder: group === "Chosen" ? "" : group === firstGroup ? " " : familyName(group),
      facts: match ? <span>{match.source}</span> : undefined,
      detail: id === undefined ? undefined : () => <OptionDetail id={id} />,
    };
  });
  const toolbar = (families.length > 1 || sources.length > 1) && (
    <div className={styles.toolbar}>
      {families.length > 1 && <ToggleChips label="Option family" options={families.map(entry => ({ key: entry, label: familyName(entry) }))} value={family} onChange={restart(setFamily)} />}
      {sources.length > 1 && <ToggleChips label="Source" options={sources.map(entry => ({ key: entry, label: entry }))} value={source} onChange={restart(setSource)} />}
    </div>
  );
  return (
    <>
      {page.status === "error" && <p className={styles.error}>Could not load options. <button type="button" className={styles.linkButton} onClick={page.retry}>Retry</button></p>}
      <PickList
        label={definition.label}
        noun="options"
        count={definition.count}
        picks={picks}
        onChange={onChange}
        rows={rows}
        toolbar={toolbar || undefined}
        filter={q}
        onFilter={restart(setQ)}
        empty={page.status === "loading" ? "Reading the options…" : page.status === "error" ? "" : "No options match."}
        disabled={disabled}
        footer={total > PAGE && (
          <nav className={styles.pager} aria-label={`${definition.label} pages`}>
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous page</Button>
            <span className={styles.muted}>{offset + 1}–{Math.min(offset + PAGE, total)} of {total}</span>
            <Button size="sm" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Next page</Button>
          </nav>
        ) || undefined}
      />
    </>
  );
}
