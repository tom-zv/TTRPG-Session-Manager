import type { GalleryAlbum, GalleryImage, GalleryIndex } from "../../DTO/gallery/types.js";

export const GALLERY_LIMITS = {
  bytes: 20 * 1024 * 1024, pixels: 40_000_000, title: 160, name: 100, tag: 40, tags: 20, batch: 500,
};
export const IMAGE_FALLBACK = "Image from the GM";

export function albumPath(albums: GalleryAlbum[], id: number | null): GalleryAlbum[] {
  const path: GalleryAlbum[] = [];
  while (id !== null) {
    const album = albums.find(item => item.id === id);
    if (!album || path.includes(album)) break;
    path.unshift(album);
    id = album.parentId;
  }
  return path;
}

export function matchesSearch(index: GalleryIndex, image: GalleryImage, query: string) {
  const text = [
    image.title, ...image.tags, ...albumPath(index.albums, image.albumId).map(album => album.name),
    ...image.history.flatMap(event => [event.day, index.sessions.find(item => item.id === event.sessionId)?.name]),
  ].join(" ").toLocaleLowerCase();
  return query.trim().toLocaleLowerCase().split(/\s+/).every(word => text.includes(word));
}
