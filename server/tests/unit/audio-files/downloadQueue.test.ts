import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { beforeEach, test, vi } from "vitest";

class FakeWorker extends EventEmitter {
  static created: FakeWorker[] = [];
  static failNext = false;
  constructor(_path: URL, public options: { workerData: { jobId: string } }) {
    super();
    if (FakeWorker.failNext) {
      FakeWorker.failNext = false;
      throw new Error("spawn failed");
    }
    FakeWorker.created.push(this);
  }
  get jobId() { return this.options.workerData.jobId; }
  /** The real worker posts one terminal message, then its thread exits. */
  finish(message: object) {
    this.emit("message", message);
    this.emit("exit", 0);
  }
}

const emitted: { type: string; jobId: string; extra?: unknown }[] = [];
const record = (type: string) => (jobId: string, ...rest: unknown[]) => { emitted.push({ type, jobId, extra: rest }); };

vi.mock("worker_threads", () => ({ Worker: FakeWorker }));
vi.mock("../../../src/socket/namespaces/download/audio.js", () => ({
  emitAudioDownloadProgress: (jobId: string) => record("progress")(jobId),
  emitAudioDownloadFailed: record("failed"),
  emitAudioDownloadItemFailed: record("item-failed"),
  emitAudioDownloadComplete: record("complete"),
  emitAudioDownloadMetadata: record("metadata"),
  emitAudioDownloadJobState: record("state"),
}));

type Queue = typeof import("../../../src/services/fileDownload/fileDownload.js");
let queue: Queue;

beforeEach(async () => {
  FakeWorker.created = [];
  FakeWorker.failNext = false;
  emitted.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.resetModules();
  queue = await import("../../../src/services/fileDownload/fileDownload.js");
});

const request = (folder_id = 5) => ({ name: "", url: "https://example.com/a.mp3", folder_id });
const terminals = (jobId: string) => emitted.filter((event) =>
  event.jobId === jobId && (event.type === "complete" || event.type === "failed"));

test("five jobs start two workers, and the next starts in order when one ends", async () => {
  const ids: string[] = [];
  for (let n = 0; n < 5; n++) ids.push(await queue.downloadAudioFile(request()));
  assert.equal(FakeWorker.created.length, 2);
  assert.deepEqual(queue.listDownloadJobs().map((job) => job.state),
    ["running", "running", "queued", "queued", "queued"]);

  FakeWorker.created[0].finish({ type: "complete", jobId: ids[0], file: undefined });
  assert.equal(FakeWorker.created.length, 3);
  assert.equal(FakeWorker.created[2].jobId, ids[2]);
  FakeWorker.created[1].finish({ type: "complete", jobId: ids[1], file: undefined });
  assert.equal(FakeWorker.created[3].jobId, ids[3]);
  assert.deepEqual(queue.listDownloadJobs().map((job) => job.jobId), ids.slice(2));
});

test("the jobs read lists queued and running jobs with progress, never a finished one", async () => {
  const [first, second, third] = [await queue.downloadAudioFile(request(7)),
    await queue.downloadAudioFile(request(8)), await queue.downloadAudioFile(request(9))];
  FakeWorker.created[0].emit("message", { type: "metadata", totalFiles: 12 });
  assert.deepEqual(queue.listDownloadJobs(), [
    { jobId: first, folderId: 7, state: "running", index: 0, total: 12 },
    { jobId: second, folderId: 8, state: "running", index: 0, total: 1 },
    { jobId: third, folderId: 9, state: "queued", index: 0, total: 1 },
  ]);
  FakeWorker.created[0].finish({ type: "complete", jobId: first });
  assert(!queue.listDownloadJobs().some((job) => job.jobId === first));
});

test("a job leaves the list before its terminal event is sent", async () => {
  const id = await queue.downloadAudioFile(request());
  const original = emitted.push.bind(emitted);
  let listedAtTerminal: boolean | undefined;
  emitted.push = (...items) => {
    if (items[0].type === "complete") listedAtTerminal = queue.listDownloadJobs().some((job) => job.jobId === id);
    return original(...items);
  };
  FakeWorker.created[0].finish({ type: "complete", jobId: id });
  delete (emitted as { push?: unknown }).push;
  assert.equal(listedAtTerminal, false);
});

test("every end path emits exactly one terminal event", async () => {
  const ids: string[] = [];
  for (let n = 0; n < 4; n++) ids.push(await queue.downloadAudioFile(request()));
  const [a, b] = FakeWorker.created;
  // A worker error, then its exit and a late message from the same worker.
  a.emit("message", { type: "error", jobId: ids[0], error: { message: "boom", name: "Error" } });
  a.emit("message", { type: "complete", jobId: ids[0] });
  a.emit("error", new Error("again"));
  a.emit("exit", 1);
  // A worker that exits without any terminal message.
  b.emit("exit", 3);
  // The queued jobs now run; one completes, then its worker also reports an error.
  const [c, d] = FakeWorker.created.slice(2);
  c.emit("message", { type: "complete", jobId: ids[2] });
  c.emit("message", { type: "error", jobId: ids[2], error: { message: "late", name: "Error" } });
  c.emit("exit", 0);
  d.emit("error", new Error("thread crashed"));
  d.emit("exit", 1);

  for (const id of ids) assert.equal(terminals(id).length, 1, id);
  assert.equal(terminals(ids[0])[0].type, "failed");
  assert.match(String(terminals(ids[1])[0].extra), /exited without completing \(code 3\)/);
  assert.equal(terminals(ids[2])[0].type, "complete");
  assert.deepEqual(queue.listDownloadJobs(), []);
});

test("a queued job whose worker cannot start ends with one failure and frees the queue", async () => {
  const ids: string[] = [];
  for (let n = 0; n < 4; n++) ids.push(await queue.downloadAudioFile(request()));
  FakeWorker.failNext = true; // the next start attempt, for the first queued job, throws
  FakeWorker.created[0].finish({ type: "complete", jobId: ids[0] });
  assert.equal(terminals(ids[2]).length, 1);
  assert.equal(terminals(ids[2])[0].type, "failed");
  // The queue moved on to the job behind it.
  assert.equal(FakeWorker.created.at(-1)?.jobId, ids[3]);
  assert.deepEqual(queue.listDownloadJobs().map((job) => job.jobId), [ids[1], ids[3]]);
});

test("a worker that cannot start while a slot is free throws and leaves nothing listed", async () => {
  FakeWorker.failNext = true;
  await assert.rejects(queue.downloadAudioFile(request()), /spawn failed/);
  assert.deepEqual(queue.listDownloadJobs(), []);
  assert.equal(emitted.length, 0);
  await assert.rejects(queue.downloadAudioFile({ ...request(), url: "" }), /Missing URL/);
});

test("queued and running changes are announced once each", async () => {
  const ids: string[] = [];
  for (let n = 0; n < 3; n++) ids.push(await queue.downloadAudioFile(request()));
  FakeWorker.created[0].finish({ type: "complete", jobId: ids[0] });
  const states = emitted.filter((event) => event.type === "state")
    .map((event) => `${event.jobId === ids[2] ? "third" : "other"}:${(event.extra as string[])[1]}`);
  assert.deepEqual(states.filter((state) => state.startsWith("third")), ["third:queued", "third:running"]);
});

test("the endpoint answers job ids and ties a start failure to its input position", async () => {
  vi.resetModules();
  const { downloadAudioUrls } = await import("../../../src/api/audio/files/fileController.js");
  const { getDownloadJobs } = await import("../../../src/api/audio/downloads/downloadController.js");
  FakeWorker.created = [];
  const send = () => {
    const out: { status?: number; body?: unknown } = {};
    const res = {
      status(code: number) { out.status = code; return res; },
      json(body: unknown) { out.body = body; return res; },
    };
    return { out, res: res as unknown as Parameters<typeof downloadAudioUrls>[1] };
  };
  const files = [1, 2].map((n) => ({ name: `n${n}`, url: `https://example.com/${n}.mp3`, folder_id: 5 }));
  const next = (error?: unknown) => { throw error; };
  // The first of two requested downloads cannot start its worker; the second can.
  FakeWorker.failNext = true;
  const answer = send();
  await downloadAudioUrls({ body: { files } } as Parameters<typeof downloadAudioUrls>[0], answer.res, next);
  const body = answer.out.body as { jobIds: string[]; failed: { index: number; message: string }[] };
  assert.equal(answer.out.status, 202);
  assert.equal(body.jobIds.length, 1);
  assert.deepEqual(body.failed, [{ index: 0, message: "spawn failed" }]);

  const read = send();
  getDownloadJobs({} as Parameters<typeof getDownloadJobs>[0], read.res, next);
  assert.deepEqual((read.out.body as { jobs: { jobId: string }[] }).jobs.map((job) => job.jobId), body.jobIds);
});
