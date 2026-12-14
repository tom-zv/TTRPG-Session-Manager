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
import type { DownloadJobDTO } from "shared/DTO/audio/files.js";
import type { DownloadEventType } from "shared/DTO/downloadEvents.js";
import type { Folder } from "../types.js";
import { DOWNLOAD_CLEAR_MS } from "../hooks/useDownloadProgress.js";
import FolderTree from "./FolderTree.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const folders: Folder[] = [
  { id: 1, name: "audio", type: "root", parentId: null },
  { id: 2, name: "ambience", type: "ambience", parentId: 1 },
  { id: 3, name: "Weather", type: "ambience", parentId: 2 },
];

let jobs: DownloadJobDTO[];
let fileReads: number;
let posts: { files: { name: string; url: string; folder_id: number }[] }[];
let nextJob: number;
let startFailure: string | null;

beforeEach(() => {
  installLayoutApis();
  resetFakeSockets();
  jobs = [];
  fileReads = 0;
  posts = [];
  nextJob = 0;
  startFailure = null;
  server.use(
    http.get("/api/audio/files", () => { fileReads++; return json([]); }),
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
