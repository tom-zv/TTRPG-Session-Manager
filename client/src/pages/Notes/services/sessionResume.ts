import type { NoteOperationsDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { draftRecoveryStore, type DraftRecoveryScope } from "./draftRecovery.js";
import { currentPathOf } from "./movedPaths.js";
import { isEditDirty, type NoteTabSession } from "./noteTabSession.js";
import type { SessionNote } from "./sessionNote.js";
import { activateTab, getActiveTab, openNoteInPane, renamePaths, type NotesWorkspaceState } from "./workspaceState.js";

export class ResumeProblem extends Error {}

export function resolveSessionNote(tree: NoteTreeDTO, operations: NoteOperationsDTO, choice: SessionNote) {
  if (!tree.configured || !tree.vaultId) throw new ResumeProblem("Connect a vault in Notes first.");
  if (tree.truncated) throw new ResumeProblem("The vault list is incomplete. Check the file in Notes.");
  if (operations.vaultId !== tree.vaultId) throw new ResumeProblem("The vault changed. Try again.");
  const change = operations.operation;
  if (change?.state === "running" || change?.state === "needs-recovery") {
    throw new ResumeProblem("Finish the vault operation in Notes first.");
  }
  if (!choice.path) throw new ResumeProblem(choice.isElsewhere
    ? "This campaign’s session note belongs to another vault. Choose one in Notes for this vault."
    : "No session note is available in this browser. Choose one for this campaign in Notes.");
  const paths = new Set(tree.notes.map(note => note.path));
  const move = change?.kind === "move" ? change : null;
  if (move?.moves.some(({ from, to }) => (from === choice.path || to === choice.path) && paths.has(from) && paths.has(to))) {
    throw new ResumeProblem("Both names of the moved note exist. Check the files in Notes.");
  }
  const rename = move && currentPathOf(move, paths);
  const path = rename?.(choice.path) ?? choice.path;
  if (!paths.has(path)) throw new ResumeProblem("The session note is missing. Check the file or choose another in Notes.");
  return { paths, path, rename };
}

/** Resolve against the last committed editors, before publishing any workspace or query changes. */
export function selectSessionTab(
  state: NotesWorkspaceState,
  { path, rename }: ReturnType<typeof resolveSessionNote>,
  scope: DraftRecoveryScope,
  sessions: ReadonlyMap<string, NoteTabSession>,
  dirty: ReadonlySet<string>,
) {
  const matches = (name: string) => name === path || rename?.(name) === path;
  const open = new Set<string>();
  const editors = new Set<string>();
  const drafts = new Set<string>();
  for (const [id, session] of sessions) {
    const { edit } = session.getSnapshot();
    if (!edit) continue;
    if (edit.vaultId !== scope.vaultId) throw new ResumeProblem("Check the vault of the open editor in Notes first.");
    open.add(edit.draftId);
    if (!matches(edit.path)) continue;
    if (edit.path === path) editors.add(id);
    if (!isEditDirty(edit)) continue;
    if (edit.path !== path) throw new ResumeProblem("A draft still uses the old name. Review it in Notes first.");
    drafts.add(id);
  }
  if (drafts.size > 1) throw new ResumeProblem("Several tabs have unsaved changes to this note. Review them in Notes first.");
  if (!drafts.size) {
    const copies = draftRecoveryStore.list(scope);
    if (!copies.ok || copies.malformedCount) throw new ResumeProblem("Could not check recovery copies. Review recovery in Notes.");
    if (copies.value.some(copy => !open.has(copy.draftId) && matches(copy.path))) {
      throw new ResumeProblem("This note has a recovery copy. Open the recovery list in Notes to review it.");
    }
  }

  const base = rename ? renamePaths(state, rename, dirty) : state;
  // Compare editor state first, then visibility. Stable sorting preserves pane and tab order for ties.
  const candidates = base.panes.flatMap(pane => pane.tabs.filter(tab => tab.path === path).map(tab => ({
    pane, tab,
    rank: Number(drafts.has(tab.id)) * 8 + Number(editors.has(tab.id)) * 4
      + Number(pane.activeTabId === tab.id) * 2 + Number(base.activePaneId === pane.id),
  })));
  const best = candidates.sort((a, b) => b.rank - a.rank)[0];
  if (drafts.size && (!best || !drafts.has(best.tab.id))) throw new ResumeProblem("Check the open draft in Notes first.");
  return best ? activateTab(base, best.pane.id, best.tab.id)
    : openNoteInPane(base, base.activePaneId, path, getActiveTab(base)?.path === null ? "replace-active" : "new-tab");
}
