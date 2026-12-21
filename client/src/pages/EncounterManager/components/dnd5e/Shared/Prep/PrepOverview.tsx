import { useState, type ReactNode } from "react";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { useEncounterNotes } from "src/pages/EncounterManager/api/dnd5e/encounters/libraryApi.js";
import { renameEncounter } from "src/pages/EncounterManager/api/dnd5e/encounters/startApi.js";
import { EncounterNotes } from "../../LiveEncounter/Console/EncounterNotes.js";
import styles from "./PrepWorkspace.module.css";

interface Props {
  encounter: DnD5eEncounter;
  name: string;
  userId: number;
  campaignId: number;
  disabled: boolean;
  onRenamed: (name: string) => void;
  /** The one starting point while nothing is on the board. */
  addCombatants: () => void;
  estimate: ReactNode;
  removal: ReactNode;
}

const EXCERPT = 160;

/** The summary beside the roster: what is here, the opening estimate and the private notes. */
export function PrepOverview({ encounter, name, userId, campaignId, disabled, onRenamed, addCombatants, estimate, removal }: Props) {
  const members = encounter.entities.filter(member => !member.inGrave);
  const reserves = members.filter(member => member.inReserve).length;
  const hidden = members.filter(member => member.hidden).length;
  const [renaming, setRenaming] = useState<{ text: string; status?: "saving" | "failed" }>();
  const [editingNotes, setEditingNotes] = useState(false);
  const notes = useEncounterNotes(userId, campaignId, encounter.id);
  const text = notes.saved.data?.text.trim();
  const trimmed = renaming?.text.trim() ?? "";
  async function saveName() {
    if (!renaming || !trimmed || renaming.status === "saving") return;
    setRenaming({ ...renaming, status: "saving" });
    try {
      await renameEncounter(encounter.id, trimmed);
      onRenamed(trimmed);
      setRenaming(undefined);
    } catch {
      setRenaming({ text: renaming.text, status: "failed" });
    }
  }
  return <section aria-label="Overview" className={styles.overview}>
    <header>
      {renaming ? <form onSubmit={event => { event.preventDefault(); void saveName(); }} className={styles.row}>
        <input aria-label="Encounter name" value={renaming.text} maxLength={128} autoFocus
          onChange={event => setRenaming({ text: event.target.value })}
          onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setRenaming(undefined); } }} />
        <Button size="sm" variant="primary" type="submit" disabled={!trimmed || renaming.status === "saving"}>Save name</Button>
        <Button size="sm" onClick={() => setRenaming(undefined)}>Cancel</Button>
        {renaming.status === "failed" && <p role="alert">Could not rename. The old name is kept.</p>}
      </form> : <>
        <p className={styles.title} title={name}><strong>{name}</strong></p>
        <Button size="sm" disabled={disabled} onClick={() => setRenaming({ text: name })}>Rename</Button>
      </>}
    </header>
    {members.length === 0 ? <div className={styles.emptyStart}>
      <p>Nothing is on the board yet. Add combatants to prepare this fight, or leave it and come back later.</p>
      <Button variant="primary" disabled={disabled} onClick={addCombatants}>Add combatants</Button>
    </div> : <>
      <p>{members.length - reserves} opening · {reserves} in reserve · {hidden} hidden</p>
      {estimate}
      <section aria-label="Private notes" className={styles.notes}>
        <h3>GM notes</h3>
        {notes.saved.isError ? <p role="alert">Could not read the notes.</p>
          : <p>{text ? (text.length > EXCERPT ? `${text.slice(0, EXCERPT)}…` : text) : "No notes yet."}</p>}
        <Button size="sm" onClick={() => setEditingNotes(true)}>{text ? "Edit notes" : "Add notes"}</Button>
        {editingNotes && <Dialog isOpen title="GM notes" onClose={() => setEditingNotes(false)}>
          <EncounterNotes userId={userId} campaignId={campaignId} encounterId={encounter.id} />
        </Dialog>}
      </section>
      <div className={styles.row}>
        {removal}
      </div>
    </>}
  </section>;
}
