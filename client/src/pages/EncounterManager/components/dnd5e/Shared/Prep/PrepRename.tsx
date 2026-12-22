import { useState } from "react";
import { FiEdit2 } from "react-icons/fi";
import { Button } from "src/components/Button/Button.js";
import { renameEncounter } from "src/pages/EncounterManager/api/dnd5e/encounters/startApi.js";
import styles from "./PrepWorkspace.module.css";

interface Props {
  encounterId: number;
  name: string;
  disabled: boolean;
  onRenamed: (name: string) => void;
}

/** Sits beside the page title during setup. A refused rename keeps the typed name for another try. */
export function PrepRename({ encounterId, name, disabled, onRenamed }: Props) {
  const [renaming, setRenaming] = useState<{ text: string; status?: "saving" | "failed" }>();
  const trimmed = renaming?.text.trim() ?? "";
  async function save() {
    if (!renaming || !trimmed || renaming.status === "saving") return;
    setRenaming({ ...renaming, status: "saving" });
    try {
      await renameEncounter(encounterId, trimmed);
      onRenamed(trimmed);
      setRenaming(undefined);
    } catch {
      setRenaming({ text: renaming.text, status: "failed" });
    }
  }
  if (!renaming) {
    return <button type="button" className={styles.rename} aria-label="Rename" title="Rename" disabled={disabled}
      onClick={() => setRenaming({ text: name })}><FiEdit2 aria-hidden="true" /></button>;
  }
  return <form className={styles.row} onSubmit={event => { event.preventDefault(); void save(); }}>
    <input aria-label="Encounter name" value={renaming.text} maxLength={128} autoFocus
      onChange={event => setRenaming({ text: event.target.value })}
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setRenaming(undefined); } }} />
    <Button size="sm" variant="primary" type="submit" disabled={!trimmed || renaming.status === "saving"}>Save name</Button>
    <Button size="sm" onClick={() => setRenaming(undefined)}>Cancel</Button>
    {renaming.status === "failed" && <span role="alert">Could not rename. The old name is kept.</span>}
  </form>;
}
