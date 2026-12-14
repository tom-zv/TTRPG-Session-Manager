import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { downloadEventBus } from "src/services/EventBus/DownloadEventBus.js";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import type { AudioFileDTO, DownloadJobDTO } from "shared/DTO/audio/files.js";
import type { DownloadEventType } from "shared/DTO/downloadEvents.js";
import type { Folder } from "../types.js";
import { DOWNLOAD_CLEAR_MS } from "../hooks/useDownloadProgress.js";
import FolderTree from "./FolderTree.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

// Every jobs read the hook starts, so a test can wait for exactly that read to be handled.
const tracked = vi.hoisted(() => ({ reads: [] as Promise<unknown>[] }));
vi.mock("../../../api/files/fileApi.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../api/files/fileApi.js")>();
  return {
    ...actual,
    getDownloadJobs: () => {
      const read = actual.getDownloadJobs();
      tracked.reads.push(read);
      return read;
    },
  };
});

const folders: Folder[] = [
  { id: 1, name: "audio", type: "root", parentId: null },
  { id: 2, name: "ambience", type: "ambience", parentId: 1 },
  { id: 3, name: "Weather", type: "ambience", parentId: 2 },
];

let jobs: DownloadJobDTO[];
let serverFiles: AudioFileDTO[];
let fileReads: number;
let posts: { files: { name: string; url: string; folder_id: number }[] }[];
let nextJob: number;
let startFailure: string | null;

beforeEach(() => {
  installLayoutApis();
  resetFakeSockets();
  jobs = [];
  serverFiles = [];
  tracked.reads.length = 0;
  fileReads = 0;
  posts = [];
  nextJob = 0;
  startFailure = null;
  server.use(
    http.get("/api/audio/files", () => { fileReads++; return json(serverFiles); }),
    http.get("/api/audio/folders", () => json(folders)),
    http.get("/api/audio/downloads", () => json({ jobs })),
    http.post("/api/audio/files/download-urls", async ({ request }) => {
      const body = await request.json() as (typeof posts)[number];
      posts.push(body);
      if (startFailure) return json({ jobIds: [], failed: [{ index: 0, message: startFailure }] }, 202);
      return json({ jobIds: [`job-${++nextJob}`], failed: [] }, 202);
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  downloadEventBus.stop();
  resetFakeSockets();
});

const now = "2026-01-01T00:00:00.000Z";
function publish(type: DownloadEventType, payload: Record<string, unknown>) {
  act(() => downloadEventBus.publish({
    type,
    payload: { downloadType: "audio", timestamp: now, folderId: 3, ...payload },
  } as Parameters<typeof downloadEventBus.publish>[0]));
}
const row = (name: string) => screen.getByRole("treeitem", { name });
const markerOf = (name: string) => within(row(name)).queryByRole("img", { name: /^Download / });

async function renderTree() {
  renderWithProviders(<FolderTree />, { user: testUser() });
  await screen.findByRole("treeitem", { name: "ambience" });
}

async function startUrlDownload(user: ReturnType<typeof userEvent.setup>, url = "https://example.com/rain.mp3") {
  await user.click(await screen.findByRole("button", { name: "New file in ambience" }));
  await user.click(screen.getByRole("button", { name: "File URL" }));
  await user.type(screen.getByLabelText("File URL"), url);
  await user.click(screen.getByRole("button", { name: "Add file" }));
}

test("a collapsed folder shows a job or failure below it, an open one only its own", async () => {
  const user = userEvent.setup();
  await renderTree();
  expect(markerOf("ambience")).toBeNull();

  publish("DownloadJobState", { jobId: "a", state: "running" });
  expect(markerOf("ambience")).toHaveAccessibleName("Download in progress");

  publish("DownloadJobError", { jobId: "a", errorMessage: "No route" });
  expect(markerOf("ambience")).toHaveAccessibleName("Download failed");

  await user.click(row("ambience"));
  const weather = await screen.findByRole("treeitem", { name: "Weather" });
  expect(markerOf("ambience")).toBeNull();
  expect(within(weather).getByRole("img", { name: "Download failed" })).toBeVisible();
});

test("a finished job clears itself after six seconds and a failure stays until dismissed", async () => {
  await renderTree();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  publish("DownloadJobState", { jobId: "ok", state: "running" });
  publish("DownloadJobState", { jobId: "bad", state: "running" });
  publish("DownloadComplete", { jobId: "ok" });
  publish("DownloadJobError", { jobId: "bad", errorMessage: "No route" });
  expect(screen.getByText("Download complete")).toBeVisible();

  act(() => { vi.advanceTimersByTime(DOWNLOAD_CLEAR_MS - 1); });
  expect(screen.getByText("Download complete")).toBeVisible();
  act(() => { vi.advanceTimersByTime(1); });
  expect(screen.queryByText("Download complete")).toBeNull();
  expect(screen.getByText("No route")).toBeVisible();
  expect(markerOf("ambience")).toHaveAccessibleName("Download failed");
});

test("jobs the server still runs appear on load, and a queued one says so", async () => {
  jobs = [{ jobId: "run", folderId: 3, state: "running", index: 2, total: 5 },
    { jobId: "wait", folderId: 3, state: "queued", index: 0, total: 1 }];
  await renderTree();
  expect(await screen.findByText("Downloading 2 of 5")).toBeVisible();
  expect(screen.getByText("Queued")).toBeVisible();
  expect(markerOf("ambience")).toHaveAccessibleName("Download in progress");
});

test("a job that ended while the socket was down is marked and the library is read once more", async () => {
  await renderTree();
  const socket = fakeSocket("/download");
  socket.serverConnect(); // the first connection
  publish("DownloadJobState", { jobId: "gone", state: "running" });
  await screen.findByText("Downloading 0 of 1");
  const readsBefore = fileReads;

  socket.serverDisconnect();
  socket.serverConnect(); // the server answers no jobs: it finished, and its event was missed
  expect(await screen.findByText("Finished while disconnected")).toBeVisible();
  await waitFor(() => expect(fileReads).toBe(readsBefore + 1));
  expect(markerOf("ambience")).toHaveAccessibleName("Download failed");

  // A job that was already ended by its own event is not touched by the read.
  publish("DownloadJobState", { jobId: "kept", state: "running" });
  publish("DownloadComplete", { jobId: "kept" });
  socket.serverDisconnect();
  socket.serverConnect();
  await waitFor(() => expect(screen.getByText("Download complete")).toBeVisible());
  expect(fileReads).toBe(readsBefore + 1);
});

test("a job that is still listed after a reconnect stays in progress", async () => {
  await renderTree();
  const socket = fakeSocket("/download");
  socket.serverConnect();
  publish("DownloadJobState", { jobId: "live", state: "queued" });
  await screen.findByText("Queued");
  jobs = [{ jobId: "live", folderId: 3, state: "running", index: 1, total: 4 }];
  socket.serverDisconnect();
  socket.serverConnect();
  expect(await screen.findByText("Downloading 1 of 4")).toBeVisible();
  expect(screen.queryByText("Finished while disconnected")).toBeNull();
});

test("a failed job posts its own request again, and a failed playlist item posts only its URL", async () => {
  const user = userEvent.setup();
  await renderTree();
  await startUrlDownload(user);
  await screen.findByText("Queued");
  expect(posts[0].files).toEqual([expect.objectContaining({ url: "https://example.com/rain.mp3", folder_id: 2 })]);

  publish("DownloadJobError", { jobId: "job-1", folderId: 2, errorMessage: "HTTP 404" });
  await user.click(await screen.findByRole("button", { name: "Retry" }));
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1]).toEqual(posts[0]);
  expect(await screen.findByText("Queued")).toBeVisible();
  expect(screen.queryByText("Download job failed")).toBeNull();

  publish("DownloadMetadata", { jobId: "job-2", folderId: 2, totalFiles: 3 });
  publish("DownloadItemError", {
    jobId: "job-2", folderId: 2, fileIndex: 1, totalFiles: 3, title: "Song two",
    url: "https://www.youtube.com/watch?v=two", errorMessage: "Private video",
  });
  publish("DownloadComplete", { jobId: "job-2", folderId: 2 });
  await user.click(await screen.findByRole("button", { name: "Show details" }));
  await user.click(screen.getByRole("button", { name: "Retry this file" }));
  await waitFor(() => expect(posts).toHaveLength(3));
  expect(posts[2].files).toEqual([expect.objectContaining({
    name: "", url: "https://www.youtube.com/watch?v=two", folder_id: 2,
  })]);
  // The retried item left the failure list, which was its only entry.
  await waitFor(() => expect(screen.queryByText("Song two")).toBeNull());
});

test("a download the server could not start stays in the dialog with its reason", async () => {
  const user = userEvent.setup();
  startFailure = "spawn failed";
  await renderTree();
  await startUrlDownload(user);
  expect(await screen.findByText("spawn failed")).toBeVisible();
  expect(screen.getByRole("button", { name: "Add file" })).toBeVisible();
  expect(screen.queryByText("Queued")).toBeNull();
});

test("a job started after a jobs read began is not called finished by that read", async () => {
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => { answer = resolve; });
  server.use(http.get("/api/audio/downloads", async () => { await answered; return json({ jobs: [] }); }));
  await renderTree();
  publish("DownloadJobState", { jobId: "fresh", state: "queued" });
  answer();
  await waitFor(() => expect(fileReads).toBeGreaterThan(0));
  await act(async () => { await answered; });
  expect(screen.getByText("Queued")).toBeVisible();
  expect(screen.queryByText("Finished while disconnected")).toBeNull();
});

test("a job that finished before the first connection is marked once the socket connects", async () => {
  jobs = [{ jobId: "run", folderId: 3, state: "running", index: 0, total: 1 }];
  await renderTree();
  expect(await screen.findByText("Downloading 0 of 1")).toBeVisible();
  jobs = [];
  fakeSocket("/download").serverConnect();
  expect(await screen.findByText("Finished while disconnected")).toBeVisible();
});

/** Hold every jobs read until the test answers it. `gates[n]` answers the n-th read. */
function holdJobReads() {
  const gates: ((answer: DownloadJobDTO[]) => void)[] = [];
  server.use(http.get("/api/audio/downloads", async () => {
    const answer = await new Promise<DownloadJobDTO[]>((resolve) => { gates.push(resolve); });
    return json({ jobs: answer });
  }));
  return gates;
}

/** Wait until the n-th jobs read has been answered and the hook has handled it. */
async function settleRead(n: number) {
  await act(async () => { await Promise.allSettled([tracked.reads[n]]); });
}

const listedOnce = (index: number): DownloadJobDTO => ({ jobId: "old", folderId: 3, state: "running", index, total: 1 });

test("mount and connect reads that overlap answer in order: the job is found, then marked finished", async () => {
  const gates = holdJobReads();
  await renderTree();
  const socket = fakeSocket("/download");
  socket.serverConnect();
  await waitFor(() => expect(gates).toHaveLength(2));
  const readsBefore = fileReads;

  gates[0]([listedOnce(0)]);
  await settleRead(0);
  expect(screen.getByText("Downloading 0 of 1")).toBeVisible();
  gates[1]([]);
  await settleRead(1);
  expect(screen.getByText("Finished while disconnected")).toBeVisible();
  expect(screen.queryByText("Downloading 0 of 1")).toBeNull();
  await waitFor(() => expect(fileReads).toBe(readsBefore + 1));
});

test("mount and connect reads that overlap answer reversed: the older answer is dropped", async () => {
  const gates = holdJobReads();
  await renderTree();
  fakeSocket("/download").serverConnect();
  await waitFor(() => expect(gates).toHaveLength(2));
  const readsBefore = fileReads;

  gates[1]([]);
  await settleRead(1);
  gates[0]([listedOnce(0)]);
  await settleRead(0);
  expect(screen.queryByText("Downloading 0 of 1")).toBeNull();
  expect(screen.queryByText("Finished while disconnected")).toBeNull();
  expect(fileReads).toBe(readsBefore);
});

const fileDto = (id: number, name: string): AudioFileDTO => ({
  id, type: "audio", name, audioType: "ambience", duration: 60, path: `audio/ambience/${name}.mp3`,
  folderId: 3, position: id, addedAt: now,
});

/** A playlist of four at 0 whose first file (Rain) was saved while the socket was down. */
async function missedRainWhileAway() {
  const user = userEvent.setup();
  await renderTree();
  const socket = fakeSocket("/download");
  socket.serverConnect();
  publish("DownloadJobState", { jobId: "list", state: "running" });
  publish("DownloadMetadata", { jobId: "list", totalFiles: 4 });
  await screen.findByText("Downloading 0 of 4");
  socket.serverDisconnect();
  const rain = fileDto(11, "Rain");
  const fog = fileDto(12, "Fog");
  serverFiles = [rain, fog];
  const gates = holdJobReads();
  const readsBefore = fileReads;
  socket.serverConnect();
  await waitFor(() => expect(gates).toHaveLength(1));
  const readIndex = tracked.reads.length - 1;
  return { user, gates, fog, readsBefore, readIndex };
}

async function expectBothFiles(user: ReturnType<typeof userEvent.setup>) {
  await user.click(row("ambience"));
  await user.click(await screen.findByRole("treeitem", { name: "Weather" }));
  expect(await screen.findByText("Rain")).toBeVisible();
  expect(screen.getByText("Fog")).toBeVisible();
}

test("a file missed while away appears when the snapshot arrives before the next socket file", async () => {
  const { user, gates, fog, readsBefore, readIndex } = await missedRainWhileAway();
  gates[0]([{ jobId: "list", folderId: 3, state: "running", index: 1, total: 4 }]);
  await settleRead(readIndex);
  await waitFor(() => expect(fileReads).toBe(readsBefore + 1));
  publish("DownloadProgress", { jobId: "list", fileIndex: 2, totalFiles: 4, file: fog });
  expect(await screen.findByText("Downloading 2 of 4")).toBeVisible();
  await expectBothFiles(user);
  expect(fileReads).toBe(readsBefore + 1);
});

test("a file missed while away appears when the next socket file beats the snapshot", async () => {
  const { user, gates, fog, readsBefore, readIndex } = await missedRainWhileAway();
  publish("DownloadProgress", { jobId: "list", fileIndex: 2, totalFiles: 4, file: fog });
  await waitFor(() => expect(fileReads).toBe(readsBefore + 1));
  gates[0]([{ jobId: "list", folderId: 3, state: "running", index: 1, total: 4 }]);
  await settleRead(readIndex);
  expect(screen.getByText("Downloading 2 of 4")).toBeVisible();
  await expectBothFiles(user);
  expect(fileReads).toBe(readsBefore + 1);
});

test("a failed jobs read is tried again without another disconnect", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  let reads = 0;
  server.use(http.get("/api/audio/downloads", () => {
    if (++reads === 1) return new Response("down", { status: 500 });
    return json({ jobs: [{ jobId: "run", folderId: 3, state: "running", index: 1, total: 2 }] });
  }));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  renderWithProviders(<FolderTree />, { user: testUser() });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  vi.useRealTimers();
  expect(await screen.findByText("Downloading 1 of 2")).toBeVisible();
  expect(reads).toBe(2);
});

test("progress made while away reloads the library once", async () => {
  await renderTree();
  const socket = fakeSocket("/download");
  socket.serverConnect();
  publish("DownloadJobState", { jobId: "list", state: "running" });
  publish("DownloadMetadata", { jobId: "list", totalFiles: 4 });
  await screen.findByText("Downloading 0 of 4");
  const readsBefore = fileReads;
  jobs = [{ jobId: "list", folderId: 3, state: "running", index: 1, total: 4 }];
  socket.serverDisconnect();
  socket.serverConnect();
  expect(await screen.findByText("Downloading 1 of 4")).toBeVisible();
  await waitFor(() => expect(fileReads).toBe(readsBefore + 1));
});

test("a playlist found with finished items on load reloads the library", async () => {
  jobs = [{ jobId: "list", folderId: 3, state: "running", index: 2, total: 4 }];
  await renderTree();
  await screen.findByText("Downloading 2 of 4");
  await waitFor(() => expect(fileReads).toBeGreaterThan(1));
});

test("retrying one failed item keeps a failure that arrived while the request was out", async () => {
  const user = userEvent.setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  server.use(http.post("/api/audio/files/download-urls", async () => {
    await gate;
    return json({ jobIds: ["solo"], failed: [] }, 202);
  }));
  await renderTree();
  publish("DownloadMetadata", { jobId: "list", folderId: 2, totalFiles: 3 });
  publish("DownloadItemError", { jobId: "list", folderId: 2, fileIndex: 1, totalFiles: 3, title: "Song A",
    url: "https://example.com/a", errorMessage: "A failed" });
  await user.click(await screen.findByRole("button", { name: "Show details" }));
  await user.click(screen.getByRole("button", { name: "Retry this file" }));
  publish("DownloadItemError", { jobId: "list", folderId: 2, fileIndex: 2, totalFiles: 3, title: "Song B",
    url: "https://example.com/b", errorMessage: "B failed" });
  release();
  await waitFor(() => expect(screen.queryByText("Song A")).toBeNull());
  expect(screen.getByText("Song B")).toBeVisible();
  expect(screen.getByRole("button", { name: "Retry this file" })).toBeVisible();
});

test("a slow start answer does not recreate a job that already ended and cleared", async () => {
  const user = userEvent.setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  server.use(http.post("/api/audio/files/download-urls", async () => {
    await gate;
    return json({ jobIds: ["fast"], failed: [] }, 202);
  }));
  await renderTree();
  await startUrlDownload(user);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  publish("DownloadJobState", { jobId: "fast", folderId: 2, state: "running" });
  publish("DownloadComplete", { jobId: "fast", folderId: 2 });
  act(() => { vi.advanceTimersByTime(DOWNLOAD_CLEAR_MS); });
  expect(screen.queryByText("Download complete")).toBeNull();
  vi.useRealTimers();
  release();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByText("Queued")).toBeNull();
  const ambience = await screen.findByRole("treeitem", { name: "ambience" });
  expect(within(ambience).queryByRole("img", { name: /^Download / })).toBeNull();
});

test("an early failure that is still visible keeps its request so Retry works", async () => {
  const user = userEvent.setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  server.use(http.post("/api/audio/files/download-urls", async ({ request }) => {
    posts.push(await request.json() as (typeof posts)[number]);
    await gate;
    return json({ jobIds: ["early"], failed: [] }, 202);
  }));
  await renderTree();
  await startUrlDownload(user);
  publish("DownloadJobError", { jobId: "early", folderId: 2, errorMessage: "HTTP 404" });
  release();
  await user.click(await screen.findByRole("button", { name: "Retry" }));
  await waitFor(() => expect(posts).toHaveLength(2));
});

test("a failure below wins over a running job on a collapsed folder", async () => {
  await renderTree();
  publish("DownloadJobState", { jobId: "own", folderId: 2, state: "running" });
  publish("DownloadJobError", { jobId: "deep", folderId: 3, errorMessage: "No route" });
  expect(markerOf("ambience")).toHaveAccessibleName("Download failed");
});
