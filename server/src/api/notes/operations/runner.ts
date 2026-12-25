/** Moving files and folders of the vault: preview, commit, and what to do when it went wrong. */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import type {
  NoteObsidianConnectionDTO,
  NoteOperationDTO,
  NoteOperationIssueDTO,
  NoteOperationPhase,
  NoteOperationPreviewDTO,
  NoteOperationRecovery,
  NoteOperationsDTO,
} from "shared/DTO/notes/types.js";
import { ConflictError, HttpError } from "src/api/HttpErrors.js";
import type { Inventory } from "../vaultBackup/format.js";
import { readInventory } from "../vaultBackup/listBackups.js";
import { LOCATION_UNSET, resolveBackupContext, type BackupContext } from "../vaultBackup/location.js";
import { createBackupBeforeChange, openBackupContext, type ReadyContext } from "../vaultBackup/runner.js";
import { sameTree } from "../vaultBackup/vaultWalk.js";
import { changeStructure, isStructureChanging } from "../vaultQueue.js";
import { errorCode, VAULT_CHANGED, VAULT_UNAVAILABLE } from "../vaultStore.js";
import {
  isOperationId,
  lastJournal,
  newOperationId,
  readJournal,
  runsElsewhere,
  thisProcess,
  writeJournal,
  type Journal,
  type JournalMove,
  type SeenFile,
} from "./journal.js";
import { bridgeProblem, connect, type Bridge, type MoveFailure } from "./obsidianBridge.js";
import { planMove, type LinkFormat, type MovePlan } from "./plan.js";
import { putBack, removeEmptyFolders } from "./putBack.js";
import { BACKUP_DAMAGED, hashAt, inVault, readBackedUpVault, readVault, stuckEntries, type ReadCache, type ReadVault } from "./readVault.js";
import { compareWithBefore, NO_TROUBLE, verifyMove, type HashedVault, type KnownTrouble } from "./verify.js";

/** Tests make these shorter. */
export const operationTiming = {
  /** How long after the last move the files may take to be as expected. */
  verifyMs: 20_000,
  /** The least time between two looks. */
  pauseMs: 300,
  /** How long an abandoned vault must hold still before it is judged. */
  quietMs: 1500,
};
const MAX_PREVIEWS = 20;

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const blocked = (message: string) => new ConflictError(message, { code: "blocked" });
const lookAgain = () =>
  new ConflictError("The vault changed since this was shown. Nothing was moved. Look at it again", { code: "look-again" });

interface Preview {
  vaultId: string;
  source: string;
  destination: string;
  fingerprint: string;
}

/** What was shown to the GM, by operation ID. Forgotten on a restart, which asks for another look. */
const previews = new Map<string, Preview>();

/** The operation this process works on. */
interface Live extends Pick<NoteOperationDTO, "id" | "source" | "destination" | "startedAt"> {
  phase: NoteOperationPhase;
  filesDone: number;
  journal: Journal | null;
}
let live: Live | null = null;
/** The answer a commit still owes until its record is on disk. The same request sent again gets the same one. */
let starting: { id: string; answer: Promise<NoteOperationDTO> } | null = null;

function describe(journal: Journal): NoteOperationDTO {
  const { id, source, destination, state, moves, startedAt, finishedAt, backupId, linksChecked, message, problems } = journal;
  return {
    id, source, destination, state, phase: null, startedAt, finishedAt, backupId, linksChecked, message, problems,
    filesDone: moves.filter(move => move.step === "confirmed").length,
    filesTotal: moves.length,
    moves: moves.map(({ from, to }) => ({ from, to })),
  };
}

function describeLive({ id, source, destination, startedAt, phase, filesDone, journal }: Live): NoteOperationDTO {
  if (journal) return { ...describe(journal), state: "running", phase, filesDone, message: null, problems: [] };
  return {
    id, source, destination, startedAt, phase, filesDone, state: "running", filesTotal: 0, moves: [],
    finishedAt: null, backupId: null, linksChecked: 0, message: null, problems: [],
  };
}

const liveOf = (journal: Journal, phase: NoteOperationPhase): Live =>
  ({ id: journal.id, source: journal.source, destination: journal.destination, startedAt: journal.startedAt, phase, filesDone: 0, journal });

/** What was looked at and what would happen, as one value to compare. */
function fingerprintOf(plan: MovePlan, hashes: ReadonlyMap<string, string>): string {
  const { moves, createFolders, removeFolders, updates, mayChange, warnings, blockers } = plan;
  const files = affectedBy(plan).map(path => [path, hashes.get(path)]);
  return createHash("sha256")
    .update(JSON.stringify([moves, createFolders, removeFolders, updates, mayChange, warnings, blockers, files]))
    .digest("hex");
}

const affectedBy = ({ moves, mayChange }: Pick<MovePlan, "moves" | "mayChange">): string[] =>
  [...new Set([...moves.map(move => move.from), ...mayChange])].sort();

async function hashesOf(root: string, paths: readonly string[]): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  for (const path of paths) {
    const hash = await hashAt(root, path);
    if (hash !== null) hashes.set(path, hash);
  }
  return hashes;
}

async function setupProblems({ root, location }: BackupContext): Promise<string[]> {
  if (root === null) throw new HttpError(503, VAULT_UNAVAILABLE);
  const problems: string[] = [];
  if (location.state !== "ready") {
    const why = location.state === "unset" ? LOCATION_UNSET : location.reason;
    problems.push(`${why}. A backup is made before anything is moved`);
  }
  const problem = await bridgeProblem(root);
  if (problem !== null) problems.push(problem);
  return problems;
}

const isUnfinished = ({ state }: Journal): boolean => state === "running" || state === "needs-recovery";

const UNFINISHED = "The last change to the vault went wrong and waits for you. Decide about it first";
const RUNS_ELSEWHERE = "Another server is reorganising this vault. Wait until it is done";

/** Judges an operation whose process is gone. In the queue, because it may tidy up empty folders. */
async function settleAbandoned(context: ReadyContext): Promise<Journal | null> {
  const journal = await lastJournal(context.store, context.vaultId);
  if (journal?.state !== "running" || await runsElsewhere(journal)) return journal;
  const mine = live;
  live = liveOf(journal, "checking");
  try {
    return await judgeAbandoned(context, journal);
  } finally {
    live = mine;
  }
}

/** The last operation, settled when its process is gone. Null when there was none. */
async function lastOperation(context: ReadyContext): Promise<Journal | null> {
  const journal = await lastJournal(context.store, context.vaultId);
  if (journal?.state !== "running" || isStructureChanging() || await runsElsewhere(journal)) return journal;
  return changeStructure(() => settleAbandoned(context));
}

export async function getOperations(): Promise<NoteOperationsDTO> {
  const context = await resolveBackupContext();
  const problems = await setupProblems(context);
  const answer = { vaultId: context.vaultId!, setupProblems: problems };
  if (live) return { ...answer, operation: describeLive(live) };
  if (context.location.state !== "ready") return { ...answer, operation: null };
  try {
    const ready = await openBackupContext(answer.vaultId);
    const journal = await lastJournal(ready.store, ready.vaultId);
    if (journal === null) return { ...answer, operation: null };
    if (journal.state !== "running") return { ...answer, operation: describe(journal) };
    // Nobody waits for this answer to settle it: the page asks again while something runs.
    if (!isStructureChanging() && !(await runsElsewhere(journal))) {
      lastOperation(ready).catch((err: unknown) => console.error("Notes: an interrupted change could not be judged.", err));
    }
    return { ...answer, operation: describeLive(liveOf(journal, "checking")) };
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    return { ...answer, setupProblems: [...problems, err.message], operation: null };
  }
}

async function openRoot(vaultId: string): Promise<{ context: BackupContext; root: string }> {
  const context = await resolveBackupContext();
  if (context.root === null) throw new HttpError(503, VAULT_UNAVAILABLE);
  if (context.vaultId !== vaultId) throw new HttpError(412, VAULT_CHANGED);
  return { context, root: context.root };
}

export async function checkConnection(vaultId: string): Promise<NoteObsidianConnectionDTO> {
  const { root } = await openRoot(vaultId);
  const bridge = await connect(root);
  return { problem: "problem" in bridge ? bridge.problem : null };
}

async function planFor(root: string, state: ReadVault, source: string, destination: string, format: LinkFormat): Promise<MovePlan> {
  const stuck = state.folders.has(source) ? await stuckEntries(root, source) : [];
  const plan = planMove(state, source, destination, format, stuck);
  if (state.linkedFolders.length > 0) {
    plan.blockers.push({
      message: `The vault holds links to other folders (${state.linkedFolders.join(", ")}). Obsidian follows them and could change notes there, which no backup holds`,
      links: [],
    });
  }
  return plan;
}

/** Says what a move would do. Writes nothing to the vault. */
export async function previewMove(vaultId: string, source: string, destination: string): Promise<NoteOperationPreviewDTO> {
  const { context, root } = await openRoot(vaultId);
  const problems = await setupProblems(context);
  let needsSetup = problems.length > 0;
  if (isStructureChanging()) {
    problems.push("The vault is being reorganised. Wait until it is done");
  } else if (context.location.state === "ready") {
    const last = await lastOperation(await openBackupContext(vaultId));
    if (last?.state === "running") problems.push(RUNS_ELSEWHERE);
    else if (last?.state === "needs-recovery") problems.push(UNFINISHED);
  }
  const [state, bridge] = await Promise.all([
    readVault(root, false),
    // Obsidian may have to start for this, so not when it cannot be used anyway.
    problems.length === 0 ? connect(root) : null,
  ]);
  if (bridge && "problem" in bridge) {
    problems.push(bridge.problem);
    needsSetup = true;
  }
  const plan = await planFor(root, state, source, destination, bridge && "format" in bridge ? bridge.format : "shortest");
  const id = newOperationId();
  previews.set(id, { vaultId, source, destination, fingerprint: fingerprintOf(plan, await hashesOf(root, affectedBy(plan))) });
  plan.blockers.unshift(...problems.map(message => ({ message, links: [] })));
  for (const old of previews.keys()) {
    if (previews.size <= MAX_PREVIEWS) break;
    previews.delete(old);
  }
  const { moves, updates, warnings, blockers } = plan;
  return { id, source, destination, moves, updates, affected: affectedBy(plan), warnings, blockers, needsSetup };
}

/**
 * Starts the move that was shown as `id` and answers once its record is on disk; the rest goes on
 * without the caller. Sent again, it answers how that operation stands.
 */
export async function commitMove(vaultId: string, id: string): Promise<NoteOperationDTO> {
  const context = await openBackupContext(vaultId);
  if (starting?.id === id) return starting.answer;
  const known = isOperationId(id) ? await readJournal(context.store, vaultId, id) : null;
  if (known) return live?.id === id ? describeLive(live) : describe(known);
  if (starting?.id === id) return starting.answer;
  const preview = previews.get(id);
  if (preview?.vaultId !== vaultId) throw lookAgain();

  const mine = {
    id,
    answer: new Promise<NoteOperationDTO>((resolve, reject) => {
      // Claimed in the same tick as the queue, so that the same request sent twice finds it.
      const current: Live | null = isStructureChanging() ? null : {
        id, source: preview.source, destination: preview.destination,
        startedAt: new Date().toISOString(), phase: "checking", filesDone: 0, journal: null,
      };
      if (current) live = current;
      changeStructure(() => run(context, id, preview, resolve))
        .catch(reject)
        .finally(() => { if (current && live === current) live = null; });
    }),
  };
  starting = mine;
  try {
    return await mine.answer;
  } finally {
    if (starting === mine) starting = null;
  }
}

/** Whether nothing was written since the backup: notes by their bytes, the rest by size and time. */
function isAsBackedUp({ tree, hashes, folders: foldersNow }: ReadVault, { files, folders }: Inventory): boolean {
  const known = new Map(files.map(file => [file.path, file]));
  return tree.files.length === files.length
    && tree.files.every(({ path, size, mtimeNs }) => {
      const file = known.get(path);
      const hash = hashes.get(path);
      return file !== undefined && (hash ? hash === file.sha256 : Number(size) === file.size && String(mtimeNs) === file.mtimeNs);
    })
    && foldersNow.size === folders.length && folders.every(folder => foldersNow.has(folder));
}

async function run(context: ReadyContext, id: string, preview: Preview, started: (operation: NoteOperationDTO) => void): Promise<void> {
  const { store, vaultId, root } = context;
  if (root === null) throw new HttpError(503, VAULT_UNAVAILABLE);
  const current = live!;
  const last = await settleAbandoned(context);
  if (last && isUnfinished(last)) throw blocked(last.state === "running" ? RUNS_ELSEWHERE : UNFINISHED);

  const { source, destination, fingerprint } = preview;
  const bridge = await connect(root);
  if ("problem" in bridge) throw blocked(bridge.problem);
  const state = await readVault(root, false);
  const plan = await planFor(root, state, source, destination, bridge.format);
  const affected = affectedBy(plan);
  if (fingerprintOf(plan, await hashesOf(root, affected)) !== fingerprint) throw lookAgain();
  if (plan.blockers.length > 0) throw blocked(plan.blockers[0]!.message);

  current.phase = "backup";
  const backup = await createBackupBeforeChange(vaultId);
  const { inventory, before } = await openBackup(context, backup.id);
  // The vault may have changed between the look and the backup, or since, and what no backup holds too.
  const fresh = await readVault(root, false);
  if (!isAsBackedUp(fresh, inventory)) throw lookAgain();
  const again = await planFor(root, fresh, source, destination, bridge.format);
  if (again.blockers.length > 0 || fingerprintOf(again, before.hashes) !== fingerprint) throw lookAgain();
  const onDisk = await hashesOf(root, affected);
  if (affected.some(path => onDisk.get(path) !== before.hashes.get(path))) throw lookAgain();

  const hashes = new Map(inventory.files.map(file => [file.path, file.sha256]));
  const journal: Journal = {
    version: 1, id, vaultId, source, destination, state: "running", owner: await thisProcess(),
    startedAt: current.startedAt, finishedAt: null, backupId: backup.id,
    moves: plan.moves.map(move => ({ ...move, step: "waiting" })),
    createFolders: plan.createFolders, removeFolders: plan.removeFolders, mayChange: plan.mayChange,
    before: affected.map(path => ({ path, sha256: hashes.get(path)! })),
    seen: [], linksChecked: 0, message: null, problems: [],
  };
  await writeJournal(store, journal);
  previews.delete(id);
  current.journal = journal;
  current.phase = "moving";
  started(describeLive(current));

  // From here the caller has its answer: whatever happens is told by the record.
  try {
    const failure = await carryOut(store, root, journal, bridge, current);
    current.phase = "verifying";
    await conclude(store, root, journal, before, failure);
  } catch (err) {
    console.error("Notes: a change to the vault stopped.", err);
    await recordStop(context, journal, before).catch((again: unknown) => {
      // Left as running, so the next request that finds it settles it.
      console.error("Notes: how it stopped could not be recorded.", again);
    });
  }
}

async function openBackup({ store, vaultId }: ReadyContext, backupId: string): Promise<{ inventory: Inventory; before: HashedVault }> {
  const inventory = await openInventory(store, vaultId, backupId);
  return { inventory, before: await readBackedUpVault(store, inventory) };
}

async function openInventory(store: string, vaultId: string, backupId: string): Promise<Inventory> {
  const inventory = await readInventory(store, vaultId, backupId);
  if (!inventory) throw new HttpError(422, BACKUP_DAMAGED);
  return inventory;
}

/** Sends the moves one by one, each recorded before and after. Null when all were confirmed. */
async function carryOut(store: string, root: string, journal: Journal, bridge: Bridge, progress: Live): Promise<MoveFailure | null> {
  for (const folder of journal.createFolders) {
    try {
      await fs.mkdir(inVault(root, folder));
    } catch (err) {
      console.error("Notes: a folder could not be made.", err);
      return { message: `The folder ${folder} could not be made`, refused: true };
    }
  }
  const record = async (move: JournalMove, step: JournalMove["step"]) => {
    move.step = step;
    await writeJournal(store, journal);
  };
  for (const move of journal.moves) {
    await record(move, "sent");
    const failure = await bridge.move(move.from, move.to);
    if (failure) return failure;
    await record(move, "confirmed");
    progress.filesDone++;
  }
  await removeEmptyFolders(root, journal.removeFolders);
  return null;
}

async function close(store: string, journal: Journal, change: Partial<Journal>): Promise<void> {
  Object.assign(journal, change, { finishedAt: change.state === "needs-recovery" ? null : new Date().toISOString() });
  await writeJournal(store, journal);
}

/**
 * Closes the operation as failed when the vault was looked at again and is as it was before. Edits are
 * told apart from damage only when Obsidian was never asked for anything. False when it is not so.
 */
async function closeAsFailed(store: string, root: string, journal: Journal, before: HashedVault, now: HashedVault, message: string): Promise<boolean> {
  const isBack = journal.moves.every(({ from, to }) => now.hashes.has(from) && !now.hashes.has(to))
    && journal.removeFolders.every(folder => now.folders.has(folder));
  if (!isBack) return false;
  await removeEmptyFolders(root, [...journal.createFolders].reverse());
  const { wrong, since } = compareWithBefore(before, await readVault(root, true), journal, NO_TROUBLE);
  const wasNeverAsked = journal.moves.every(({ step }) => step === "waiting");
  if (wrong.length > 0 || since.length > 0 && !wasNeverAsked) return false;
  await close(store, journal, { state: "failed", message, problems: issuesOf(since) });
  return true;
}

const issuesOf = (differences: readonly { message: string }[]): NoteOperationIssueDTO[] =>
  differences.map(({ message }) => ({ message, links: [] }));

/** Looks at the disk until it is as expected or the time is over, then closes the operation. */
async function conclude(store: string, root: string, journal: Journal, before: HashedVault, failure: MoveFailure | null): Promise<void> {
  const deadline = Date.now() + operationTiming.verifyMs;
  const cache: ReadCache = new Map();
  let good: ReadVault | null = null;
  for (;;) {
    const started = Date.now();
    const now = await readVault(root, true, cache);
    const verdict = verifyMove(before, now, journal);
    const isOver = started >= deadline;
    if (verdict.problems.length === 0) {
      // Seen twice, because Obsidian may still be writing links that already led to the right file.
      if (isOver || good && sameTree(good.tree, now.tree)) {
        return close(store, journal, { state: "verified", linksChecked: verdict.linksChecked });
      }
      good = now;
    } else {
      good = null;
      if (isOver || failure?.refused) {
        const reason = failure?.message ?? "Obsidian said that it moved the files, but nothing changed on disk";
        if (await closeAsFailed(store, root, journal, before, now, `${reason}. Nothing was changed`)) return;
        const message = failure ? `${failure.message}. The rest was not started` : "The vault is not as it should be after the move";
        return recordTrouble(store, journal, before, await readVault(root, true, cache), message, true);
      }
    }
    // Reading a large vault takes a while itself, so the time between looks grows with it.
    await pause(Math.max(operationTiming.pauseMs, Date.now() - started));
  }
}

async function recordStop({ store, root }: ReadyContext, journal: Journal, before: HashedVault): Promise<void> {
  if (journal.state !== "running" || root === null) return;
  await conclude(store, root, journal, before, { message: "The change was interrupted", refused: false });
}

/** What is not right now: against the finished move, or against the old vault when nothing has moved. */
function problemsOf(before: HashedVault, now: HashedVault, journal: Journal, known: KnownTrouble): NoteOperationIssueDTO[] {
  const { problems } = verifyMove(before, now, journal);
  const isAnyMoved = journal.moves.some(({ from, to }) => now.hashes.has(to) || !now.hashes.has(from));
  const { wrong, since } = compareWithBefore(before, now, journal, known);
  const undone = issuesOf([...wrong, ...known === NO_TROUBLE ? since : []]);
  return problems.length > 0 && isAnyMoved || undone.length === 0 ? problems : undone;
}

/** Keeps what is wrong, and the bytes of each file concerned as they are now. Without `before` its backup is gone. */
async function recordTrouble(
  store: string,
  journal: Journal,
  before: HashedVault | null,
  now: HashedVault,
  message: string,
  wasWatched: boolean,
): Promise<void> {
  const targets = new Map(journal.moves.map(({ from, to }) => [from, to]));
  const paths = new Set(journal.before.map(file => file.path));
  let doubtful: ReadonlySet<string> = paths;
  if (before) {
    for (const path of verifyMove(before, now, journal).outside) paths.add(path);
    // After a crash nobody saw who wrote what: only links repaired for the moves that happened are surely Obsidian's.
    const done = journal.moves.filter(({ from, to }) => now.hashes.has(to) && !now.hashes.has(from));
    doubtful = new Set(wasWatched ? [] : verifyMove(before, now, { ...journal, moves: done }).damaged);
  }
  const seen: SeenFile[] = [...paths].map(from => {
    const to = targets.get(from) ?? from;
    return {
      from, to,
      sha256AtFrom: now.hashes.get(from) ?? null,
      sha256AtTo: now.hashes.get(to) ?? null,
      replaceable: !doubtful.has(from),
    };
  });
  const planned = new Set([...targets.values(), ...journal.createFolders]);
  const isNew = (known: { has: (path: string) => boolean }) => (path: string) => !known.has(path) && !planned.has(path);
  await close(store, journal, {
    state: "needs-recovery", message, linksChecked: 0, seen,
    problems: before ? problemsOf(before, now, journal, NO_TROUBLE) : [{ message: BACKUP_DAMAGED, links: [] }],
    ...before && {
      added: [...[...now.hashes.keys()].filter(isNew(before.hashes)), ...[...now.folders].filter(isNew(before.folders))],
      missingFolders: [...before.folders].filter(folder => !now.folders.has(folder) && !journal.removeFolders.includes(folder)),
    },
  });
}

const troubleOf = ({ seen, added, missingFolders }: Journal): KnownTrouble =>
  ({ seen, added: added ?? null, missingFolders: missingFolders ?? [] });

/** Waits until two looks at the vault find the same: Obsidian may still finish what it was told. */
async function readQuietVault(root: string): Promise<HashedVault> {
  const cache: ReadCache = new Map();
  const deadline = Date.now() + operationTiming.verifyMs;
  let last = await readVault(root, true, cache);
  for (;;) {
    await pause(operationTiming.quietMs);
    const now = await readVault(root, true, cache);
    if (sameTree(last.tree, now.tree) || Date.now() >= deadline) return now;
    last = now;
  }
}

async function judgeAbandoned(context: ReadyContext, journal: Journal): Promise<Journal> {
  const { store, root } = context;
  if (root === null) throw new HttpError(503, VAULT_UNAVAILABLE);
  const message = "The server stopped while this was running";
  let now = await readQuietVault(root);
  let before: HashedVault;
  try {
    ({ before } = await openBackup(context, journal.backupId));
  } catch (err) {
    // Nothing can be judged, but the GM can still keep what is there.
    console.error("Notes: the backup of an interrupted change could not be read.", err);
    await recordTrouble(store, journal, null, now, message, false);
    return journal;
  }
  const isMoved = journal.moves.every(({ from, to }) => now.hashes.has(to) && !now.hashes.has(from))
    && journal.createFolders.every(folder => now.folders.has(folder));
  if (isMoved && journal.removeFolders.some(folder => now.folders.has(folder))) {
    await removeEmptyFolders(root, journal.removeFolders);
    now = await readVault(root, true);
  }
  const verdict = verifyMove(before, now, journal);
  if (verdict.problems.length === 0) {
    await close(store, journal, { state: "verified", linksChecked: verdict.linksChecked });
    return journal;
  }
  // What Obsidian confirmed and the disk does not show may still come.
  const isAnyConfirmed = journal.moves.some(({ step }) => step === "confirmed");
  if (!isAnyConfirmed && await closeAsFailed(store, root, journal, before, now, `${message}. Nothing had been moved`)) return journal;
  await recordTrouble(store, journal, before, await readVault(root, true), message, false);
  return journal;
}

/**
 * The vault before the change, with what was written since the trouble was recorded taken as it is
 * now: saving goes on meanwhile, and a note the GM mended by hand is not a new problem.
 */
function withLaterEdits(before: HashedVault, now: HashedVault, journal: Journal): HashedVault {
  const seen = new Map(journal.seen.map(file => [file.from, file]));
  const hashes = new Map(before.hashes);
  const notes = new Map(before.notes);
  const canvases = new Map(before.canvases);
  const take = (path: string, place: string) => {
    hashes.set(path, now.hashes.get(place)!);
    const note = now.notes.get(place);
    const canvas = now.canvases.get(place);
    if (note) notes.set(path, note);
    if (canvas) canvases.set(path, canvas);
  };
  for (const [path, hash] of before.hashes) {
    const file = seen.get(path);
    const place = file && now.hashes.has(file.to) ? file.to : path;
    const current = now.hashes.get(place);
    if (current === undefined) {
      if (file) continue;
      for (const map of [hashes, notes, canvases]) map.delete(path);
    } else if (current !== (file ? (place === file.to ? file.sha256AtTo : file.sha256AtFrom) : hash)) {
      take(path, place);
    }
  }
  const planned = new Set([...journal.moves.flatMap(({ from, to }) => [from, to]), ...journal.added ?? now.hashes.keys()]);
  for (const path of now.hashes.keys()) if (!before.hashes.has(path) && !planned.has(path)) take(path, path);
  return { ...before, files: new Set(hashes.keys()), hashes, notes, canvases };
}

/** One of the three answers to an operation that needs recovery. For any other it only says how it stands. */
export async function recoverMove(vaultId: string, id: string, action: NoteOperationRecovery): Promise<NoteOperationDTO> {
  const context = await openBackupContext(vaultId);
  const known = isOperationId(id) ? await readJournal(context.store, vaultId, id) : null;
  if (known === null) throw new HttpError(404, "There is no such change to the vault");
  return changeStructure(async () => {
    const last = await settleAbandoned(context);
    const journal = last?.id === id ? last : known;
    if (journal.state !== "needs-recovery") return describe(journal);
    live = liveOf(journal, action === "restore" ? "restoring" : "checking");
    try {
      await recover(context, journal, action);
      return describe(journal);
    } finally {
      live = null;
    }
  });
}

async function recover(context: ReadyContext, journal: Journal, action: NoteOperationRecovery): Promise<void> {
  const { store, root, vaultId } = context;
  if (root === null) throw new HttpError(503, VAULT_UNAVAILABLE);
  if (action === "keep") {
    await close(store, journal, { state: "accepted", problems: await findBroken(context, root, journal), message: null });
    return;
  }
  if (action === "restore") {
    const inventory = await openInventory(store, vaultId, journal.backupId);
    // What is replaced now stays recoverable too. An empty vault has nothing to keep, and no backup.
    const { tree } = await readVault(root, false);
    if (tree.files.length > 0 || tree.folders.length > 0) await createBackupBeforeChange(vaultId);
    let skipped;
    try {
      skipped = await putBack(root, store, journal, inventory);
    } catch (err) {
      console.error("Notes: putting back stopped.", errorCode(err), err);
      throw err instanceof HttpError ? err : new HttpError(500, "Not everything could be put back. The server log has the details. You can try again");
    }
    const before = { hashes: new Map(inventory.files.map(file => [file.path, file.sha256])), folders: new Set(inventory.folders) };
    const now = await readVault(root, true);
    const { wrong, since } = compareWithBefore(before, now, journal, troubleOf(journal));
    if (skipped.length === 0 && wrong.length === 0) {
      await close(store, journal, { state: "restored", problems: issuesOf(since), message: null });
      return;
    }
    const isSaid = ({ path }: { path: string }) => skipped.some(({ message }) => message.includes(path));
    await close(store, journal, {
      state: "needs-recovery", message: "Everything else was put back", seen: withPutBack(journal.seen, before.hashes, now),
      problems: [...skipped, ...issuesOf(wrong.filter(difference => !isSaid(difference)))],
    });
    return;
  }

  const { before } = await openBackup(context, journal.backupId);
  const now = await readVault(root, true);
  const verdict = verifyMove(withLaterEdits(before, now, journal), now, journal);
  if (verdict.problems.length === 0) {
    await close(store, journal, { state: "verified", linksChecked: verdict.linksChecked, problems: [], message: null });
    return;
  }
  const { wrong, since } = compareWithBefore(before, now, journal, troubleOf(journal));
  if (wrong.length === 0) await close(store, journal, { state: "restored", problems: issuesOf(since), message: null });
  else await close(store, journal, { state: "needs-recovery", problems: problemsOf(withLaterEdits(before, now, journal), now, journal, troubleOf(journal)) });
}

/** A file that is back as it was needs nothing more, so whatever it holds later is somebody's edit. */
const withPutBack = (seen: readonly SeenFile[], before: ReadonlyMap<string, string>, now: HashedVault): SeenFile[] =>
  seen.map(file => {
    const current = now.hashes.get(file.from);
    const isBack = current !== undefined && current === before.get(file.from) && (file.to === file.from || !now.hashes.has(file.to));
    return isBack ? { ...file, sha256AtFrom: current, sha256AtTo: file.to === file.from ? current : null } : file;
  });

/** The links that stay broken when all is kept. Never fails: this answer has to end the operation. */
async function findBroken(context: ReadyContext, root: string, journal: Journal): Promise<NoteOperationIssueDTO[]> {
  try {
    const { before } = await openBackup(context, journal.backupId);
    const now = await readVault(root, true);
    const { broken } = verifyMove(withLaterEdits(before, now, journal), now, journal);
    return broken.length > 0 ? [{ message: "These links are broken now", links: broken }] : [];
  } catch (err) {
    console.error("Notes: the links could not be compared.", err);
    const why = err instanceof HttpError ? err.message : "The files could not be compared";
    return [{ message: `${why}. It is not known which links are broken now`, links: [] }];
  }
}
