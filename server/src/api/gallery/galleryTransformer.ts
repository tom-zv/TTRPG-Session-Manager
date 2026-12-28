import type { GalleryImage, GalleryIndex, GmImage, Occurrence } from "shared/DTO/gallery/types.js";
import { albumPath } from "shared/domain/gallery/gallery.js";
import type { ImageRow, ShareRow } from "./galleryModel.js";

function occurrence(row: ShareRow): Occurrence {
  return { id: row.id, day: row.day, sharedAt: row.sharedAt, sessionId: row.sessionId };
}

export function imageDto(row: ImageRow, history: ShareRow[], gm: boolean): GalleryImage | GmImage {
  const { id, title, albumId, tags, width, height } = row;
  const common = { id, title, albumId, tags, width, height, latestShareId: history[0]?.id ?? 0, unread: !!row.unread };
  if (!gm) return { ...common, history: history.map(occurrence) };
  return {
    ...common, revision: row.revision,
    history: history.map(event => {
      const info = { ...occurrence(event), current: !!event.currentGrant };
      if (event.audience === "party") return { ...info, audience: "party", mode: event.mode };
      return { ...info, audience: "private", userIds: event.recipients ?? [], mode: event.mode === "open" ? "open" : "notify" };
    }),
  };
}

export function galleryDto(rows: ImageRow[], history: ShareRow[], albums: GalleryIndex["albums"],
  sessions: GalleryIndex["sessions"], gm: boolean): GalleryIndex {
  const groups = new Map<number, ShareRow[]>();
  for (const event of history) {
    const group = groups.get(event.imageId) ?? [];
    group.push(event);
    groups.set(event.imageId, group);
  }
  const images = rows.map(row => imageDto(row, groups.get(row.id) ?? [], gm));
  if (gm) return { albums, sessions, images };
  const paths = new Set(images.flatMap(image => albumPath(albums, image.albumId)));
  const used = new Set(history.map(item => item.sessionId));
  return {
    images, albums: albums.filter(item => paths.has(item)).map(({ id, parentId, name }) => ({ id, parentId, name })),
    sessions: sessions.filter(item => used.has(item.id)).map(({ id, name }) => ({ id, name })),
  };
}
