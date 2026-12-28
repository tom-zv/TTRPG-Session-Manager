import { useRef, useState } from "react";
import { FiEdit2 } from "react-icons/fi";
import { useQueryClient } from "@tanstack/react-query";
import { refreshEncounterLists } from "src/api/query/useCampaignQueries.js";
import { Button } from "src/components/Button/Button.js";
import { ENCOUNTER_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/query/keys.js";
import { renameEncounter, StartReadError } from "src/pages/EncounterManager/api/dnd5e/encounters/startApi.js";
import { encounterNameError } from "src/pages/EncounterManager/encounterName.js";
import styles from "./PrepWorkspace.module.css";
import { useBoardHeld } from "../BoardHold.js";

interface Props {
  campaignId: number;
  encounterId: number;
  name: string;
  disabled: boolean;
  onRenamed: (name: string) => void;
  /** The server did not answer, so the lists, not this board, know the name now. */
  onUnanswered: () => void;
}

/** Sits beside the page title during setup. A rename that was refused or got no answer keeps the typed name for another try. */
export function PrepRename({ campaignId, encounterId, name, disabled, onRenamed, onUnanswered }: Props) {
  // Only return focus to Rename on close (null), never on initial mount (undefined).
  const [renaming, setRenaming] = useState<{ text: string; status?: "refused" | "deleted" | "unanswered" } | null>();
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const client = useQueryClient();
  const held = useBoardHeld();
  const issue = renaming && encounterNameError(renaming.text);
  async function save() {
    if (!renaming || held || saving || issue) return;
    const trimmed = renaming.text.trim();
    input.current?.focus();
    setSaving(true);
    try {
      await renameEncounter(encounterId, trimmed);
      onRenamed(trimmed);
      // The lists and any other mounted view of this encounter read the new name.
      void refreshEncounterLists(client, campaignId);
      void client.invalidateQueries({ queryKey: [...ENCOUNTER_KEYS.all, "details"] });
      // Typing or reopening gives the editor a new draft, even if the text matches.
      setRenaming(current => current === renaming ? null : current);
    } catch (error) {
      const refused = error instanceof StartReadError;
      // Without an answer it may be saved. Only the lists are read again: a failed read of the details closes this board.
      if (!refused) {
        onUnanswered();
        void refreshEncounterLists(client, campaignId);
      }
      const status = !refused ? "unanswered" : error.status === 404 ? "deleted" : "refused";
      setRenaming(current => current === renaming ? { ...current, status } : current);
    } finally {
      setSaving(false);
    }
  }
  if (!renaming) {
    return <button type="button" className={styles.rename} aria-label="Rename" title="Rename" disabled={disabled} autoFocus={renaming === null}
      onClick={() => setRenaming({ text: name })}><FiEdit2 aria-hidden="true" /></button>;
  }
  return <form className={styles.row} onSubmit={event => { event.preventDefault(); void save(); }}>
    <input aria-label="Encounter name" value={renaming.text} ref={input} aria-invalid={!!issue} autoFocus
      onChange={event => setRenaming({ text: event.target.value })}
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setRenaming(null); } }} />
    <Button size="sm" variant="primary" type="submit" disabled={held || !!issue} loading={saving}>Save name</Button>
    <Button size="sm" onClick={() => setRenaming(null)}>Cancel</Button>
    {issue && <span role="alert">{issue}</span>}
    {!saving && renaming.status === "refused" && <span role="alert">Could not rename. The old name is kept.</span>}
    {!saving && renaming.status === "deleted" && <span role="alert">This encounter was deleted.</span>}
    {!saving && renaming.status === "unanswered" && <span role="alert">No answer. The new name may have been saved. Save it again to be sure.</span>}
  </form>;
}
