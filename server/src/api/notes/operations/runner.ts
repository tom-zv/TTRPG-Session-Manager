/**
 * Changes to the vault's structure: preview, commit, and what to do when one went wrong. Obsidian carries
 * out a move, or the app itself (`appMover.ts`) when `NOTES_MOVE_WITH` says so. Removing and restoring is
 * done here, by the steps in `../trash/`.
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import type {
  NoteChangeDTO,
  NoteMoveOperationDTO,
  NoteObsidianConnectionDTO,
  NoteOperationDTO,
  NoteOperationIssueDTO,
  NoteOperationPhase,
  NoteOperationPreviewDTO,
  NoteOperationRecovery,
  NoteOperationsDTO,
  NoteTrashOperationDTO,
} from "shared/DTO/notes/types.js";
import { ConflictError, HttpError } from "src/api/HttpErrors.js";
import type { Inventory } from "../vaultBackup/format.js";
import { readInventory } from "../vaultBackup/listBackups.js";
import { LOCATION_UNSET, resolveBackupContext, type BackupContext } from "../vaultBackup/location.js";
import { planRestore, planTrash, summaryOf, type RestorePlan, type TrashPlan } from "../trash/plan.js";
import { findDamaged, recoverEntries, removeFromVault, settleEntries, writeToVault } from "../trash/steps.js";
import { newEntryId, openEntry, type TrashRecord } from "../trash/trashStore.js";
import { createBackupBeforeChange, openBackupContext, type ReadyContext } from "../vaultBackup/runner.js";
import { sameTree } from "../vaultBackup/vaultWalk.js";
import { changeStructure, isStructureChanging, isStructureHeld, STRUCTURE_HELD } from "../vaultQueue.js";
import { errorCode, VAULT_CHANGED, VAULT_UNAVAILABLE } from "../vaultStore.js";
import { appSteps, chosenMover, type MoveSteps } from "./appMover.js";
import { planAppMove } from "./appPlan.js";
import {
  closeJournal as close,
  isOperationId,
  lastJournal,
  newOperationId,
  readJournal,
  runsElsewhere,
  thisProcess,
  writeJournal,
  type Journal,
  type JournalMove,
  type MoveJournal,
  type RestoreJournal,
  type SeenFile,
  type TrashJournal,
} from "./journal.js";
import { bridgeProblem, connect, type MoveFailure } from "./obsidianBridge.js";
import { movedPaths, planMove, type LinkFormat, type MovePlan } from "./plan.js";
import { putBack, removeEmptyFolders, removeLeftovers } from "./putBack.js";
import { BACKUP_DAMAGED, hashAt, inVault, readBackedUpVault, readObject, readVault, stuckEntries, type ReadCache, type ReadVault } from "./readVault.js";
import { compareWithBefore, NO_TROUBLE, verifyMove, type HashedVault, type KnownTrouble } from "./verify.js";

/** Node reads no larger file at once, and bringing a file back does. */
const MAX_RESTORED_BYTES = 2 ** 31 - 1;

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
  new ConflictError("The vault changed since this was shown. Nothing was changed. Look at it again", { code: "look-again" });

/** What an operation is about, as the page names it. */
type Subject =
  | Pick<NoteMoveOperationDTO, "kind" | "source" | "destination">
  | Pick<NoteTrashOperationDTO, "kind" | "entries">;

interface Preview {
  vaultId: string;
  change: NoteChangeDTO;
  subject: Subject;
  fingerprint: string;
}

/** What was shown to the GM, by operation ID. Forgotten on a restart, which asks for another look. */
const previews = new Map<string, Preview>();

/** The operation this process works on. */
interface Live {
  id: string;
  subject: Subject;
  startedAt: string;
  phase: NoteOperationPhase;
  filesDone: number;
  journal: Journal | null;
}
let live: Live | null = null;
/** The answer a commit still owes until its record is on disk. The same request sent again gets the same one. */
let starting: { id: string; answer: Promise<NoteOperationDTO> } | null = null;

const subjectOf = (journal: Journal): Subject =>
  journal.kind === "move"
    ? { kind: journal.kind, source: journal.source, destination: journal.destination }
    : { kind: journal.kind, entries: journal.entries.map(({ id, path }) => ({ id, path })) };

function describe(journal: Journal): NoteOperationDTO {
  const { id, state, startedAt, finishedAt, backupId, linksChecked, message, problems } = journal;
  const common = { id, state, phase: null, startedAt, finishedAt, backupId, linksChecked, message, problems };
  if (journal.kind === "move") {
    const { kind, source, destination, moves } = journal;
    return {
      ...common, kind, source, destination,
      filesDone: moves.filter(move => move.step === "confirmed").length,
      filesTotal: moves.length,
      moves: moves.map(({ from, to }) => ({ from, to })),
    };
  }
  const { kind, entries, files } = journal;
  return {
    ...common, kind, entries: entries.map(({ id: entry, path }) => ({ id: entry, path })),
    filesDone: state === "verified" ? files.length : 0,
    filesTotal: files.length,
  };
}

function describeLive({ id, subject, startedAt, phase, filesDone, journal }: Live): NoteOperationDTO {
  if (journal) return { ...describe(journal), state: "running", phase, filesDone, message: null, problems: [] };
  return {
    ...subject.kind === "move" ? { ...subject, moves: [] } : subject,
    id, startedAt, phase, filesDone, state: "running", filesTotal: 0,
    finishedAt: null, backupId: null, linksChecked: 0, message: null, problems: [],
  };
}

const liveOf = (journal: Journal, phase: NoteOperationPhase): Live =>
  ({ id: journal.id, subject: subjectOf(journal), startedAt: journal.startedAt, phase, filesDone: 0, journal });

type Plan = MovePlan | TrashPlan | RestorePlan;

/** What was looked at and what would happen, as one value to compare. */
function fingerprintOf(plan: Plan, hashes: ReadonlyMap<string, string>): string {
  const files = affectedBy(plan).map(path => [path, hashes.get(path)]);
  return createHash("sha256").update(JSON.stringify([plan, files])).digest("hex");
}

/** A blocked plan cannot run. Its blockers still belong in the fingerprint in case they change. */
async function fingerprintOnDisk(root: string, plan: Plan): Promise<string> {
  const paths = plan.blockers.length > 0 ? [] : affectedBy(plan);
  return fingerprintOf(plan, await hashesOf(root, paths));
}

/** The files now in the vault that the change is about. */
function affectedBy(plan: Plan): string[] {
  switch (plan.kind) {
    case "move": return [...new Set([...plan.moves.map(move => move.from), ...plan.mayChange])].sort();
    case "trash": return plan.files;
    case "restore": return plan.alreadyThere.map(file => file.path);
  }
}

/** Every file the change writes, moves or removes, by its old and its new path. */
function touchedBy(plan: Plan): string[] {
  switch (plan.kind) {
    case "move": return [...affectedBy(plan), ...plan.moves.map(move => move.to)];
    case "trash": return plan.files;
    case "restore": return plan.files.map(file => file.path);
  }
}

async function hashesOf(root: string, paths: readonly string[]): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  for (const path of paths) {
    const hash = await hashAt(root, path);
    if (hash !== null) hashes.set(path, hash);
  }
  return hashes;
}

/** Why there can be no backup, and so no change; null when there can. */
const locationProblem = ({ location }: BackupContext): string | null =>
  location.state === "ready" ? null : location.state === "unset" ? LOCATION_UNSET : location.reason;

function trashProblems(context: BackupContext): string[] {
  const problem = locationProblem(context);
  return problem === null ? [] : [`${problem}. The trash is kept there`];
}

async function setupProblems(context: BackupContext): Promise<string[]> {
  const { root } = context;
  if (root === null) throw new HttpError(503, VAULT_UNAVAILABLE);
  const problems: string[] = [];
  const missing = locationProblem(context);
  if (missing !== null) problems.push(`${missing}. A backup is made before anything is moved`);
  const chosen = chosenMover();
  if (chosen.mover === null) problems.push(chosen.problem);
  else if (chosen.mover === "obsidian") {
    const problem = await bridgeProblem(root);
    if (problem !== null) problems.push(problem);
  }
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
  if (journal?.state !== "running" || isStructureChanging() || isStructureHeld() || await runsElsewhere(journal)) return journal;
  // Only a look, so an AI answer that began meanwhile is no error: the next look settles it.
  return isStructureHeld() ? journal : changeStructure(() => settleAbandoned(context));
}

export async function getOperations(): Promise<NoteOperationsDTO> {
  const context = await resolveBackupContext();
  const problems = await setupProblems(context);
  const answer = { vaultId: context.vaultId!, mover: chosenMover().mover, setupProblems: problems, trashProblems: trashProblems(context) };
  if (live) return { ...answer, operation: describeLive(live) };
  if (context.location.state !== "ready") return { ...answer, operation: null };
  try {
    const ready = await openBackupContext(answer.vaultId);
    const journal = await lastJournal(ready.store, ready.vaultId);
    if (journal === null) return { ...answer, operation: null };
    if (journal.state !== "running") return { ...answer, operation: describe(journal) };
    // Nobody waits for this answer to settle it: the page asks again while something runs.
    if (!isStructureChanging() && !isStructureHeld() && !(await runsElsewhere(journal))) {
      lastOperation(ready).catch((err: unknown) => console.error("Notes: an interrupted change could not be judged.", err));
    }
    return { ...answer, operation: describeLive(liveOf(journal, "checking")) };
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    return { ...answer, setupProblems: [...problems, err.message], trashProblems: [...answer.trashProblems, err.message], operation: null };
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
  const chosen = chosenMover();
  if (chosen.mover !== "obsidian") return { problem: chosen.mover === null ? chosen.problem : "Notes moves files itself here, without Obsidian" };
  const bridge = await connect(root);
  return { problem: "problem" in bridge ? bridge.problem : null };
}

/** Who carries out a move, and how Obsidian then spells links. */
type Executor = { mover: "app" } | { mover: "obsidian"; format: LinkFormat };

/** Plans `change` for the vault as `state` has it. `store` holds the trash, and is there for a restore. */
async function planFor(store: string | null, vaultId: string, root: string, state: ReadVault, change: NoteChangeDTO, executor: Executor): Promise<Plan> {
  switch (change.kind) {
    case "move": return planMoveIn(root, state, change.source, change.destination, executor);
    case "trash": {
      const stuck = [];
      for (const source of change.sources) if (state.folders.has(source)) stuck.push(...await stuckEntries(root, source));
      const plan = planTrash(state, change.sources, stuck);
      const sizes = new Map(state.tree.files.map(({ path, size }) => [path, size]));
      for (const path of plan.files.filter(file => sizes.get(file)! > MAX_RESTORED_BYTES)) {
        plan.blockers.push({ message: `${path} is larger than 2 GB, which could not be restored from here`, links: [] });
      }
      return plan;
    }
    case "restore": {
      const entry = store === null ? null : await openEntry(store, vaultId, change.entryId);
      if (entry === null) throw new HttpError(404, "There is no such entry in the trash");
      const there = entry.files.map(file => file.path).filter(path => state.files.has(path));
      return planRestore(state, entry, await hashesOf(root, there), await findDamaged(store!, entry.files));
    }
  }
}

async function planMoveIn(root: string, state: ReadVault, source: string, destination: string, executor: Executor): Promise<MovePlan> {
  const stuck = state.folders.has(source) ? await stuckEntries(root, source) : [];
  // The app never follows a link to another folder, and no path it writes goes through one.
  if (executor.mover === "app") return planAppMove(state, source, destination, stuck).plan;
  const plan = planMove(state, source, destination, executor.format, stuck);
  if (state.linkedFolders.length > 0) {
    plan.blockers.push({
      message: `The vault holds links to other folders (${state.linkedFolders.join(", ")}). Obsidian follows them and could change notes there, which no backup holds`,
      links: [],
    });
  }
  return plan;
}

function subjectOfPlan(plan: Plan, change: NoteChangeDTO): Subject {
  if (plan.kind === "move") return { kind: plan.kind, source: plan.source, destination: plan.destination };
  if (change.kind === "restore") return { kind: "restore", entries: plan.things.map(({ path }) => ({ id: change.entryId, path })) };
  return { kind: "trash", entries: plan.kind === "trash" ? plan.things.map(({ path }) => ({ id: newEntryId(), path })) : [] };
}

/**
 * Says what a change would do. Writes nothing to the vault.
 *
 * `assertAllowed` gets every file the change would touch, also notes in which only a link is rewritten,
 * and throws when the caller may not. Asked here once: a commit whose plan is no longer this one is refused.
 */
export async function previewOperation(
  vaultId: string, change: NoteChangeDTO, assertAllowed?: (paths: string[]) => Promise<void>,
): Promise<NoteOperationPreviewDTO> {
  const { context, root } = await openRoot(vaultId);
  const isMove = change.kind === "move";
  const problems = isMove ? await setupProblems(context) : trashProblems(context);
  let needsSetup = problems.length > 0;
  let lastId: string | undefined;
  if (change.kind === "restore") await openBackupContext(vaultId);
  if (isStructureChanging()) {
    problems.push("The vault is being reorganised. Wait until it is done");
  } else if (isStructureHeld()) {
    problems.push(STRUCTURE_HELD);
  } else if (context.location.state === "ready") {
    const last = await lastOperation(await openBackupContext(vaultId));
    lastId = last?.id;
    if (last?.state === "running") problems.push(RUNS_ELSEWHERE);
    else if (last?.state === "needs-recovery") problems.push(UNFINISHED);
  }
  const { mover } = chosenMover();
  const [state, bridge] = await Promise.all([
    readVault(root, false),
    // Obsidian may have to start for this, so not when it cannot be used anyway.
    isMove && mover === "obsidian" && problems.length === 0 ? connect(root) : null,
  ]);
  if (bridge && "problem" in bridge) {
    problems.push(bridge.problem);
    needsSetup = true;
  }
  const executor: Executor = mover === "app" ? { mover } : { mover: "obsidian", format: bridge && "format" in bridge ? bridge.format : "shortest" };
  const plan = await planFor(context.store, vaultId, root, state, change, executor);
  await assertAllowed?.(touchedBy(plan));
  const id = newOperationId(lastId);
  previews.set(id, { vaultId, change, subject: subjectOfPlan(plan, change), fingerprint: await fingerprintOnDisk(root, plan) });
  plan.blockers.unshift(...problems.map(message => ({ message, links: [] })));
  for (const old of previews.keys()) {
    if (previews.size <= MAX_PREVIEWS) break;
    previews.delete(old);
  }
  const common = { id, affected: affectedBy(plan), warnings: plan.warnings, blockers: plan.blockers, needsSetup };
  if (plan.kind !== "move") return { ...common, kind: plan.kind, entries: plan.things.map(summaryOf), links: plan.links };
  const { kind, source, destination, moves, updates } = plan;
  return { ...common, kind, source, destination, moves, updates };
}

/**
 * Starts the change that was shown as `id` and answers once its record is on disk; the rest goes on
 * without the caller. Sent again, it answers how that operation stands.
 */
export async function commitOperation(vaultId: string, id: string): Promise<NoteOperationDTO> {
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
      const current: Live | null = isStructureChanging() || isStructureHeld() ? null : {
        id, subject: preview.subject,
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
  // The last operation is the one with the highest ID. An ID from before it would hide this one, unfinished too.
  if (last && last.id >= id) throw lookAgain();

  const { change, fingerprint } = preview;
  const chosen = chosenMover();
  if (change.kind === "move" && chosen.mover === null) throw blocked(chosen.problem);
  const bridge = change.kind === "move" && chosen.mover === "obsidian" ? await connect(root) : null;
  if (bridge && "problem" in bridge) throw blocked(bridge.problem);
  const executor: Executor = chosen.mover === "app" ? { mover: "app" } : { mover: "obsidian", format: bridge?.format ?? "shortest" };
  const planNow = (state: ReadVault) => planFor(store, vaultId, root, state, change, executor);
  const state = await readVault(root, false);
  const plan = await planNow(state).catch(whenEntryIsGone);
  if (await fingerprintOnDisk(root, plan) !== fingerprint) throw lookAgain();
  if (plan.blockers.length > 0) throw blocked(plan.blockers[0]!.message);

  current.phase = "backup";
  // An empty vault has nothing to keep and no backup is made of it. Only a restore can start from one.
  const backup = plan.kind === "restore" && isEmpty(state) ? null : await createBackupBeforeChange(vaultId);
  const inventory = backup && await openInventory(store, vaultId, backup.id);
  // Takes time in a large vault, so it comes before the last look.
  const before = plan.kind === "move" ? await readBackedUpVault(store, inventory!) : null;
  // The vault may have changed between the look and the backup, or since, and what no backup holds too.
  const fresh = await readVault(root, false);
  if (inventory ? !isAsBackedUp(fresh, inventory) : !isEmpty(fresh)) throw lookAgain();
  const hashes = new Map(inventory?.files.map(file => [file.path, file.sha256]));
  const again = await planNow(fresh).catch(whenEntryIsGone);
  if (again.blockers.length > 0 || fingerprintOf(again, hashes) !== fingerprint) throw lookAgain();
  const affected = affectedBy(plan);
  const onDisk = await hashesOf(root, affected);
  if (affected.some(path => onDisk.get(path) !== hashes.get(path))) throw lookAgain();

  const common = {
    version: 1, id, vaultId, state: "running", owner: await thisProcess(),
    startedAt: current.startedAt, finishedAt: null, linksChecked: 0, message: null, problems: [],
  } as const;
  /** Puts the record on disk and answers the caller: whatever happens from here on is told by the record. */
  const begin = async (journal: Journal) => {
    await writeJournal(store, journal);
    previews.delete(id);
    current.journal = journal;
    current.phase = "moving";
    started(describeLive(current));
  };

  if (plan.kind === "move") {
    // Made of the bytes in the backup, which are the ones that are replaced.
    const byApp = plan.mover === "app" ? planAppMove(before!, plan.source, plan.destination) : null;
    if (byApp && (byApp.plan.blockers.length > 0 || !isDeepStrictEqual(byApp.plan.after, plan.after))) throw lookAgain();
    const journal: MoveJournal = {
      ...common, problems: [], kind: "move", mover: plan.mover, ...byApp && { after: plan.after }, source: plan.source, destination: plan.destination, backupId: backup!.id,
      moves: plan.moves.map(move => ({ ...move, step: "waiting" })),
      createFolders: plan.createFolders, removeFolders: plan.removeFolders, mayChange: plan.mayChange,
      before: affected.map(path => ({ path, sha256: hashes.get(path)! })),
      seen: [],
    };
    await begin(journal);
    try {
      const steps = byApp ? appSteps(root, { ...journal, after: plan.after }, byApp.contents) : { move: bridge!.move, finish: () => Promise.resolve(null) };
      const failure = await carryOut(store, root, journal, steps, current);
      current.phase = "verifying";
      await conclude(store, root, journal, before!, failure);
    } catch (err) {
      console.error("Notes: a change to the vault stopped.", err);
      await recordStop(context, journal, before!).catch(notRecorded);
    }
    return;
  }

  const entries = preview.subject.kind === "move" ? [] : preview.subject.entries;
  let journal: TrashJournal | RestoreJournal;
  let carryOutEntries: () => Promise<string | null>;
  const onFile = () => { current.filesDone++; };
  if (plan.kind === "trash") {
    const goes = new Set(plan.files);
    const files = inventory!.files.filter(file => goes.has(file.path)).sort((a, b) => (a.path < b.path ? -1 : 1));
    if (files.length !== goes.size || (await findDamaged(store, files)).length > 0) throw new HttpError(500, BACKUP_DAMAGED);
    const trash: TrashJournal = { ...common, problems: [], kind: "trash", entries, backupId: backup!.id, files, removeFolders: plan.removeFolders, gone: [] };
    const records = plan.things.map((thing, index): TrashRecord => ({
      version: 1, id: entries[index]!.id, vaultId, operationId: id, backupId: backup!.id, trashedAt: current.startedAt,
      path: thing.path, kind: thing.kind, folders: thing.folders, links: thing.links, restoredAt: null,
      files: files.filter(file => thing.files.includes(file.path)),
    }));
    carryOutEntries = () => removeFromVault(store, root, trash, records, onFile);
    journal = trash;
  } else {
    // With nothing backed up now, the bytes are those of the backup that the entry names.
    const entry = backup ? null : await openEntry(store, vaultId, entries[0]!.id);
    const restore: RestoreJournal = {
      ...common, problems: [], kind: "restore", entries, backupId: backup?.id ?? entry!.backupId,
      files: plan.files, alreadyThere: plan.alreadyThere, createFolders: plan.createFolders,
    };
    carryOutEntries = () => writeToVault(store, root, restore, onFile);
    journal = restore;
  }
  await begin(journal);
  let message: string | null = "The change was interrupted";
  try {
    message = await carryOutEntries();
  } catch (err) {
    console.error("Notes: a change to the vault stopped.", err);
  }
  current.phase = "verifying";
  await settleEntries(store, root, journal, message, true).catch(notRecorded);
}

const isEmpty = ({ tree }: ReadVault): boolean => tree.files.length === 0 && tree.folders.length === 0;

/** The entry was there when this was shown. */
function whenEntryIsGone(err: unknown): never {
  throw err instanceof HttpError && err.statusCode === 404 ? lookAgain() : err;
}

/** Left as running, so the next request that finds it settles it. */
const notRecorded = (err: unknown) => console.error("Notes: how a change to the vault stopped could not be recorded.", err);

async function openBackup({ store, vaultId }: ReadyContext, backupId: string): Promise<{ inventory: Inventory; before: HashedVault }> {
  const inventory = await openInventory(store, vaultId, backupId);
  return { inventory, before: await readBackedUpVault(store, inventory) };
}

async function openInventory(store: string, vaultId: string, backupId: string): Promise<Inventory> {
  const inventory = await readInventory(store, vaultId, backupId);
  if (!inventory) throw new HttpError(422, BACKUP_DAMAGED);
  return inventory;
}

/** Carries out the moves one by one, each recorded before and after. Null when all were confirmed. */
async function carryOut(store: string, root: string, journal: MoveJournal, steps: MoveSteps, progress: Live): Promise<MoveFailure | null> {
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
    const failure = await steps.move(move.from, move.to);
    if (failure) return failure;
    await record(move, "confirmed");
    progress.filesDone++;
  }
  const failure = await steps.finish();
  if (failure) return failure;
  await removeEmptyFolders(root, journal.removeFolders);
  return null;
}

/**
 * Whether these are the bytes the file had before the change or, when the app moves it, was to get from it.
 * Any other bytes were written by somebody else.
 */
function isKnownText(journal: MoveJournal, path: string, hash: string | undefined): boolean {
  const has = (files: MoveJournal["before"] | undefined) => files?.some(file => file.path === path && file.sha256 === hash) ?? false;
  return has(journal.before) || has(journal.after);
}

/**
 * Closes the operation as failed when the vault was looked at again and is as it was before. Edits are
 * told apart from damage by their bytes when the app does the move, else only when Obsidian was never
 * asked for anything. False when it is not so.
 */
async function closeAsFailed(store: string, root: string, journal: MoveJournal, before: HashedVault, now: HashedVault, message: string): Promise<boolean> {
  const isBack = journal.moves.every(({ from, to }) => now.hashes.has(from) && !now.hashes.has(to))
    && journal.removeFolders.every(folder => now.folders.has(folder));
  if (!isBack) return false;
  await removeEmptyFolders(root, [...journal.createFolders].reverse());
  const left = await readVault(root, true);
  const { wrong, since } = compareWithBefore(before, left, journal, NO_TROUBLE);
  const areEdits = journal.mover === "app"
    ? since.every(({ path }) => !isKnownText(journal, path, left.hashes.get(path)))
    : journal.moves.every(({ step }) => step === "waiting");
  if (wrong.length > 0 || since.length > 0 && !areEdits) return false;
  await close(store, journal, { state: "failed", message, problems: issuesOf(since) });
  return true;
}

const issuesOf = (differences: readonly { message: string }[]): NoteOperationIssueDTO[] =>
  differences.map(({ message }) => ({ message, links: [] }));

/** Looks at the disk until it is as expected or the time is over, then closes the operation. */
async function conclude(store: string, root: string, journal: MoveJournal, before: HashedVault, failure: MoveFailure | null): Promise<void> {
  const deadline = Date.now() + operationTiming.verifyMs;
  const cache: ReadCache = new Map();
  let good: ReadVault | null = null;
  for (;;) {
    const started = Date.now();
    const now = await readVault(root, true, cache);
    const verdict = verifyMove(before, now, journal);
    // What the app does is done when it says so. Obsidian may still be writing.
    const isOver = journal.mover === "app" || started >= deadline;
    if (verdict.problems.length === 0) {
      // Seen twice, because Obsidian may still be writing links that already led to the right file.
      if (isOver || good && sameTree(good.tree, now.tree)) {
        return close(store, journal, { state: "verified", linksChecked: verdict.linksChecked });
      }
      good = now;
    } else {
      good = null;
      if (isOver || failure?.refused) {
        const reason = failure?.message
          ?? (journal.mover === "app" ? "The move could not be finished" : "Obsidian said that it moved the files, but nothing changed on disk");
        if (await closeAsFailed(store, root, journal, before, now, `${reason}. Nothing was changed`)) return;
        const message = failure ? `${failure.message}. The rest was not started` : "The vault is not as it should be after the move";
        return recordTrouble(store, journal, before, await readVault(root, true, cache), message, true);
      }
    }
    // Reading a large vault takes a while itself, so the time between looks grows with it.
    await pause(Math.max(operationTiming.pauseMs, Date.now() - started));
  }
}

async function recordStop({ store, root }: ReadyContext, journal: MoveJournal, before: HashedVault): Promise<void> {
  if (journal.state !== "running" || root === null) return;
  await conclude(store, root, journal, before, { message: "The change was interrupted", refused: false });
}

/** Takes away what the app was writing when its process ended. */
async function clearLeftovers(store: string, root: string, journal: MoveJournal, before: HashedVault): Promise<void> {
  if (journal.mover !== "app") return;
  const moved = movedPaths(journal.moves);
  const { contents } = planAppMove(before, journal.source, journal.destination);
  // Not only the files with a new text: Put back writes any of them that is missing.
  await removeLeftovers(journal.before.flatMap(({ path, sha256 }) => [...new Set([path, moved.get(path) ?? path])].map(place => ({
    abs: inVault(root, place),
    // The new text on the way there, the old one on the way back.
    contents: async () => [...contents.has(path) ? [contents.get(path)!] : [], await readObject(store, sha256)],
  }))));
}

/** What is not right now: against the finished move, or against the old vault when nothing has moved. */
function problemsOf(before: HashedVault, now: HashedVault, journal: MoveJournal, known: KnownTrouble): NoteOperationIssueDTO[] {
  const { problems } = verifyMove(before, now, journal);
  const isAnyMoved = journal.moves.some(({ from, to }) => now.hashes.has(to) || !now.hashes.has(from));
  const { wrong, since } = compareWithBefore(before, now, journal, known);
  const undone = issuesOf([...wrong, ...known === NO_TROUBLE ? since : []]);
  return problems.length > 0 && isAnyMoved || undone.length === 0 ? problems : undone;
}

/** Keeps what is wrong, and the bytes of each file concerned as they are now. Without `before` its backup is gone. */
async function recordTrouble(
  store: string,
  journal: MoveJournal,
  before: HashedVault | null,
  now: HashedVault,
  message: string,
  wasWatched: boolean,
): Promise<void> {
  const targets = new Map(journal.moves.map(({ from, to }) => [from, to]));
  const paths = new Set(journal.before.map(file => file.path));
  let doubtful: ReadonlySet<string> = paths;
  if (journal.mover === "app") {
    // The hashes tell who wrote what, after a crash too. Files outside the plan are never touched, so they are left out.
    doubtful = new Set([...paths].filter(path => !isKnownText(journal, path, now.hashes.get(targets.get(path) ?? path) ?? now.hashes.get(path))));
  } else if (before) {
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
    ...before && (journal.mover === "app" ? { added: [], missingFolders: [] } : {
      added: [...[...now.hashes.keys()].filter(isNew(before.hashes)), ...[...now.folders].filter(isNew(before.folders))],
      missingFolders: [...before.folders].filter(folder => !now.folders.has(folder) && !journal.removeFolders.includes(folder)),
    }),
  });
}

const troubleOf = ({ seen, added, missingFolders }: MoveJournal): KnownTrouble =>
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
  if (journal.kind !== "move") {
    await settleEntries(store, root, journal, message, false);
    return journal;
  }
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
  await clearLeftovers(store, root, journal, before);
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
  const isAnyConfirmed = journal.mover === "obsidian" && journal.moves.some(({ step }) => step === "confirmed");
  if (!isAnyConfirmed && await closeAsFailed(store, root, journal, before, now, `${message}. Nothing had been moved`)) return journal;
  await recordTrouble(store, journal, before, await readVault(root, true), message, false);
  return journal;
}

/**
 * The vault before the change, with what was written since the trouble was recorded taken as it is
 * now: saving goes on meanwhile, and a note the GM mended by hand is not a new problem.
 */
function withLaterEdits(before: HashedVault, now: HashedVault, journal: MoveJournal): HashedVault {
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
    } else if (journal.mover === "app" ? !isKnownText(journal, path, current) && current !== hash
      : current !== (file ? (place === file.to ? file.sha256AtTo : file.sha256AtFrom) : hash)) {
      take(path, place);
    }
  }
  const planned = new Set([...journal.moves.flatMap(({ from, to }) => [from, to]), ...journal.added ?? now.hashes.keys()]);
  for (const path of now.hashes.keys()) if (!before.hashes.has(path) && !planned.has(path)) take(path, path);
  return { ...before, files: new Set(hashes.keys()), hashes, notes, canvases };
}

/** One of the three answers to an operation that needs recovery. For any other it only says how it stands. */
export async function recoverOperation(vaultId: string, id: string, action: NoteOperationRecovery): Promise<NoteOperationDTO> {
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

const stoppedPuttingBack = (err: unknown): HttpError => {
  console.error("Notes: putting back stopped.", errorCode(err), err);
  return err instanceof HttpError ? err : new HttpError(500, "Not everything could be put back. The server log has the details. You can try again");
};

async function recover(context: ReadyContext, journal: Journal, action: NoteOperationRecovery): Promise<void> {
  const { store, root, vaultId } = context;
  if (root === null) throw new HttpError(503, VAULT_UNAVAILABLE);
  if (journal.kind !== "move") {
    return recoverEntries(store, root, journal, action).catch((err: unknown) => { throw stoppedPuttingBack(err); });
  }
  if (journal.mover === "app") {
    // Putting back may have been stopped too. Without its backup nothing tells such a file from another.
    await openBackup(context, journal.backupId).then(({ before }) => clearLeftovers(store, root, journal, before))
      .catch((err: unknown) => console.error("Notes: temporary files could not be looked for.", err));
  }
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
      throw stoppedPuttingBack(err);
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
async function findBroken(context: ReadyContext, root: string, journal: MoveJournal): Promise<NoteOperationIssueDTO[]> {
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
