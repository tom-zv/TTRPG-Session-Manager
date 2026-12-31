import React, { useState } from "react";
import { MdClose, MdSecurity, MdVisibility } from "react-icons/md";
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
import { CreationArt } from "./CreationArt.js";

/** The dialog that holds this form draws no header of its own. */
export const CREATION_DIALOG_CLASS = styles.dialog;

type CreateEncounterFormProps = {
    system: SystemType;
    nameRef: React.RefObject<HTMLInputElement | null>;
    /** The campaign the encounter is created in, fixed while the form is open. */
    campaignId: number;
    campaignName: string;
    creation: ReturnType<typeof usePendingCreation>;
    onOpen: (id: number) => void;
    onCreated: (id: number, includeParty: boolean) => void;
    onCancel: () => void;
}

const CreateEncounterForm: React.FC<CreateEncounterFormProps> = ({ system, campaignId, campaignName, nameRef, onCancel, creation, onOpen, onCreated }) => {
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

  // A retry clears the failure while it reads. The button stays, so focus has somewhere to be.
  const [retried, setRetried] = useState(false);
  const partyRef = React.useRef<HTMLInputElement>(null);
  const retrying = retried && lookup.isFetching;
  React.useLayoutEffect(() => {
    if (!retried || lookup.isFetching || !lookup.isSuccess) return;
    setRetried(false);
    if (document.activeElement === document.body) (partyRef.current ?? nameRef.current)?.focus();
  }, [retried, lookup.isFetching, lookup.isSuccess, nameRef]);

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

  const header = (
    <header className={styles.header}>
      <CreationArt />
      <p className={styles.kicker}>
        <MdSecurity aria-hidden="true" />{campaignName}
        <span className={styles.separator} aria-hidden="true">/</span>{getSystemDisplayName(system)}
      </p>
      <h2>New encounter</h2>
      <button type="button" className={styles.close} aria-label="Close"
        onClick={() => { if (!creation.isSubmitting()) onCancel(); }}>
        <MdClose aria-hidden="true" />
      </button>
    </header>
  );

  if (recovering) {
    const id = pending.encounterId;
    return <>
      {header}
      {id === undefined
        ? <CheckList campaignId={campaignId} onOpen={rowId => { if (remember(null)) onOpen(rowId); }}
            startOver={() => remember(null)} name={pending.name} />
        : <SavedElsewhere id={id} name={pending.name} onOpen={onOpen}
            startOver={() => { if (remember(null)) setName(""); }} />}
    </>;
  }

  return <>
    {header}
    <form className={styles.form} onSubmit={onCreate}>
      <label>Encounter name
        <input ref={nameRef} value={name} autoComplete="off" aria-describedby="encounter-visibility"
          placeholder="Name the encounter"
          readOnly={pending?.creating} onChange={event => { setName(event.target.value); setError(""); }} />
      </label>
      <small id="encounter-visibility" className={styles.note}>
        <MdVisibility aria-hidden="true" />Players see this name when you press Start.
      </small>
      {party?.length === 0 ? <small className={styles.note}>This campaign has no party yet.</small> :
        <label className={styles.party}>
          <input ref={partyRef} type="checkbox" checked={includeParty} disabled={pending?.creating}
            onChange={event => setIncludeParty(event.target.checked)} />
          <span>Include campaign party{party && ` · ${party.length}`}
            <small>{party ? party.map(member => member.name).join(", ")
              : lookup.isError ? "Could not load party members. You can still create the encounter."
                : "Loading party members…"}</small>
          </span>
        </label>}
      {(lookup.isError || retrying) && <Button aria-disabled={pending?.creating || lookup.isFetching || undefined}
        onClick={() => {
          if (pending?.creating || lookup.isFetching) return;
          setRetried(true);
          void lookup.refetch();
        }}>Retry party lookup</Button>}
      {pending?.creating && <p role="status">Creating encounter…</p>}
      {error && <p role="alert">{error}</p>}
      <div className={styles.actions}>
        <Button variant="ghost" onClick={onCancel} disabled={pending?.creating}>Cancel</Button>
        <Button variant="primary" type="submit" className={styles.submit} disabled={pending?.creating}>
          Create &amp; prepare <kbd aria-hidden="true">↵</kbd>
        </Button>
      </div>
    </form>
  </>;
};

/** A creation that is already saved, from an attempt this view did not finish. */
function SavedElsewhere({ id, name, onOpen, startOver }: {
  id: number; name: string; onOpen: (id: number) => void; startOver: () => void;
}) {
  const open = React.useRef<HTMLButtonElement>(null);
  React.useLayoutEffect(() => open.current?.focus(), []);
  return <div className={styles.form}>
    <p>Saved {name} as encounter #{id}. You can add the party in prep.</p>
    <Button ref={open} onClick={() => onOpen(id)}>Open encounter #{id}</Button>
    <Button onClick={startOver}>Leave saved and start another</Button>
  </div>;
}

/** After a lost answer: the GM finds the new encounter in the refreshed list, or starts over. */
export function CheckList({ campaignId, name, except, onOpen, startOver }: {
  campaignId: number; name: string;
  /** An encounter that cannot be the new one. */
  except?: number;
  onOpen: (id: number) => void; startOver: () => void;
}) {
  const list = useDnD5eEncounterSummaries(campaignId);
  const ready = list.isFetchedAfterMount && list.isSuccess && list.fetchStatus === "idle";
  const rows = list.data?.filter(row => row.id !== except) ?? [];
  // The form it replaces had the focus.
  const notice = React.useRef<HTMLParagraphElement>(null);
  React.useLayoutEffect(() => notice.current?.focus(), []);
  return <div className={styles.form}>
    <p ref={notice} tabIndex={-1} role="alert">Creation of {name} is unconfirmed. Check the list before trying again to avoid duplicates.</p>
    {list.isError ? <p role="alert">{list.error.message}</p> : !ready ? <p>Refreshing encounters…</p>
      : rows.length === 0 ? <p>No encounters found.</p>
      : rows.map(row => <Button key={row.id} onClick={() => onOpen(row.id)}>
        Open #{row.id} · {row.name} · {new Date(row.createdAt).toLocaleString()}
      </Button>)}
    <Button aria-disabled={list.isFetching || undefined}
      onClick={() => { if (!list.isFetching) void list.refetch(); }}>Refresh list</Button>
    <Button disabled={!ready} onClick={startOver}>Return to draft</Button>
  </div>;
}

export default CreateEncounterForm;
