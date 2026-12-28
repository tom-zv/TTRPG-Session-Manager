import { useRef, useState } from "react";
import { FiEdit2, FiFolderPlus } from "react-icons/fi";
import type { GalleryAlbum, GalleryIndex, GmImage, ImageFields } from "shared/DTO/gallery/types.js";
import { albumPath, GALLERY_LIMITS, IMAGE_FALLBACK } from "shared/domain/gallery/gallery.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { useSelection } from "src/hooks/useSelection.js";
import { useCuration } from "../hooks/useCuration.js";
import type { GalleryScope } from "../query/keys.js";
import { ShareActions } from "./ShareActions.js";
import styles from "./Gallery.module.css";

interface Props { scope: GalleryScope; data: GalleryIndex }
function Locations({ data, exclude }: Pick<Props, "data"> & { exclude?: number }) {
  return data.albums.map(album => {
    const path = albumPath(data.albums, album.id);
    return path.some(item => item.id === exclude) ? null :
      <option key={album.id} value={album.id}>{path.map(item => item.name).join(" / ")}</option>;
  });
}

export function Albums({ scope, data, album, select }: Props & { album?: GalleryAlbum; select: (id: number | null) => void }) {
  const [dialog, setDialog] = useState<"add" | "edit" | "remove">();
  const { save, api, error, busy } = useCuration(scope);
  const [revision, setRevision] = useState(0);
  const editing = dialog === "edit";
  const close = () => setDialog(undefined);
  const [name, setName] = useState("");
  const [parent, setParent] = useState<number | null>(null);
  return <>
    <Button size="sm" icon={<FiFolderPlus />} onClick={() => {
      setName(""); setParent(album?.id ?? null); setDialog("add");
    }}>New album</Button>
    {album && <Button size="sm" icon={<FiEdit2 />} onClick={() => {
      setRevision(album.revision!); setName(album.name); setParent(album.parentId); setDialog("edit");
    }}>Edit album</Button>}
    <Dialog isOpen={editing || dialog === "add"} title={editing ? "Edit album" : "New album"} onClose={close}>
      <form className={styles.form} onSubmit={event => {
        event.preventDefault();
        const fields = { name, parentId: parent };
        void save(async () => {
          if (editing && album?.revision) await api.editAlbum(album.id, { ...fields, expectedRevision: revision });
          else select((await api.album(fields)).id);
        }, close);
      }}>
        <label>Player-facing name<input required value={name} maxLength={GALLERY_LIMITS.name}
          onChange={event => setName(event.target.value)} /></label>
        <label>Inside<select value={parent ?? ""} onChange={event => setParent(Number(event.target.value) || null)}>
          <option value="">Top level</option><Locations data={data} exclude={editing ? album?.id : undefined} />
        </select></label>
        {error && <p role="alert">{error}</p>}
        <div className={styles.row}>
          {editing && <Button variant="danger-ghost" onClick={() => setDialog("remove")}>Delete album</Button>}
          <Button variant="primary" type="submit" disabled={busy || !name.trim()}>Save album</Button>
        </div>
      </form>
    </Dialog>
    {album?.revision && <ConfirmDialog isOpen={dialog === "remove"} title="Delete album?"
      message={error || "Only empty albums can be deleted."} confirmLabel="Delete album" danger onCancel={close}
      onConfirm={() => void save(() => api.removeAlbum(album.id, { expectedRevision: revision }), () => {
        select(album.parentId); close();
      })} />}
  </>;
}

function sameDetails(left: ImageFields, right: ImageFields) {
  return left.title === right.title && left.albumId === right.albumId &&
    left.tags.length === right.tags.length && left.tags.every((tag, i) => tag === right.tags[i]);
}

export function Editor({ scope, data, image, select }: Props & { image: GmImage; select: (id: number) => void }) {
  const [base, setBase] = useState(image);
  const [title, setTitle] = useState(image.title ?? "");
  const [tags, setTags] = useState(image.tags.join(", "));
  const [album, setAlbum] = useState(image.albumId);
  const [hideRevision, setHideRevision] = useState<number>();
  const copyRequest = useRef<string | undefined>(undefined);
  const draft: ImageFields = {
    title: title.trim() || null, albumId: album, tags: [...new Set(tags.split(",").map(tag => tag.trim()).filter(Boolean))],
  };
  const dirty = !sameDetails(draft, base);
  const changed = !sameDetails(image, base);
  const conflict = dirty && changed && !sameDetails(draft, image);
  function loadDetails() {
    setTitle(image.title ?? "");
    setTags(image.tags.join(", "));
    setAlbum(image.albumId);
    setBase(image);
  }
  // A share advances the revision too. Preserve a draft when only the audience changed.
  if (base.revision !== image.revision && !conflict) {
    if (!dirty || changed) loadDetails();
    else setBase(image);
  }
  const { api, busy, error, save } = useCuration(scope);
  const current = image.history.filter(item => item.current);
  const party = current.some(item => item.audience === "party");
  const viewers = new Set(current.flatMap(item => item.audience === "private" ? item.userIds : []));
  return <>
    <strong>{party ? "Whole campaign" : viewers.size ? `Private · ${viewers.size} players` : "GM only"}</strong>
    <ShareActions scope={scope} source={image} disabled={dirty || busy} />
    {dirty && !conflict && <small>Save or discard your changes before sharing.</small>}
    <form className={styles.form} onSubmit={event => {
      event.preventDefault();
      if (busy || conflict || !dirty) return;
      void save(() => api.edit(image.id, { expectedRevision: base.revision, ...draft }));
    }}>
      <label>Player-facing title<input value={title} maxLength={GALLERY_LIMITS.title} placeholder={IMAGE_FALLBACK}
        onChange={event => setTitle(event.target.value)} /></label>
      <label>Player-facing tags<input value={tags} placeholder="Separate with commas" onChange={event => setTags(event.target.value)} /></label>
      <label>Move to<select value={album ?? ""} onChange={event => setAlbum(Number(event.target.value) || null)}>
        <option value="">Unfiled</option><Locations data={data} />
      </select></label>
      {conflict && <div role="alert">These details changed elsewhere.
        <Button size="sm" onClick={loadDetails}>Load latest details</Button>
      </div>}
      <Button type="submit" disabled={busy || conflict || !dirty}>Save details</Button>
      {dirty && !conflict && <Button size="sm" disabled={busy} onClick={loadDetails}>Discard changes</Button>}
    </form>
    <div className={styles.row}>
      <Button size="sm" disabled={busy} onClick={() => void save(async () => {
        copyRequest.current ??= crypto.randomUUID();
        const copy = await api.copy(image.id, { requestId: copyRequest.current, expectedRevision: image.revision });
        copyRequest.current = undefined;
        select(copy.imageId);
      })}>Make separate copy</Button>
      {!!current.length && <Button size="sm" variant="danger-ghost" onClick={() => setHideRevision(image.revision)}>Hide from gallery</Button>}
    </div>
    {error && <p role="alert">{error}</p>}
    <ConfirmDialog isOpen={hideRevision !== undefined} title="Hide from gallery?" danger confirmLabel="Hide for everyone"
      message="This removes the picture from all player galleries, including private recipients. Your history stays available."
      onCancel={() => setHideRevision(undefined)} onConfirm={() => {
        setHideRevision(undefined);
        void save(() => api.hide(image.id, { expectedRevision: hideRevision! }));
      }} />
  </>;
}

export function Sessions({ scope, data }: Props) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [destination, setDestination] = useState("new");
  const [rename, setRename] = useState<number>();
  const { api, save, busy, error } = useCuration(scope);
  const events = data.images.flatMap(image => image.history.map(item => ({
    ...item, title: image.title || IMAGE_FALLBACK, imageId: image.id,
  }))).sort((a, b) => b.id - a.id);
  const selection = useSelection<typeof events[number]>({ getItemId: item => item.id });
  const session = data.sessions.find(item => item.id === Number(destination));
  const close = () => { setOpen(false); selection.clearSelection(); setName(""); setDestination("new"); setRename(undefined); };
  return <>
    <Button size="sm" disabled={!events.length} onClick={() => setOpen(true)}>Organize sessions</Button>
    <Dialog isOpen={open} title="Organize sessions" onClose={close} style={{ width: "38rem" }}>
      <form className={styles.form} onSubmit={event => {
        event.preventDefault();
        const assignments = selection.selectedItems.map(item => ({ shareId: item.id, expectedSessionId: item.sessionId }));
        if (rename && session) {
          void save(() => api.rename(session.id, { name, expectedRevision: rename }), close);
        } else {
          void save(() => api.group(destination === "new" ? { assignments, name } :
            { assignments, sessionId: session?.id ?? null }), close);
        }
      }}>
        <label>Group shares in<select value={destination} onChange={event => {
          setDestination(event.target.value); setRename(undefined); setName("");
        }}>
          <option value="new">New session</option><option value="date">Automatic date groups</option>
          {data.sessions.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        {session && <label><input type="checkbox" checked={!!rename} onChange={event => {
          setRename(event.target.checked ? session.revision : undefined); setName(session.name);
        }} /> Rename this session</label>}
        {(rename || destination === "new") && <label>Player-facing session name
          <input required maxLength={GALLERY_LIMITS.name} value={name} onChange={event => setName(event.target.value)} />
        </label>}
        {!rename && <div className={styles.occurrences}>{events.map(item =>
          <label key={item.id}>
            <input type="checkbox" checked={selection.isSelected(item)}
              onChange={() => selection.handleSelect(item, events, true)} />
            <span>{item.day} · {new Date(item.sharedAt).toLocaleTimeString()} · {item.title}
              {item.sessionId && <small> · {data.sessions.find(entry => entry.id === item.sessionId)?.name}</small>}</span>
          </label>)}</div>}
        {error && <p role="alert">{error}</p>}
        <Button variant="primary" type="submit" disabled={busy || (!rename && selection.selectedItems.length === 0)}>
          {rename ? "Rename session" : `Group selected (${selection.selectedItems.length})`}
        </Button>
      </form>
    </Dialog>
  </>;
}
