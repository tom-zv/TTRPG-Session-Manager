import { useCallback, useRef, useState, type ReactNode } from "react";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcFeatureId } from "shared/DTO/pcSheets/types.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { ActionMenu, type ActionMenuItem } from "../../ActionMenu/ActionMenu.js";
import { usePcSheetAdapter } from "../adapter.js";
import { eligibilityDraft, usePcCatalogAdapter } from "../catalogAdapter.js";
import { AcquireOptionForm } from "./AcquireOptionForm.js";
import { AttackForm } from "./AttackForm.js";
import { LocalFeatureForm } from "./LocalFeatureForm.js";
import { PcOptionPicker } from "./PcOptionPicker.js";
import styles from "./FeaturesTab.module.css";

/** The catalog picker browses every kind; adding has no fixed filter. */
const ANY_OPTION = {};

type AddKind = "catalog" | "custom" | "attack" | "action" | "uses";
type CustomKind = Exclude<AddKind, "catalog" | "attack">;

const ITEM_LABELS: Record<AddKind, string> = {
  catalog: "Browse catalog", custom: "Add custom feature", attack: "New attack", action: "New custom action", uses: "New limited use",
};
const CUSTOM: Record<CustomKind, { title: string; start?: React.ComponentProps<typeof LocalFeatureForm>["start"] }> = {
  custom: { title: "Add custom feature" },
  action: { title: "New custom action", start: { timing: "action" } },
  uses: { title: "New limited use", start: { trackUses: true } },
};

/** What the menu has open: the catalog picker, the form for the option picked, or a form. */
type Adding = { kind: "picker" } | { kind: "acquire"; detail: PcCatalogOptionDetail } | { kind: "attack" } | { kind: CustomKind };

type AddMenuProps = {
  /** Accessible name of the trigger. */
  label: string;
  icon: ReactNode;
  triggerClassName: string;
  offer: readonly AddKind[];
  floating?: boolean;
  /** A feature was added (an attack is not a feature). */
  onAdded?: (featureId: PcFeatureId) => void;
};

/** Adds to the character without leaving the tab. Render it only for viewers who may edit the build. */
export function AddMenu({ label, icon, triggerClassName, offer, onAdded, floating }: AddMenuProps) {
  const { sheet } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const [adding, setAdding] = useState<Adding | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = () => setAdding(null);
  const pick = useCallback((detail: PcCatalogOptionDetail) => setAdding({ kind: "acquire", detail }), []);
  const done = (featureId: PcFeatureId) => {
    setAdding(null);
    onAdded?.(featureId);
  };
  const items = offer.filter(kind => kind !== "catalog" || catalog).map((kind): ActionMenuItem => ({
    label: ITEM_LABELS[kind],
    onSelect: () => setAdding({ kind: kind === "catalog" ? "picker" : kind }),
  }));
  const custom = adding && adding.kind in CUSTOM ? CUSTOM[adding.kind as CustomKind] : undefined;
  const title = custom?.title ?? (adding?.kind === "acquire" ? `Add ${adding.detail.name}` : adding?.kind === "attack" ? "New attack" : "Add a feature");

  return (
    <>
      <ActionMenu floating={floating} label={label} icon={icon} items={items} triggerRef={triggerRef} triggerClassName={triggerClassName} />
      {offer.includes("catalog") && (
        <PcOptionPicker
          isOpen={adding?.kind === "picker"}
          title="Add a feature"
          filter={ANY_OPTION}
          assignment={eligibilityDraft(sheet.build)}
          presentation="modal"
          returnFocusRef={triggerRef}
          pickLabel="Choose"
          onPick={pick}
          onClose={close}
        />
      )}
      <Dialog
        isOpen={adding !== null && adding.kind !== "picker"}
        title={title}
        onClose={close}
        returnFocusRef={triggerRef}
        hideHeader={adding?.kind === "acquire"}
        className={styles.formDialog}
      >
        {adding?.kind === "acquire" && <AcquireOptionForm detail={adding.detail} onDone={done} onCancel={close} />}
        {adding?.kind === "attack" && <AttackForm onDone={close} />}
        {custom && <LocalFeatureForm start={custom.start} onDone={done} onCancel={close} />}
      </Dialog>
    </>
  );
}
