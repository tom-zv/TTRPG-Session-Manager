import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { expect, test } from "vitest";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders } from "src/test/render.js";
import { NOTE_KEYS } from "./keys.js";
import { isNoteChangedError, useCreateNote, useNoteReferences, useNoteSearch, useNoteTree, useOpenNote, useRefreshNotes, useReloadNote, useSaveNote } from "./useNoteQueries.js";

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

/** Reads and saves that answer when told to, each read with the file as it was when it was asked for. */
function slowVault() {
  let file = before;
  const reads: (() => void)[] = [];
  const writes: (() => void)[] = [];
  server.use(
    http.get("/api/notes/note", async () => {
      const read = file;
      await new Promise<void>(resolve => { reads.push(resolve); });
      return json(read);
    }),
    http.put("/api/notes/note", async () => {
      await new Promise<void>(resolve => { writes.push(resolve); });
      file = after;
      return json(after);
    }),
  );
  return { reads, writes };
}

test("A read begun while a save is under way does not put the older text back", async () => {
  const { reads, writes } = slowVault();
  const { result, queryClient } = renderHookWithProviders(() => ({ save: useSaveNote(), open: useOpenNote() }));
  queryClient.setQueryData(NOTE_KEYS.note(PATH), before);
  const saved = result.current.save.mutateAsync(draft);
  await waitFor(() => expect(writes).toHaveLength(1));
  const opened = result.current.open(PATH);
  await waitFor(() => expect(reads).toHaveLength(1));
  writes[0]!();
  await act(() => saved);
  reads[0]!();
  await act(async () => { await opened; });
  expect(queryClient.getQueryData(NOTE_KEYS.note(PATH))).toEqual(after);
});

test("A read begun before a save and answered after it gives the text of the save", async () => {
  const { reads, writes } = slowVault();
  const { result, queryClient } = renderHookWithProviders(() => ({ save: useSaveNote(), reload: useReloadNote() }));
  queryClient.setQueryData(NOTE_KEYS.note(PATH), before);
  const reloaded = result.current.reload(PATH);
  await waitFor(() => expect(reads).toHaveLength(1));
  const saved = result.current.save.mutateAsync(draft);
  await waitFor(() => expect(writes).toHaveLength(1));
  writes[0]!();
  await act(() => saved);
  reads[0]!();
  await waitFor(() => expect(reads).toHaveLength(2));
  reads[1]!();
  expect(await reloaded).toEqual(after);
  expect(queryClient.getQueryData(NOTE_KEYS.note(PATH))).toEqual(after);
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

  await act(() => result.current.mutateAsync({ path: created.path, vaultId: "v" }));

  expect(sent).toEqual({ contentType: "application/json", body: { path: created.path, vaultId: "v" } });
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

  act(() => result.current.mutate({ path: "Overview.md", vaultId: "v" }));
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

const emptyResults = { hits: [], truncated: false, skipped: 0 };
const bodyMatch = { ...emptyResults, hits: [{ path: PATH, line: 1, excerpt: "# Before" }] };
const tree = { configured: true, vaultId: "v", notes: [{ path: PATH }], assets: [], truncated: false };

test("Saving away a body match removes it from open Find without rereading the tree or other notes.", async () => {
  let saved = false;
  let treeReads = 0;
  const searches: string[] = [];
  server.use(
    http.get("/api/notes/tree", () => {
      treeReads++;
      return json(tree);
    }),
    http.get("/api/notes/search", ({ request }) => {
      searches.push(new URL(request.url).searchParams.get("q")!);
      return json(saved ? emptyResults : bodyMatch);
    }),
    http.put("/api/notes/note", () => {
      saved = true;
      return json(after);
    }),
  );
  const { result, queryClient } = renderHookWithProviders(() => ({
    search: useNoteSearch("Before", { enabled: true }),
    disabled: useNoteSearch("hidden", { enabled: false }),
    tree: useNoteTree({ enabled: true }),
    save: useSaveNote(),
  }));
  const other = { ...before, path: "Other.md" };
  queryClient.setQueryData(NOTE_KEYS.note(other.path), other);
  queryClient.setQueryData(NOTE_KEYS.search("After"), emptyResults);
  await waitFor(() => {
    expect(result.current.search.data).toEqual(bodyMatch);
    expect(result.current.tree.data).toEqual(tree);
  });

  await act(() => result.current.save.mutateAsync(draft));

  await waitFor(() => expect(result.current.search.data).toEqual(emptyResults));
  expect(searches).toEqual(["Before", "Before"]);
  expect(queryClient.getQueryState(NOTE_KEYS.search("After"))?.isInvalidated).toBe(true);
  expect(queryClient.getQueryState(NOTE_KEYS.note(other.path))?.isInvalidated).toBe(false);
  expect(queryClient.getQueryData(NOTE_KEYS.note(other.path))).toEqual(other);
  expect(treeReads).toBe(1);
});

test("An initial Find response still pending at save cannot restore the old match.", async () => {
  const release = Promise.withResolvers<void>();
  let initial: AbortSignal | undefined;
  server.use(
    http.get("/api/notes/search", async ({ request }) => {
      if (initial) return json(emptyResults);
      initial = request.signal;
      await release.promise;
      return json(bodyMatch);
    }),
    http.put("/api/notes/note", () => json(after)),
  );
  const { result } = renderHookWithProviders(() => ({
    search: useNoteSearch("Before", { enabled: true }),
    save: useSaveNote(),
  }));
  try {
    await waitFor(() => expect(initial).toBeDefined());
    await act(() => result.current.save.mutateAsync(draft));
    await waitFor(() => expect(result.current.search.data).toEqual(emptyResults));
    expect(initial?.aborted).toBe(true);
  } finally {
    await act(async () => { release.resolve(); });
  }
  expect(result.current.search.data).toEqual(emptyResults);
});

test("Creating an empty note adds its matching title to open Find and the tree.", async () => {
  const created = { path: "Prep/Finals.md", content: "", hash: "e".repeat(64) };
  const hit = { path: created.path, line: 1, excerpt: "Finals" };
  let exists = false;
  server.use(
    http.get("/api/notes/search", () => json({ ...emptyResults, hits: exists ? [hit] : [] })),
    http.get("/api/notes/tree", () => json({ ...tree, notes: exists ? [...tree.notes, { path: created.path }] : tree.notes })),
    http.post("/api/notes/note", () => {
      exists = true;
      return json(created, 201);
    }),
  );
  const { result, queryClient } = renderHookWithProviders(() => ({
    search: useNoteSearch("Finals", { enabled: true }),
    tree: useNoteTree({ enabled: true }),
    create: useCreateNote(),
  }));
  await waitFor(() => {
    expect(result.current.search.data).toEqual(emptyResults);
    expect(result.current.tree.data).toEqual(tree);
  });

  await act(() => result.current.create.mutateAsync({ path: created.path, vaultId: "v" }));

  expect(queryClient.getQueryData(NOTE_KEYS.note(created.path))).toEqual(created);
  await waitFor(() => {
    expect(result.current.search.data?.hits).toEqual([hit]);
    expect(result.current.tree.data?.notes).toContainEqual({ path: created.path });
  });
});

test("Conflicting saves and duplicate creates leave Find untouched and return the original errors once.", async () => {
  const requests: string[] = [];
  server.use(
    http.get("/api/notes/search", () => {
      requests.push("search");
      return json(bodyMatch);
    }),
    http.put("/api/notes/note", () => {
      requests.push("save");
      return apiError(412, "Changed");
    }),
    http.post("/api/notes/note", () => {
      requests.push("create");
      return apiError(409, "Duplicate");
    }),
  );
  const { result } = renderHookWithProviders(() => ({
    search: useNoteSearch("Before", { enabled: true }),
    save: useSaveNote(),
    create: useCreateNote(),
  }));
  await waitFor(() => expect(result.current.search.data).toEqual(bodyMatch));

  await act(async () => {
    await expect(result.current.save.mutateAsync(draft)).rejects.toMatchObject({ status: 412, message: "Changed" });
    await expect(result.current.create.mutateAsync({ path: PATH, vaultId: "v" })).rejects.toMatchObject({ status: 409, message: "Duplicate" });
  });

  expect(result.current.search.data).toEqual(bodyMatch);
  expect(requests).toEqual(["search", "save", "create"]);
});

test("Refresh shows the new vault even when a scan is still reading the old tree.", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const next = { ...tree, vaultId: "other", notes: [{ path: "Dungeon.md" }] };
  let vault = tree;
  server.use(http.get("/api/notes/tree", () => json(tree)));
  const { result } = renderHookWithProviders(() => ({
    tree: useNoteTree({ enabled: true }),
    refresh: useRefreshNotes(),
  }));
  await waitFor(() => expect(result.current.tree.data).toEqual(tree));

  server.use(http.get("/api/notes/tree", async () => {
    const snapshot = vault;
    if (snapshot === tree) {
      started.resolve();
      await release.promise;
    }
    return json(snapshot);
  }));
  act(() => void result.current.tree.refetch());
  await started.promise;
  vault = next;
  await act(async () => {
    const refreshed = result.current.refresh();
    release.resolve();
    await refreshed;
  });
  await waitFor(() => expect(result.current.tree.data).toEqual(next));
});

test("A link check still running at a save or a Refresh is cancelled and run again, so it cannot put back the old links.", async () => {
  const release = Promise.withResolvers<void>();
  const signals: AbortSignal[] = [];
  const answer = (skippedNotes: number) => ({ vaultId: "v", references: [], unsupported: [], complete: true, omittedNotes: 0, unlistedFolders: 0, skippedNotes });
  let held = 0;
  server.use(
    http.get("/api/notes/references", async ({ request }) => {
      signals.push(request.signal);
      // The first read of each round hangs, as a slow one that started before the change would.
      if (signals.length === 1 || signals.length === 3) {
        held++;
        await release.promise;
        return json(answer(99));
      }
      return json(answer(signals.length));
    }),
    http.put("/api/notes/note", () => json(after)),
    http.get("/api/notes/tree", () => json(tree)),
  );
  const { result } = renderHookWithProviders(() => ({
    references: useNoteReferences("v", { enabled: true }),
    save: useSaveNote(),
    refresh: useRefreshNotes(),
  }));
  try {
    await waitFor(() => expect(held).toBe(1));
    await act(() => result.current.save.mutateAsync(draft));
    await waitFor(() => expect(result.current.references.data?.skippedNotes).toBe(2));
    expect(signals[0]?.aborted).toBe(true);

    act(() => void result.current.references.refetch());
    await waitFor(() => expect(held).toBe(2));
    await act(() => result.current.refresh());
    await waitFor(() => expect(result.current.references.data?.skippedNotes).toBe(4));
    expect(signals[2]?.aborted).toBe(true);
  } finally {
    await act(async () => { release.resolve(); });
  }
  expect(result.current.references.data?.skippedNotes).toBe(4);
});
