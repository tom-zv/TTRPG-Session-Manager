/** Whether a vault is as a move should have left it, judged by its bytes alone. */
import { isDeepStrictEqual } from "node:util";
import type { NoteOperationIssueDTO, NoteOperationLinkDTO } from "shared/DTO/notes/types.js";
import type { VaultLink } from "./links.js";
import { textAroundLinks } from "./links.js";
import { meaningOf, movedPaths, namedPath, placeOf, showsFirst, type MovePlan } from "./plan.js";
import { endingIn, isCanvas, pathsOf, readCanvas, textsOf, withReadableCanvases, type LinkedText, type VaultState, type VaultText } from "./vaultState.js";

/** The vault with the hash of every visible file. */
export interface HashedVault extends VaultState {
  hashes: ReadonlyMap<string, string>;
}

export type ExpectedMove = Pick<MovePlan, "moves" | "createFolders" | "removeFolders" | "mayChange"> & Partial<Pick<MovePlan, "mover" | "after">>;

export interface Verdict {
  problems: NoteOperationIssueDTO[];
  /** Links that led to a file before and do not lead there now. */
  broken: NoteOperationLinkDTO[];
  /** Links to moved files, and the links of moved notes, that lead where they did. */
  linksChecked: number;
  /** Files, by their old path, that hold something else than the move explains. */
  damaged: string[];
  /** Files outside the plan that changed or are gone, by path. */
  outside: string[];
}

type Listing = Pick<HashedVault, "hashes" | "folders">;

/** What was wrong when trouble was recorded. Whatever differs from it later was done by somebody since. */
export interface KnownTrouble {
  seen: readonly { from: string; sha256AtFrom: string | null }[];
  /** Files and folders that had not been there before. Null when that is not known. */
  added: readonly string[] | null;
  missingFolders: readonly string[];
}

export const NO_TROUBLE: KnownTrouble = { seen: [], added: [], missingFolders: [] };

export interface Differences {
  /** What keeps the vault from being as it was. */
  wrong: { path: string; message: string }[];
  /** What somebody clearly did after the trouble was recorded. */
  since: { path: string; message: string }[];
}

/**
 * Compares the vault with the one before the change: files, bytes and folders, and nothing extra. This
 * alone decides whether a change may be called undone. Files behind a symlink are in neither.
 */
export function compareWithBefore(
  before: Listing,
  now: Listing,
  { moves, createFolders, removeFolders }: Pick<ExpectedMove, "moves" | "createFolders" | "removeFolders">,
  known: KnownTrouble,
): Differences {
  const wrong: Differences["wrong"] = [];
  const since: Differences["since"] = [];
  const seen = new Map(known.seen.map(file => [file.from, file.sha256AtFrom]));
  const moved = movedPaths(moves);
  for (const [path, hash] of before.hashes) {
    const current = now.hashes.get(path);
    if (current === hash) continue;
    const isMovedAway = current === undefined && now.hashes.has(moved.get(path) ?? path);
    const wasFine = !isMovedAway && (!seen.has(path) || seen.get(path) === hash);
    (wasFine ? since : wrong).push({ path, message: current === undefined ? `${path} is not there` : `${path} has another content than before` });
  }
  for (const folder of before.folders) {
    if (now.folders.has(folder)) continue;
    const isOurs = removeFolders.includes(folder) || known.missingFolders.includes(folder);
    (isOurs ? wrong : since).push({ path: folder, message: `The folder ${folder} is not there` });
  }
  const added = new Set([...moves.map(({ to }) => to), ...createFolders, ...known.added ?? []]);
  for (const path of now.hashes.keys()) {
    if (before.hashes.has(path)) continue;
    (known.added === null || added.has(path) ? wrong : since).push({ path, message: `${path} was not there before` });
  }
  for (const folder of now.folders) {
    if (before.folders.has(folder)) continue;
    (known.added === null || added.has(folder) ? wrong : since).push({ path: folder, message: `The folder ${folder} was not there before` });
  }
  return { wrong, since };
}

/** A canvas without what a repair may change, or null when it is not a canvas. */
function canvasFrame(content: VaultText): unknown {
  const canvas = readCanvas(content.text);
  if (canvas === null) return null;
  const value = structuredClone(canvas.value);
  const nodes = value.nodes as Record<string, unknown>[];
  for (const { node, key } of canvas.files) nodes[node]![key] = "\0";
  for (const { node, text, links } of canvas.texts) nodes[node]!.text = textAroundLinks(text, links.links);
  return value;
}

export function verifyMove(vaultBefore: HashedVault, vaultNow: HashedVault, plan: ExpectedMove): Verdict {
  const isByApp = plan.mover === "app";
  const before = isByApp ? withReadableCanvases(vaultBefore) : vaultBefore;
  const now = isByApp ? withReadableCanvases(vaultNow) : vaultNow;
  const written = new Map(plan.after?.map(({ path, sha256 }) => [path, sha256]));
  const moved = movedPaths(plan.moves);
  const at = (path: string) => moved.get(path) ?? path;
  const changeable = new Set(plan.mayChange);
  const problems: NoteOperationIssueDTO[] = [];
  const damaged = new Set<string>();
  const outside: string[] = [];
  const broken: NoteOperationLinkDTO[] = [];
  let linksChecked = 0;
  const report = (message: string, links: NoteOperationLinkDTO[] = []) => problems.push({ message, links });

  // Every file at its place, with its bytes unless its links may change.
  const expected = new Set<string>();
  for (const [path, hash] of before.hashes) {
    const place = at(path);
    expected.add(place);
    const current = now.hashes.get(place);
    if (current === hash) continue;
    if (!moved.has(path) && !changeable.has(path)) outside.push(path);
    if (current === undefined) {
      damaged.add(path);
      report(place === path ? `${path} is gone` : `${path} is not at ${place}`);
    } else if (!changeable.has(path)) {
      damaged.add(path);
      report(`${place} was changed, though nothing in it had to`);
    } else if (isByApp && current !== written.get(path)) {
      damaged.add(path);
      report(`${place} does not hold the text that was written`);
    }
  }
  for (const path of now.hashes.keys()) {
    if (expected.has(path)) continue;
    report(moved.has(path) ? `${path} is still at its old place` : `${path} was not there before`);
  }
  for (const folder of plan.createFolders) if (!now.folders.has(folder)) report(`The folder ${folder} is missing`);
  for (const folder of plan.removeFolders) if (now.folders.has(folder)) report(`The old folder ${folder} is still there`);

  const pathsBefore = pathsOf(before.files, before.symlinks);
  const pathsNow = pathsOf(now.files, now.symlinks);
  const findLoosely = endingIn(before.files);

  /** Compares one link before and now. False when it says something else than the move explains. */
  const compare = (oldText: LinkedText, newText: LinkedText, old: VaultLink, current: VaultLink): boolean => {
    const written = namedPath(old);
    const isSpelledSame = oldText.text.slice(old.destination.start, old.destination.end)
      === newText.text.slice(current.destination.start, current.destination.end);
    if (written === "") return isSpelledSame;
    const wanted = meaningOf(old, pathsBefore, oldText.path).map(at);
    const reached = meaningOf(current, pathsNow, newText.path);
    if (wanted.length === 0) {
      // Broken for the app, but Obsidian may have found the file by the end of its path.
      if (isSpelledSame) return true;
      const loose = findLoosely(old, written).filter(path => moved.has(path)).map(at);
      return reached.length === 1 && loose.includes(reached[0]!);
    }
    const holds = wanted.length === 1
      ? reached.length === 1 && reached[0] === wanted[0]
      : reached.some(path => wanted.includes(path))
        && (!showsFirst(old, wanted[0]!) || reached[0] === wanted[0]);
    if (!holds) broken.push(placeOf(newText, current));
    else if (moved.has(oldText.path) || wanted.some(path => !before.files.has(path))) linksChecked++;
    return holds || isSpelledSame;
  };

  for (const [path, old] of [...before.notes, ...before.canvases]) {
    const place = at(path);
    const current = now.notes.get(place) ?? now.canvases.get(place);
    if (current === undefined || old.trouble === "size") continue;
    // Different bytes can read as the same text. Only a file behind a symlink has no hash.
    const hash = before.hashes.get(path);
    const isSame = hash === undefined ? old.text === current.text : hash === now.hashes.get(place);
    // Said above already.
    if (!isSame && !changeable.has(path)) continue;

    const oldTexts = textsOf(path, old);
    const newTexts = textsOf(place, current);
    const isReadable = old.trouble !== "encoding" && current.trouble !== "encoding";
    const isIntact = isSame || isReadable && (isCanvas(path)
      ? isDeepStrictEqual(canvasFrame(old), canvasFrame(current)) && canvasFrame(current) !== null
      : textAroundLinks(old.text, oldTexts[0]!.links.links) === textAroundLinks(current.text, newTexts[0]!.links.links));
    const isPaired = isIntact && oldTexts.length === newTexts.length && oldTexts.every((text, index) => {
      const links = newTexts[index]!.links.links;
      return text.links.links.length === links.length && text.links.links.every((link, i) => {
        const other = links[i]!;
        return link.syntax === other.syntax && link.where === other.where && link.fragment === other.fragment;
      });
    });
    if (!isPaired) {
      damaged.add(path);
      report(`${place} was changed in more than its links`);
      continue;
    }
    let isExplained = true;
    for (const [index, text] of oldTexts.entries()) {
      for (const [i, link] of text.links.links.entries()) {
        if (!compare(text, newTexts[index]!, link, newTexts[index]!.links.links[i]!)) isExplained = false;
      }
    }
    if (isCanvas(path)) {
      const newFiles = readCanvas(current.text)?.files ?? [];
      const byLower = new Map([...before.files].map(file => [file.toLowerCase(), file]));
      for (const [i, file] of (readCanvas(old.text)?.files ?? []).entries()) {
        const known = before.files.has(file.path) ? file.path : byLower.get(file.path.toLowerCase());
        const reached = newFiles[i]!.path;
        const holds = known !== undefined && moved.has(known) ? reached === at(known) : reached === file.path;
        if (holds) {
          if (known !== undefined && moved.has(known)) linksChecked++;
          continue;
        }
        broken.push({ path: place, line: 0, excerpt: reached });
        if (reached !== file.path) isExplained = false;
      }
    }
    if (!isExplained) damaged.add(path);
  }
  if (broken.length > 0) {
    report(`${broken.length === 1 ? "A link does" : `${broken.length} links do`} not lead where ${broken.length === 1 ? "it" : "they"} did before`, broken);
  }
  // Rewritten to something that leads nowhere, where nothing had led before either.
  for (const path of damaged) {
    if (!problems.some(problem => problem.message.includes(at(path)) || problem.links.some(link => link.path === at(path)))) {
      report(`A link in ${at(path)} was changed to something else`);
    }
  }
  return { problems, broken, linksChecked, damaged: [...damaged], outside };
}
