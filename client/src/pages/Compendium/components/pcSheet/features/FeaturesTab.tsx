import { useEffect, useState } from "react";
import type { PcGrantId } from "shared/DTO/pcSheets/types.js";
import { usePcSheetAdapter } from "../adapter.js";
import { usePcSheetFrameState } from "../PcSheetFrame.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { AcquiredReader } from "./AcquiredReader.js";
import { LocalFeatureForm } from "./LocalFeatureForm.js";
import { OptionLibrary } from "./OptionLibrary.js";
import styles from "./FeaturesTab.module.css";

export type FeaturesView = "acquired" | "browse" | "custom";

export type FeaturesTabProps = {
  layout: PcSheetLayout;
  /** Opens Acquired on this grant (Play's "Open in Features"). */
  focus?: { grantId: PcGrantId };
  /** The selected grant changed (or was cleared), e.g. to keep it in the URL. */
  onFocusChange?: (focus: { grantId: PcGrantId } | undefined) => void;
};

const VIEWS: { value: FeaturesView; label: string; editorsOnly?: boolean }[] = [
  { value: "acquired", label: "Acquired" },
  { value: "browse", label: "Browse options" },
  { value: "custom", label: "Add custom", editorsOnly: true },
];

/** Features: the acquired reader, the options lookup and character-local custom features (surfaces U9). */
export function FeaturesTab({ layout, focus, onFocusChange }: FeaturesTabProps) {
  const { context } = usePcSheetAdapter();
  const [view, setView] = usePcSheetFrameState<FeaturesView>("features.view", "acquired");
  // A grant just added here; the host's `focus` wins again when it changes.
  const [added, setAdded] = useState<PcGrantId>();
  const canEdit = context.capabilities.editBuild;
  const current = view === "custom" && !canEdit ? "acquired" : view;

  useEffect(() => {
    setAdded(undefined);
    if (focus?.grantId) setView("acquired");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new focus target switches the view once
  }, [focus?.grantId]);

  const showGrant = (grantId: PcGrantId) => {
    setAdded(grantId);
    setView("acquired");
    onFocusChange?.({ grantId });
  };

  return (
    <div className={styles.features}>
      <div className={styles.segmented} role="group" aria-label="Features view">
        {VIEWS.filter(entry => !entry.editorsOnly || canEdit).map(entry => (
          <button
            key={entry.value}
            type="button"
            className={styles.segment}
            aria-pressed={current === entry.value}
            onClick={() => setView(entry.value)}
          >
            {entry.label}
          </button>
        ))}
      </div>
      {current === "acquired" && (
        <AcquiredReader
          layout={layout}
          focusGrantId={added ?? focus?.grantId}
          onSelect={grantId => onFocusChange?.(grantId ? { grantId } : undefined)}
        />
      )}
      {current === "browse" && <OptionLibrary mode="assign" layout={layout} onAcquired={showGrant} />}
      {current === "custom" && <LocalFeatureForm onDone={showGrant} onCancel={() => setView("acquired")} />}
    </div>
  );
}
