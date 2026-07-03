import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { expect, test } from "vitest";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders } from "src/test/render.js";
import { NOTE_KEYS } from "./keys.js";
import { isNoteChangedError, useCreateNote, useNoteSearch, useSaveNote } from "./useNoteQueries.js";

const PATH = "Campaign/Session 1.md";
const before: NoteDTO = { path: PATH, content: "# Before\n", hash: "a".repeat(64) };
const after: NoteDTO = { path: PATH, content: "# After\r\n", hash: "b".repeat(64) };
const draft = { path: PATH, content: after.content, baseHash: before.hash };

test("a successful save puts the returned note, with its new hash, in the cache for that path", async () => {
  let sent: { path: string | null; headers: Record<string, string | null>; body: string } | undefined;
  server.use(
    http.put("/api/notes/note", async ({ request }) => {
      sent = {
        path: new URL(request.url).searchParams.get("path"),
        headers: {
          authorization: request.headers.get("authorization"),
          contentType: request.headers.get("content-type"),
          ifMatch: request.headers.get("if-match"),
        },
        body: await request.text(),
      };
      return json(after);
    }),
  );
  const { result, queryClient } = renderHookWithProviders(() => useSaveNote(), { sessionToken: "gm-token" });
  queryClient.setQueryData(NOTE_KEYS.note(PATH), before);

  await act(() => result.current.mutateAsync(draft));

  expect(queryClient.getQueryData(NOTE_KEYS.note(PATH))).toEqual(after);
  expect(sent).toEqual({
    path: PATH,
    headers: {
      authorization: "Bearer gm-token",
      contentType: "text/markdown; charset=utf-8",
      ifMatch: `"${before.hash}"`,
    },
    body: after.content,
  });
});

test('a save that the server answers with 412 is recognised as "the note changed"', async () => {
  let status = 412;
  server.use(http.put("/api/notes/note", () => apiError(status, "The server's reason")));
  const { result, queryClient } = renderHookWithProviders(() => useSaveNote());
  queryClient.setQueryData(NOTE_KEYS.note(PATH), before);

  act(() => result.current.mutate(draft));
  await waitFor(() => expect(result.current.isError).toBe(true));

  expect(isNoteChangedError(result.current.error)).toBe(true);
  expect(result.current.error?.message).toBe("The server's reason");
  expect(queryClient.getQueryData(NOTE_KEYS.note(PATH))).toEqual(before);

  // Another refusal, such as a note renamed in Obsidian, is not a conflict.
  status = 404;
  act(() => result.current.mutate(draft));
  await waitFor(() => expect(result.current.error).toMatchObject({ status: 404 }));

  expect(isNoteChangedError(result.current.error)).toBe(false);
});

test("A created note is cached under its path straight away and the tree is marked for a new read.", async () => {
  const created: NoteDTO = { path: "Prep/Finals.md", content: "", hash: "e".repeat(64) };
  let sent: unknown;
  server.use(http.post("/api/notes/note", async ({ request }) => {
    sent = { contentType: request.headers.get("content-type"), body: await request.json() };
    return json(created, 201);
  }));
  const { result, queryClient } = renderHookWithProviders(() => useCreateNote());
  queryClient.setQueryData(NOTE_KEYS.tree(), { configured: true, vaultId: "v", notes: [], assets: [], truncated: false });

  await act(() => result.current.mutateAsync(created.path));

  expect(sent).toEqual({ contentType: "application/json", body: { path: created.path } });
  expect(queryClient.getQueryData(NOTE_KEYS.note(created.path))).toEqual(created);
  expect(queryClient.getQueryState(NOTE_KEYS.tree())?.isInvalidated).toBe(true);
});

test("A refused create is not retried and caches nothing.", async () => {
  let posts = 0;
  server.use(http.post("/api/notes/note", () => {
    posts += 1;
    return apiError(409, "Note already exists");
  }));
  const { result, queryClient } = renderHookWithProviders(() => useCreateNote());

  act(() => result.current.mutate("Overview.md"));
  await waitFor(() => expect(result.current.isError).toBe(true));

  expect(result.current.error).toMatchObject({ status: 409, message: "Note already exists" });
  expect(posts).toBe(1);
  expect(queryClient.getQueryData(NOTE_KEYS.note("Overview.md"))).toBeUndefined();
});

test("Search sends the trimmed query only when it is 2 to 200 characters long.", async () => {
  const queries: string[] = [];
  server.use(http.get("/api/notes/search", ({ request }) => {
    queries.push(new URL(request.url).searchParams.get("q")!);
    return json({ hits: [], truncated: false, skipped: 0 });
  }));
  const { result, rerender } = renderHookWithProviders(
    ({ text }: { text: string }) => useNoteSearch(text, { enabled: true }),
    { initialProps: { text: "" } },
  );
  for (const text of ["", "   ", " a ", "x".repeat(201)]) {
    rerender({ text });
    expect(result.current.fetchStatus).toBe("idle");
  }
  rerender({ text: "  the referee " });
  await waitFor(() => expect(result.current.data).toEqual({ hits: [], truncated: false, skipped: 0 }));

  expect(queries).toEqual(["the referee"]);
});
