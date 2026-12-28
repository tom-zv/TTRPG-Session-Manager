import { useState } from "react";
import type { PcCatalogChoice } from "shared/DTO/pcCatalog/types.js";
import { isPcStyleFamily, PC_MANEUVER_FAMILY, pcSamePrinted } from "shared/domain/encounters/dnd5e/pcPrerequisites.js";
import { usePcCatalogAdapter, type PcEligibilityDraft } from "../../catalogAdapter.js";
import { OptionPreview } from "../OptionLibrary.js";
import { fitsFamilyChoice, TAKEN_WORDS, type FamilyChoice } from "./fits.js";
import { copyNames, linkedOptions, type Pick } from "./draft.js";
import { ToggleChips } from "./ChipChooser.js";
import { PickList, type PickRow } from "./PickList.js";
import { Button } from "src/components/Button/Button.js";
import { familyName } from "../familyNames.js";
import styles from "./Choosers.module.css";

/** One request reads this many; a list with fewer matches is whole, and pages only above it. */
const PAGE = 100;

const UNMET = "Prerequisite not met";
const CHOSEN = "Already chosen in another printing";

function OptionDetail({ id, unmet }: { id: number; unmet: boolean }) {
  const catalog = usePcCatalogAdapter();
  const read = catalog?.useDetail(id);
  if (read?.data) return <>{unmet && <p>{UNMET}</p>}<OptionPreview detail={read.data} /></>;
  if (read?.status === "error") return <p className={styles.error}>Could not load this option.</p>;
  return <p className={styles.muted}>Reading the option…</p>;
}

type OptionChooserProps = {
  definition: FamilyChoice | Extract<PcCatalogChoice, { options: unknown }>;
  eligibility?: PcEligibilityDraft;
  picks: Pick[];
  onChange: (picks: Pick[]) => void;
  disabled?: boolean;
  /** The family listed first (a background's feat: Origin feats, with any feat further down). */
  firstGroup?: string;
  /** Options not offered, by ID (what the choice's owner grants outright); a pick already held stays. */
  exclude?: ReadonlySet<number>;
  /** What each held copy of a repeatable option is for (its cantrip, its item), by pick key. */
  targets?: ReadonlyMap<string, string>;
};

function useHeldOptions(eligibility: PcEligibilityDraft | undefined, picks: Pick[]) {
  const catalog = usePcCatalogAdapter();
  const ids = picks.flatMap(pick => pick.catalogId === undefined ? [] : [pick.catalogId]);
  return catalog?.useEligible?.({ ...eligibility ?? { classes: [] }, ids, includeUnmet: true, limit: PAGE },
    { enabled: !!eligibility && ids.length > 0 });
}

/**
 * `load`'s data, or while it is read again the data last shown for the same `place`. A read holds nothing back until it is
 * fresh, so without this each pick would take the rows away and bring them back, and the focus with them.
 */
function useShown<T>(place: string, load: { status: string; data?: T } | undefined): T | undefined {
  const data = load?.data;
  const signature = data === undefined ? undefined : `${place}${JSON.stringify(data)}`;
  const [kept, setKept] = useState<{ place: string; signature: string; data: T }>();
  if (data !== undefined && signature !== undefined && kept?.signature !== signature) setKept({ place, signature, data });
  return data ?? (load?.status === "loading" && kept?.place === place ? kept.data : undefined);
}

/** A held pick stays visible even when search is cleared or the decision panel is closed. */
export function PendingOptionTag({ eligibility, picks }: { eligibility: PcEligibilityDraft; picks: Pick[] }) {
  const held = useHeldOptions(eligibility, picks);
  return held?.data?.unmetIds.length ? <span> · {UNMET}</span> : null;
}

export function OptionChooser({ definition, eligibility, picks, onChange, disabled = false, firstGroup, exclude, targets }: OptionChooserProps) {
  const catalog = usePcCatalogAdapter();
  const explicit = "options" in definition;
  const families = explicit ? [] : definition.filter.families;
  const sources = explicit ? [] : definition.filter.sources ?? [];
  // Any feat: the Epic Boons lead. Below level 19 they are unmet, so the group shows only when searched.
  const leading = firstGroup ?? (!explicit && definition.kind === "feat" && !families.length ? "EB" : undefined);
  const [q, setQ] = useState("");
  const [family, setFamily] = useState<ReadonlySet<string>>(new Set());
  const [source, setSource] = useState<ReadonlySet<string>>(new Set());
  const search = q.trim();
  const choice = eligibility?.choice;
  // The server excludes this award. Ticking its rows must not change the page or query key.
  const request = {
    ...eligibility ?? { classes: [] },
    picks: eligibility?.picks?.filter(pick => pick.owner !== choice?.owner || pick.key !== choice.key),
    ...(explicit ? { ids: definition.options.filter(row => !row.hidden).map(row => row.id) } : { kind: definition.kind }),
    q: search || undefined, includeUnmet: !!search,
    families: family.size ? [...family] : families, sources: source.size ? [...source] : sources,
    excludeIds: [...exclude ?? []], limit: PAGE,
  };
  const identity = JSON.stringify([catalog?.campaignId, definition.key, request]);
  const [position, setPosition] = useState({ identity, offset: 0 });
  if (identity !== position.identity) setPosition({ identity, offset: 0 });
  const offset = identity === position.identity ? position.offset : 0;
  const setOffset = (next: number) => setPosition({ identity, offset: next });
  const eligible = catalog?.useEligible?.({ ...request, offset });
  const held = useHeldOptions(eligibility, picks);
  // Library-only hosts have no assignment endpoint. Keep their ordinary lookup separate.
  // The server leaves a repeat out of the list. Say so, so that a missing name is not read as a missing book.
  const fightingStyles = families.some(isPcStyleFamily);
  const maneuvers = families.includes(PC_MANEUVER_FAMILY) && !!choice?.owner.startsWith("subclass:");
  const library = !catalog?.useEligible ? catalog?.useSearch({
    kind: explicit ? undefined : definition.kind, q: request.q, limit: PAGE, offset,
    family: families.length === 1 ? families[0] : undefined, source: sources.length === 1 ? sources[0] : undefined,
  }) : undefined;
  const page = eligible ?? library;
  // What the player reads in place of a page being read again: the same question, search and page.
  const place = JSON.stringify([catalog?.campaignId, definition.key, search, [...family], [...source], offset]);
  const assigned = useShown(place, eligible);
  const shown = useShown(place, library) ?? assigned;
  const heldShown = useShown(definition.key, held);
  if (!catalog || !page) return <p className={styles.muted}>Option lookup is not available here. Record the pick as a custom feature.</p>;
  const total = shown?.total ?? 0;
  const matches = (shown?.rows ?? []).filter(row => {
    if (explicit) return definition.options.some(option => !option.hidden && option.id === row.id);
    if (!fitsFamilyChoice(definition, row)) return false;
    return eligible || (!row.placement?.hidden && !exclude?.has(row.id)
      && (!family.size || row.families?.some(entry => family.has(entry)))
      && (!source.size || source.has(row.source)));
  });
  const grouped = new Map(matches.map(row => [row.id, row.families?.find(entry => families.includes(entry)) ?? row.families?.[0] ?? "Other"]));
  const candidates: Pick[] = matches.map(row => ({ key: `new-${row.id}`, label: row.name, catalogId: row.id }));
  const rows: PickRow[] = linkedOptions(candidates, picks).map(pick => {
    const id = pick.catalogId;
    const match = matches.find(row => row.id === id);
    // A held pick from another printing of a listed name says its book, so the two can be told apart.
    const shown = match ?? (matches.some(row => row.name === pick.label) ? heldShown?.rows.find(row => row.id === id) : undefined);
    const unmet = id !== undefined && !!(assigned?.unmetIds.includes(id) || heldShown?.unmetIds.includes(id));
    const taken = id !== undefined && !!(assigned?.takenIds?.includes(id) || heldShown?.takenIds?.includes(id));
    const repeatable = id !== undefined && !!(assigned?.repeatableIds?.includes(id) || heldShown?.repeatableIds?.includes(id));
    // The request leaves this answer's own picks out, so two printings ticked together are stopped here.
    const printed = (fightingStyles || maneuvers) && !!match && !picks.some(entry => entry.catalogId === id)
      && picks.some(entry => pcSamePrinted({ name: entry.label }, match));
    const group = id === undefined || !match ? "Chosen" : grouped.get(id) ?? "Other";
    return {
      pick,
      name: pick.label,
      group: group === "Chosen" || group === "Other" ? group : familyName(group),
      groupOrder: group === "Chosen" ? "" : group === leading ? " " : familyName(group),
      facts: shown || taken || unmet || printed ? <>
        {shown && <span>{shown.source}</span>}{printed ? <span>{CHOSEN}</span> : taken && <span>{TAKEN_WORDS}</span>}{unmet && <span>{UNMET}</span>}
      </> : undefined,
      unavailable: printed,
      repeatable,
      detail: id === undefined ? undefined : () => <OptionDetail id={id} unmet={unmet} />,
    };
  });
  const toolbar = (families.length > 1 || sources.length > 1) && (
    <div className={styles.toolbar}>
      {families.length > 1 && <ToggleChips label="Option family" options={families.map(entry => ({ key: entry, label: familyName(entry) }))} value={family} onChange={setFamily} />}
      {sources.length > 1 && <ToggleChips label="Source" options={sources.map(entry => ({ key: entry, label: entry }))} value={source} onChange={setSource} />}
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
        names={copyNames(picks, targets)}
        toolbar={toolbar || undefined}
        filter={q}
        onFilter={setQ}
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
      {eligible && (fightingStyles || maneuvers) && <p className={styles.muted}>
        {fightingStyles ? "Fighting Styles" : "Maneuvers"} you already have, in any printing, are not listed.
      </p>}
      {assigned?.unmetHidden && <p className={styles.muted}>Some options need prerequisites this character does not meet. Search by name to find them.</p>}
    </>
  );
}
