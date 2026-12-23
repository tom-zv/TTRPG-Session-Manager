import { useState } from "react";
import { FiEdit2 } from "react-icons/fi";
import { useQueryClient } from "@tanstack/react-query";
import { refreshEncounterLists } from "src/api/query/useCampaignQueries.js";
import { Button } from "src/components/Button/Button.js";
import { ENCOUNTER_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/query/keys.js";
import { renameEncounter } from "src/pages/EncounterManager/api/dnd5e/encounters/startApi.js";
import styles from "./PrepWorkspace.module.css";
import { useBoardHeld } from "../BoardHold.js";

interface Props {
  campaignId: number;
  encounterId: number;
  name: string;
  disabled: boolean;
  onRenamed: (name: string) => void;
}

/** Sits beside the page title during setup. A refused rename keeps the typed name for another try. */
export function PrepRename({ campaignId, encounterId, name, disabled, onRenamed }: Props) {
  const [renaming, setRenaming] = useState<{ text: string; status?: "saving" | "failed" }>();
  const client = useQueryClient();
  const held = useBoardHeld();
  const trimmed = renaming?.text.trim() ?? "";
  async function save() {
    if (!renaming || held || !trimmed || renaming.status === "saving") return;
    setRenaming({ ...renaming, status: "saving" });
    try {
      await renameEncounter(encounterId, trimmed);
      onRenamed(trimmed);
      // The lists and any other mounted view of this encounter read the new name.
      void refreshEncounterLists(client, campaignId);
      void client.invalidateQueries({ queryKey: [...ENCOUNTER_KEYS.all, "details"] });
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
    <Button size="sm" variant="primary" type="submit" disabled={held || !trimmed || renaming.status === "saving"}>Save name</Button>
    <Button size="sm" onClick={() => setRenaming(undefined)}>Cancel</Button>
    {renaming.status === "failed" && <span role="alert">Could not rename. The old name is kept.</span>}
  </form>;
}
