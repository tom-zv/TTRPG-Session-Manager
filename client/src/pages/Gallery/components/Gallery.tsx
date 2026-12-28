import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FiClock, FiFolder, FiImage, FiInbox, FiPlus, FiSearch, FiX } from "react-icons/fi";
import type { GalleryAlbum, GalleryImage, GalleryIndex } from "shared/DTO/gallery/types.js";
import { albumPath, IMAGE_FALLBACK, matchesSearch } from "shared/domain/gallery/gallery.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { CampaignChooser } from "src/components/CampaignChooser/CampaignChooser.js";
import { Button } from "src/components/Button/Button.js";
import { useDragSource } from "src/hooks/useDragSource.js";
import { useDropTarget } from "src/hooks/useDropTarget.js";
import { jsonDragType } from "src/utils/dragPayload.js";
import { acknowledge, GalleryError, galleryApi } from "../api/gallery.js";
import { useGallery } from "../hooks/useGallery.js";
import { useCuration } from "../hooks/useCuration.js";
import { galleryKeys, type GalleryScope } from "../query/keys.js";
import { Media } from "./Artwork.js";
import styles from "./Gallery.module.css";

const Editor = lazy(() => import("./Curate.js").then(module => ({ default: module.Editor })));
const Albums = lazy(() => import("./Curate.js").then(module => ({ default: module.Albums })));
const Sessions = lazy(() => import("./Curate.js").then(module => ({ default: module.Sessions })));
const imageDrag = jsonDragType("application/x-gallery-image", (data): data is number => Number.isSafeInteger(data));
const modes = ["Albums", "Recent", "Unfiled", "Sessions"] as const;
type Mode = typeof modes[number];

export function Gallery() {
  const { scope } = useGallery();
  const { currentUser } = useAuth();
  const { pathname } = useLocation();
  if (pathname.split("/")[1] !== "gallery") return null;
  if (!scope) return <div className="page-container"><CampaignChooser isGm={!!currentUser?.isGm} /></div>;
  return <Page key={scope.campaignId} scope={scope} />;
}

function Page({ scope }: { scope: GalleryScope }) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: galleryKeys.index(scope), queryFn: ({ signal }) => galleryApi(scope).index(signal),
    refetchOnMount: "always", retry: false });
  const acknowledged = useRef(false);
  const { data, isFetching, error } = query;
  useEffect(() => {
    if (scope.gm || !data || error || isFetching || acknowledged.current) return;
    function mark() {
      if (!data || document.hidden || acknowledged.current) return;
      acknowledged.current = true;
      void acknowledge(client, scope, data.images).catch(() => {});
    }
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [client, data, scope, error, isFetching]);
  if (error && (!data || error instanceof GalleryError)) return <div className="page-container" role="alert">
    {error.message} <Button onClick={() => void query.refetch()}>Retry</Button>
  </div>;
  if (!data) return <div className="page-container" role="status">Loading gallery…</div>;
  return <Library data={data} scope={scope} />;
}

interface AlbumTargetProps {
  label: string;
  active: boolean;
  select: () => void;
  move: (imageId: number) => void;
  depth?: number;
}
function AlbumTarget({ label, active, select, move, depth = 0 }: AlbumTargetProps) {
  const { dropAreaProps, isDraggingOver } = useDropTarget({ acceptedTypes: [imageDrag], onDrop: move });
  return <button type="button" {...dropAreaProps} aria-pressed={active} className={isDraggingOver ? styles.drag : undefined}
    style={{ paddingInlineStart: `${0.75 + depth * 0.875}rem` }} onClick={select}>
    <FiFolder aria-hidden="true" />{label}
  </button>;
}

function groupedSessions(data: GalleryIndex) {
  const groups = new Map<string, { name: string; latest: number; ids: Set<number> }>();
  for (const image of data.images) {
    for (const event of image.history) {
      const name = data.sessions.find(item => item.id === event.sessionId)?.name ?? event.day;
      const key = String(event.sessionId ?? event.day);
      const group = groups.get(key) ?? { name, latest: event.id, ids: new Set<number>() };
      group.latest = Math.max(group.latest, event.id);
      group.ids.add(image.id);
      groups.set(key, group);
    }
  }
  return [...groups].sort((a, b) => b[1].latest - a[1].latest);
}

function Library({ data, scope }: { data: GalleryIndex; scope: GalleryScope }) {
  const { preview, openPanel } = useGallery();
  const [mode, setMode] = useState<Mode>("Albums");
  const [filter, setFilter] = useState("");
  const [albumId, setAlbumId] = useState<number | null>(null);
  const [session, setSession] = useState("");
  const [selected, setSelected] = useState<number>();
  const { api, save, error } = useCuration(scope);
  const { handleDragStart, handleDragEnd } = useDragSource({ type: imageDrag });
  const unfiled = useDropTarget({ acceptedTypes: [imageDrag], onDrop: id => move(id, null) });
  const groups = useMemo(() => groupedSessions(data), [data]);
  const group = groups.find(([key]) => key === session) ?? groups[0];
  const current = data.images.find(image => image.id === selected);
  const album = data.albums.find(item => item.id === albumId);
  const parent = album?.id ?? null;
  const path = albumPath(data.albums, parent);
  const searching = !!filter.trim();
  const folders = mode === "Albums" && !searching ? data.albums.filter(item => item.parentId === parent) : [];
  const images = data.images.filter(image => {
    if (searching) return matchesSearch(data, image, filter);
    if (mode === "Recent") return image.latestShareId > 0;
    if (mode === "Sessions") return group?.[1].ids.has(image.id);
    return image.albumId === (mode === "Unfiled" ? null : parent);
  });
  if (mode === "Recent" || mode === "Sessions") images.sort((a, b) => b.latestShareId - a.latestShareId);

  function navigate(destination: Mode, id: number | null = null) {
    setMode(destination);
    setAlbumId(id);
    setFilter("");
    setSelected(undefined);
  }
  function move(id: number, target: number | null) {
    const item = data.images.find(image => image.id === id);
    if (!scope.gm || !item || !("revision" in item) || item.albumId === target) return;
    void save(() => api.edit(id, { albumId: target, expectedRevision: item.revision }));
  }
  function tree(ancestor: number | null, depth = 0): React.ReactNode {
    return data.albums.filter(item => item.parentId === ancestor).map(item => <div key={item.id}>
      <AlbumTarget label={item.name} depth={depth} active={parent === item.id && mode === "Albums" && !searching}
        select={() => navigate("Albums", item.id)} move={id => move(id, item.id)} />
      {tree(item.id, depth + 1)}
    </div>);
  }
  const label = searching ? "Search results" : album?.name ?? mode;
  return <section className={styles.library} aria-label="Campaign gallery">
    <header className={styles.heading}>
      <div><h1>Gallery</h1><small>{scope.name}</small></div>
      <label className={styles.search}><FiSearch aria-hidden="true" />
        <input type="search" aria-label="Search gallery" placeholder="Title, album, tag, date or session"
          value={filter} onChange={event => setFilter(event.target.value)} /></label>
      {scope.gm && <Button variant="primary" icon={<FiPlus />} onClick={openPanel}>Share image</Button>}
    </header>
    <div className={styles.layout}>
      <nav className={styles.navigation} aria-label="Gallery views">
        <div className={styles.modes}>
          {modes.map((name, index) => <button type="button" key={name} aria-pressed={!searching && name === mode}
            {...(name === "Unfiled" && scope.gm && unfiled.dropAreaProps)}
            className={name === "Unfiled" && unfiled.isDraggingOver ? styles.drag : undefined}
            onClick={() => navigate(name)}>{[<FiFolder />, <FiClock />, <FiInbox />, <FiImage />][index]}{name}</button>)}
        </div>
        {data.albums.length > 0 && <div className={styles.tree}>{tree(null)}</div>}
      </nav>
      <div className={styles.results}>
        <div className={styles.row}>
          {mode === "Albums" && !searching && parent && <>
            <button type="button" onClick={() => navigate("Albums")}>Albums</button>
            {path.slice(0, -1).map(entry => <button type="button" key={entry.id}
              onClick={() => navigate("Albums", entry.id)}>{entry.name} /</button>)}
          </>}
          <h2>{label}</h2>
          {mode === "Sessions" && !searching && group && <select aria-label="Session" value={group[0]}
            onChange={event => setSession(event.target.value)}>
            {groups.map(([key, entry]) => <option key={key} value={key}>{entry.name} ({entry.ids.size})</option>)}
          </select>}
          {scope.gm && !searching && <Suspense fallback={null}>
            {mode === "Albums" && <Albums key={parent} data={data} scope={scope} album={album} select={id => navigate("Albums", id)} />}
            {mode === "Sessions" && <Sessions data={data} scope={scope} />}
          </Suspense>}
        </div>
        {error && <p role="alert">{error}</p>}
        {folders.length > 0 && <div className={styles.grid}>{folders.map(entry => <Cover key={entry.id} scope={scope}
          data={data} album={entry} select={() => navigate("Albums", entry.id)} />)}</div>}
        {mode === "Albums" && !searching && !parent && images.length > 0 && <h3>Unfiled</h3>}
        {!folders.length && !images.length && <div className={styles.empty}><FiImage aria-hidden="true" />
          <h3>{searching ? "No matching pictures" : "No pictures here yet"}</h3>
          {!searching && (scope.gm ? "Prepare an image or share one from Notes." : "Images shared with you will appear here.")}
        </div>}
        <div className={styles.grid}>{images.map(image => <article key={image.id} className={styles.card}
          data-selected={selected === image.id} draggable={scope.gm} onDragStart={event => handleDragStart(event, image.id)}
          onDragEnd={handleDragEnd}>
          <button className={styles.art} type="button" aria-label={`View ${image.title || IMAGE_FALLBACK}`}
            onClick={() => preview({ image })}><Media lazy scope={scope} id={image.id} size="thumb" /></button>
          <button type="button" aria-label={`Details for ${image.title || IMAGE_FALLBACK}`} className={styles.caption}
            onClick={() => setSelected(image.id)}>
            <strong>{image.unread && <span className={styles.dot} />} {image.title || IMAGE_FALLBACK}</strong>
            <small>{cardLabel(image)} · Details</small>
          </button>
        </article>)}</div>
      </div>
      {current && <aside className={styles.detail} key={current.id}>
        <div className={styles.row}>
          <h2>{current.title || IMAGE_FALLBACK}</h2>
          <Button size="sm" iconOnly icon={<FiX />} aria-label="Close details" onClick={() => setSelected(undefined)} />
        </div>
        {scope.gm && "revision" in current && <Suspense fallback={null}>
          <Editor scope={scope} data={data} image={current} select={setSelected} />
        </Suspense>}
        {current.tags.length > 0 && <p>{current.tags.map(tag => "#" + tag).join("  ")}</p>}
        <h3>Shared</h3>
        {current.history.length === 0 && <small>No shares yet</small>}
        {current.history.map(event => <div key={event.id}>
          {event.day} · {new Date(event.sharedAt).toLocaleTimeString()}
          {event.sessionId && <strong> · {data.sessions.find(item => item.id === event.sessionId)?.name}</strong>}
          {"audience" in event && <small> · {String(event.audience)}{!("current" in event && event.current) && " · withdrawn"}</small>}
        </div>)}
      </aside>}
    </div>
  </section>;
}

function cardLabel(image: GalleryImage) {
  if (!image.history.length) return "Prepared";
  const latest = image.history[0];
  if ("current" in latest && !latest.current) return "Hidden";
  return latest.day;
}

function Cover({ data, album, scope, select }: { data: GalleryIndex; album: GalleryAlbum; scope: GalleryScope; select: () => void }) {
  const pictures = data.images.filter(image => albumPath(data.albums, image.albumId).includes(album));
  return <button type="button" className={styles.cover} onClick={select}>
    {pictures.length > 0 ? <Media lazy scope={scope} id={pictures[0].id} size="thumb" /> : <FiFolder />}
    <span><strong>{album.name}</strong><small>{pictures.length} {pictures.length === 1 ? "image" : "images"}</small></span>
  </button>;
}
