import { expect, test } from "vitest";
import { resolveAudioSource } from "./pathResolvers.js";

test("Stored file names are URL segments even with fragment and query delimiters", async () => {
  expect(await resolveAudioSource({ path: "audio/sfx/Battle #2.mp3" })).toBe("/audio/sfx/Battle%20%232.mp3");
  expect(await resolveAudioSource({ path: "audio\\Who?\\100%.mp3" })).toBe("/audio/Who%3F/100%25.mp3");
});
