import { useLayoutEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { NoteOperationsDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { useSessionResume } from "src/app/contexts/SessionResumeContext.js";
import { useStableCallback } from "src/hooks/useStableCallback.js";
import { NotesApi } from "../api/notesApi.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import type { DraftRecoveryScope } from "../services/draftRecovery.js";
import { sessionNoteOf } from "../services/sessionNote.js";
import { resolveSessionNote, ResumeProblem } from "../services/sessionResume.js";

type Commit = (
  scope: DraftRecoveryScope,
  target: ReturnType<typeof resolveSessionNote>,
  publish: (switching: boolean) => void,
) => void;

export function useResumeFromHome(onReady: Commit) {
  const resume = useSessionResume();
  const request = resume?.request;
  const finish = resume?.finish;
  const commit = useStableCallback(onReady);
  const client = useQueryClient();
  useLayoutEffect(() => {
    if (!request || !finish) return;
    const { accountId, campaignId, choice, isCurrentEntry } = request;
    const controller = new AbortController();
    const { signal } = controller;
    const cachedVault = () => client.getQueryData<NoteTreeDTO>(NOTE_KEYS.tree())?.vaultId;
    const operationVault = () => client.getQueryData<NoteOperationsDTO>(NOTE_KEYS.operations())?.vaultId;
    const before = cachedVault();
    const beforeOperations = operationVault();
    async function read() {
      // Let an immediate unmount (including Strict Mode's effect replay) cancel before starting.
      await Promise.resolve();
      if (signal.aborted || !isCurrentEntry()) return;
      const [tree, operations] = await Promise.all([NotesApi.getTree(signal), NotesApi.getOperations(signal)]);
      if (signal.aborted || !isCurrentEntry()) return;
      const vaultId = tree.vaultId;
      if (!vaultId) throw new ResumeProblem("Connect a vault in Notes first.");
      const drifted = (now: string | null | undefined, earlier: string | null | undefined) =>
        now !== earlier && now !== vaultId;
      if (drifted(cachedVault(), before) || drifted(operationVault(), beforeOperations)) {
        throw new ResumeProblem("The vault changed. Try again.");
      }
      const scope = { accountId, vaultId };
      const current = sessionNoteOf(scope, campaignId);
      if (choice(vaultId) !== current.path) throw new ResumeProblem("The session note changed. Try again.");
      const target = resolveSessionNote(tree, operations, current);
      commit(scope, target, switching => {
        // Cancellation is synchronous. No await between checking the editors and taking ownership.
        void client.cancelQueries({ queryKey: NOTE_KEYS.tree() });
        void client.cancelQueries({ queryKey: NOTE_KEYS.operations() });
        if (switching || before !== vaultId) client.removeQueries({ queryKey: [...NOTE_KEYS.all, "note"] });
        client.setQueryData<NoteTreeDTO>(NOTE_KEYS.tree(), tree);
        client.setQueryData<NoteOperationsDTO>(NOTE_KEYS.operations(), operations);
      });
    }
    void read().then(
      () => { if (!signal.aborted) finish(request); },
      error => {
        if (!signal.aborted) finish(request, error instanceof ResumeProblem ? error.message : "Could not read the vault. Try again.");
      },
    );
    return () => controller.abort();
  }, [client, commit, finish, request]);
}
