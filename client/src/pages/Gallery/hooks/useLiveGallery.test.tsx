import { act, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import type { GallerySummary, LiveImage } from "shared/DTO/gallery/types.js";
import { CampaignSocketEvents as Events } from "shared/sockets/campaigns/types.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { renderHookWithProviders } from "src/test/render.js";
import { server } from "src/test/msw/server.js";
import * as gallery from "../api/gallery.js";
import { galleryKeys } from "../query/keys.js";
import { useLiveGallery } from "./useLiveGallery.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
afterEach(() => {
  resetFakeSockets();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("a late event, a duplicate, a background reveal and another campaign cannot replace the latest foreground image", async () => {
  const scope = { campaignId: 5, userId: 7, name: "First table", gm: false, active: true };
  const reveal = vi.fn();
  const clear = vi.fn();
  const socket = fakeSocket("/encounter");
  const requested: number[] = [];
  let latest = 4;
  let release = () => {};
  const blocked = new Promise<void>(resolve => { release = resolve; });
  server.use(
    http.get("/api/campaigns/5/gallery/summary", () => HttpResponse.json({ latestShareId: latest, unread: 1 })),
    http.get("/api/campaigns/5/gallery/shares/:id", async ({ params }) => {
      const shareId = Number(params.id);
      requested.push(shareId);
      if (shareId === 5) await blocked;
      return HttpResponse.json({ shareId, mode: "open", image: { id: shareId } });
    }),
  );
  const { queryClient } = renderHookWithProviders(() => useLiveGallery(scope, reveal, clear));
  const sync = () => waitFor(() => expect(queryClient.getQueryData(galleryKeys.summary(scope))).toMatchObject({ latestShareId: latest }));
  await sync();
  const signal = (shareId: number, campaignId = 5) => act(() => socket.serverEmit(Events.IMAGE_SHARED, { shareId, campaignId }));
  signal(4);
  signal(5);
  await waitFor(() => expect(requested).toEqual([5]));
  signal(6);
  signal(6);
  signal(7, 9);
  await waitFor(() => expect(reveal).toHaveBeenCalledWith(expect.objectContaining({ shareId: 6 })));
  release();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  latest = 8;
  signal(8);
  hidden.mockReturnValue(false);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  await sync();
  signal(8);
  signal(9);
  await waitFor(() => expect(reveal).toHaveBeenCalledWith(expect.objectContaining({ shareId: 9 })));
  expect(requested).toEqual([5, 6, 9]);
  expect(reveal.mock.calls.flat().filter(Boolean).map(event => event.shareId)).toEqual([6, 9]);
});

function opened(shareId: number): LiveImage {
  return { shareId, mode: "open", image: {
    id: 20, width: 2, height: 2, title: null, tags: [], albumId: null, unread: true, latestShareId: shareId, history: [],
  } };
}

// Hold replies even after abort to exercise the guards between receiving a response and using it.
function delayedReplies() {
  const scope = { campaignId: 5, userId: 7, name: "First table", gm: false, active: true };
  const api = gallery.galleryApi(scope);
  const summary = vi.fn<typeof api.summary>().mockResolvedValue({ latestShareId: 8, unread: 1 });
  const event = vi.fn<typeof api.event>().mockImplementation(async id => opened(id));
  vi.spyOn(gallery, "galleryApi").mockReturnValue({ ...api, summary, event });
  const reveal = vi.fn();
  const clear = vi.fn();
  const socket = fakeSocket("/encounter");
  const mount = () => renderHookWithProviders((selection: typeof scope) => useLiveGallery(selection, reveal, clear), { initialProps: scope });
  const signal = (shareId: number) => socket.serverEmit(Events.IMAGE_SHARED, { campaignId: scope.campaignId, shareId });
  return { scope, summary, event, reveal, clear, socket, mount, signal };
}

test("a failed wake summary recovers without replaying the backlog", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { summary, event, reveal, mount, signal } = delayedReplies();
  summary.mockResolvedValueOnce({ latestShareId: 4, unread: 0 }).mockRejectedValueOnce(new Error("Network unavailable"));
  mount();
  await act(async () => { window.dispatchEvent(new Event("pageshow")); });
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(summary).toHaveBeenCalledTimes(3);
  await act(async () => { signal(8); signal(9); });
  expect(event.mock.calls.map(([id]) => id)).toEqual([9]);
  expect(reveal).toHaveBeenCalledWith(opened(9));
});

test("a late refusal from the previous campaign cannot close a new viewer", async () => {
  const { scope, summary, clear, mount } = delayedReplies();
  const old = Promise.withResolvers<GallerySummary>();
  summary.mockReturnValueOnce(old.promise);
  const { rerender } = mount();
  rerender({ ...scope, campaignId: 6 });
  await act(async () => { old.reject(new gallery.GalleryError(404, "Campaign unavailable")); });
  expect(clear).not.toHaveBeenCalled();
});

test("a withdrawal that races an already authorized reveal invalidates the pending reply", async () => {
  const { scope, event, socket, reveal, mount, signal } = delayedReplies();
  const prior = Promise.withResolvers<LiveImage>();
  event.mockReturnValueOnce(prior.promise).mockRejectedValueOnce(new gallery.GalleryError(404, "Withdrawn"));
  mount();
  await act(async () => { signal(9); });
  expect(event).toHaveBeenCalledOnce();
  await act(async () => { socket.serverEmit(Events.GALLERY_CHANGED, { campaignId: scope.campaignId }); });
  await act(async () => { prior.resolve(opened(9)); });
  expect(reveal.mock.calls.flat().filter(Boolean)).toEqual([]);
});
