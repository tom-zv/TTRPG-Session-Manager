import { useState } from "react";
import type { PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { usePcSheetAdapter } from "../adapter.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { AcquiredReader } from "./AcquiredReader.js";
import { AddMenu } from "./AddMenu.js";
import { CatalogDriftNotice } from "./CatalogDriftNotice.js";
import { OriginTextOffer } from "./OriginTextOffer.js";

export type FeaturesTabProps = {
  layout: PcSheetLayout;
  /** Opens Acquired on this feature (Play's "Open in Features"). */
  focus?: { featureId: PcFeatureId };
  /** The selected feature changed (or was cleared), e.g. to keep it in the URL. */
  onFocusChange?: (focus: { featureId: PcFeatureId } | undefined) => void;
};

/** Features: the play-first acquired reader, with catalog and custom features added from `+ Add feature` (surfaces U9). */
/** Features: the acquired reader and the catalog and custom add flows. */
export function FeaturesTab({ layout, focus, onFocusChange }: FeaturesTabProps) {
  const { context } = usePcSheetAdapter();
  const hostFeatureId = focus?.featureId;
  const [selection, setSelection] = useState<{ featureId: PcFeatureId | undefined; under: PcFeatureId | undefined }>();
  if (selection && selection.under !== hostFeatureId) setSelection(undefined);

  const select = (featureId: PcFeatureId | undefined) => {
    setSelection({ featureId, under: hostFeatureId });
    onFocusChange?.(featureId ? { featureId } : undefined);
  };

  return (
    <>
      <CatalogDriftNotice />
      <OriginTextOffer />
      <AcquiredReader
      layout={layout}
      focusFeatureId={selection && selection.under === hostFeatureId ? selection.featureId : hostFeatureId}
      onSelect={select}
      toolbarAction={context.capabilities.editBuild ? (
        <AddMenu label="+ Add feature" icon={<>+ Add feature ▾</>} triggerClassName="btn btn-secondary btn-sm" offer={["catalog", "custom"]} onAdded={select} />
      ) : undefined}
      />
    </>
  );
}
