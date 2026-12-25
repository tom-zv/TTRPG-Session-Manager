/**
 * The plan of a move that the app carries out itself, with the new text of every file whose links have to
 * change. A link is written again only when it would no longer lead to its file. The finished vault is
 * simulated and checked before anything is written. Nothing is read or written here.
 */
import type { NoteOperationLinkDTO } from "shared/DTO/notes/types.js";
import { scanActions } from "shared/domain/notes/actionScanner.js";
import { hashContent } from "../vaultStore.js";
import { patchCanvas, splice, type StringPatch } from "./canvasSource.js";
import { linksOf } from "./links.js";
import { respell } from "./linkSpelling.js";
import { headingThatLoses } from "./lostPassages.js";
import {
  count, issue, meaningOf, mentions, movedPaths, namedPath, placeOf, planLayout, showsFirst, type MovePlan, type StuckEntry,
} from "./plan.js";
import {
  endingIn, pathsOf, readCanvas, textOf, textsOf, withReadableCanvases, type LinkedText, type TextTrouble,
} from "./vaultState.js";
import { verifyMove, type HashedVault } from "./verify.js";

export interface AppMove {
  plan: MovePlan;
  /** The whole new content of each file in `plan.after`, by its old path. */
  contents: Map<string, Buffer>;
}

/** Why a file whose links have to change cannot be written. */
const TROUBLE: Record<Exclude<TextTrouble, "bom">, (path: string) => string> = {
  encoding: path => `${path} is not saved as UTF-8, so its links cannot be changed without damage. Save it as UTF-8 first`,
  size: path => `${path} is too large for its links to be checked, and may hold one that has to change`,
  link: path => `${path} is a link to another place, so no backup holds it`,
};

interface Patch {
  /** Which link of the text. */
  index: number;
  start: number;
  end: number;
  text: string;
}

/** The first link of the changed text that does not read as before, apart from what was put in; null when all do. */
function firstMisread({ text, links: { links, unrepaired } }: LinkedText, changed: string, patches: readonly Patch[]): number | null {
  const now = linksOf(changed);
  const byIndex = new Map(patches.map(patch => [patch.index, patch]));
  let shift = 0;
  for (const [index, link] of links.entries()) {
    const patch = byIndex.get(index);
    const found = now.links[index];
    const isRead = found !== undefined && found.syntax === link.syntax && found.where === link.where && found.fragment === link.fragment
      && found.destination.start === link.destination.start + shift && found.target === (patch?.text ?? link.target);
    if (!isRead) return index;
    if (patch) shift += patch.text.length - (patch.end - patch.start);
  }
  const [actions, actionsNow] = [scanActions(text), scanActions(changed)];
  const isSame = now.links.length === links.length && now.unrepaired.length === unrepaired.length
    && actionsNow.actions.length === actions.actions.length && actionsNow.problems.length === actions.problems.length;
  return isSame ? null : links.length;
}

export function planAppMove(state: HashedVault, source: string, destination: string, stuck: readonly StuckEntry[] = []): AppMove {
  const plan: MovePlan = {
    kind: "move", mover: "app", source, destination, moves: [], createFolders: [], removeFolders: [], updates: [], mayChange: [], after: [], warnings: [], blockers: [],
  };
  const contents = new Map<string, Buffer>();
  const layout = planLayout(state, source, destination, stuck, "app");
  if (Array.isArray(layout)) {
    plan.blockers = layout.map(message => issue(message));
    return { plan, contents };
  }
  Object.assign(plan, layout);

  const { notes, canvases } = withReadableCanvases(state);
  const moved = movedPaths(plan.moves);
  const at = (path: string) => moved.get(path) ?? path;
  const filesAfter = [...state.files].map(at);
  const before = pathsOf(state.files, state.symlinks);
  const after = pathsOf(filesAfter, state.symlinks);
  const looselyBefore = endingIn(state.files);
  const looselyAfter = endingIn(filesAfter);
  const names = [...new Set(plan.moves.flatMap(({ from, to }) => [from, to]).map(path => path.slice(path.lastIndexOf("/") + 1)))];

  const impossible: NoteOperationLinkDTO[] = [];
  const retargeted: NoteOperationLinkDTO[] = [];
  const ambiguous: NoteOperationLinkDTO[] = [];
  const found: NoteOperationLinkDTO[] = [];
  const onlyObsidian: NoteOperationLinkDTO[] = [];
  const unrepaired: NoteOperationLinkDTO[] = [];
  const troubled = new Map<string, Exclude<TextTrouble, "bom">>();
  const unreadable: string[] = [];

  /** What has to be put into a text. Says in the lists above what else the GM should know. */
  const patchesOf = (text: LinkedText): Patch[] => {
    const { path } = text;
    const newPath = at(path);
    const patches: Patch[] = [];
    for (const [index, link] of text.links.links.entries()) {
      const written = namedPath(link);
      // A link within its own note names no file.
      if (written === "") continue;
      const targets = meaningOf(link, before, path);
      const reached = meaningOf(link, after, newPath);
      const [first] = targets;
      if (first === undefined) {
        if (reached.length > 0) found.push(placeOf(text, link));
        else if (looselyBefore(link, written).some(target => moved.has(target) && !looselyAfter(link, written).includes(at(target)))) {
          onlyObsidian.push(placeOf(text, link));
        }
        continue;
      }
      const wanted = targets.map(at);
      if (targets.length > 1) {
        // Nobody can tell which one is meant, so it is not written again.
        const isOther = showsFirst(link, first) ? reached[0] !== wanted[0] : !reached.some(target => wanted.includes(target));
        if (isOther) retargeted.push(placeOf(text, link));
        else if (reached.length !== wanted.length || reached.some(target => !wanted.includes(target))) ambiguous.push(placeOf(text, link));
        continue;
      }
      if (reached.length === 1 && reached[0] === wanted[0]) continue;
      const target = respell(text.text, link, first, wanted[0]!, path, newPath, after);
      if (target === null) {
        impossible.push(placeOf(text, link));
        continue;
      }
      const start = link.destination.start + text.text.slice(link.destination.start, link.destination.end).search(/\S/);
      patches.push({ index, start, end: start + link.target.length, text: target });
      plan.updates.push(placeOf(text, link));
    }
    for (const link of text.links.unrepaired) {
      const targets = meaningOf(link, before, path);
      const reached = meaningOf(link, after, newPath);
      if (targets.length > 0 && !targets.map(at).every(target => reached.includes(target))) unrepaired.push(placeOf(text, link));
    }
    return patches;
  };

  /** The text with its patches, or null when it would then read as something else. */
  const patched = (text: LinkedText, patches: readonly Patch[]): string | null => {
    const changed = splice(text.text, patches);
    const misread = firstMisread(text, changed, patches);
    if (misread === null) return changed;
    const culprit = patches.filter(patch => patch.index <= misread).at(-1) ?? patches[0]!;
    impossible.push(placeOf(text, text.links.links[culprit.index]!));
    return null;
  };

  const write = (path: string, original: string, text: string | null, trouble: TextTrouble | null) => {
    if (trouble !== null && trouble !== "bom") troubled.set(path, trouble);
    else if (text !== null && text !== original) {
      const content = Buffer.from(text, "utf8");
      if (textOf(at(path), content).trouble === "size") troubled.set(path, "size");
      contents.set(path, content);
    }
  };

  for (const [path, content] of notes) {
    if (content.trouble === "size") {
      if (mentions(content.text, names) || moved.has(path)) troubled.set(path, "size");
      continue;
    }
    const [text] = textsOf(path, content);
    const patches = patchesOf(text!);
    if (patches.length > 0) write(path, content.text, patched(text!, patches), content.trouble);
  }

  const byLower = new Map(plan.moves.map(({ from }) => [from.toLowerCase(), from]));
  for (const [path, content] of canvases) {
    const canvas = content.trouble === null ? readCanvas(content.text) : null;
    if (canvas === null) {
      if (content.trouble === null) {
        if (mentions(content.text, names)) unreadable.push(path);
      } else if (mentions(content.text, names) || moved.has(path)) troubled.set(path, content.trouble as "size" | "encoding");
      continue;
    }
    const strings: StringPatch[] = [];
    let isWhole = true;
    for (const { node, key, path: file } of canvas.files) {
      const known = moved.has(file) ? file : state.files.has(file) ? undefined : byLower.get(file.toLowerCase());
      if (known === undefined || at(known) === file) continue;
      strings.push({ node, key, range: { start: 0, end: file.length }, text: at(known) });
      plan.updates.push({ path, line: 0, excerpt: file });
    }
    for (const card of textsOf(path, content)) {
      const patches = patchesOf(card);
      if (patches.length === 0) continue;
      if (patched(card, patches) === null) isWhole = false;
      strings.push(...patches.map(({ start, end, text }) => ({ node: card.node!, key: "text" as const, range: { start, end }, text })));
    }
    // The original again: a mark at its start was left out to read it.
    const original = state.canvases.get(path)!.text;
    if (strings.length > 0) write(path, original, isWhole ? patchCanvas(original, strings) : null, content.trouble);
  }

  /** Links that lose their passage, by the heading they look for. */
  const lost = new Map<string, NoteOperationLinkDTO[]>();
  for (const [path, content] of contents.size > 0 ? [...notes, ...canvases] : []) {
    if (content.trouble === "size") continue;
    for (const text of textsOf(path, content)) {
      for (const link of [...text.links.links, ...text.links.unrepaired]) {
        if (!link.fragment || link.fragment.startsWith("^")) continue;
        const [target, ...others] = meaningOf(link, before, path);
        const changed = target === undefined || others.length > 0 ? undefined : contents.get(target);
        const old = changed && notes.get(target!);
        const heading = old ? headingThatLoses(old.text, changed!.toString("utf8"), link.fragment) : null;
        if (heading === null) continue;
        const name = `“${heading}” in ${target}`;
        lost.set(name, [...lost.get(name) ?? [], placeOf(text, link)]);
      }
    }
  }

  plan.after = [...contents].map(([path, content]) => ({ path, sha256: hashContent(content) })).sort((a, b) => (a.path < b.path ? -1 : 1));
  plan.mayChange = plan.after.map(({ path }) => path);

  const block = (message: string, links?: NoteOperationLinkDTO[]) => plan.blockers.push(issue(message, links));
  const warn = (message: string, links?: NoteOperationLinkDTO[]) => plan.warnings.push(issue(message, links));
  for (const [path, trouble] of troubled) block(TROUBLE[trouble](path));
  if (impossible.length > 0) {
    block(`${count(impossible.length, "link")} cannot be written so that they still lead to their file. Change them first, or choose another name`, impossible);
  }
  if (retargeted.length > 0) {
    block(`${count(retargeted.length, "link")} can mean several files and would then lead to another one. Write the whole path in them, or choose another name`, retargeted);
  }
  if (unrepaired.length > 0) warn("Notes does not repair these links. They will not lead to their file any more", unrepaired);
  for (const [heading, links] of lost) warn(`The heading ${heading} holds a link that is written anew. These links will not find their passage any more`, links);
  if (found.length > 0) warn("These links lead nowhere now and will find a file afterwards", found);
  if (ambiguous.length > 0) warn("These links can mean several files, and which ones will change", ambiguous);
  if (onlyObsidian.length > 0) warn("Notes finds no file for these links, but Obsidian does. They will be broken there too", onlyObsidian);
  if (unreadable.length > 0) warn(`${unreadable.join(", ")} cannot be read as a canvas. What it points at stays as it is`);

  if (plan.blockers.length === 0) plan.blockers = verifyMove(state, afterMove(state, plan, contents), plan).problems;
  return { plan, contents };
}

/** The vault as it has to be when the move is done. */
function afterMove(state: HashedVault, { moves, createFolders, removeFolders, after }: MovePlan, contents: ReadonlyMap<string, Buffer>): HashedVault {
  const moved = movedPaths(moves);
  const at = (path: string) => moved.get(path) ?? path;
  const written = new Map(after.map(({ path, sha256 }) => [path, sha256]));
  const place = <T>(map: ReadonlyMap<string, T>, change: (path: string, value: T) => T) =>
    new Map([...map].map(([path, value]) => [at(path), change(path, value)]));
  const texts = (map: HashedVault["notes"]) => place(map, (path, old) => {
    const content = contents.get(path);
    return content ? textOf(at(path), content) : old;
  });
  return {
    files: new Set([...state.files].map(at)),
    folders: new Set([...[...state.folders].filter(folder => !removeFolders.includes(folder)), ...createFolders]),
    symlinks: state.symlinks,
    notes: texts(state.notes),
    canvases: texts(state.canvases),
    hashes: place(state.hashes, (path, hash) => written.get(path) ?? hash),
  };
}
