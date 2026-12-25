/** What removing files, or bringing them back, would do. Worked out from the vault's content alone. */
import type { NoteEntryKind, NoteEntrySummaryDTO, NoteOperationIssueDTO, NoteOperationLinkDTO } from "shared/DTO/notes/types.js";
import { folderOf, isImageTarget, nameOf, type FoundReference } from "shared/domain/notes/noteReferences.js";
import { validateFolderPath } from "shared/domain/notes/vaultPath.js";
import type { InventoryFile } from "../vaultBackup/format.js";
import { count, isIn, issue, meaningOf, mentions, namedPath, placeOf, showsFirst, type StuckEntry } from "../operations/plan.js";
import { endingIn, isNote, pathsOf, readCanvas, textsOf, type VaultState } from "../operations/vaultState.js";
import type { TrashedLink, TrashRecord } from "./trashStore.js";

export const MAX_TRASHED_FILES = 500;

/** One thing that was chosen, with all it holds. */
export interface TrashedThing {
  path: string;
  kind: NoteEntryKind;
  files: string[];
  /** As in `TrashRecord.folders`. */
  folders: string[];
  links: TrashedLink[];
}

interface CommonPlan {
  things: TrashedThing[];
  /** Links that will be broken, or will work again. */
  links: NoteOperationLinkDTO[];
  warnings: NoteOperationIssueDTO[];
  blockers: NoteOperationIssueDTO[];
}

export interface TrashPlan extends CommonPlan {
  kind: "trash";
  files: string[];
  /** Deepest first. */
  removeFolders: string[];
}

export interface RestorePlan extends CommonPlan {
  kind: "restore";
  /** The files that have to be written. */
  files: InventoryFile[];
  /** Files of the entry that have their old bytes at their old place. */
  alreadyThere: InventoryFile[];
  /** A folder before what it holds. */
  createFolders: string[];
}

export function summaryOf({ path, kind, files, folders }: Pick<TrashedThing, "path" | "kind" | "files" | "folders">): NoteEntrySummaryDTO {
  const notes = files.filter(isNote).length;
  const images = files.filter(isImageTarget).length;
  return { path, kind, notes, images, others: files.length - notes - images, folders: Math.max(0, folders.length - 1) };
}

const kindOf = (path: string): NoteEntryKind => (isNote(path) ? "note" : isImageTarget(path) ? "image" : "file");

const STUCK: Record<StuckEntry["what"], (path: string) => string> = {
  hidden: path => `The folder holds the hidden entry ${path}, which no backup holds`,
  symlink: path => `The folder holds ${path}, a link to another place, which no backup holds`,
  special: path => `The folder holds ${path}, which is not an ordinary file`,
};

function chooseThings(state: VaultState, sources: readonly string[], stuck: readonly StuckEntry[]): TrashedThing[] | string[] {
  const { files, folders, symlinks } = state;
  const problems: string[] = [];
  const things: TrashedThing[] = [];
  for (const [index, path] of sources.entries()) {
    if (validateFolderPath(path)) problems.push(`${path} cannot be removed from here`);
    else if (symlinks.includes(path)) problems.push(`${path} is a link to another place and cannot be removed here`);
    else if (sources.indexOf(path) !== index) problems.push(`${path} was chosen twice`);
    else if (sources.some(other => isIn(other, path))) problems.push(`${path} is in a folder that was chosen too`);
    else if (folders.has(path)) {
      things.push({
        path, kind: "folder", links: [],
        files: [...files].filter(file => isIn(path, file)).sort(),
        folders: [path, ...[...folders].filter(folder => isIn(path, folder))].sort(),
      });
    } else if (files.has(path)) things.push({ path, kind: kindOf(path), files: [path], folders: [], links: [] });
    else problems.push(`${path} is not in the vault any more`);
  }
  problems.push(...stuck.map(({ path, what }) => STUCK[what](path)));
  const total = things.reduce((sum, thing) => sum + thing.files.length, 0);
  if (total > MAX_TRASHED_FILES) problems.push(`That is ${total} files. At most ${MAX_TRASHED_FILES} can go to the trash at once`);
  return problems.length > 0 ? problems : things;
}

/** A link, and the files it may lead to before and after the change. */
interface SeenLink {
  link: FoundReference;
  /** Where it stands. */
  place: () => NoteOperationLinkDTO;
  before: string[];
  after: string[];
  /** Files Obsidian may still open afterwards, by the end of the path, although the app finds none. */
  onlyObsidian: string[];
}

/** Goes over every link in the notes and canvases whose path is not in `skip`, comments and properties included. */
export function eachLink(state: VaultState, after: ReadonlySet<string>, skip: ReadonlySet<string>, see: (seen: SeenLink) => void): void {
  const pathsBefore = pathsOf(state.files, state.symlinks);
  const pathsAfter = pathsOf(after, state.symlinks);
  const looselyBefore = endingIn(state.files);
  const looselyAfter = endingIn(after);
  for (const [path, content] of [...state.notes, ...state.canvases]) {
    if (skip.has(path) || content.trouble === "size") continue;
    for (const text of textsOf(path, content)) {
      for (const link of [...text.links.links, ...text.links.unrepaired]) {
        const written = namedPath(link);
        // A link within its own note names no file.
        if (written === "") continue;
        const strict = [meaningOf(link, pathsBefore, path), meaningOf(link, pathsAfter, path)] as const;
        // Broken for the app, but Obsidian may find a file by the end of its path.
        const [before, now] = strict[0].length + strict[1].length > 0 ? strict : [looselyBefore(link, written), looselyAfter(link, written)];
        const onlyObsidian = strict[0].length > 0 && now.length === 0 ? looselyAfter(link, written) : [];
        see({ link, place: () => placeOf(text, link), before, after: now, onlyObsidian });
      }
    }
  }
}

/** The places in canvases that show a file by its path; `path` is as the vault spells it. */
export function* canvasPlaces(state: VaultState, skip: ReadonlySet<string>, files: ReadonlySet<string>): Generator<{ path: string; place: NoteOperationLinkDTO }> {
  const byLower = new Map([...files].map(file => [file.toLowerCase(), file]));
  for (const [canvas, content] of state.canvases) {
    if (skip.has(canvas)) continue;
    for (const file of readCanvas(content.text)?.files ?? []) {
      const path = byLower.get(file.path.toLowerCase());
      if (path !== undefined) yield { path, place: { path: canvas, line: 0, excerpt: file.path } };
    }
  }
}

/** Notes and canvases that are too large, not UTF-8 or damaged, so that a link in them may be missed. */
export const unscannedTexts = ({ notes, canvases }: VaultState): string[] =>
  [...notes, ...canvases]
    .filter(([path, { text, trouble }]) => trouble === "size" || trouble === "encoding" || canvases.has(path) && readCanvas(text) === null)
    .map(([path]) => path);

/** Notes and canvases whose links to one of `files` may have been missed. */
function maybeLinking(state: VaultState, skip: ReadonlySet<string>, files: readonly string[]): string[] {
  const names = [...new Set(files.map(nameOf))];
  // Bytes that are not UTF-8 may spell a name that does not read as it.
  // eslint-disable-next-line no-control-regex
  const isPlain = names.every(name => /^[\x00-\x7f]*$/.test(name));
  return unscannedTexts(state).filter(path => {
    if (skip.has(path)) return false;
    const { text, trouble } = (state.notes.get(path) ?? state.canvases.get(path))!;
    return mentions(text, names) || trouble === "encoding" && !isPlain;
  });
}

const sayDoubtful = (paths: readonly string[]) =>
  issue(`${paths.join(", ")} could not be read completely (too large, not saved as UTF-8 or damaged) and may hold a link too`);

/** Plans the removal of `sources`. `stuck` lists what the walk found in them that no backup holds. */
export function planTrash(state: VaultState, sources: readonly string[], stuck: readonly StuckEntry[] = []): TrashPlan {
  const plan: TrashPlan = { kind: "trash", things: [], files: [], removeFolders: [], links: [], warnings: [], blockers: [] };
  const chosen = chooseThings(state, sources, stuck);
  const things = chosen.filter(thing => typeof thing !== "string");
  if (things.length < chosen.length) {
    return { ...plan, blockers: chosen.filter(thing => typeof thing === "string").map(message => issue(message)) };
  }
  const owner = new Map(things.flatMap(thing => thing.files.map(file => [file, thing] as const)));
  const gone = new Set(owner.keys());
  const after = new Set([...state.files].filter(file => !gone.has(file)));

  const retargeted: NoteOperationLinkDTO[] = [];
  const narrowed: NoteOperationLinkDTO[] = [];
  const elsewhere: NoteOperationLinkDTO[] = [];
  eachLink(state, after, gone, ({ link, place: placeNow, before, after: now, onlyObsidian }) => {
    const target = before.find(path => gone.has(path));
    if (target === undefined) return;
    const place = placeNow();
    const [first] = before;
    // An image shows the first of several, and that one stays.
    if (before.length > 1 && now.length > 0 && showsFirst(link, first!) && !gone.has(first!)) return;
    const others = before.filter(path => !gone.has(path));
    owner.get(target)!.links.push({ ...place, ...others.length > 0 && { others } });
    if (now.length === 0) {
      plan.links.push(place);
      if (onlyObsidian.length > 0) elsewhere.push(place);
    } else if (before.length === 1 || showsFirst(link, first!)) retargeted.push(place);
    else narrowed.push(place);
  });
  for (const { path, place } of canvasPlaces(state, gone, gone)) {
    owner.get(path)!.links.push(place);
    plan.links.push(place);
  }

  if (retargeted.length > 0) {
    plan.blockers.push(issue(`${count(retargeted.length, "link")} would lead to another file of that name afterwards. Write the whole path in them, or rename one of the files first`, retargeted));
  }
  if (narrowed.length > 0) plan.warnings.push(issue("These links can mean several files now, and will mean one of the others afterwards", narrowed));
  if (elsewhere.length > 0) plan.warnings.push(issue("Broken here, but Obsidian may open another file whose path ends the same", elsewhere));
  const doubtful = maybeLinking(state, gone, [...gone]);
  if (doubtful.length > 0) plan.warnings.push(sayDoubtful(doubtful));
  const removeFolders = things.flatMap(thing => thing.folders).sort().reverse();
  return { ...plan, things, files: [...gone].sort(), removeFolders };
}

/** Every folder that has to be there for `path`, the outermost first. */
const parentsOf = (path: string): string[] => (folderOf(path) === "" ? [] : [...parentsOf(folderOf(path)), folderOf(path)]);

/**
 * Plans bringing `record` back. `hashes` are those of the files at its paths now, `damaged` its files
 * whose stored bytes are lost.
 */
export function planRestore(state: VaultState, record: TrashRecord, hashes: ReadonlyMap<string, string>, damaged: readonly string[]): RestorePlan {
  const files = record.files.map(file => file.path);
  const plan: RestorePlan = {
    kind: "restore", files: [], alreadyThere: [], createFolders: [], links: [], warnings: [], blockers: [],
    things: [{ path: record.path, kind: record.kind, files, folders: record.folders, links: record.links }],
  };
  const block = (message: string, links: NoteOperationLinkDTO[] = []) => plan.blockers.push(issue(message, links));
  const byLower = new Map<string, string[]>();
  for (const path of [...state.files, ...state.folders, ...state.symlinks]) {
    const key = path.toLowerCase();
    byLower.set(key, [...byLower.get(key) ?? [], path]);
  }
  const at = (path: string): string[] => byLower.get(path.toLowerCase()) ?? [];

  for (const folder of [...new Set([...parentsOf(record.path), ...record.folders])]) {
    const [there] = at(folder).filter(path => path !== folder || !state.folders.has(folder));
    if (there !== undefined) block(`The folder ${folder} is needed, and ${there} has that name. Rename that first`);
    else if (!state.folders.has(folder)) plan.createFolders.push(folder);
  }
  for (const file of record.files) {
    const [there] = at(file.path).filter(path => path !== file.path || hashes.get(path) !== file.sha256);
    if (there !== undefined) block(`Something else is at ${there} now. Rename or move that first`);
    else if (state.files.has(file.path)) plan.alreadyThere.push(file);
    else plan.files.push(file);
  }
  for (const path of damaged) block(`The stored copy of ${path} is missing or damaged. Look for it in an older backup`);
  if (plan.blockers.length > 0) return plan;

  const back = new Set(plan.files.map(file => file.path));
  const own = new Set(files);
  const after = new Set([...state.files, ...back]);
  const narrowedOnce = (place: NoteOperationLinkDTO) => record.links.find(link => link.path === place.path && link.excerpt === place.excerpt)?.others;
  const retargeted: NoteOperationLinkDTO[] = [];
  const widened: NoteOperationLinkDTO[] = [];
  eachLink(state, after, own, ({ link, place: placeNow, before, after: now }) => {
    if (!now.some(path => back.has(path))) return;
    const place = placeNow();
    if (before.length === 0) {
      plan.links.push(place);
      return;
    }
    if (showsFirst(link, before[0]!)) {
      if (now[0] !== before[0]) retargeted.push(place);
      return;
    }
    // It could mean several files before the removal too, and no other than those.
    const others = narrowedOnce(place);
    const isAsBefore = others !== undefined && now.length > 1 && before.every(path => others.includes(path));
    if (before.length === 1 && !isAsBefore) retargeted.push(place);
    else widened.push(place);
  });
  for (const { place } of canvasPlaces(state, own, back)) plan.links.push(place);
  if (retargeted.length > 0) {
    block(`${count(retargeted.length, "link")} would lead to another file or could then mean several. Rename the file they lead to now, or write the whole path in them`, retargeted);
  }
  if (widened.length > 0) plan.warnings.push(issue("These links can mean several files, one of which comes back", widened));
  return plan;
}
