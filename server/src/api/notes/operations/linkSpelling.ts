/** How the app writes a link anew: the same form as before, leading to where its file is now. */
import path from "node:path";
import {
  decodeDestination, folderOf, nameOf, scanReferences, type FoundReference, type VaultPaths,
} from "shared/domain/notes/noteReferences.js";
import { splice } from "./canvasSource.js";
import type { VaultLink } from "./links.js";
import { meaningOf, namedPath } from "./plan.js";
import { isNote } from "./vaultState.js";

const isMarkdown = ({ syntax }: FoundReference) => syntax === "markdown" || syntax === "markdown-image";

/** `target` encoded for a Markdown link in the manner of `written`, then in ways that always hold. */
function encodings(target: string, written: string, isAngled: boolean): string[] {
  const hasEscapes = /%[\da-f]{2}/i.test(written);
  const encode = (pattern: RegExp) => target.replace(pattern, encodeURIComponent);
  const plain = isAngled && !hasEscapes ? encode(/[%#<>\\]/g)
    : /[^\0-\x7f]/.test(written) ? encode(/[\0- "%#<>[\\\]^`{|}]/g)
      : encodeURI(target).replace(/#/g, "%23");
  const all = encodeURI(target).replace(/[#()']/g, sign => "%" + sign.charCodeAt(0).toString(16).toUpperCase());
  return /%2[89]/i.test(written) ? [all] : [plain, all];
}

/** The ways to name the file at `wanted`, the one closest to how `link` names `old` first. */
function spellings(link: FoundReference, old: string, wanted: string, from: string, newFrom: string): string[] {
  const written = namedPath(link);
  const name = nameOf(wanted);
  const isBare = !written.includes("/");
  let targets: string[];
  if (isMarkdown(link)) {
    const near = path.posix.relative(`/${folderOf(newFrom)}`, `/${wanted}`);
    const relative = written.startsWith("./") && !near.startsWith("../") ? `./${near}` : near;
    const oldRelative = path.posix.join(folderOf(from), written).toLowerCase();
    const isRelative = oldRelative === old.toLowerCase() || `${oldRelative}.md` === old.toLowerCase();
    targets = isBare ? [name, relative, wanted] : isRelative ? [relative, wanted] : [wanted, relative];
  } else {
    targets = isBare ? [name, wanted] : [wanted];
  }
  // While its folder is the same, a path keeps how it goes there.
  if (!isBare) targets.unshift(`${folderOf(written)}/${name}`);
  // A name like `Map.png.md` is only found with its ending.
  if (isNote(wanted) && !/\.md$/i.test(written)) targets = targets.flatMap(target => [target.replace(/\.md$/, ""), target]);
  return targets;
}

/** Whether the link, taken alone, still reads as the same link with `target` as what it names. */
function readsBack(text: string, link: VaultLink, target: string): boolean {
  const { range, destination, syntax, fragment } = link;
  const lead = text.slice(destination.start, destination.end).search(/\S/);
  const start = destination.start + lead - range.start;
  const changed = splice(text.slice(range.start, range.end), [{ start, end: start + link.target.length, text: target }]);
  // The space keeps a `---` in a label from being read as properties.
  return scanReferences(` ${changed}`).references.some(found =>
    found.range.start === 1 && found.range.end === changed.length + 1 && found.syntax === syntax
    && found.target === target && found.fragment === fragment);
}

/**
 * What to write in place of `link.target` so that the link leads to `wanted`, and nowhere else, from the
 * file's new place `newFrom`. Null when no spelling does.
 */
export function respell(
  text: string, link: VaultLink, old: string, wanted: string, from: string, newFrom: string, after: VaultPaths,
): string | null {
  const isAngled = isMarkdown(link) && /<[ \t]*$/.test(text.slice(link.range.start, link.destination.start));
  // A link in the properties fills its quotes, and a quote in it would end them.
  const quote = link.where === "properties" ? text[link.range.start - 1]! : null;
  for (const spelling of spellings(link, old, wanted, from, newFrom)) {
    for (const target of isMarkdown(link) ? encodings(spelling, link.target, isAngled) : [spelling]) {
      if (quote !== null && target.includes(quote)) continue;
      if (isMarkdown(link) && decodeDestination(target) !== spelling) continue;
      const reached = meaningOf({ ...link, target }, after, newFrom);
      if (reached.length === 1 && reached[0] === wanted && readsBack(text, link, target)) return target;
    }
  }
  return null;
}
