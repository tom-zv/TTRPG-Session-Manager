import { act } from "@testing-library/react";
import { http } from "msw";
import { expect, test } from "vitest";
import type { AudioFileDTO } from "shared/DTO/audio/files.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders } from "src/test/render.js";
import { useUpdateFile } from "./useFileMutations.js";
import { soundLibraryKeys } from "./useSoundLibrary.js";

test("clearing a file URL removes it from the library used by the next edit", async () => {
  const file: AudioFileDTO = {
    id: 101, type: "audio", name: "Storm", audioType: "ambience", folderId: 2,
    path: "audio/ambience/Storm.mp3", duration: 90, addedAt: "2026-01-01T00:00:00.000Z",
  };
  server.use(http.put("/api/audio/files/101", () => json(file)));
  const { result, queryClient } = renderHookWithProviders(useUpdateFile);
  const key = soundLibraryKeys.files();
  queryClient.setQueryData(key, [{ ...file, url: "https://example.com/storm" }]);

  await act(async () => {
    await result.current.mutateAsync({ id: file.id, url: "" });
  });

  const cached = queryClient.getQueryData<AudioFileDTO[]>(key);
  expect(cached).toMatchObject([{ id: file.id, path: file.path }]);
  expect(cached?.[0].url).toBeUndefined();
});
