import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { FiAlertTriangle, FiArrowRight, FiCheckCircle } from "react-icons/fi";
import type { NoteMover, NoteOperationDTO, NoteOperationPhase, NoteOperationPreviewDTO, NoteOperationRecovery } from "shared/DTO/notes/types.js";
import { folderOf, nameOf } from "shared/domain/notes/noteReferences.js";
import { fileSuffix, newNameProblem } from "shared/domain/notes/vaultName.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { NotesApiError } from "../api/notesApi.js";
import {
  useCheckConnection,
  useNoteOperations,
  useOperationAction,
  usePreviewOperation,
  useRefreshAfterMove,
} from "../api/query/useNoteQueries.js";
import { count } from "../services/vaultText.js";
import { Issues, LinkList } from "./VaultIssues.js";
import { TrashForm, type TrashRequest } from "./VaultTrash.js";
import styles from "./VaultMove.module.css";

/** What the GM asked to rename or move. With a `folder` it was dropped there, so its links are checked at once. */
export interface MoveRequest {
  source: string;
  isFolder: boolean;
  how: "rename" | "move";
  folder?: string;
}

export type VaultRequest = MoveRequest | TrashRequest;
const isTrashRequest = (request: VaultRequest): request is TrashRequest => request.how === "trash" || request.how === "restore";

const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);
const isRename = ({ source, destination }: { source: string; destination: string }) => folderOf(source) === folderOf(destination);

function FromTo({ source, destination }: { source: string; destination: string }) {
  return (
    <p className={styles.fromTo}>
      <code>{source}</code> <FiArrowRight role="img" aria-label="to" /> <code>{destination}</code>
    </p>
  );
}

function ConnectionCheck({ vaultId, onConnected }: { vaultId: string; onConnected: () => void }) {
  const check = useCheckConnection();
  return (
    <div className={styles.connection}>
      <Button
        type="button"
        size="sm"
        loading={check.isPending}
        onClick={() => check.mutate(vaultId, { onSuccess: ({ problem }) => { if (problem === null) onConnected(); } })}
      >
        Check connection
      </Button>
      <span role="status">
        {check.isPending ? "Asking Obsidian, which may have to start…"
          : check.isError ? check.error.message
            : check.data && (check.data.problem ? `${check.data.problem}.` : "Obsidian answers and has this vault.")}
      </span>
    </div>
  );
}

interface MoveFormProps {
  vaultId: string;
  request: MoveRequest;
  folders: string[];
  setupProblems: string[];
  /** Who would do it. Only Obsidian can be asked whether it is there. */
  mover: NoteMover | null;
  onSetupChecked: () => void;
  /** Notes with unsaved changes in this window, asked when it matters. */
  unsavedPaths: () => string[];
  onStart: (preview: NoteOperationPreviewDTO) => Promise<unknown>;
  /** Gets the field to start with. */
  fieldRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/** Asks for the new name or folder, shows what it would do, and starts it once the GM has seen that. */
function MoveForm({ vaultId, request, folders, setupProblems, mover, onSetupChecked, unsavedPaths, onStart, fieldRef, onClose }: MoveFormProps) {
  const id = useId();
  const { source, isFolder, how } = request;
  const suffix = isFolder ? "" : fileSuffix(source);
  const oldName = nameOf(source);
  const [name, setName] = useState(() => oldName.slice(0, oldName.length - suffix.length));
  const [folder, setFolder] = useState(() => request.folder ?? "");
  const [chosen, setChosen] = useState(request.folder !== undefined);
  const isSelected = useRef(false);
  const preview = usePreviewOperation();
  const [starting, setStarting] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState<string[]>([]);

  const destination = how === "rename" ? join(folderOf(source), name.trim() + suffix) : join(folder, oldName);
  const targets = folders.filter(option => option !== folderOf(source) && !(isFolder && (option === source || option.startsWith(`${source}/`))));
  const nameProblem = how === "rename" && name.trim() !== "" && destination !== source ? newNameProblem(name.trim() + suffix) : null;
  const isComplete = destination !== source && nameProblem === null && (how === "rename" ? name.trim() !== "" : chosen);
  // An answer for another destination says nothing about this one.
  const plan = preview.data?.kind === "move" && preview.data.destination === destination ? preview.data : null;
  const blockers = [
    ...plan?.blockers ?? [],
    ...unsaved.map(path => ({ message: `${path} has unsaved changes here. Save or discard them, then check again`, links: [] })),
  ];
  const isReady = plan !== null && blockers.length === 0;

  const unsavedOf = ({ affected }: NoteOperationPreviewDTO) => {
    const found = new Set(unsavedPaths());
    return affected.filter(path => found.has(path));
  };
  const look = () => {
    setRefusal(null);
    preview.mutate({ vaultId, kind: "move", source, destination }, { onSuccess: answer => setUnsaved(unsavedOf(answer)) });
  };
  const start = async (seen: NoteOperationPreviewDTO) => {
    const open = unsavedOf(seen);
    setUnsaved(open);
    if (open.length > 0) return;
    setRefusal(null);
    setStarting(true);
    try {
      await onStart(seen);
    } catch (error) {
      // Nothing was moved. What was shown may be out of date.
      setRefusal(error instanceof Error ? error.message : "The move could not be started");
      if (error instanceof NotesApiError && error.code === "look-again") preview.reset();
    } finally {
      setStarting(false);
    }
  };

  const lookNow = useRef(request.folder !== undefined && setupProblems.length === 0 ? look : null);
  useEffect(() => {
    // A drop already says where to, so there is nothing left to ask.
    lookNow.current?.();
    lookNow.current = null;
    const field = fieldRef.current;
    // A dialog that opens with the form focuses the field itself, after noting where the focus goes
    // back to. One that was open before the form came has done so already.
    if (field?.closest('[role="dialog"]')?.contains(document.activeElement)) field.focus();
  }, [fieldRef]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!isComplete || preview.isPending || starting || setupProblems.length > 0) return;
    if (plan && isReady) void start(plan);
    else look();
  };

  const files = plan ? new Set(plan.updates.map(link => link.path)).size : 0;
  return (
    <form className={styles.body} onSubmit={submit} aria-label={how === "rename" ? "Rename" : "Move"}>
      {how === "rename" ? (
        <label className={styles.field} htmlFor={`${id}-name`}>
          <span>New name</span>
          <span className={styles.nameRow}>
            <input
              ref={element => { fieldRef.current = element; }}
              id={`${id}-name`}
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={name}
              onFocus={event => {
                // Once, so that coming back to the field keeps the caret. Selecting before the dialog
                // focuses the field would take the focus in Chrome.
                if (isSelected.current) return;
                isSelected.current = true;
                event.target.select();
              }}
              aria-invalid={nameProblem ? true : undefined}
              aria-describedby={nameProblem ? `${id}-problem` : undefined}
              onChange={event => {
                setName(event.target.value);
                setUnsaved([]);
                setRefusal(null);
              }}
            />
            {suffix && <span className={styles.suffix}>{suffix}</span>}
          </span>
        </label>
      ) : (
        <label className={styles.field} htmlFor={`${id}-folder`}>
          <span>Move to</span>
          <select
            ref={element => { fieldRef.current = element; }}
            id={`${id}-folder`}
            value={chosen ? `/${folder}` : ""}
            onChange={event => {
              setFolder(event.target.value.slice(1));
              setChosen(true);
              setUnsaved([]);
              setRefusal(null);
            }}
          >
            <option value="" disabled>Choose a folder…</option>
            {folderOf(source) !== "" && <option value="/">Vault root</option>}
            {targets.map(option => <option key={option} value={`/${option}`}>{option}</option>)}
          </select>
        </label>
      )}
      {nameProblem && <p id={`${id}-problem`} className={styles.refusal} role="alert">{nameProblem}.</p>}
      {isComplete && <FromTo source={source} destination={destination} />}

      {setupProblems.length > 0 && (
        <Issues tone="danger" title="Notes cannot be moved yet" issues={setupProblems.map(message => ({ message, links: [] }))}>
          {mover === "obsidian" && <ConnectionCheck vaultId={vaultId} onConnected={onSetupChecked} />}
        </Issues>
      )}
      <div className={styles.plan} role="status">
        {preview.isPending && <p>Checking the links…</p>}
        {plan && plan.blockers.length === 0 && (
          <>
            {isFolder && <p>{count(plan.moves.length, "file")} will move.</p>}
            <p>
              {plan.updates.length === 0
                ? "No links have to be updated."
                : `${count(plan.updates.length, "link")} in ${count(files, "note")} will be updated.`}
            </p>
          </>
        )}
      </div>
      {plan && plan.updates.length > 0 && (
        <details>
          <summary>Show the links</summary>
          <LinkList links={plan.updates} />
        </details>
      )}
      {blockers.length > 0 && (
        <div role="alert">
          <Issues tone="danger" title="This cannot be done" issues={blockers}>
            {mover === "obsidian" && plan?.needsSetup && <ConnectionCheck vaultId={vaultId} onConnected={look} />}
          </Issues>
        </div>
      )}
      <Issues tone="warning" title="Look at this first" issues={plan?.warnings ?? []} />
      {preview.isError && <p className={styles.refusal} role="alert">{preview.error.message}</p>}
      {refusal && <p className={styles.refusal} role="alert">{refusal}</p>}

      <div className="dialog-buttons">
        <Button type="button" onClick={onClose}>Cancel</Button>
        {/* One button, so that the focus stays on it from the check to the start. */}
        <Button
          type="submit"
          variant="primary"
          loading={preview.isPending || starting}
          disabled={!isComplete || setupProblems.length > 0}
        >
          {isReady ? (how === "rename" ? "Rename" : "Move") : plan ? "Check again" : "Check links"}
        </Button>
      </div>
    </form>
  );
}

const PHASE_TEXT: Record<NoteOperationPhase, string> = {
  checking: "Looking at the vault",
  backup: "Making a backup first",
  moving: "Moving",
  verifying: "Comparing the files with what was expected",
  restoring: "Putting everything back",
};
const CHANGE_TEXT = { move: PHASE_TEXT.moving, trash: "Moving to the trash", restore: "Restoring" } satisfies Record<NoteOperationDTO["kind"], string>;

function progressText({ kind, phase, filesDone, filesTotal }: NoteOperationDTO): string {
  const text = phase === "moving" ? CHANGE_TEXT[kind] : PHASE_TEXT[phase ?? "checking"];
  return phase === "moving" && filesTotal > 1 ? `${text}: ${filesDone} of ${count(filesTotal, "file")}` : `${text}…`;
}

/** Without its backup a kept change says only that the links could not be compared. */
const hasBrokenLinks = ({ problems }: NoteOperationDTO): boolean => problems.some(({ links }) => links.length > 0);

function doneText(operation: NoteOperationDTO): string {
  if (operation.kind === "move") return `${isRename(operation) ? "Renamed" : "Moved"}. ${count(operation.linksChecked, "link")} checked.`;
  return operation.kind === "trash" ? "Moved to trash. You can restore it from there." : "Restored.";
}

function resultText(operation: NoteOperationDTO): string {
  const { kind, state } = operation;
  switch (state) {
    case "verified": return doneText(operation);
    case "failed": return `${operation.message ?? "It could not be done"}.`;
    case "restored": return `${kind === "restore" ? "It was taken out of the vault again and is still in the trash" : "Everything is back as it was"}${operation.problems.length > 0 ? ", apart from what was changed since" : ""}.`;
    case "accepted":
      if (kind !== "move") return "Kept as it is. Everything is still in the trash, too.";
      return hasBrokenLinks(operation) ? "Kept as it is. Some links are broken now." : "Kept as it is.";
    case "needs-recovery": return "Something went wrong, and the vault is not as it should be.";
    default: return progressText(operation);
  }
}

function issuesTitle(operation: NoteOperationDTO): string {
  if (operation.kind !== "move") return "What is not right";
  switch (operation.state) {
    case "accepted": return hasBrokenLinks(operation) ? "Broken now" : "Not checked";
    case "failed":
    case "restored": return "Changed by somebody else";
    default: return "What is not right";
  }
}

/** What Put back and Keep as it is mean for each kind of change. */
const PUT_BACK_TEXT: Record<NoteOperationDTO["kind"], string> = {
  move: "Moves the files back and restores their old text. A file changed since then is left alone and named.",
  trash: "Writes the removed files back into the vault. A file that is there now is left alone.",
  restore: "Takes the restored files out of the vault again. A file changed since then is left alone and named.",
};
const KEEP_TEXT: Record<NoteOperationDTO["kind"], string> = {
  move: "Leaves the files as they are now and lists the links that are broken.",
  trash: "Leaves the vault as it is now. Everything can still be restored from the trash.",
  restore: "Leaves the vault as it is now. Everything stays in the trash, too.",
};

const titleOf = (path: string) => nameOf(path).replace(/\.md$/, "");
/** "Captain", or "3 files" for a choice of several. */
const nameAll = (paths: string[]) => (paths.length === 1 ? titleOf(paths[0]!) : count(paths.length, "file"));

function requestTitle(request: VaultRequest): string {
  switch (request.how) {
    case "trash": return `Move ${nameAll(request.sources)} to trash`;
    case "restore": return `Restore ${titleOf(request.path)}`;
    default: return `${request.how === "rename" ? "Rename" : "Move"} ${titleOf(request.source)}`;
  }
}

function operationTitle(operation: NoteOperationDTO): string {
  switch (operation.kind) {
    case "trash": return "Move to trash";
    case "restore": return "Restore";
    default: return isRename(operation) ? "Rename" : "Move";
  }
}

/** What the strip calls the change. */
function shortName(operation: NoteOperationDTO): string {
  if (operation.kind !== "move") return nameAll(operation.entries.map(entry => entry.path));
  return `${nameOf(operation.source)} → ${isRename(operation) ? nameOf(operation.destination) : operation.destination}`;
}

interface MoveStatusProps {
  operation: NoteOperationDTO;
  mover: NoteMover | null;
  pending: NoteOperationRecovery | null;
  error: string | null;
  onRecover: (action: NoteOperationRecovery) => void;
  onClose: () => void;
}

/** How an operation goes, and the three answers to one that went wrong. */
function MoveStatus({ operation, mover, pending, error, onRecover, onClose }: MoveStatusProps) {
  const { kind, state, filesDone, filesTotal, phase, problems, message } = operation;
  const ref = useRef<HTMLDivElement>(null);
  const isRunning = state === "running";
  useEffect(() => {
    // The button that brought us here is gone.
    ref.current?.focus();
  }, [state]);
  const isCounted = phase === "moving" && filesTotal > 0;
  return (
    <div className={styles.body}>
      {operation.kind === "move"
        ? <FromTo source={operation.source} destination={operation.destination} />
        : <ul className={styles.things}>{operation.entries.map(({ id, path }) => <li key={id}><code>{path}</code></li>)}</ul>}
      <div ref={ref} className={styles.result} data-state={state} role="status" tabIndex={-1}>
        {state === "verified" && <FiCheckCircle aria-hidden="true" />}
        {(state === "needs-recovery" || state === "failed") && <FiAlertTriangle aria-hidden="true" />}
        {resultText(operation)}
      </div>
      {isRunning && (
        <>
          <progress aria-label="Progress" {...(isCounted && { value: filesDone, max: filesTotal })} />
          <p className={styles.hint}>You can close this. It goes on, and nothing can be saved to the vault until it is done.</p>
        </>
      )}
      {state === "needs-recovery" && message && <p className={styles.hint}>{message}.</p>}
      <Issues tone="warning" title={issuesTitle(operation)} issues={isRunning ? [] : problems} />
      {state === "needs-recovery" && (
        <dl className={styles.choices}>
          <div>
            <dt><Button disabled={pending !== null} loading={pending === "check"} onClick={() => onRecover("check")}>Check again</Button></dt>
            <dd>Looks at the files once more, for example after you mended something {mover === "app" ? "by hand" : "in Obsidian"}.</dd>
          </div>
          <div>
            <dt><Button variant="primary" disabled={pending !== null} loading={pending === "restore"} onClick={() => onRecover("restore")}>Put back</Button></dt>
            <dd>{PUT_BACK_TEXT[kind]}</dd>
          </div>
          <div>
            <dt><Button disabled={pending !== null} loading={pending === "keep"} onClick={() => onRecover("keep")}>Keep as it is</Button></dt>
            <dd>{KEEP_TEXT[kind]}</dd>
          </div>
        </dl>
      )}
      {error && <p className={styles.refusal} role="alert">{error}</p>}
      <div className="dialog-buttons">
        <Button onClick={onClose}>{state === "needs-recovery" ? "Decide later" : "Close"}</Button>
      </div>
    </div>
  );
}

interface VaultMoveProps {
  vaultId: string | null;
  enabled: boolean;
  request: VaultRequest | null;
  folders: string[];
  unsavedPaths: () => string[];
  /** The request was started, cancelled or done with. */
  onRequestDone: () => void;
  /** An operation of this vault ended while this page watched. `affected` is known when it was started here. */
  onEnded: (operation: NoteOperationDTO, affected: string[]) => void;
  /** The dialog closed over an operation that ended. */
  onSeen: (operation: NoteOperationDTO) => void;
}

/** The dialog for every change of the vault's structure, and the strip that leads back to one that runs or went wrong. */
export function VaultMove({ vaultId, enabled, request, folders, unsavedPaths, onRequestDone, onEnded, onSeen }: VaultMoveProps) {
  const action = useOperationAction();
  const operations = useNoteOperations({ enabled, watching: action.isPending });
  const { refetch } = operations;
  const refresh = useRefreshAfterMove();
  const operation = operations.data?.vaultId === vaultId ? operations.data?.operation ?? null : null;
  const [isShown, setIsShown] = useState(false);
  /** What this page started, for which request, and the files that concerns. */
  const [started, setStarted] = useState<{ id: string; affected: string[]; request: VaultRequest | null } | null>(null);
  /** The operation whose end the GM still has to see. */
  const [watched, setWatched] = useState<string | null>(null);
  const fieldRef = useRef<HTMLElement | null>(null);
  const isRunning = operation?.state === "running";
  if (isRunning && watched !== operation.id) setWatched(operation.id);
  // Its answer may be lost while it runs all the same.
  const isStarted = started !== null && operation?.id === started.id;
  const isOver = operation !== null && !isRunning && operation.state !== "needs-recovery";
  // The dialog can be closed while it runs. A request made after it is over is a new one and gets its own form.
  if (request && isStarted && !isShown && !(isOver && started.request !== request)) {
    setIsShown(true);
    setWatched(started.id);
  }

  useEffect(() => {
    if (request) void refetch();
  }, [request, refetch]);

  const last = useRef<string | null>(null);
  const stateKey = operation && `${operation.id} ${operation.state} ${operation.finishedAt ?? ""} ${operation.problems.length}`;
  useEffect(() => {
    if (!operation || stateKey === last.current) return;
    // One started here is news even when it is the first the page hears of: its answer can be lost.
    const isFirst = last.current === null && started?.id !== operation.id;
    last.current = stateKey;
    if (operation.state === "running" || isFirst) return;
    onEnded(operation, started?.id === operation.id ? started.affected : []);
    void refresh();
  }, [onEnded, operation, refresh, started, stateKey]);

  const isOpen = isShown && operation !== null;
  const closeStatus = () => {
    setIsShown(false);
    action.reset();
    onRequestDone();
    if (!operation || isRunning) return;
    if (operation.state !== "needs-recovery") {
      setWatched(null);
      setStarted(null);
    }
    onSeen(operation);
  };
  const start = async (preview: NoteOperationPreviewDTO) => {
    setStarted({ id: preview.id, affected: preview.affected, request });
    await action.mutateAsync({ action: "commit", vaultId: vaultId!, operationId: preview.id });
  };

  const isForm = request !== null && !isShown && vaultId !== null;
  const title = isOpen ? operationTitle(operation) : request && requestTitle(request);
  const isStrip = operation !== null && !isOpen && (isRunning || operation.state === "needs-recovery" || watched === operation.id);
  return (
    <>
      {isStrip && (
        <div className={styles.strip} data-state={operation.state} role="status">
          {operation.state === "needs-recovery" && <FiAlertTriangle aria-hidden="true" />}
          <span>
            {shortName(operation)}: {resultText(operation)}
          </span>
          <Button size="sm" variant="ghost" aria-haspopup="dialog" onClick={() => setIsShown(true)}>
            {operation.state === "needs-recovery" ? "Decide" : "Show"}
          </Button>
          {!isRunning && operation.state !== "needs-recovery" && (
            <Button size="sm" variant="ghost" onClick={() => setWatched(null)}>Dismiss</Button>
          )}
        </div>
      )}
      <Dialog
        isOpen={isOpen || isForm}
        onClose={isOpen ? closeStatus : onRequestDone}
        title={title || "Move"}
        className={styles.dialog}
        initialFocusRef={fieldRef}
      >
        {isOpen ? (
          <MoveStatus
            operation={operation}
            mover={operations.data?.mover ?? null}
            pending={action.isPending && action.variables.action !== "commit" ? action.variables.action : null}
            error={action.isError ? action.error.message : null}
            onRecover={recovery => action.mutate({ action: recovery, vaultId: vaultId!, operationId: operation.id }, {
              // It can put more files back and still end in the same state, which the effect above does not see.
              onSuccess: ({ state }) => { if (state === "needs-recovery") void refresh(); },
            })}
            onClose={closeStatus}
          />
        ) : isForm && operations.data && isTrashRequest(request) ? (
          <TrashForm
            vaultId={vaultId}
            request={request}
            problems={operations.data.trashProblems}
            unsavedPaths={unsavedPaths}
            onStart={start}
            fieldRef={fieldRef}
            onClose={onRequestDone}
          />
        ) : isForm && operations.data && !isTrashRequest(request) ? (
          <MoveForm
            vaultId={vaultId}
            request={request}
            folders={folders}
            setupProblems={operations.data.setupProblems}
            mover={operations.data.mover}
            onSetupChecked={() => void refetch()}
            unsavedPaths={unsavedPaths}
            onStart={start}
            fieldRef={fieldRef}
            onClose={onRequestDone}
          />
        ) : operations.isError ? (
          <p className={styles.refusal} role="alert">{operations.error.message}</p>
        ) : <p className={styles.hint} role="status">Loading…</p>}
      </Dialog>
    </>
  );
}
