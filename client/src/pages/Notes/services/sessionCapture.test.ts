import { expect, test } from "vitest";
import { createNoteTabSessions, startNoteEdit, withText } from "./noteTabSession.js";
import { findOpenEdit } from "./sessionCapture.js";

const note = { path: "Session 3.md", content: "Text\n", hash: "h" };
const target = { path: note.path, vaultId: "v" };

function tabs(...drafts: string[]) {
  const store = createNoteTabSessions();
  const sessions = new Map(drafts.map((_, index) => [String(index), store.create(String(index))]));
  store.commitSessions(sessions);
  drafts.forEach((draft, index) => {
    const edit = startNoteEdit(note, "v");
    sessions.get(String(index))!.updateEdit(withText(edit, draft));
  });
  return [...sessions.values()];
}

test("Two tabs with different drafts of the note are refused, and of a draft beside a clean edit the draft is taken", () => {
  expect(findOpenEdit(tabs("One\n", "Two\n"), target, null).kind).toBe("refused");
  const [clean, draft] = tabs("Text\n", "Two\n");
  expect(findOpenEdit([clean!, draft!], target, null)).toEqual({ kind: "one", session: draft });
});

test("A draft that stayed under the name the note had before is refused rather than passed by", () => {
  const moved = (path: string) => (path === note.path ? "Played.md" : path);
  expect(findOpenEdit(tabs("One\n"), { path: "Played.md", vaultId: "v" }, moved).kind).toBe("refused");
});

test("A note of the same name in another vault is not the one being edited", () => {
  expect(findOpenEdit(tabs("One\n"), { ...target, vaultId: "other" }, null).kind).toBe("none");
});
