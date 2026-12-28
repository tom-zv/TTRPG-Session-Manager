import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FiUploadCloud } from "react-icons/fi";
import { albumPath, GALLERY_LIMITS } from "shared/domain/gallery/gallery.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { Button } from "src/components/Button/Button.js";
import { galleryApi } from "../api/gallery.js";
import { useGallery } from "../hooks/useGallery.js";
import { galleryKeys, type GalleryScope } from "../query/keys.js";
import { ShareActions } from "./ShareActions.js";
import styles from "./Share.module.css";

export default function SharePanel({ scope, close }: { scope: GalleryScope; close: () => void }) {
  const { preview } = useGallery();
  const file = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const pending = useRef<AbortController | undefined>(undefined);
  const [url, setUrl] = useState("");
  const [picture, setPicture] = useState<{ blob: Blob; src: string }>();
  const [title, setTitle] = useState("");
  const [album, setAlbum] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const index = useQuery({ queryKey: galleryKeys.index(scope), queryFn: ({ signal }) => galleryApi(scope).index(signal),
    refetchOnMount: "always" });
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => () => { if (picture) URL.revokeObjectURL(picture.src); }, [picture]);

  async function load(source: Blob | string) {
    if (busy) return;
    pending.current?.abort();
    const controller = pending.current = new AbortController();
    setLoading(true);
    setError("");
    setPicture(undefined);
    setSubmitted(false);
    setTitle("");
    setAlbum("");
    try {
      const blob = typeof source === "string" ? await galleryApi(scope).preview(source, controller.signal) : source;
      if (controller.signal.aborted) return;
      if (blob.size > GALLERY_LIMITS.bytes) throw new Error("Image exceeds 20 MiB");
      if (blob.type && !/^image\/(png|jpeg|webp|avif)$/i.test(blob.type)) throw new Error("Use a still PNG, JPEG, WebP or AVIF");
      const src = URL.createObjectURL(blob);
      const img = new Image();
      img.src = src;
      try {
        await img.decode();
        if (img.naturalWidth * img.naturalHeight > GALLERY_LIMITS.pixels) throw new Error("Image exceeds 40 megapixels");
        if (controller.signal.aborted) URL.revokeObjectURL(src);
        else {
          setPicture({ blob, src });
          setUrl("");
        }
      } catch (cause) {
        URL.revokeObjectURL(src);
        throw cause;
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Cannot preview this image");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  function paste(data: DataTransfer) {
    const image = Array.from(data.files).find(entry => entry.type.startsWith("image/"));
    const source = image ?? data.getData("text/plain").trim();
    if (!source || (typeof source === "string" && !/^https?:\/\//i.test(source))) return false;
    void load(source);
    return true;
  }

  return <Dialog isOpen title="Share image" onClose={busy ? () => {} : close} initialFocusRef={panel}
    style={{ width: "39rem" }} keepScrollOnReturn>
    <div ref={panel} tabIndex={-1} className={styles.panel}
      onPaste={event => { if (paste(event.clipboardData)) event.preventDefault(); }}
      onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); paste(event.dataTransfer); }}>
      <strong>{scope.name}</strong>
      <input type="file" hidden ref={file} accept="image/jpeg,image/png,image/webp,image/avif" onChange={event => {
        const selected = event.target.files?.[0];
        if (selected) void load(selected);
        event.target.value = "";
      }} />
      {picture ? <>
        <button type="button" className={styles.preview} onClick={() => preview({ local: picture.src })}>
          <img src={picture.src} alt="Preview full image" />
        </button>
        <div className={styles.row}>
          <label>Player-facing title
            <input placeholder="Optional" maxLength={GALLERY_LIMITS.title} value={title} disabled={busy || submitted}
              onChange={event => setTitle(event.target.value)} />
          </label>
          <label>Album
            <select value={album} disabled={busy || submitted} onChange={event => setAlbum(event.target.value)}>
              <option value="">Unfiled</option>
              {index.data?.albums.map(entry => <option key={entry.id} value={entry.id}>
                {albumPath(index.data.albums, entry.id).map(item => item.name).join(" / ")}
              </option>)}
            </select>
          </label>
        </div>
        <ShareActions key={picture.src} scope={scope} source={picture.blob} title={title} albumId={Number(album) || null}
          onBusy={value => { setBusy(value); if (value) setSubmitted(true); }} />
        <Button variant="ghost" disabled={busy} onClick={() => setPicture(undefined)}>Choose another image</Button>
      </> : <>
        <button type="button" className={styles.drop} onClick={() => file.current?.click()}>
          <FiUploadCloud aria-hidden="true" />
          <strong>{loading ? "Loading image…" : "Paste, drop or choose an image"}</strong>
          PNG, JPEG, WebP or AVIF · Up to 20 MiB
        </button>
        <form className={styles.row} onSubmit={event => { event.preventDefault(); void load(url); }}>
          <input type="url" value={url} required placeholder="Direct image URL" aria-label="Direct image URL"
            onChange={event => setUrl(event.target.value)} />
          <Button type="submit" disabled={loading || !url}>Preview</Button>
        </form>
      </>}
      {error && <span role="alert" className={styles.error}>{error}</span>}
    </div>
  </Dialog>;
}
