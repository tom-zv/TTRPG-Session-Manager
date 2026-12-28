import { useEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FiMinus, FiPlus, FiMaximize, FiX } from "react-icons/fi";
import type { GalleryImage } from "shared/DTO/gallery/types.js";
import { IMAGE_FALLBACK } from "shared/domain/gallery/gallery.js";
import Dialog, { useNoticeContainer } from "src/components/Dialog/Dialog.js";
import { acknowledge, GalleryError, galleryApi } from "../api/gallery.js";
import { galleryKeys, type GalleryScope } from "../query/keys.js";
import styles from "./Artwork.module.css";

interface MediaProps {
  scope: GalleryScope;
  id: number;
  title?: string;
  onShown?: () => void;
  lazy?: boolean;
  size: "thumb" | "display";
}

export function Media({ lazy, ...props }: MediaProps) {
  const placeholder = useRef<HTMLSpanElement>(null);
  const [ready, setReady] = useState(!lazy || typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (ready || !placeholder.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setReady(true);
    }, { rootMargin: "300px" });
    observer.observe(placeholder.current);
    return () => observer.disconnect();
  }, [ready]);
  return ready ? <LoadedMedia key={props.id} {...props} /> : <span className={styles.loading} ref={placeholder} />;
}

function LoadedMedia({ scope, id, size, title = "", onShown }: MediaProps) {
  const [url, setUrl] = useState<string | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    setUrl(undefined);
    void galleryApi(scope).media(id, size, controller.signal).then(blob => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => { if (!controller.signal.aborted) setUrl(null); });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [scope, id, size, attempt]);
  if (url === null) return size === "thumb" ? <span>Unavailable</span> :
    <button type="button" className="btn" onClick={() => setAttempt(n => n + 1)}>Retry image</button>;
  if (!url) return <span aria-busy="true" className={styles.loading} />;
  return <img draggable={false} src={url} alt={title} onLoad={onShown} onError={() => setUrl(null)} />;
}

type Point = { x: number; y: number };
const initial = { scale: 1, x: 0, y: 0 };
const limit = (value: number) => Math.min(8, Math.max(1, value));
function gesture(points: Map<number, Point>) {
  const [a, b = a] = points.values();
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
}

export function Viewer({ title, children, close }: { title: string; children: React.ReactNode; close: () => void }) {
  const [view, setView] = useState(initial);
  const pointers = useRef(new Map<number, Point>());
  function move(event: PointerEvent<HTMLDivElement>) {
    const points = pointers.current;
    if (!points.has(event.pointerId)) return;
    const previous = gesture(points);
    points.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const next = gesture(points);
    const rect = event.currentTarget.getBoundingClientRect();
    setView(old => {
      const scale = limit(previous.distance ? old.scale * next.distance / previous.distance : old.scale);
      if (scale === 1) return initial;
      const dx = previous.x - rect.left - rect.width / 2;
      const dy = previous.y - rect.top - rect.height / 2;
      return { scale, x: old.x + next.x - previous.x + (old.x - dx) * (scale / old.scale - 1),
        y: old.y + next.y - previous.y + (old.y - dy) * (scale / old.scale - 1) };
    });
  }
  const zoom = (amount: number) => setView(old => ({ ...initial, scale: limit(old.scale * amount) }));
  return <Dialog isOpen hideHeader title={title} keepScrollOnReturn onClose={close} className={styles.viewer}>
    <div className={styles.bar}>
      <strong>{title}</strong>
      <button type="button" aria-label="Zoom out" onClick={() => zoom(1 / 1.5)}><FiMinus /></button>
      <button type="button" aria-label="Fit image" onClick={() => setView(initial)}><FiMaximize /></button>
      <button type="button" aria-label="Zoom in" onClick={() => zoom(1.5)}><FiPlus /></button>
      <button type="button" aria-label="Close image" onClick={close}><FiX /></button>
    </div>
    <div className={styles.stage} onPointerDown={event => {
      if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }} onPointerMove={move} onLostPointerCapture={event => pointers.current.delete(event.pointerId)}>
      <div style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>{children}</div>
    </div>
  </Dialog>;
}

function Notice({ children }: { children: React.ReactNode }) {
  const parent = useNoticeContainer();
  return createPortal(<aside role="status" className={styles.banner}>{children}</aside>, parent);
}

export function SharedArt({ scope, initialImage, close, open }: {
  scope: GalleryScope; initialImage: GalleryImage; close: () => void; open?: () => void;
}) {
  const client = useQueryClient();
  const { id } = initialImage;
  const { data: image, error, isFetchedAfterMount } = useQuery({
    queryKey: galleryKeys.image(scope, id), queryFn: ({ signal }) => galleryApi(scope).image(id, signal),
    initialData: initialImage, refetchOnMount: "always", retry: false,
  });
  const withdrawn = error instanceof GalleryError && [401, 403, 404].includes(error.status);
  useEffect(() => {
    // A new grant can arrive for the same ID while the last refusal is still cached.
    if (withdrawn && isFetchedAfterMount) {
      client.removeQueries({ queryKey: galleryKeys.image(scope, id), exact: true });
      close();
    }
  }, [withdrawn, isFetchedAfterMount, close, client, scope, id]);
  if (withdrawn) return null;
  const title = image.title || IMAGE_FALLBACK;
  if (open) return <Notice>
    <Media scope={scope} id={id} size="thumb" />
    <strong>{title}</strong>
    <button type="button" className="btn btn-primary" onClick={open}>Open</button>
    <button type="button" className={styles.dismiss} onClick={close} aria-label="Dismiss image"><FiX /></button>
  </Notice>;
  return <Viewer title={title} close={close}>
    <Media scope={scope} id={id} size="display" title={title}
      onShown={() => { if (!document.hidden) void acknowledge(client, scope, [initialImage]).catch(() => {}); }} />
  </Viewer>;
}
