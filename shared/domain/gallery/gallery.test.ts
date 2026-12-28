import { expect, test } from "vitest";
import type { GalleryIndex } from "../../DTO/gallery/types.js";
import { albumPath, matchesSearch } from "./gallery.js";

test("one image is searchable by any share, named session and ancestor album", () => {
  const data: GalleryIndex = {
    albums: [{ id: 1, parentId: null, name: "Coast" }, { id: 2, parentId: 1, name: "Harbor" }],
    sessions: [{ id: 3, name: "The Fog" }],
    images: [{
      id: 4, title: null, tags: ["weather"], width: 1, height: 1, albumId: 2, latestShareId: 11, unread: false,
      history: [
        { id: 11, day: "2026-03-11", sharedAt: 15, sessionId: null },
        { id: 8, day: "2026-02-01", sharedAt: 10, sessionId: 3 },
      ],
    }],
  };
  expect(albumPath(data.albums, 2).map(album => album.name)).toEqual(["Coast", "Harbor"]);
  expect(matchesSearch(data, data.images[0], "coast FOG weather 02-01")).toBe(true);
  expect(matchesSearch(data, data.images[0], "03-11")).toBe(true);
  expect(matchesSearch(data, data.images[0], "never shown")).toBe(false);
});
