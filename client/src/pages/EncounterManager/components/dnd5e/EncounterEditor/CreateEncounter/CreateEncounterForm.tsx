import React, { useState } from "react";
import { getSystemDisplayName, type SystemType } from "shared/domain/encounters/coreEncounter.js";
import { useQueryClient } from "@tanstack/react-query";
import { useCampaignParty } from "src/api/query/useCampaignQueries.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { EncounterApiError } from "../../../../api/encounterApi.js";
import type { usePendingCreation } from "../../../../api/dnd5e/encounters/query/usePendingCreation.js";
import { useDnD5eEncounterSummaries } from "../../../../api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import styles from "./CreateEncounterForm.module.css";
import { Button } from "src/components/Button/Button.js";
import { useCreateDnD5eEncounter } from "src/pages/EncounterManager/api/dnd5e/encounters/query/useDnD5eEncounterMutations.js";
import { encounterNameError } from "src/pages/EncounterManager/encounterName.js";

type CreateEncounterFormProps = {
    system: SystemType;
    nameRef: React.RefObject<HTMLInputElement | null>;
    /** The campaign the encounter is created in, fixed while the form is open. */
    campaignId: number;
    creation: ReturnType<typeof usePendingCreation>;
    onOpen: (id: number) => void;
    onCreated: (id: number, includeParty: boolean) => void;
    onCancel: () => void;
}

const CreateEncounterForm: React.FC<CreateEncounterFormProps> = ({ system, campaignId, nameRef, onCancel, creation, onOpen, onCreated }) => {
  const { pending, remember } = creation;
  const { currentUser, sessionToken } = useAuth();
  const client = useQueryClient();
  const [name, setName] = useState(pending?.name ?? "");
  const active = React.useRef(false);
  React.useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const [includeParty, setIncludeParty] = useState(pending?.includeParty ?? true);
  const lookup = useCampaignParty(campaignId, { refetchOnMount: true });
  const party = lookup.isSuccess && !lookup.isFetching ? lookup.data : undefined;
  const [error, setError] = useState("");
  const create = useCreateDnD5eEncounter();
  const recovering = pending && !pending.creating;
  const wasRecovering = React.useRef(recovering);
  React.useLayoutEffect(() => {
    if (wasRecovering.current && !recovering) nameRef.current?.focus();
    wasRecovering.current = recovering;
  }, [nameRef, recovering]);

  async function onCreate(event: React.FormEvent) {
    event.preventDefault();
    const issue = encounterNameError(name);
    if (issue) return setError(issue);
    if (sessionToken !== localStorage.getItem("sessionToken")) return setError("Session changed. Reload the page.");
    const attempt = { name: name.trim(), includeParty: includeParty && party?.length !== 0, creating: true };
    if (pending || !remember(attempt)) return;
    nameRef.current?.focus();
    setError("");
    try {
      const encounterId = await create.mutateAsync({ campaignId, encounter: {
        system, name: attempt.name, description: "", status: "planned", location: "",
        gmNotes: { text: "", timestamp: new Date().toISOString() },
      } });
      if (remember({ ...attempt, creating: false, encounterId }, attempt) && active.current
        && sessionToken === localStorage.getItem("sessionToken")) {
        onCreated(encounterId, attempt.includeParty);
      }
    } catch (reason) {
      if (reason instanceof EncounterApiError && (reason.status === 400 || reason.status === 404)) {
        if (!remember(null, attempt) || !active.current) return;
        setError(reason.message);
        if (document.activeElement === document.body) nameRef.current?.focus();
        return;
      }
      // A read started before the POST cannot establish whether it committed.
      await client.cancelQueries({ queryKey: ENCOUNTER_KEYS.campaignSummaries(currentUser?.id ?? 0, campaignId) });
      remember({ ...attempt, creating: false }, attempt);
    }
  }

  if (recovering) {
    const id = pending.encounterId;
    return id === undefined
      ? <CheckList campaignId={campaignId} onOpen={rowId => { if (remember(null)) onOpen(rowId); }}
          startOver={() => remember(null)} name={pending.name} />
      : <div className={styles.form}>
        <p>Saved {pending.name} as encounter #{id}. You can add the party in prep.</p>
        <Button onClick={() => onOpen(id)}>Open encounter #{id}</Button>
        <Button onClick={() => remember(null)}>Leave saved and start another</Button>
      </div>;
  }

  return (
    <form className={styles.form} onSubmit={onCreate}>
      <span>{getSystemDisplayName(system)}</span>
      <label>Encounter name
        <input ref={nameRef} value={name} autoComplete="off" aria-describedby="encounter-visibility"
          readOnly={pending?.creating} onChange={event => { setName(event.target.value); setError(""); }} />
      </label>
      <small id="encounter-visibility">Players see this name when you press Start.</small>
      {party?.length === 0 ? <small>This campaign has no party yet.</small> :
        <label className={styles.party}>
          <input type="checkbox" checked={includeParty} disabled={pending?.creating}
            onChange={event => setIncludeParty(event.target.checked)} />
          <span>Include campaign party{party && ` · ${party.length}`}
            <small>{party ? party.map(member => member.name).join(", ")
              : lookup.isError ? "Could not load party members. You can still create the encounter."
                : "Loading party members…"}</small>
          </span>
        </label>}
      {lookup.isError && <Button disabled={pending?.creating || lookup.isFetching}
        onClick={() => void lookup.refetch()}>Retry party lookup</Button>}
      {pending?.creating && <p role="status">Creating encounter…</p>}
      {error && <p role="alert">{error}</p>}
      <div className={styles.actions}>
        <Button onClick={onCancel} disabled={pending?.creating}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={pending?.creating}>Create &amp; prepare</Button>
      </div>
    </form>
  );
};

function CheckList({ campaignId, name, onOpen, startOver }: {
  campaignId: number; name: string; onOpen: (id: number) => void; startOver: () => void;
}) {
  const list = useDnD5eEncounterSummaries(campaignId);
  const ready = list.isFetchedAfterMount && list.isSuccess && list.fetchStatus === "idle";
  return <div className={styles.form}>
    <p role="alert">Creation of {name} is unconfirmed. Check the list before trying again to avoid duplicates.</p>
    {list.isError ? <p role="alert">{list.error.message}</p> : !ready ? <p>Refreshing encounters…</p>
      : list.data.length === 0 ? <p>No encounters found.</p>
      : list.data.map(row => <Button key={row.id} onClick={() => onOpen(row.id)}>
        Open #{row.id} · {row.name} · {new Date(row.createdAt).toLocaleString()}
      </Button>)}
    <Button disabled={list.isFetching} onClick={() => void list.refetch()}>Refresh list</Button>
    <Button disabled={!ready} onClick={startOver}>Return to draft</Button>
  </div>;
}

export default CreateEncounterForm;
