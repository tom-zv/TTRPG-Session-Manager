import { useId, useRef, useState } from "react";
import { FiEdit2 } from "react-icons/fi";
import { canRun, isBound, usePcSheetAdapter } from "../adapter.js";
import { SheetSection } from "../ui/SheetPrimitives.js";
import { ConditionsField, ExhaustionField, VitalsPopover } from "./VitalsForm.js";
import { ConditionIcon } from "src/components/CombatEffects/ConditionIcon.js";
import { conditionCode } from "src/components/CombatEffects/conditionIcons.js";
import { ConditionLink } from "../../RichText/ConditionLink.js";
import vitals from "./VitalsStrip.module.css";
import { statusChips } from "./VitalsStrip.js";
import styles from "./PlayTab.module.css";

/**
 * Lasting conditions and exhaustion, away from hit points: between fights there is rarely anything to
 * show. During an encounter the board owns them and this only reports.
 */
export function ConditionsModule() {
  const { sheet, context } = usePcSheetAdapter();
  const [editing, setEditing] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const chips = statusChips(sheet);
  const editable = !isBound(context) && (canRun(context, "setConditions") || canRun(context, "setExhaustion"));
  const open = editing && editable;
  return (
    <SheetSection
      title="Conditions"
      className={styles.conditionsModule}
      aside={
        <span className={styles.headingTools}>
          {chips.length === 0 && <span className={styles.headingNote}>None</span>}
          {editable && (
            <button
              ref={anchorRef}
              type="button"
              className={styles.headingIconButton}
              aria-haspopup="dialog"
              aria-expanded={open}
              aria-controls={open ? id : undefined}
              aria-label="Edit conditions"
              title="Edit conditions"
              onClick={() => setEditing(value => !value)}
            >
              <FiEdit2 aria-hidden="true" />
            </button>
          )}
        </span>
      }
    >
      {chips.length > 0 && (
        <ul className={vitals.chips} aria-label="Status">
          {chips.map((label, index) => {
            const code = index === 0 && sheet.vitals.exhaustion > 0 ? "exhaustion" : conditionCode(label);
            return (
              <li key={`${label}-${index}`} className={vitals.chip}>
                {code ? (
                  <ConditionLink term={{ code, label, builtIn: true }}>
                    <ConditionIcon code={code} decorative />
                    {label}
                  </ConditionLink>
                ) : label}
              </li>
            );
          })}
        </ul>
      )}
      {open && (
        <VitalsPopover id={id} label="Edit conditions" title="Conditions" anchorRef={anchorRef} onClose={() => setEditing(false)}>
          <ExhaustionField />
          <ConditionsField />
        </VitalsPopover>
      )}
    </SheetSection>
  );
}
