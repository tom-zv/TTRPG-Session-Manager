import { useCallback, useRef, useState } from "react";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcGrantId } from "shared/DTO/pcSheets/types.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { ActionMenu, type ActionMenuItem } from "../../ActionMenu/ActionMenu.js";
import { usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { AcquireOptionForm } from "./AcquireOptionForm.js";
import { AcquiredReader } from "./AcquiredReader.js";
import { LocalFeatureForm } from "./LocalFeatureForm.js";
import { PcOptionPicker } from "./PcOptionPicker.js";
import styles from "./FeaturesTab.module.css";

export type FeaturesTabProps = {
  layout: PcSheetLayout;
  /** Opens Acquired on this grant (Play's "Open in Features"). */
  focus?: { grantId: PcGrantId };
  /** The selected grant changed (or was cleared), e.g. to keep it in the URL. */
  onFocusChange?: (focus: { grantId: PcGrantId } | undefined) => void;
};

/** The catalog picker browses every kind; adding has no fixed filter. */
const ANY_OPTION = {};

/** What the `+ Add feature` menu has open: the catalog picker, the form for the option picked, or the custom form. */
type Adding = { kind: "picker" } | { kind: "acquire"; detail: PcCatalogOptionDetail } | { kind: "custom" };

/** Features: the play-first acquired reader, with catalog and custom features added from `+ Add feature` (surfaces U9). */
export function FeaturesTab({ layout, focus, onFocusChange }: FeaturesTabProps) {
  const { context } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  // A grant just added here, with the host focus it was added under: a different host `focus` wins again.
  const [added, setAdded] = useState<{ grantId: PcGrantId; under: PcGrantId | undefined }>();
  const [adding, setAdding] = useState<Adding | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const canEdit = context.capabilities.editBuild;

  // The host echoed a different focus (or the user moved on): the just-added grant no longer overrides it.
  if (added && added.under !== focus?.grantId) setAdded(undefined);

  const showGrant = (grantId: PcGrantId) => {
    setAdded({ grantId, under: focus?.grantId });
    setAdding(null);
    onFocusChange?.({ grantId });
  };
  const close = () => setAdding(null);
  const pick = useCallback((detail: PcCatalogOptionDetail) => setAdding({ kind: "acquire", detail }), []);

  const items: ActionMenuItem[] = [
    ...(catalog ? [{ label: "Browse catalog", onSelect: () => setAdding({ kind: "picker" }) }] : []),
    { label: "Add custom feature", onSelect: () => setAdding({ kind: "custom" }) },
  ];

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
          <ActionMenu
            label="+ Add feature"
            icon={<>+ Add feature ▾</>}
            items={items}
            triggerRef={addRef}
            triggerClassName="btn btn-secondary btn-sm"
          />
        ) : undefined}
      />
      {canEdit && (
        <>
          <PcOptionPicker
            isOpen={adding?.kind === "picker"}
            title="Add a feature"
            filter={ANY_OPTION}
            presentation="modal"
            returnFocusRef={addRef}
            pickLabel="Choose"
            onPick={pick}
            onClose={close}
          />
          <Dialog
            isOpen={adding?.kind === "acquire" || adding?.kind === "custom"}
            title={adding?.kind === "custom" ? "Add custom feature" : adding?.kind === "acquire" ? `Add ${adding.detail.name}` : "Add a feature"}
            onClose={close}
            returnFocusRef={addRef}
            hideHeader={adding?.kind === "acquire"}
            className={styles.formDialog}
          >
            {adding?.kind === "acquire" && <AcquireOptionForm detail={adding.detail} onDone={showGrant} onCancel={close} />}
            {adding?.kind === "custom" && <LocalFeatureForm onDone={showGrant} onCancel={close} />}
          </Dialog>
        </>
      )}
    </div>
  );
}
