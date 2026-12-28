import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Audience, EditImage, GmImage, ImageReceipt, ShareImage } from "shared/DTO/gallery/types.js";
import { CAMPAIGN_KEYS } from "src/api/query/keys.js";
import { useCampaignMembers } from "src/api/query/useCampaignQueries.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { GalleryError, galleryApi, refresh } from "../api/gallery.js";
import type { GalleryScope } from "../query/keys.js";
import styles from "./Share.module.css";

interface Props {
  scope: GalleryScope;
  source: GmImage | Blob;
  title?: string;
  albumId?: number | null;
  onBusy?: (busy: boolean) => void;
  compact?: boolean;
  disabled?: boolean;
}
interface PrivateProps {
  scope: GalleryScope;
  close: () => void;
  submit: (audience: Audience) => void;
}

function PrivatePicker({ scope, close, submit }: PrivateProps) {
  const [ids, setIds] = useState<number[]>([]);
  const members = useCampaignMembers(scope.campaignId);
  return <Dialog isOpen title="Send privately" onClose={close} keepScrollOnReturn>
    <p>{scope.name} · Choose players to notify. Existing access stays in place.</p>
    {members.isPending ? "Loading players…" : members.error ? <p role="alert">{members.error.message}</p> :
      members.data.length === 0 ? <p>No players in this campaign.</p> : members.data.map(({ userId, username }) =>
        <label className={styles.member} key={userId}>
          <input type="checkbox" checked={ids.includes(userId)} onChange={event => setIds(event.target.checked ?
            [...ids, userId] : ids.filter(value => value !== userId))} />{username}
        </label>)}
    <div className="dialog-buttons">
      <Button disabled={!ids.length} onClick={() => submit({ audience: "private", mode: "open", userIds: ids })}>Open now for selected</Button>
      <Button variant="primary" disabled={!ids.length} onClick={() => submit({ audience: "private", mode: "notify", userIds: ids })}>
        Notify selected ({ids.length})
      </Button>
    </div>
  </Dialog>;
}

type Intent = Audience | "prepare";
type Match = { intent: Intent; copyId: string; original: ImageReceipt };
type Choice = "copy" | "existing";
type Selected = { imageId: number; pendingEdit?: EditImage };

/** One mounted source per campaign. Only a deliberate retry reuses the exact pending command. */
export function ShareActions({ scope, source, title, albumId, onBusy, compact, disabled: blocked }: Props) {
  const client = useQueryClient();
  const api = galleryApi(scope);
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [match, setMatch] = useState<Match>();
  const [retry, setRetry] = useState<ShareImage>();
  const selected = useRef<Selected | undefined>(undefined);
  const inFlight = useRef(false);
  const local = !("revision" in source);

  async function resolveImage(intent: Intent, choice?: Choice): Promise<ImageReceipt | undefined> {
    if (!local) return { imageId: source.id, revision: source.revision, reused: true };
    // Re-uploading the bytes would select the canonical image, even after the GM chose a copy.
    // A new send refreshes the selected entry. A retry of an uncertain send skips this entirely.
    let entry: ImageReceipt;
    let target = selected.current;
    if (target) {
      const current = await api.image(target.imageId);
      if (!("revision" in current)) throw new Error("Cannot share this image");
      entry = { imageId: target.imageId, revision: current.revision, reused: true };
      const edit = target.pendingEdit;
      // A lost edit response may already have saved the requested details.
      if (edit && current.title === edit.title && current.albumId === edit.albumId) target.pendingEdit = undefined;
    } else {
      const custom = title?.trim() || albumId;
      if (choice === "copy" && match) {
        const copy = await api.copy(match.original.imageId, { requestId: match.copyId, expectedRevision: match.original.revision });
        // A replay returns the same copy. Only the untouched initial revision can take our details.
        if (copy.reused && copy.revision !== 1) throw new GalleryError(409, "This copy changed. Review it in Gallery.");
        entry = { ...copy, reused: false };
      } else {
        entry = match?.original ?? await api.upload(source);
        if (custom && entry.reused && !choice) {
          setMatch({ intent, copyId: crypto.randomUUID(), original: entry });
          return;
        }
      }
      target = { imageId: entry.imageId };
      if (custom && !entry.reused) {
        target.pendingEdit = { expectedRevision: entry.revision, title: title?.trim() || null, albumId: albumId ?? null };
      }
      selected.current = target;
      setMatch(undefined);
    }
    if (target.pendingEdit) {
      const update = await api.edit(target.imageId, target.pendingEdit);
      target.pendingEdit = undefined;
      entry = { ...entry, revision: update.revision, reused: false };
    }
    return entry;
  }

  async function run(intent: Intent, choice?: Choice, replay?: ShareImage) {
    if (inFlight.current || !scope.active) return;
    inFlight.current = true;
    setPicker(false);
    setMessage("");
    setError("");
    setBusy(true);
    onBusy?.(true);
    setRetry(undefined);
    let command = replay;
    try {
      if (!command) {
        const entry = await resolveImage(intent, choice);
        if (!scope.active || !entry) return;
        if (intent === "prepare") {
          setMessage(entry.reused ? `Already in ${scope.name} · Access unchanged` : `Prepared for ${scope.name} · GM only`);
          return;
        }
        command = { ...intent, requestId: crypto.randomUUID(), imageId: entry.imageId, expectedRevision: entry.revision };
      }
      await api.share(command);
      const target = command.audience === "party" ? "party" : `${command.userIds.length} selected`;
      setMessage(command.mode === "quiet" ? `Added to ${scope.name}` : `Sent to ${target} · ${scope.name}`);
    } catch (cause) {
      if (cause instanceof GalleryError && cause.status < 500) {
        setMatch(undefined);
        if (cause.status === 409) void client.invalidateQueries({ queryKey: CAMPAIGN_KEYS.members(scope.userId, scope.campaignId) });
      } else if (command) setRetry(command);
      setError(cause instanceof Error ? cause.message : "Sharing failed");
    } finally {
      inFlight.current = false;
      setBusy(false);
      onBusy?.(false);
      void refresh(client, scope);
    }
  }
  const disabled = blocked || busy || !!retry || !!match;
  return <span className={styles.controls}>
    <span className={styles.destination}>{scope.name}</span>
    <Button size="sm" variant="primary" disabled={disabled} onClick={() => void run({ audience: "party", mode: "notify" })}>
      Notify party
    </Button>
    <Button size="sm" disabled={disabled} title="Open immediately for the party"
      onClick={() => void run({ audience: "party", mode: "open" })}>Open now</Button>
    <Button size="sm" disabled={disabled} onClick={() => setPicker(true)}>Send privately</Button>
    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => void run({ audience: "party", mode: "quiet" })}>
      Add to gallery
    </Button>
    {local && <Button size="sm" variant="ghost" disabled={disabled} title="Save for the GM without sharing"
      onClick={() => void run("prepare")}>{compact ? "Prepare" : "Prepare only"}</Button>}
    {picker && <PrivatePicker scope={scope} close={() => setPicker(false)} submit={intent => void run(intent)} />}
    {match && <span className={styles.feedback}>
      This image already exists. Keep its current title, album and access, or use the new details on a separate copy.
      <Button size="sm" disabled={busy} onClick={() => void run(match.intent, "existing")}>Use existing</Button>
      <Button size="sm" disabled={busy} onClick={() => void run(match.intent, "copy")}>Make separate copy</Button>
      <Button size="sm" disabled={busy} onClick={() => setMatch(undefined)}>Cancel</Button>
    </span>}
    {(busy || message) && <span className={styles.feedback} role="status">{busy ? "Working…" : message}</span>}
    {error && <span role="alert" className={styles.error}>{error}</span>}
    {retry && <>
      <Button size="sm" onClick={() => void run(retry, undefined, retry)}>Retry same send</Button>
      <Button size="sm" onClick={() => { setRetry(undefined); setError(""); }}>Dismiss</Button>
    </>}
  </span>;
}
