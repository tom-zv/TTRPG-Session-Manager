import { Button } from "src/components/Button/Button.js";
import { useEncounterNotes } from "../../../../api/dnd5e/encounters/libraryApi.js";
import type { HistoryScope } from "../../../../api/dnd5e/encounters/query/useHistory.js";
import styles from "../LiveEncounterView.module.css";

export function EncounterNotes({ userId, campaignId, encounterId }: HistoryScope) {
  const { saved, draft, edit, save } = useEncounterNotes(userId, campaignId, encounterId);
  if (saved.isError) return <p role="alert">Could not read notes. <Button size="sm" onClick={() => void saved.refetch()}>Retry</Button></p>;
  if (!saved.data) return <p>Loading notes…</p>;
  const current = saved.data;
  const conflict = draft && draft.revision !== current.revision;
  const busy = saved.isFetching || save.isPending;
  return <>
    {conflict && <div role="alert">
      Notes changed. Review the saved text before replacing it.
      <p className={styles.savedNotes}>{current.text || "(empty)"}</p>
    </div>}
    <textarea className={styles.notes} aria-label="Private GM notes" placeholder="Private GM notes"
      value={draft?.text ?? current.text} disabled={save.isPending}
      onChange={event => {
        save.reset();
        edit({ revision: draft?.revision ?? current.revision, text: event.target.value });
      }} />
    <Button size="sm" disabled={busy || !draft || draft.text.trim() === current.text}
      onClick={() => draft && save.mutate({ input: draft, revision: current.revision })}>
      {conflict ? "Replace saved notes" : "Save notes"}
    </Button>
    {draft && <Button size="sm" disabled={busy} onClick={() => { edit(null); save.reset(); }}>Discard draft</Button>}
    {save.isError && (!conflict || save.variables.revision !== save.variables.input.revision) && <p role="alert">{save.error.message} Your draft is still here.</p>}
    {save.isSuccess && !draft && <span role="status">Notes saved</span>}
  </>;
}
