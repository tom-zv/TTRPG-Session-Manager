import { useContext, useEffect, useMemo, useRef, useState } from "react";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { PcStartingSpellCandidate } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import type { PcAcquireRequest, PcBuild, PcFeatureChoice, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { ChoiceDrafts } from "./choosers/draft.js";
import { PcSheetAdapterContext } from "../adapter.js";
import type { PcCatalogAdapter, PcCatalogDetails } from "../catalogAdapter.js";
import { previewAcquire, type AcquireAnswers, type AcquireItem, type AcquirePreview } from "./acquireDraft.js";

export type AcquirePreviewBase = {
  build: PcBuild; entity: DnD5eEntityDetails; previous?: PcBuild; stored?: PcBuild;
  /** Spells the same save takes that `build` does not hold yet, by name (`previewAcquire`'s package defaults). */
  spells?: readonly string[];
  /** The starting spells a question that starts on one reads from (`startsAs`). */
  cantrips?: readonly (PcStartingSpellCandidate & { id: number })[];
  /** False where nothing draws a package question: a grant with a substitute is then left unanswered. */
  defaults?: boolean;
  /** Level confirmation must wait for failed reads of grants it would take. */
  requireDetails?: boolean;
  /** Features the campaign's players cannot see, which only a GM's records list, are left out: the server marks them. */
  withoutHidden?: boolean;
  /** `PcSheet.leftOutClassFeatures`; the hook takes the open sheet's. */
  leftOut?: PcSheet["leftOutClassFeatures"];
  /** `PcSheet.catalogStates`, which tells an origin hidden from the player; the hook takes the open sheet's. */
  states?: PcSheet["catalogStates"];
};

/**
 * The acquire preview for `items`, reading the options it needs as it finds them: the requested ones
 * first, then the features they grant. `refresh` reads them all again (after the server refused a line).
 */
export function useAcquirePreview(
  catalog: PcCatalogAdapter | null, unstableBase: AcquirePreviewBase, unstableItems: readonly AcquireItem[], answers: AcquireAnswers,
  { takeIncreases = false }: { takeIncreases?: boolean } = {},
): { preview: AcquirePreview; readFailed: boolean; refresh: () => void } {
  const { leftOutClassFeatures: leftOut, catalogStates: states } = useContext(PcSheetAdapterContext)?.sheet ?? {};
  const base = useStable({ ...unstableBase, ...(leftOut ? { leftOut } : {}), ...(states ? { states } : {}) });
  const items = useStable(unstableItems);
  const [found, setFound] = useState<readonly number[]>([]);
  const ids = useMemo(() => [...new Set([...items.map(item => item.optionId), ...found])].sort((a, b) => a - b), [items, found]);
  // The adapter stays the same for the life of the tree, so this is always the same hook.
  const details = (catalog?.useDetails ?? noDetails)(ids);
  // A spell question that starts on a printed spell (XPHB p189, TCE pp. 66, 68) needs its spell, looked up once by name.
  const startLevels = useMemo(() => [...new Set([...details.options.values()].flatMap(option =>
    option.choices.flatMap(choice => choice.kind === "spell" && choice.startsAs ? choice.filter.levels ?? [0] : [])
  ))].sort((a, b) => a - b), [details.options]);
  const startingSpells = (catalog?.useSpellSearch ?? noSpells)({ q: "", levels: startLevels, limit: 2_000 }, { enabled: startLevels.length > 0 });
  const cantrips = startingSpells.data;
  const preview = useMemo(() => {
    const reading = { ...base, cantrips };
    // A failed feature marked unavailable drops out of the plan before it enters needed.
    // Leave it unresolved so the current answers decide whether this grant is required.
    const inputs = base.requireDetails && details.retryable?.size
      ? { options: details.options, failed: new Set([...details.failed].filter(id => !details.retryable?.has(id))) }
      : details;
    const first = previewAcquire(reading, items, answers, inputs);
    if (!takeIncreases) return first;
    // In a change plan the old option's increases have already come off the scores.
    const increases = first.nodes.flatMap(node => node.lines.filter(view => view.state === "add"
      && !view.earlier && view.line.unticked === "abilityIncrease" && answers.ticks[view.id] === undefined));
    if (!increases.length) return first;
    const ticks = { ...answers.ticks, ...Object.fromEntries(increases.map(view => [view.id, true])) };
    return previewAcquire(reading, items, { ...answers, ticks }, inputs);
  }, [base, items, answers, details, takeIncreases, cantrips]);
  const missing = preview.needed.filter(id => !ids.includes(id));
  const missingKey = missing.join();
  useEffect(() => {
    if (missingKey === "") return;
    setFound(current => [...new Set([...current, ...missingKey.split(",").map(Number)])]);
  }, [missingKey]);
  const readFailed = !!base.requireDetails && !details.loading && preview.needed.some(id => details.retryable?.has(id));
  return {
    preview: { ...preview, loading: preview.loading || details.loading || missing.length > 0 || (startLevels.length > 0 && startingSpells.status === "loading") },
    readFailed,
    refresh: details.refresh,
  };
}

const noSpells = () => ({ data: undefined, status: "ready" as const });

const noDetails = (ids: readonly number[]): PcCatalogDetails =>
  ({ options: new Map(), failed: new Set(ids), loading: false, refresh: () => {} });

/** The same object while the value's JSON stays the same, so a preview is not worked out again on every keystroke. */
function useStable<T>(value: T): T {
  const key = JSON.stringify(value);
  const last = useRef<{ key: string; value: T }>(null);
  if (last.current?.key !== key) last.current = { key, value };
  return last.current.value;
}

/** Keep a refused pick editable. A change elsewhere must not submit that same target again. */
export function usePickRefusal(current: { drafts: ChoiceDrafts } | AcquirePreview) {
  const [refused, setRefused] = useState<{ node?: string; key: string; field: "spellId" | "catalogId"; target: number; label: string }>();
  const drafts = "requestNodes" in current
    ? current.nodes.find(node => node.id === refused?.node)?.drafts
    : current.drafts;
  const blocked = refused && drafts?.[refused.key]?.picks.some(pick => pick[refused.field] === refused.target);
  const message = blocked ? `${refused.label} is no longer available. Choose another option or remove this pick.` : undefined;

  function record(
    issues: readonly { path: string }[], requests: readonly PcAcquireRequest[], choices: readonly PcFeatureChoice[] = [],
  ) {
    for (const { path } of issues) {
      const acquired = /^acquire\.(\d+)\.selections\.(\d+)\.selections\.(\d+)\.(?:catalogId|spellId)$/.exec(path);
      const saved = /^build\..+\.choices\.(\d+)\.selections\.(\d+)\.(?:catalogId|spellId)$/.exec(path);
      const request = Number(acquired?.[1]);
      const answer = acquired ? requests[request]?.selections?.[Number(acquired[2])] : saved && choices[Number(saved[1])];
      const pick = answer?.selections[Number(acquired?.[3] ?? saved?.[2])];
      const field = path.endsWith(".catalogId") ? "catalogId" : "spellId";
      const target = pick?.[field];
      if (!answer || !pick || target === undefined) continue;
      const node = "requestNodes" in current
        ? (acquired ? current.requestNodes[request] : current.nodes[0]?.id) : undefined;
      setRefused({ node, key: answer.key, field, target, label: pick.label });
      return true;
    }
    return false;
  }
  return { message, record };
}
