import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { PACK_ROLES, type AudioPack, type PackRole } from "shared/audio/packs.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { PackApiError } from "../../api/packs/packApi.js";
import { CollectionConflict, packKeys, refreshPacks, resolvePack, usePacks } from "../../api/packs/usePacks.js";
import { useGetCollectionsOfType } from "../../api/collections/useCollectionQueries.js";
import type { AudioCollection } from "../../types/AudioItem.js";
import { usePlaylistPanel } from "../PlaylistPanel/PlaylistPanelContext.js";
import styles from "./Packs.module.css";

const focusFailure = (node: HTMLDivElement | null) => node?.focus();
const labels = { playlist: "Playlist", ambience: "Ambience", sfx: "Soundboard" };
export const packLabel = (pack: AudioPack) => `${pack.name} #${pack.id}`;

function Summary({ names }: { names: Record<PackRole, string> }) {
  return <dl className={styles.summary}>
    {PACK_ROLES.map((role) => <div key={role}>
      <dt>{labels[role]}</dt>
      <dd>{names[role]}</dd>
    </div>)}
  </dl>;
}

type Props = {
  board?: AudioCollection;
  scene?: AudioCollection;
  trigger: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onOpen: (pack: AudioPack) => void;
};

export function PacksDialog({ board, scene, trigger, onClose, onOpen }: Props) {
  const client = useQueryClient();
  const { list, changing, writing, write } = usePacks();
  const { openPlaylistId } = usePlaylistPanel();
  const playlists = useGetCollectionsOfType("playlist");
  const playlist = playlists.data?.items?.find((item) => item.id === openPlaylistId && item.id > 0);
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<AudioPack>();
  const [failure, setFailure] = useState<{ message: string; retryId?: number }>();
  const [opening, setOpening] = useState<number>();
  const retryId = failure?.retryId;
  const request = useRef(0);
  // Closing the modal, leaving the route or starting a newer request retires the old one.
  // Session teardown also removes the list entry, even before the workspace unmounts.
  useLayoutEffect(() => () => { request.current++; }, []);
  const busy = writing || opening !== undefined;
  const reason = changing ? "Wait for collection changes to finish."
    : !playlist || !scene || !board ? "Open a playlist and select an ambience scene and a soundboard."
    : [...name.trim()].length > 128 ? "Use up to 128 characters." : "";

  async function open(id: number) {
    const token = ++request.current;
    const cache = client.getQueryCache();
    const entry = cache.find({ queryKey: packKeys.list });
    const current = () => request.current === token && entry !== undefined && entry === cache.find({ queryKey: packKeys.list });
    setOpening(id);
    setFailure(undefined);
    try {
      const pack = await resolvePack(client, id, current);
      if (pack && current()) onOpen(pack);
    } catch (error) {
      if (!current()) return;
      if (error instanceof PackApiError && error.status === 404) {
        setFailure({ message: "This pack is no longer available." });
        void refreshPacks(client);
      } else {
        setFailure({
          message: error instanceof CollectionConflict
            ? "The collections changed while opening this pack."
            : "Could not open this pack.",
          retryId: id,
        });
      }
    } finally {
      if (current()) setOpening(undefined);
    }
  }

  async function save() {
    if (!playlist || !scene || !board || !name.trim() || reason || busy) return;
    setFailure(undefined);
    try {
      await write({ name: name.trim(), collectionIds: { playlist: playlist.id, ambience: scene.id, sfx: board.id } });
      setName("");
    } catch (error) {
      setFailure({ message: error instanceof PackApiError && error.status < 500
        ? error.message : "Save could not be confirmed. Check the list before saving again." });
    }
  }

  async function remove(id: number) {
    setDeleting(undefined);
    setFailure(undefined);
    try {
      await write(id);
    } catch {
      setFailure({ message: "Could not confirm deletion. Check the list and try again." });
    }
  }

  return (
    <Dialog isOpen title="Sound packs" className={styles.dialog} returnFocusRef={trigger}
      onClose={() => { request.current++; onClose(); }}>
      <form className={styles.save} onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <Summary names={{ playlist: playlist?.name ?? "None", ambience: scene?.name ?? "None", sfx: board?.name ?? "None" }} />
        <div className={styles.actions}>
          <input aria-label="Pack name" placeholder="Pack name" value={name} disabled={busy}
            onChange={(event) => setName(event.target.value)} />
          <Button type="submit" variant="primary" disabled={busy || !!reason || !name.trim()}>Save current</Button>
        </div>
        {reason && <p>{reason}</p>}
      </form>
      {failure && <div role="alert" className={styles.actions} tabIndex={-1} ref={focusFailure}>
        {failure.message}
        {retryId !== undefined &&
          <Button size="sm" disabled={busy || changing} onClick={() => void open(retryId)}>Retry</Button>}
      </div>}
      {list.isError ? <div role="alert" className={styles.actions}>
        Could not load sound packs. <Button size="sm" onClick={() => void list.refetch()}>Retry</Button>
      </div> : list.isPending ? <p role="status">Loading packs…</p> : (
        <>
          {!list.data.length && <p>No packs yet.</p>}
          {list.data.map((pack) => {
            const { playlist, ambience, sfx } = pack.slots;
            return <section className={styles.row} key={pack.id}>
              <div>
                <h3>{packLabel(pack)}</h3>
                <Summary names={{
                  playlist: playlist.available ? playlist.name : `Missing — ${playlist.savedName}`,
                  ambience: ambience.available ? ambience.name : `Missing — ${ambience.savedName}`,
                  sfx: sfx.available ? sfx.name : `Missing — ${sfx.savedName}`,
                }} />
              </div>
              <Button size="sm" disabled={busy || changing} loading={opening === pack.id}
                aria-label={`Open ${packLabel(pack)}`} onClick={() => void open(pack.id)}>Open</Button>
              <Button size="sm" variant="danger-ghost" disabled={busy}
                aria-label={`Delete ${packLabel(pack)}`} onClick={() => setDeleting(pack)}>Delete</Button>
            </section>;
          })}
        </>
      )}
      {deleting && <ConfirmDialog isOpen title="Delete sound pack?" danger confirmLabel="Delete"
        message={<span className={styles.confirm}>Delete {packLabel(deleting)}? Collections and playback stay unchanged.</span>}
        onCancel={() => setDeleting(undefined)} onConfirm={() => void remove(deleting.id)} />}
    </Dialog>
  );
}
