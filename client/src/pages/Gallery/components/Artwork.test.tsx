import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import type { GalleryImage } from "shared/DTO/gallery/types.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { createTestQueryClient, renderWithProviders } from "src/test/render.js";
import { acknowledge } from "../api/gallery.js";
import { GalleryContext } from "../hooks/useGallery.js";
import { galleryKeys } from "../query/keys.js";
import { SharedArt } from "./Artwork.js";
import { useUnreadCount } from "./GalleryProvider.js";

const scope = { campaignId: 5, userId: 7, name: "Harbor", gm: false, active: true };
const picture: GalleryImage = {
  id: 20, title: "The inn", width: 8, height: 6, tags: [], albumId: null, latestShareId: 10, unread: true, history: [],
};
const base = "/api/campaigns/5/gallery";
const summary = galleryKeys.summary(scope);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function serveArt() {
  let current: GalleryImage | null = picture;
  const createObjectURL = vi.fn(() => "blob:gallery-art");
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
  server.use(
    http.get(base + "/images/20", () => current ? json(current) : apiError(404, "Withdrawn")),
    http.get(base + "/images/20/display", () => current
      ? new HttpResponse("picture", { headers: { "Content-Type": "image/webp" } })
      : apiError(404, "Withdrawn")),
  );
  return { revokeObjectURL, publish: (next: GalleryImage | null) => { current = next; } };
}

test("hiding closes an open viewer and the same player can immediately receive the same image again", async () => {
  const { publish, revokeObjectURL } = serveArt();
  const close = vi.fn();
  const viewer = (image: GalleryImage) =>
    <SharedArt key={image.latestShareId} scope={scope} initialImage={image} close={close} />;
  const page = renderWithProviders(viewer(picture));
  expect(await screen.findByRole("img", { name: "The inn" })).toBeInTheDocument();

  publish(null);
  await act(() => page.queryClient.invalidateQueries({ queryKey: galleryKeys.image(scope, picture.id) }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:gallery-art");

  const next = { ...picture, latestShareId: 11, title: "The harbor inn" };
  publish(next);
  page.rerender(viewer(next));
  expect(await screen.findByRole("img", { name: "The harbor inn" })).toBeInTheDocument();
  expect(close).toHaveBeenCalledOnce();
  page.unmount();
});

function Badge() {
  return <span>Unread {useUnreadCount()}</span>;
}

test("a successful display updates the unread badge even when no socket event arrives", async () => {
  serveArt();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const reads: unknown[] = [];
  server.use(http.put(base + "/read", async ({ request }) => {
    reads.push(await request.json());
    return json({ unread: 0, latestShareId: 10 });
  }));
  const page = renderWithProviders(
    <GalleryContext.Provider value={{ scope, preview: vi.fn(), openPanel: vi.fn() }}>
      <Badge />
      <SharedArt scope={scope} initialImage={picture} close={vi.fn()} />
    </GalleryContext.Provider>,
  );
  act(() => { page.queryClient.setQueryData(summary, { unread: 1, latestShareId: 10 }); });
  const image = await screen.findByRole("img", { name: "The inn" });
  expect(await screen.findByText("Unread 1")).toBeInTheDocument();
  expect(reads).toEqual([]);
  fireEvent.load(image);
  expect(await screen.findByText("Unread 0")).toBeInTheDocument();
  expect(reads).toEqual([{ reads: [{ imageId: 20, throughShareId: 10 }] }]);
  page.unmount();
});

test("a delayed read acknowledgement leaves a newer unread share in the badge", async () => {
  const client = createTestQueryClient();
  client.setQueryData(summary, { unread: 1, latestShareId: 10 });
  const pending = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  server.use(http.put(base + "/read", async () => {
    pending.resolve();
    await release.promise;
    return json({ unread: 0, latestShareId: 10 });
  }));
  const read = acknowledge(client, scope, [picture]);
  await pending.promise;
  client.setQueryData(summary, { unread: 1, latestShareId: 11 });
  release.resolve();
  await read;
  expect(client.getQueryData(summary)).toEqual({ unread: 1, latestShareId: 11 });
});
