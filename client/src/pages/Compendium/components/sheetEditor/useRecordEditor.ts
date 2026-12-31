import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ForwardedRef,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { useMediaQuery } from "src/hooks/useMediaQuery.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { NARROW_BROWSER_QUERY } from "../browser/BrowserLayout.js";
import { patchFor, type EditorBuffer, type SheetEditApi } from "./SheetEditContext.js";
import { handleSheetEditorKeyDown, useSheetHistory, type SheetHistory } from "./SheetEditorToolbar.js";
import { firstIssueJump, type IssueJump, type PlacedIssue } from "./issues.js";
import type { SheetDraftAction, SheetDraftState } from "./sheetDraft.js";
import { useOpenEditor, type OpenEditor } from "./useOpenEditor.js";
import { usePresentation, type SheetPresentation } from "./usePresentation.js";

type Issue = { path: string; message: string };

/** A server 400 with field issues, kept with the slot so the editor mounted when it arrives lists them. */
export type RecordRejection<State, I extends Issue> = {
  issues: readonly I[];
  state: State;
};

/** What the hook reads of the save work the browser's draft slot owns. */
type SaveProgress<State, I extends Issue> = {
  pending: boolean;
  error: string | null;
  rejected?: RecordRejection<State, I>;
};

/** What an issue's jump may use to reach the field that fixes it. */
export type IssueFocusTools<Draft> = Pick<OpenEditor, "focusLive" | "requestLiveFocus" | "jumpToEditor"> & {
  presentation: SheetPresentation;
  /** The latest draft, as the sheet renders it. */
  draft: Draft;
};

type RecordEditorOptions<Draft extends { name?: string }, Modes, State extends SheetDraftState<Draft, Modes>, I extends Issue> = {
  /** The draft, owned by the browser's draft slot so it outlives this editor. */
  state: State;
  onChange: (state: State) => void;
  saveProgress: SaveProgress<State, I>;
  /** The open editor and live text, owned by the draft slot so a remount restores them. */
  buffer: EditorBuffer;
  ref: ForwardedRef<{ settle: () => boolean }>;
  viewer: ItemViewer;
  /** No stored record under the draft: Save is offered without changes. */
  isNew: boolean;
  /** The draft's next state, or a problem text the commit reports instead of applying. */
  reduce: (current: State, action: SheetDraftAction<Draft, Modes>) => State | string;
  /** The draft as the sheet, its live fields and its issues read it; by default `state.draft`. */
  draftOf?: (state: State) => Draft;
  /** The record type's validator over the request Save would send. */
  validate: (state: State) => { ok: true } | { ok: false; issues: readonly I[] };
  placeIssues: (issues: readonly I[], draft: Draft, presentation: SheetPresentation) => PlacedIssue[];
  /**
   * An issue's jump on this sheet: a live control takes focus, or the target's editor opens
   * (`jumpToEditor`). `exactId` is the issue's field, `targetId` its editor.
   */
  focusIssue: (targetId: string, exactId: string, tools: IssueFocusTools<Draft>) => void;
  /** What a commit reports while a save is in flight. */
  savingMessage: string;
  /**
   * What the discard prompt calls the record when its draft has no name: the saved name, or for a
   * new record "the new item". It names the record by the draft's trimmed name otherwise.
   */
  discardFallback: string;
  /** Leave edit mode without saving (after the prompt when there are changes). */
  onCancel: () => void;
};

/** The toolbar's props that every record editor sets the same way. */
type RecordToolbarProps = {
  dirty: boolean;
  changes: number;
  issues: readonly PlacedIssue[];
  issuesOpen: boolean;
  onToggleIssues: () => void;
  onOpenIssue: (targetId: string, focusId: string | null) => void;
  alert: string | null;
  saving: boolean;
  unapplied: number;
  canSave: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onStep: SheetHistory["step"];
  undoRef: SheetHistory["undoRef"];
  redoRef: SheetHistory["redoRef"];
  onCancel: () => void;
  cancelRef: RefObject<HTMLButtonElement | null>;
  confirmDiscard: { name: string; onDiscard: () => void; onKeep: () => void } | null;
  keepRef: RefObject<HTMLButtonElement | null>;
};

export type RecordEditor<Draft extends { name?: string }, Modes, State, I extends Issue> = {
  /** The draft as of the last dispatch, before React re-renders. */
  latestRef: RefObject<State>;
  /** Applies an action; returns the problem text when the record type refuses a commit. */
  dispatch: (action: SheetDraftAction<Draft, Modes>) => string | undefined;
  /** The draft as the sheet renders it (`draftOf(state)`). */
  draft: Draft;
  presentation: SheetPresentation;
  /** The sheet is inside the narrow reader dialog. */
  narrow: boolean;
  saving: boolean;
  /** Marks this mount's save in flight; the editor decides when. */
  setSavingLocally: (saving: boolean) => void;
  /** Commits and closes the open editor; false keeps an invalid one open. */
  settle: () => boolean;
  /** Applies valid unapplied live text; returns how many fields still hold text. */
  applyLiveText: () => number;
  /** The edit context's value, for `SheetEditContext`. */
  edit: SheetEditApi<Draft, Modes>;
  /** The validator refused the draft: lists the issues and jumps to the first one. */
  showClientIssues: (issues: readonly I[], draft: Draft) => void;
  /** The draft passed the validator; its issues no longer show. */
  clearClientIssues: () => void;
  /**
   * A server 400 for the latest draft: in `targets` opens the first issue's editor now (the slot's
   * buffer carries it to another mount). Returns the rejected draft.
   */
  rejectSave: (issues: readonly I[]) => State;
  toolbar: RecordToolbarProps;
  /** The edit mode's keys, for the element that wraps the toolbar and the sheet. */
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
};

const storedDraft = <Draft>(state: { draft: Draft }): Draft => state.draft;

/**
 * The session every Compendium record editor runs around its own save: the latest draft and its
 * dispatch, the open editor, live text, client and server issues with their jumps, the discard
 * prompt, Undo and Redo, and the toolbar. The record type keeps its validation, save and sheet.
 */
export const useRecordEditor = <Draft extends { name?: string }, Modes, State extends SheetDraftState<Draft, Modes>, I extends Issue>({
  state, onChange, saveProgress, buffer, ref, viewer, isNew, reduce, draftOf = storedDraft, validate, placeIssues, focusIssue,
  savingMessage, discardFallback, onCancel,
}: RecordEditorOptions<Draft, Modes, State, I>): RecordEditor<Draft, Modes, State, I> => {
  // Save and the history buttons first settle the open editor, whose commit has to be visible to
  // them in the same click. The slot can also change without a dispatch here: an acknowledged write
  // from a save that an earlier mount of this editor started.
  const latestRef = useRef(state);
  useLayoutEffect(() => {
    latestRef.current = state;
  }, [state]);
  const narrow = useMediaQuery(NARROW_BROWSER_QUERY);
  const presentation = usePresentation();
  const [savingLocally, setSavingLocally] = useState(false);
  const saving = savingLocally || saveProgress.pending;
  const {
    activeId, open, close, closeTo, switchTo, commitRef, takeFocus, focusOpenRef, editorFocusId, claim, registerLive, requestLiveFocus, focusLive, jumpToEditor,
    pendingLive, carriedId, bufferApi, reopen, settle, unapplied, settleLive, pruneLive,
  } = useOpenEditor({ buffer, saving, presentation });
  const dispatch = useCallback((action: SheetDraftAction<Draft, Modes>): string | undefined => {
    const current = latestRef.current;
    const next = reduce(current, action);
    if (typeof next === "string") return next;
    if (next === current) return undefined;
    latestRef.current = next;
    // Unapplied live text over a value this changed (Undo, another field) or removed is replaced.
    pruneLive(draftOf(next), next.modes);
    onChange(next);
    return undefined;
  }, [draftOf, onChange, pruneLive, reduce]);

  const firstTarget = (issues: readonly I[], draft: Draft, shown: SheetPresentation) => firstIssueJump(placeIssues(issues, draft, shown));
  // Client issues are re-checked as the draft changes; the server's stand until the next edit.
  const [clientIssues, setClientIssues] = useState(false);
  const rejection = saveProgress.rejected?.state === state ? saveProgress.rejected : undefined;
  const [issuesOpen, setIssuesOpen] = useState(rejection !== undefined);
  // A rejection shows its issues and jumps to the first one after the sheet renders, in whichever
  // presentation is active then (the editor that sent the save may have unmounted), both for an
  // immediate rejection and for Resume after a late one.
  const [seenRejection, setSeenRejection] = useState(saveProgress.rejected);
  const [jumpAfterRender, setJumpAfterRender] = useState<IssueJump | null>(
    () => (rejection ? firstTarget(rejection.issues, draftOf(rejection.state), presentation) : null),
  );
  if (saveProgress.rejected !== seenRejection) {
    setSeenRejection(saveProgress.rejected);
    if (rejection) {
      setIssuesOpen(true);
      setJumpAfterRender(firstTarget(rejection.issues, draftOf(rejection.state), presentation));
    }
  }
  const [confirming, setConfirming] = useState(false);
  const keepRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming) keepRef.current?.focus();
  }, [confirming]);

  const draft = useMemo(() => draftOf(state), [draftOf, state]);
  const issues = useMemo<PlacedIssue[]>(() => {
    if (rejection) return placeIssues(rejection.issues, draft, presentation);
    if (!clientIssues) return [];
    const result = validate(state);
    return result.ok ? [] : placeIssues(result.issues, draft, presentation);
  }, [rejection, clientIssues, state, draft, presentation, validate, placeIssues]);

  useImperativeHandle(ref, () => ({ settle }), [settle]);
  const commit = useCallback<SheetEditApi<Draft, Modes>["commit"]>(
    (patch, modes) => (saving ? savingMessage : dispatch({ type: "commit", patch: patchFor(patch, draftOf(latestRef.current)), modes })),
    [dispatch, draftOf, saving, savingMessage],
  );
  // Input left open when this editor unmounts (Back, a breakpoint) stays in `buffer` for the next
  // mount. Controlled navigation settles it first, and an invalid value keeps that navigation in place.
  const edit = useMemo<SheetEditApi<Draft, Modes>>(
    () => ({
      draft, modes: state.modes, activeId, narrow, presentation, open, close, closeTo, switchTo, commit, commitRef, takeFocus,
      viewer, buffer: bufferApi, focusOpenRef, editorFocusId, claim, registerLive, requestLiveFocus, pendingLive, carriedId,
    }),
    [
      draft, state.modes, activeId, narrow, presentation, open, close, closeTo, switchTo, commit, commitRef, takeFocus,
      viewer, bufferApi, focusOpenRef, editorFocusId, claim, registerLive, requestLiveFocus, pendingLive, carriedId,
    ],
  );

  const jump = useCallback((targetId: string, focusId: string | null = targetId) => {
    focusIssue(targetId, focusId ?? targetId, {
      presentation, draft: draftOf(latestRef.current), focusLive, requestLiveFocus, jumpToEditor,
    });
  }, [draftOf, focusIssue, focusLive, jumpToEditor, presentation, requestLiveFocus]);
  useEffect(() => {
    if (jumpAfterRender === null) return;
    // A target from the original presentation may have reached the slot just before Resume.
    // Clear that carried editor so the current live presentation can mount and focus its field.
    if (presentation === "live" && carriedId === activeId && activeId !== null) {
      reopen(null);
      return;
    }
    jump(jumpAfterRender.targetId, jumpAfterRender.focusId);
    setJumpAfterRender(null);
  }, [activeId, carriedId, jumpAfterRender, jump, presentation, reopen]);

  const applyLiveText = useCallback(() => settleLive(
    () => ({ draft: draftOf(latestRef.current), modes: latestRef.current.modes }),
    result => (result.ok ? commit(result.patch as Partial<Draft>, result.modes as Partial<Modes> | undefined) : result.message),
  ), [settleLive, commit, draftOf]);
  // Leaving the live presentation is a blur: valid typed text applies. Text that does not apply
  // keeps its field on the sheet, where it can be fixed or reverted.
  useEffect(() => {
    if (presentation === "targets") applyLiveText();
  }, [presentation, applyLiveText]);

  /** Shows the issues and jumps to the first one that has a target. */
  const showIssues = (placed: readonly PlacedIssue[]) => {
    setIssuesOpen(true);
    const first = placed.find(issue => issue.targetId !== null);
    if (first?.targetId) jump(first.targetId, first.focusId);
  };
  const showClientIssues = (refused: readonly I[], refusedDraft: Draft) => {
    setClientIssues(true);
    showIssues(placeIssues(refused, refusedDraft, presentation));
  };
  const clearClientIssues = () => setClientIssues(false);

  const rejectSave = (rejected: readonly I[]) => {
    // This editor may have unmounted (Back, Resume, a breakpoint) while the save was in flight. The
    // slot carries the issues to whichever editor is mounted now, and the buffer the editor to open;
    // no editor is open during a save, so there is nothing to commit first. A live sheet focuses the
    // field instead, when the rejection reaches the mounted editor. A control drawn the same in both
    // presentations (a spell chip, an entry's text) takes focus first, as it does in either one.
    const current = latestRef.current;
    const first = firstTarget(rejected, draftOf(current), "targets");
    if (first !== null && presentation === "targets" && !focusLive(first.focusId ?? first.targetId)) switchTo(first.targetId);
    return current;
  };

  const { step, undoRef, redoRef } = useSheetHistory({ saving, settle, apply: type => dispatch({ type }) });
  const cancel = () => {
    if (!settle()) return;
    if (latestRef.current.dirty) setConfirming(true);
    else onCancel();
  };
  const dismissConfirm = () => {
    setConfirming(false);
    window.requestAnimationFrame(() => cancelRef.current?.focus());
  };

  return {
    latestRef, dispatch, draft, presentation, narrow, saving, setSavingLocally, settle, applyLiveText, edit,
    showClientIssues, clearClientIssues, rejectSave,
    toolbar: {
      dirty: state.dirty,
      changes: state.history.past.length,
      issues,
      issuesOpen,
      onToggleIssues: () => setIssuesOpen(value => !value),
      onOpenIssue: jump,
      alert: saveProgress.error ?? (issues.length > 0 && !rejection && clientIssues
        ? `Not saved. Fix ${issues.length} ${issues.length === 1 ? "issue" : "issues"} first.`
        : null),
      saving,
      unapplied,
      // An open editor may hold a first edit the draft has not seen yet, so Save stays available. A
      // live field's text that did not apply holds Save until it is fixed or reverted (Escape).
      canSave: (state.dirty || activeId !== null || pendingLive.length > 0 || isNew) && !saving && unapplied === 0,
      canUndo: state.history.past.length > 0,
      canRedo: state.history.future.length > 0,
      onStep: step,
      undoRef,
      redoRef,
      onCancel: cancel,
      cancelRef,
      confirmDiscard: confirming ? { name: draft.name?.trim() || discardFallback, onDiscard: onCancel, onKeep: dismissConfirm } : null,
      keepRef,
    },
    onKeyDown: event => handleSheetEditorKeyDown(event, {
      step,
      confirming,
      dismissConfirm,
      captureEscape: narrow && activeId !== null,
      closeEditor: () => close(true),
    }),
  };
};
