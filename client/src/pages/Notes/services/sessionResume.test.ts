import { expect, test } from "vitest";
import type { NoteMoveOperationDTO, NoteOperationsDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { draftRecoveryStore } from "./draftRecovery.js";
import { createNoteTabSessions, startNoteEdit, withText } from "./noteTabSession.js";
import { resolveSessionNote, selectSessionTab } from "./sessionResume.js";
import { createInitialWorkspace, getActiveTab, openBlankTab, splitPaneWithNote } from "./workspaceState.js";

const from = "Log.md";
const to = "Moved/Log.md";
const scope = { accountId: "1", vaultId: "vault-a" };
const choice = { path: from, isElsewhere: false };
const tree = (...paths: string[]): NoteTreeDTO => ({
  configured: true, vaultId: scope.vaultId, truncated: false, notes: paths.map(path => ({ path })), assets: [],
});
const operations = (state?: NoteMoveOperationDTO["state"]): NoteOperationsDTO => ({
  vaultId: scope.vaultId, mover: "obsidian", setupProblems: [], trashProblems: [],
  operation: state ? {
    id: "move", kind: "move", state, phase: null, filesDone: 1, filesTotal: 1,
    source: from, destination: to, moves: [{ from, to }], startedAt: "", finishedAt: null,
    backupId: "b", linksChecked: 0, message: null, problems: [],
  } : null,
});

test.each([
  ["no vault", { ...tree(from), configured: false }, operations(), /connect/i],
  ["truncated", { ...tree(from), truncated: true }, operations(), /incomplete/i],
  ["another vault", tree(to), { ...operations("verified"), vaultId: "b" }, /vault changed/i],
  ["missing evidence", tree(to), operations(), /missing/i],
  ["failed move", tree(to), operations("failed"), /missing/i],
  ["running", tree(from), operations("running"), /finish/i],
  ["recovery", tree(from), operations("needs-recovery"), /finish/i],
  ["both endpoints", tree(from, to), operations("verified"), /both/i],
] as const)("The choice is refused with %s", (_, files, changes, reason) => {
  expect(() => resolveSessionNote(files, changes, choice)).toThrow(reason);
});

test("Put back resolves the new name to the original only while the new name is absent", () => {
  const moved = { ...choice, path: to };
  expect(resolveSessionNote(tree(from), operations("restored"), moved).path).toBe(from);
  expect(() => resolveSessionNote(tree(from, to), operations("restored"), moved)).toThrow(/both/i);
});

function duplicates() {
  const initial = createInitialWorkspace(from);
  const state = splitPaneWithNote(initial, initial.activePaneId, "right", from);
  const store = createNoteTabSessions();
  const ids = state.panes.map(pane => pane.activeTabId!);
  const sessions = new Map(ids.map(id => [id, store.create(id)]));
  store.commitSessions(sessions);
  function edit(index: number, text?: string, vault: string | null = scope.vaultId) {
    const editor = startNoteEdit({ path: from, content: "Start", hash: "hash" }, vault);
    sessions.get(ids[index]!)!.updateEdit(text ? withText(editor, text) : editor);
  }
  function select(target = resolveSessionNote(tree(from), operations(), choice)) {
    return getActiveTab(selectSessionTab(state, target, scope, sessions, store.getDirtyTabIds()))?.id;
  }
  return { edit, select, ids };
}

test("A clean editor beats the active reader, active breaks clean ties, and a sole draft wins", () => {
  const { ids, edit, select } = duplicates();
  expect(select()).toBe(ids[1]);
  edit(0);
  expect(select()).toBe(ids[0]);
  edit(1);
  expect(select()).toBe(ids[1]);
  edit(0, "Live");
  expect(select()).toBe(ids[0]);
});

test.each(["One", "Two"])("Two live drafts are refused even when the second also says %s", text => {
  const { edit, select } = duplicates();
  edit(0, "One");
  edit(1, text);
  expect(() => select()).toThrow(/several/i);
});

test.each([null, "other"])("An editor with vault %s cannot establish ownership", vault => {
  const { edit, select } = duplicates();
  edit(1, "Live", vault);
  expect(() => select()).toThrow(/vault/i);
});

test("A former-name draft stays for manual review, both live and recovered", () => {
  const target = resolveSessionNote(tree(to), operations("verified"), choice);
  const { edit, select } = duplicates();
  edit(0, "Live");
  expect(() => select(target)).toThrow(/old name/i);
  draftRecoveryStore.checkpoint({
    ...scope, draftId: "copy", path: from, saved: "Start", baseHash: "hash", draft: "Copy", revision: 1, updatedAt: 1,
  });
  expect(() => duplicates().select(target)).toThrow(/recovery/i);
  expect(select()).toBeDefined();
});

test("A new file fills a blank tab but preserves an unrelated active file", () => {
  const state = createInitialWorkspace("Other.md");
  const target = resolveSessionNote(tree(from), operations(), choice);
  for (const current of [state, openBlankTab(state, state.activePaneId)]) {
    const next = selectSessionTab(current, target, scope, new Map(), new Set());
    expect(next.panes[0]?.tabs.map(tab => tab.path)).toEqual(["Other.md", from]);
    expect(getActiveTab(next)?.arrival?.position).toBeUndefined();
  }
});
