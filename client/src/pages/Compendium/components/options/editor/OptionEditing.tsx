import { lazy, Suspense, useLayoutEffect, type ReactNode } from "react";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { useSelectedCampaign } from "src/app/contexts/CampaignSelectionContext.js";
import { Button } from "src/components/Button/Button.js";
import { useItemViewer } from "../../../hooks/useItemViewer.js";
import type { PcCatalogAdapter } from "../../pcSheet/catalogAdapter.js";
import { UnsavedBar } from "../../sheetEditor/DraftSlot.js";
import { dropOptionSlot, isWorthKeepingOption, optionSlotName, startOptionSlot, useOptionSlot, type OptionEditTarget } from "./optionDraftStore.js";
import styles from "./OptionEditor.module.css";

function EditorUnavailable({ onCancel }: { onCancel: () => void }) {
  return (
    <div role="alert">
      <p>The option editor could not load.</p>
      <Button size="sm" onClick={() => window.location.reload()}>Reload</Button> <Button size="sm" onClick={onCancel}>Back</Button>
    </div>
  );
}

// Only the GM's edit pane needs the authoring tools. Keep the list and draft slot
// outside the boundary so a failed download still lets the GM return to reading.
const OptionEditor = lazy(async () => {
  // Catch the whole load, including the stylesheet Vite preloads before the module.
  try {
    return { default: (await import("./OptionEditor.js")).OptionEditor };
  } catch {
    return { default: EditorUnavailable };
  }
});

/**
 * The draft as this campaign and account see it: `shown` while its option is the one in edit mode,
 * else `kept` while it holds work. One that is neither is dropped, as is another account's.
 */
function useOptionDraft(catalog: PcCatalogAdapter, target: OptionEditTarget | null) {
  const viewer = useItemViewer();
  const owner = viewer ? `${viewer.userId}:${viewer.isGm}` : null;
  const slot = useOptionSlot();
  const mine = slot !== null && slot.owner === owner;
  const parked = mine && slot.campaignId !== catalog.campaignId;
  const shown = mine && !parked && slot.target === target ? slot : null;
  const kept = mine && !shown && (parked || isWorthKeepingOption(slot)) ? slot : null;
  const stale = slot !== null && owner !== null && !shown && !kept;
  useLayoutEffect(() => {
    if (stale) dropOptionSlot();
  }, [stale]);
  return { viewer, owner, slot, shown, kept, parked };
}

/** "Unsaved changes to …" above the list while the draft's option is not the one in edit mode. */
export function OptionUnsavedBar({ catalog, target, onResume }: { catalog: PcCatalogAdapter; target: OptionEditTarget | null; onResume: (target: OptionEditTarget) => void }) {
  const { kept, parked } = useOptionDraft(catalog, target);
  if (!kept) return null;
  return (
    <UnsavedBar
      name={parked ? `${optionSlotName(kept)} (${kept.campaignName})` : optionSlotName(kept)}
      onResume={parked ? undefined : () => onResume(kept.target)}
      onDiscard={dropOptionSlot}
      discardDisabled={kept.save.pending}
    />
  );
}

/** Edit mode for one option (or a new one): starts its draft once the option has loaded. Key it by target. */
export function OptionEditorPane({ catalog, target, actions, onEnd }: {
  catalog: PcCatalogAdapter;
  target: OptionEditTarget;
  /** The stored option's own toolbar actions. */
  actions: (detail: PcCatalogOptionDetail, dirty: boolean) => ReactNode;
  /** Edit mode is over: with the saved option, or without one after Cancel. */
  onEnd: (saved?: PcCatalogOptionDetail) => void;
}) {
  const campaign = useSelectedCampaign();
  const { viewer, owner, slot, shown, kept, parked } = useOptionDraft(catalog, target);
  const load = catalog.useDetail(target === "new" ? null : target);
  const record = target === "new" ? null : load.data;
  const startable = target === "new" || record?.authoring !== undefined;
  const { campaignId } = catalog;
  const campaignName = campaign?.name ?? "the shared library";
  useLayoutEffect(() => {
    if (slot === null && owner !== null && startable) startOptionSlot({ owner, campaignId, campaignName, target, record: record ?? null });
  }, [slot, owner, startable, campaignId, campaignName, target, record]);

  if (shown && viewer) {
    return (
      <Suspense fallback={<p className={styles.hint} role="status">Loading option editor…</p>}>
        <OptionEditor
          key={shown.serial}
          slot={shown}
          catalog={catalog}
          viewer={viewer}
          actions={dirty => record && actions(record, dirty)}
          onCancel={() => { dropOptionSlot(); onEnd(); }}
          onSaved={saved => { dropOptionSlot(); onEnd(saved ?? record ?? undefined); }}
        />
      </Suspense>
    );
  }
  if (kept) {
    return <p className={styles.hint}>{parked
      ? `Return to ${kept.campaignName} to continue this draft, or discard it.`
      : `Save or discard the unsaved changes to ${optionSlotName(kept)} before ${target === "new" ? "starting another option" : "editing this one"}.`}</p>;
  }
  if (target !== "new" && (load.status === "error" || (load.status === "ready" && !startable))) {
    return (
      <div role="alert">
        <p>{load.status === "error" ? load.error ?? "This option is not available." : "This option's authoring copy is not available. Reload it and try again."}</p>
        <Button size="sm" onClick={load.retry}>Retry</Button> <Button size="sm" onClick={() => onEnd()}>Back</Button>
      </div>
    );
  }
  return <p className={styles.hint} role="status">Loading option…</p>;
}
