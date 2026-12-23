import { useId } from "react";
import type { PcFeature } from "shared/DTO/pcSheets/types.js";
import { pcItemPickView, type PcItemPickView } from "shared/domain/encounters/dnd5e/pcItemPicks.js";
import { usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { useBuildSave } from "../features/buildChanges.js";
import styles from "./PlayTab.module.css";

const rowText = ({ name, bears, magic }: PcItemPickView["rows"][number]) => {
  const marks = [...bears.map(other => `has ${other}`), ...magic ? ["already magic"] : []];
  return marks.length ? `${name} (${marks.join(", ")})` : name;
};

/** The item an infusion or rune is on, with what it adds. `editable`: the player can pick another row of Gear here. */
export function ItemPick({ feature, editable }: { feature: PcFeature; editable: boolean }) {
  const { sheet, context } = usePcSheetAdapter();
  const { save, command, localIssues } = useBuildSave();
  const id = useId();
  const view = pcItemPickView(sheet.build, sheet.inventory.items, feature, sheet.calculated.ac.manual !== undefined);
  if (!view) return null;
  const { rows, chosen, effects, notes } = view;

  const choose = (rowId: string) => {
    const name = rows.find(row => row.rowId === rowId)?.name;
    void save(build => ({
      ...build, features: build.features.map(entry => {
        if (entry.id !== feature.id) return entry;
        const next = { ...entry, itemRowId: rowId };
        if (!rowId) delete (next as PcFeature).itemRowId;
        return next;
      }),
    }), { describe: () => name ? `${feature.name} is on ${name}.` : `${feature.name} is on no item.` });
  };

  return (
    <div className={styles.itemPick}>
      {editable && context.capabilities.editBuild ? (
        <>
          <label htmlFor={id}>Item</label>
          <select id={id} value={chosen?.rowId ?? ""} disabled={command.locked} onChange={event => choose(event.target.value)}>
            <option value="">No item</option>
            {rows.map(row => <option key={row.rowId} value={row.rowId}>{rowText(row)}</option>)}
          </select>
        </>
      ) : <span>Item: {chosen?.name ?? "no item"}</span>}
      <p className={styles.muted}>{effects.join(" · ")}{!chosen && ", once an item is chosen"}</p>
      {notes.map(note => <p key={note} className={styles.muted}>{note}</p>)}
      {localIssues.map((issue, index) => <p key={index} role="alert">{issue.message}</p>)}
      <CommandNote command={command} />
    </div>
  );
}
