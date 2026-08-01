import { useState } from "react";
import type { PcGrantId } from "shared/DTO/pcSheets/types.js";
import { usePcSheetAdapter } from "../adapter.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { AcquiredReader } from "./AcquiredReader.js";
import { AddMenu } from "./AddMenu.js";
import styles from "./FeaturesTab.module.css";

export type FeaturesTabProps = {
  layout: PcSheetLayout;
  /** Opens Acquired on this grant (Play's "Open in Features"). */
  focus?: { grantId: PcGrantId };
  /** The selected grant changed (or was cleared), e.g. to keep it in the URL. */
  onFocusChange?: (focus: { grantId: PcGrantId } | undefined) => void;
};

/** Features: the play-first acquired reader, with catalog and custom features added from `+ Add feature` (surfaces U9). */
export function FeaturesTab({ layout, focus, onFocusChange }: FeaturesTabProps) {
  const { context } = usePcSheetAdapter();
  // A grant just added here, with the host focus it was added under: a different host `focus` wins again.
  const [added, setAdded] = useState<{ grantId: PcGrantId; under: PcGrantId | undefined }>();
  const canEdit = context.capabilities.editBuild;

  // The host echoed a different focus (or the user moved on): the just-added grant no longer overrides it.
  if (added && added.under !== focus?.grantId) setAdded(undefined);

  const showGrant = (grantId: PcGrantId) => {
    setAdded({ grantId, under: focus?.grantId });
    onFocusChange?.({ grantId });
  };

  return (
    <div className={styles.features}>
      <AcquiredReader
        layout={layout}
        focusGrantId={added && added.under === focus?.grantId ? added.grantId : focus?.grantId}
        onSelect={grantId => {
          setAdded(undefined);
          onFocusChange?.(grantId ? { grantId } : undefined);
        }}
        toolbarAction={canEdit ? (
          <AddMenu label="+ Add feature" icon={<>+ Add feature ▾</>} triggerClassName="btn btn-secondary btn-sm" offer={["catalog", "custom"]} onAdded={showGrant} />
        ) : undefined}
      />
    </div>
  );
}
