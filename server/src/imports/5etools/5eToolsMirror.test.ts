import fs, { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { indexedFiles } from "src/scripts/5etools/cli.js";
import { FiveEToolsMirror } from "./5eToolsMirror.js";

const SHA = "c286d15651c5b79004496132c22164f59728480d";
const NEXT_SHA = "0123456789abcdef0123456789abcdef01234567";

describe("5etools mirror", () => {
  let cacheDir: string;
  let requests: string[];
  let commit: string;

  beforeEach(async () => {
    cacheDir = await mkdtemp(path.join(os.tmpdir(), "5etools-mirror-"));
    requests = [];
    commit = SHA;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      requests.push(url);
      if (url.includes("api.github.com")) return new Response(commit);
      const sha = url.split("/")[5];
      return new Response(JSON.stringify({ file: url.split("/data/")[1], sha }));
    }));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await rm(cacheDir, { recursive: true, force: true });
  });

  test("a branch resolves to one commit, files come from that commit and a repeat read uses the cache", async () => {
    const mirror = await FiveEToolsMirror.open({ cacheDir });
    expect(mirror.revision).toBe(SHA);

    expect(await mirror.readAll(["bestiary/index.json", "items.json"])).toEqual([
      { file: "bestiary/index.json", sha: SHA },
      { file: "items.json", sha: SHA },
    ]);
    expect(await readFile(path.join(cacheDir, SHA, "data", "items.json"), "utf8")).toContain(SHA);

    requests = [];
    const again = await FiveEToolsMirror.open({ cacheDir, ref: SHA });
    expect(await again.readJson("items.json")).toEqual({ file: "items.json", sha: SHA });
    expect(requests).toEqual([]);
  });

  test("two sources sharing a cold spell file download it once and get independent results in index order", async () => {
    const mirror = await FiveEToolsMirror.open({ cacheDir, ref: SHA });
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ A: "shared.json", B: "other.json", C: "shared.json" }));
    const files = await indexedFiles(mirror, "spells", () => true);

    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(fetch).mockImplementation(async url => {
      const file = path.basename(String(url));
      requests.push(file);
      if (requests.includes("shared.json") && requests.includes("other.json")) release();
      await ready;
      return Response.json({ file });
    });

    const results = await mirror.readAll(files.map(entry => entry.file));
    const shared = { file: "shared.json" };
    expect(results).toEqual([shared, { file: "other.json" }, shared]);
    expect(results[0]).not.toBe(results[2]);
    expect(requests.sort()).toEqual(["other.json", "shared.json"]);
    expect(mirror.downloads).toBe(3); // index and two distinct files
    expect((await fs.readdir(mirror.pathOf("spells"))).sort()).toEqual(["index.json", "other.json", "shared.json"]);
    const local = await FiveEToolsMirror.open({ dataDir: mirror.root });
    expect(await local.readJson("spells/shared.json")).toEqual(shared);
    await expect(local.readJson("missing.json")).rejects.toThrow("not available");
    expect(local.downloads).toBe(0);
  });

  test("a scoped source survives replacement while ordinary reads see the new file", async () => {
    const mirror = await FiveEToolsMirror.open({ cacheDir, ref: SHA });
    const text = ' {"nested":{"name":"Café"}}\r\n';
    vi.mocked(fetch).mockResolvedValueOnce(new Response(text));
    const [source, other] = await Promise.all([mirror.readJsonWithText("items.json"), mirror.readJson("items.json")]);
    expect(source).toEqual({ path: mirror.pathOf("items.json"), text, json: { nested: { name: "Café" } } });
    expect(other).toEqual(source.json);
    expect(other).not.toBe(source.json);

    const view = mirror.withSource(source);
    await fs.writeFile(source.path, "{");
    await expect(mirror.readJson("items.json")).rejects.toThrow(`${source.path} is not valid JSON.`);
    const [first, second] = await view.readAll(["items.json", "items.json"]);
    expect(first).toEqual(source.json);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    await fs.writeFile(source.path, "null");
    expect(await mirror.readJson("items.json")).toBeNull();
    await view.readJson("other.json");
    expect(mirror.downloads).toBe(2);
  });

  test("offline reuses the commit the branch last resolved to and fetches nothing", async () => {
    await (await FiveEToolsMirror.open({ cacheDir })).readJson("items.json");
    commit = NEXT_SHA; // upstream moved on

    requests = [];
    const offline = await FiveEToolsMirror.open({ cacheDir, offline: true });
    expect(offline.revision).toBe(SHA);
    expect(await offline.readJson("items.json")).toEqual({ file: "items.json", sha: SHA });
    await expect(offline.readJson("spells/index.json")).rejects.toThrow("offline");
    expect(requests).toEqual([]);
  });

  test.each([
    { stage: "fetch", error: "HTTP 404" },
    { stage: "validation", error: SyntaxError },
    { stage: "write", error: "disk full" },
    { stage: "rename", error: "rename failed" },
  ])("a failed $stage leaves the cache intact and allows a retry", async ({ stage, error }) => {
    const mirror = await FiveEToolsMirror.open({ cacheDir, ref: SHA });
    const cached = await mirror.readJson("other.json");
    if (stage === "fetch") vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 404 }));
    if (stage === "validation") vi.mocked(fetch).mockResolvedValueOnce(new Response("{"));
    if (stage === "write") {
      const write = fs.writeFile;
      vi.spyOn(fs, "writeFile").mockImplementationOnce(async target => {
        await write(target, "{");
        throw new Error("disk full");
      });
    }
    if (stage === "rename") vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("rename failed"));

    await expect(mirror.readJson("items.json")).rejects.toThrow(error);
    expect(mirror.downloads).toBe(1);
    expect(await fs.readdir(mirror.root)).toEqual(["other.json"]);
    expect(await mirror.readJson("other.json")).toEqual(cached);
    expect(await mirror.readJson("items.json")).toEqual({ file: "items.json", sha: SHA });
    expect(mirror.downloads).toBe(2);
  });

  test("a failed writer cannot remove another mirror's pending publication", async () => {
    const first = await FiveEToolsMirror.open({ cacheDir, ref: SHA });
    const second = await FiveEToolsMirror.open({ cacheDir, ref: SHA });
    const rename = fs.rename;
    vi.spyOn(fs, "rename").mockImplementationOnce(async (temp, destination) => {
      await expect(second.readJson("items.json")).rejects.toThrow("rename failed");
      await rename(temp, destination);
    }).mockRejectedValueOnce(new Error("rename failed"));

    const items = await first.readJson("items.json");
    expect(await second.readJson("items.json")).toEqual(items);
    expect(await fs.readdir(first.root)).toEqual(["items.json"]);
    expect([first.downloads, second.downloads]).toEqual([1, 0]);
  });

  test("reads outside the data folder are refused", async () => {
    const mirror = await FiveEToolsMirror.open({ cacheDir, ref: SHA });
    await expect(mirror.readJson("../../refs/main")).rejects.toThrow("outside the data folder");
  });
});
