import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import type { downloadWorkerMessage } from "../../src/services/fileDownload/types.js";

/** The worker's library root: a private temp dir, passed to it as TTRPG_PUBLIC_DIR. */
export let publicDir: string;
/** The worker's target folder, `publicDir/audio/worker-test-…`. */
export let directory: string;
/**
 * A library root the test process itself is configured with. Workers inherit the caller's
 * environment unless told otherwise, so without the override below they would write here.
 */
let sentinelRoot: string;
let originalOverride: string | undefined;

async function listTree(root: string): Promise<string[]> {
  const entries = await fs.readdir(root, { recursive: true });
  return entries.map(String).sort();
}

beforeEach(async () => {
  publicDir = await fs.mkdtemp(path.join(tmpdir(), "ttrpg-worker-public-"));
  await fs.mkdir(path.join(publicDir, "audio"));
  directory = await fs.mkdtemp(path.join(publicDir, "audio", "worker-test-"));

  sentinelRoot = await fs.mkdtemp(path.join(tmpdir(), "ttrpg-worker-sentinel-"));
  await fs.mkdir(path.join(sentinelRoot, "audio", "upload"), { recursive: true });
  await fs.writeFile(path.join(sentinelRoot, "audio", "upload", "keep.mp3"), "sentinel");
  originalOverride = process.env.TTRPG_PUBLIC_DIR;
  process.env.TTRPG_PUBLIC_DIR = sentinelRoot;
});

afterEach(async () => {
  if (originalOverride === undefined) delete process.env.TTRPG_PUBLIC_DIR;
  else process.env.TTRPG_PUBLIC_DIR = originalOverride;
  try {
    expect(await listTree(sentinelRoot)).toEqual(["audio", "audio/upload", "audio/upload/keep.mp3"]);
  } finally {
    // Only the roots this helper created.
    await fs.rm(sentinelRoot, { recursive: true, force: true });
    await fs.rm(publicDir, { recursive: true, force: true });
  }
});

export async function runWorker(options: { compiled?: boolean; playlist?: boolean; invalidFolder?: boolean } = {}) {
  const harness = new URL("./downloadWorkerHarness.mjs", import.meta.url);
  const worker = new Worker(options.compiled ? harness :
    new URL("../../src/services/fileDownload/downloadWorker.resolver.js", import.meta.url), {
    ...(options.compiled ? { execArgv: [] } : {}),
    // Set before the worker's imports run, so its serverConfig resolves the private root.
    env: { ...process.env, TTRPG_PUBLIC_DIR: publicDir },
    workerData: {
      scriptPath: fileURLToPath(harness),
      jobId: "test-job",
      folderName: path.basename(directory),
      fileData: {
        name: "Worker Track",
        // Omitting folder_id exercises the worker's own upload-folder fallback.
        url: options.playlist ? "https://www.youtube.com/playlist?list=123" : "https://example.com/audio.mp3",
      },
      ...options,
    },
  });
  const messages: downloadWorkerMessage[] = [];
  worker.on("message", (message) => messages.push(message));
  return new Promise<downloadWorkerMessage[]>((resolve, reject) => {
    const timeout = setTimeout(() => {
      void worker.terminate();
      reject(new Error("Download worker did not exit after finishing"));
    }, 10000);
    worker.on("error", reject);
    worker.on("exit", (code) => {
      clearTimeout(timeout);
      if (code !== 0) reject(new Error("Worker exited with code " + code));
      else resolve(messages);
    });
  });
}
