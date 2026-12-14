import { http } from "msw";
import { expect, test } from "vitest";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { getDownloadJobs } from "./fileApi.js";

test("a jobs answer without a jobs list is a failed read", async () => {
  server.use(http.get("/api/audio/downloads", () => json([])));
  await expect(getDownloadJobs()).rejects.toThrow("Failed to read the download jobs");
});

test("a jobs answer returns its jobs", async () => {
  server.use(http.get("/api/audio/downloads", () => json({ jobs: [] })));
  await expect(getDownloadJobs()).resolves.toEqual([]);
});
