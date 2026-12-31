import React, { useMemo } from "react";
import { validateActionUse, type ActionUse } from "shared/domain/dnd5e/actionUse.js";
import { LiveToggle } from "../../../sheetEditor/live/LiveField.js";
import { RulesEditContext, type RulesEdit } from "../../../useRules/RulesEdit.js";
import { UseRulesFields } from "../../../useRules/UseRulesFields.js";
import { useActiveEdit } from "../EntityEditContext.js";
import { writeEntryUse } from "../model/fields.js";
import styles from "./EntryCards.module.css";

const NOTHING: ActionUse = { steps: [] };

/** The rules as they were edited, with the creature's concentration for as long as there is an effect. */
const held = ({ concentration }: ActionUse, rules: RulesEdit["rules"]): ActionUse => ({ ...rules, ...(rules.effect && concentration && { concentration }) });

/** The use without the creature's concentration, which the rules editor has no field for. */
const rulesOf = ({ steps, effect, note }: ActionUse): RulesEdit["rules"] => ({ steps, ...(effect && { effect }), ...(note && { note }) });

/** What a trait or an action leaves on somebody, beside the numbers that are read from its text. */
export const ActionUseFields: React.FC<{ rowKey: number; id: string; name: string; use?: ActionUse }> = ({ rowKey, id, name, use = NOTHING }) => {
  const { modes, commit } = useActiveEdit();
  const edit = useMemo((): RulesEdit => {
    return {
      owner: "creature", id: `${id}.use`, name, before: `${id}.name`, level: 0, duration: "", rules: rulesOf(use),
      validate: next => {
        const checked = validateActionUse(held(use, next));
        return checked.ok ? { ok: true, value: next } : checked;
      },
      commit: change => commit(latest => writeEntryUse(latest, modes, rowKey, stored => held(stored, change(rulesOf(stored))))),
    };
  }, [use, id, name, rowKey, modes, commit]);
  return (
    <div className={styles.use} role="group" aria-label={`What ${name || "it"} leaves`}>
      <RulesEditContext value={edit}><UseRulesFields /></RulesEditContext>
      {use.effect && (
        <LiveToggle id={`${id}.use.concentration`} label={`${name} takes the creature’s concentration`} text="takes the creature’s concentration" pressed={use.concentration === true}
          onToggle={on => commit(latest => writeEntryUse(latest, modes, rowKey, ({ concentration: _, ...stored }) => ({ ...stored, ...(on && { concentration: true }) })))} />
      )}
    </div>
  );
};
