/**
 * What moving a file or folder would do when Obsidian does it, worked out from the vault's content alone.
 * `appPlan.ts` has the plan for a move by the app itself.
 */
import type { NoteFileMoveDTO, NoteMover, NoteOperationIssueDTO, NoteOperationLinkDTO } from "shared/DTO/notes/types.js";
import {
  decodeDestination,
  folderOf,
  isImageTarget,
  nameOf,
  resolveReference,
  type FoundReference,
  type VaultPaths,
} from "shared/domain/notes/noteReferences.js";
import { diskNameProblem, fileSuffix, newNameProblem } from "shared/domain/notes/vaultName.js";
import { validateFolderPath } from "shared/domain/notes/vaultPath.js";
import { excerptAround } from "../vaultStore.js";
import type { VaultLink } from "./links.js";
import { endingIn, pathsOf, readCanvas, textsOf, type LinkedText, type TextTrouble, type VaultState } from "./vaultState.js";

export const MAX_MOVED_FILES = 500;

/** How Obsidian spells a link: by name while only one file has it, or always by the whole path. */
export type LinkFormat = "shortest" | "absolute";

export interface MovePlan {
  kind: "move";
  /** Who carries it out. */
  mover: NoteMover;
  source: string;
  destination: string;
  moves: NoteFileMoveDTO[];
  /** Made before the first move, a folder before what it holds. */
  createFolders: string[];
  /** Empty after the last move, and removed the other way round. */
  removeFolders: string[];
  /** Links that will be rewritten. */
  updates: NoteOperationLinkDTO[];
  /** Notes and canvases, by their old path, whose links may be rewritten. Every other file keeps its bytes. */
  mayChange: string[];
  /** What each rewritten file ends with, by its old path. Empty for Obsidian, whose spelling is not known before. */
  after: { path: string; sha256: string }[];
  warnings: NoteOperationIssueDTO[];
  blockers: NoteOperationIssueDTO[];
}

/** An entry inside a chosen folder that cannot be moved or removed with it. */
export interface StuckEntry {
  path: string;
  what: "hidden" | "symlink" | "special";
}

export const movedPaths = (moves: readonly NoteFileMoveDTO[]): Map<string, string> =>
  new Map(moves.map(({ from, to }) => [from, to]));

/** The files a link may lead to; none when it is broken or leads out of the vault. */
export function meaningOf(link: FoundReference, paths: VaultPaths, from: string): string[] {
  const { resolution } = resolveReference(link, paths, from);
  if (resolution?.status === "resolved") return [resolution.path];
  return resolution?.status === "ambiguous" ? resolution.candidates : [];
}

/** The path a link names, decoded where Markdown encodes it. */
export const namedPath = ({ syntax, target }: FoundReference): string =>
  syntax === "markdown" || syntax === "markdown-image" ? decodeDestination(target) ?? target : target;

/** Whether a link that can mean several files shows the first of them, as an image does. */
export const showsFirst = ({ syntax }: FoundReference, first: string): boolean =>
  (syntax === "embed" || syntax === "markdown-image") && isImageTarget(first);

/** Where a link stands, for the GM. */
export function placeOf(text: LinkedText, { range, line }: FoundReference): NoteOperationLinkDTO {
  const start = Math.max(text.text.lastIndexOf("\n", range.start - 1), text.text.lastIndexOf("\r", range.start - 1)) + 1;
  const rest = /^[^\r\n]*/.exec(text.text.slice(start))![0];
  const excerpt = excerptAround(rest, range.start - start, Math.min(range.end - range.start, rest.length - range.start + start));
  return { path: text.path, line: text.node === null ? line : 0, excerpt: excerpt.replace(/^\uFEFF/, "") };
}

export const issue = (message: string, links: NoteOperationLinkDTO[] = []): NoteOperationIssueDTO => ({ message, links });

export const isIn = (folder: string, path: string): boolean => path.startsWith(`${folder}/`);

export const count = (amount: number, one: string) => `${amount} ${one}${amount === 1 ? "" : "s"}`;

export interface Layout {
  moves: NoteFileMoveDTO[];
  createFolders: string[];
  removeFolders: string[];
}

/** The files and folders that change place, or why they cannot. */
export function planLayout(
  state: VaultState, source: string, destination: string, stuck: readonly StuckEntry[], mover: NoteMover,
): Layout | string[] {
  const { files, folders, symlinks } = state;
  if (validateFolderPath(source)) return ["That file or folder cannot be moved from here"];
  const isFolder = folders.has(source);
  if (symlinks.includes(source)) return [`${source} is a link to another place and cannot be moved here`];
  if (!isFolder && !files.has(source)) return [`${source} is not in the vault any more`];
  if (destination === source) return ["That is where it is now"];

  const invalid = validateFolderPath(destination);
  const name = nameOf(destination);
  const parent = folderOf(destination);
  const problem = name === nameOf(source) ? diskNameProblem(name) : newNameProblem(name);
  if (problem) return [problem];
  if (invalid) return [invalid];
  if (!isFolder && fileSuffix(destination) !== fileSuffix(source)) {
    return [`The name has to keep its ending ${fileSuffix(source) || "(none)"}`];
  }
  if (isFolder && isIn(source, destination)) return ["A folder cannot be moved into itself"];
  if (parent !== "" && !folders.has(parent)) return [`There is no folder ${parent}`];

  const caseOnly = destination.toLowerCase() === source.toLowerCase();
  if (caseOnly && isFolder) return [`${mover === "app" ? "Notes" : "Obsidian"} cannot change only the capital letters of a folder. Rename it to something else first`];
  const wanted = destination.toLowerCase();
  const taken = [...files, ...folders, ...symlinks].find(path => path !== source && path.toLowerCase() === wanted);
  if (taken !== undefined) return [`${taken} already exists`];
  if (!isFolder) return { moves: [{ from: source, to: destination }], createFolders: [], removeFolders: [] };

  const problems = stuck.map(({ path, what }) => ({
    hidden: `The folder holds the hidden entry ${path}, which cannot be moved along`,
    symlink: `The folder holds ${path}, a link to another place, which cannot be moved along`,
    special: `The folder holds ${path}, which is not an ordinary file`,
  })[what]);
  const at = (path: string) => destination + path.slice(source.length);
  const moves = [...files].filter(path => isIn(source, path)).sort().map(from => ({ from, to: at(from) }));
  if (moves.length > MAX_MOVED_FILES) problems.push(`The folder holds ${moves.length} files. At most ${MAX_MOVED_FILES} can be moved at once`);
  for (const { from, to } of moves) {
    const bad = diskNameProblem(nameOf(from)) ?? validateFolderPath(to);
    if (bad) problems.push(`${from} cannot be moved: ${bad}`);
  }
  if (problems.length > 0) return problems;
  const inside = [source, ...[...folders].filter(path => isIn(source, path))].sort();
  return { moves, createFolders: inside.map(at), removeFolders: [...inside].reverse() };
}

const TROUBLE: Record<TextTrouble, (path: string) => string> = {
  bom: path => `${path} starts with a byte order mark, and Obsidian would damage it. Save it as UTF-8 without BOM first`,
  encoding: path => `${path} is not saved as UTF-8, and Obsidian would damage it`,
  size: path => `${path} is too large for its links to be checked, and may hold one that has to change`,
  link: path => `${path} is a link to another place, so no backup holds it`,
};

/** Whether a text too large to scan could hold a link to one of `names`. */
export function mentions(text: string, names: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return names.some(name => {
    const stem = name.replace(/\.md$/i, "");
    return lower.includes(stem.toLowerCase()) || lower.includes(encodeURI(stem).toLowerCase());
  });
}

/**
 * Plans the move of `source` to `destination` by Obsidian. `stuck` lists what the walk found in the moved folder
 * that cannot be moved. Nothing is read or written.
 */
export function planMove(
  state: VaultState,
  source: string,
  destination: string,
  format: LinkFormat = "shortest",
  stuck: readonly StuckEntry[] = [],
): MovePlan {
  const plan: MovePlan = {
    kind: "move", mover: "obsidian", source, destination, moves: [], createFolders: [], removeFolders: [], updates: [], mayChange: [], after: [], warnings: [], blockers: [],
  };
  const layout = planLayout(state, source, destination, stuck, "obsidian");
  if (Array.isArray(layout)) return { ...plan, blockers: layout.map(message => issue(message)) };
  Object.assign(plan, layout);

  const moved = movedPaths(plan.moves);
  const at = (path: string) => moved.get(path) ?? path;
  const filesAfter = [...state.files].map(at);
  const before = pathsOf(state.files, state.symlinks);
  const after = pathsOf(filesAfter, state.symlinks);
  const findLoosely = endingIn(state.files);
  const nameCounts = new Map<string, number>();
  for (const path of [...filesAfter, ...state.symlinks]) {
    const name = nameOf(path).toLowerCase();
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  /** How Obsidian will write a link to a file at its new place. */
  const spelled = (path: string, link: FoundReference): string => {
    const text = format === "shortest" && nameCounts.get(nameOf(path).toLowerCase()) === 1 ? nameOf(path) : path;
    return link.syntax === "wikilink" || link.syntax === "embed" ? text.replace(/\.md$/, "") : text;
  };

  const retargeted: NoteOperationLinkDTO[] = [];
  const ambiguous: NoteOperationLinkDTO[] = [];
  const found: NoteOperationLinkDTO[] = [];
  const unrepaired: NoteOperationLinkDTO[] = [];
  const fragile: NoteOperationLinkDTO[] = [];
  const layoutLost = new Set<string>();
  const willChange = new Set<string>();
  const mayChange = new Set<string>();

  const examine = (text: LinkedText): void => {
    const { path } = text;
    const newPath = at(path);
    const isMoved = moved.has(path);
    /** What Obsidian rewrites, or may: the file changes, and so do these surroundings. */
    const rewrites = (link: VaultLink) => {
      willChange.add(path);
      if (link.fragile) fragile.push(placeOf(text, link));
      if (link.where === "properties" && !text.links.propertiesKeepLayout) layoutLost.add(path);
    };

    for (const link of text.links.links) {
      const written = namedPath(link);
      // A link within its own note names no file.
      if (written === "") continue;
      const targets = meaningOf(link, before, path);
      const seen = targets.length > 0 ? targets : findLoosely(link, written);
      const leadsToMoved = seen.some(target => moved.has(target));
      if (leadsToMoved || (isMoved && seen.length > 0)) mayChange.add(path);

      const unchanged = meaningOf(link, after, newPath);
      const isSame = (reached: string[], wanted: string) => reached.length === 1 && reached[0] === wanted;
      const [first] = targets;
      if (first === undefined) {
        if (leadsToMoved) rewrites(link);
        if (unchanged.length > 0) found.push(placeOf(text, link));
        continue;
      }
      if (targets.length > 1) {
        // Obsidian may write the link anew when any of them moves, and it need not mean the one that is shown.
        if (showsFirst(link, first) && (leadsToMoved || unchanged[0] !== at(first))) retargeted.push(placeOf(text, link));
        else if (leadsToMoved || unchanged.some(target => !targets.includes(target))) ambiguous.push(placeOf(text, link));
        if (leadsToMoved || isMoved) rewrites(link);
        continue;
      }

      const wanted = at(first);
      if (moved.has(first)) {
        const target = spelled(wanted, link);
        const [start, end] = [link.destination.start, link.destination.end];
        if (target === written && text.text.slice(start, end).trim() === link.target) {
          if (!isSame(unchanged, wanted)) retargeted.push(placeOf(text, link));
          continue;
        }
        rewrites(link);
        plan.updates.push(placeOf(text, link));
        if (!isSame(meaningOf({ ...link, target: encodeFor(link, target) }, after, newPath), wanted)) retargeted.push(placeOf(text, link));
      } else if (!isMoved || !written.includes("/")) {
        if (!isSame(unchanged, wanted)) retargeted.push(placeOf(text, link));
      } else {
        // A path from the note's own folder: Obsidian writes it again when the note moves.
        rewrites(link);
        if (isSame(unchanged, wanted)) continue;
        plan.updates.push(placeOf(text, link));
        const target = encodeFor(link, spelled(wanted, link));
        if (!isSame(meaningOf({ ...link, target }, after, newPath), wanted)) retargeted.push(placeOf(text, link));
      }
    }

    for (const link of text.links.unrepaired) {
      const targets = meaningOf(link, before, path);
      const now = meaningOf(link, after, newPath);
      if (targets.length > 0 && !targets.map(at).every(target => now.includes(target))) unrepaired.push(placeOf(text, link));
    }
  };

  const names = [...new Set(plan.moves.flatMap(({ from, to }) => [nameOf(from), nameOf(to)]))];
  for (const [path, content] of state.notes) {
    if (content.trouble !== "size") {
      for (const text of textsOf(path, content)) examine(text);
    } else if (mentions(content.text, names) || moved.has(path)) {
      willChange.add(path);
    }
  }
  const canvases: string[] = [];
  const unreadable: string[] = [];
  for (const [path, content] of state.canvases) {
    const canvas = content.trouble === null ? readCanvas(content.text) : null;
    if (canvas === null) {
      if (!mentions(content.text, names) && !(content.trouble !== null && moved.has(path))) continue;
      if (content.trouble === null) unreadable.push(path);
      else willChange.add(path);
      continue;
    }
    for (const text of textsOf(path, content)) examine(text);
    const lower = new Map(plan.moves.map(({ from }) => [from.toLowerCase(), from]));
    if (canvas.files.some(file => lower.has(file.path.toLowerCase()))) {
      willChange.add(path);
      mayChange.add(path);
    }
    if (mayChange.has(path)) canvases.push(path);
  }
  // A linked note is in no backup. A move that would rewrite one is blocked, so none of them changes here.
  plan.mayChange = [...mayChange].filter(path => !state.symlinks.includes(path)).sort();

  const block = (message: string, links?: NoteOperationLinkDTO[]) => plan.blockers.push(issue(message, links));
  const warn = (message: string, links?: NoteOperationLinkDTO[]) => plan.warnings.push(issue(message, links));
  for (const path of willChange) {
    const trouble = (state.notes.get(path) ?? state.canvases.get(path))?.trouble;
    if (trouble) block(TROUBLE[trouble](path));
  }
  if (retargeted.length > 0) {
    block(`${count(retargeted.length, "link")} would lead to another file or could then mean several. Write the whole path in them, or choose another name`, retargeted);
  }
  if (fragile.length > 0) {
    block("Obsidian would damage these links, because their label holds an image or runs over two lines. Change them first", fragile);
  }
  for (const path of layoutLost) {
    block(`The properties of ${path} hold a link that has to change, and Obsidian would also rewrite the rest of them. Open the note in Obsidian and change a property there first, or take the link out`);
  }
  if (unrepaired.length > 0) warn("Obsidian does not repair these links. They will be broken", unrepaired);
  if (found.length > 0) warn("These links lead nowhere now and will find a file afterwards", found);
  if (ambiguous.length > 0) warn("These links can mean several files, one of which moves", ambiguous);
  if (canvases.length > 0) warn(`Obsidian will write ${canvases.length === 1 ? "this canvas" : "these canvases"} again: ${canvases.join(", ")}`);
  if (unreadable.length > 0) warn(`${unreadable.join(", ")} cannot be read as a canvas. What it points at stays as it is`);
  return plan;
}

function encodeFor({ syntax }: FoundReference, path: string): string {
  return syntax === "markdown" || syntax === "markdown-image" ? encodeURI(path).replace(/#/g, "%23") : path;
}
