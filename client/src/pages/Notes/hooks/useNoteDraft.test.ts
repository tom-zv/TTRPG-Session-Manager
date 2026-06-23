import { act } from "@testing-library/react";
import { expect, test } from "vitest";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { renderHookWithProviders } from "src/test/render.js";
import { useNoteDraft } from "./useNoteDraft.js";

const loaded: NoteDTO = { path: "Session.md", content: "Loaded text.\n", hash: "hash-1" };
const refetched: NoteDTO = { path: "Session.md", content: "Written in Obsidian.\n", hash: "hash-2" };

test("A refetch that brings other text does not replace a draft that has changes, but does replace an untouched one.", () => {
  let note = loaded;
  const { result, rerender } = renderHookWithProviders(() => useNoteDraft(note));
  const refetch = (next: NoteDTO) => {
    note = next;
    rerender();
  };

  refetch(refetched);
  expect(result.current).toMatchObject({ draft: refetched.content, baseHash: "hash-2", isDirty: false });

  act(() => result.current.setDraft("My own words.\n"));
  refetch({ ...loaded, content: "Written again.\n", hash: "hash-3" });
  expect(result.current).toMatchObject({ draft: "My own words.\n", baseHash: "hash-2", isDirty: true });
});
