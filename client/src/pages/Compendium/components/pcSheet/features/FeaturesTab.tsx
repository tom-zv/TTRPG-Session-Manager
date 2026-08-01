import { useState } from "react";
import type { PcGrantId } from "shared/DTO/pcSheets/types.js";
import { usePcSheetAdapter } from "../adapter.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { AcquiredReader } from "./AcquiredReader.js";
import { AddMenu } from "./AddMenu.js";

export type FeaturesTabProps = {
  layout: PcSheetLayout;
  /** Opens Acquired on this grant (Play's "Open in Features"). */
  focus?: { grantId: PcGrantId };
  /** The selected grant changed (or was cleared), e.g. to keep it in the URL. */
  onFocusChange?: (focus: { grantId: PcGrantId } | undefined) => void;
};

/** Features: the play-first acquired reader, with catalog and custom features added from `+ Add feature` (surfaces U9). */
/** Features: the acquired reader and the catalog and custom add flows. */
export function FeaturesTab({ layout, focus, onFocusChange }: FeaturesTabProps) {
  const { context } = usePcSheetAdapter();
  const hostGrantId = focus?.grantId;
  const [selection, setSelection] = useState<{ grantId: PcGrantId | undefined; under: PcGrantId | undefined }>();
  if (selection && selection.under !== hostGrantId) setSelection(undefined);

  const select = (grantId: PcGrantId | undefined) => {
    setSelection({ grantId, under: hostGrantId });
    onFocusChange?.(grantId ? { grantId } : undefined);
  };

  return (
    <AcquiredReader
      layout={layout}
      focusGrantId={selection && selection.under === hostGrantId ? selection.grantId : hostGrantId}
      onSelect={select}
      toolbarAction={context.capabilities.editBuild ? (
        <AddMenu label="+ Add feature" icon={<>+ Add feature ▾</>} triggerClassName="btn btn-secondary btn-sm" offer={["catalog", "custom"]} onAdded={select} />
      ) : undefined}
    />
  );
}
