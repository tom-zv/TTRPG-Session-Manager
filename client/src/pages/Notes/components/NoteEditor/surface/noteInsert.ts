/** Where a link or picture put into the text would not be read as one. */
import type { EditorState } from "@codemirror/state";
import { isObsidianBlocked } from "./notePreviews.js";
import { ancestorMatching, CODE_NODE, COMMENT_NODE, treeTo } from "./noteTable.js";

const INLINE_LINK = /^(?:Link|Image)$/;
const ADDRESS = /^(?:URL|Autolink)$/;

/** Why no link or picture can go to the caret, or to the end of the selection; null when one can. */
export function linkBlockedReason(state: EditorState): string | null {
  for (const pos of new Set([state.selection.main.from, state.selection.main.to])) {
    const line = state.doc.lineAt(pos);
    const tree = treeTo(state, line.to);
    const before = tree.resolveInner(pos, -1);
    const after = tree.resolveInner(pos, 1);
    /** The caret stands between two characters of it, not at its edge. */
    const inside = (pattern: RegExp) => {
      const node = ancestorMatching(before, pattern);
      return node !== null && node.from < pos && pos < node.to ? node : null;
    };
    const code = ancestorMatching(before, CODE_NODE) ?? ancestorMatching(after, CODE_NODE);
    if (code && (code.name !== "InlineCode" || inside(CODE_NODE))) return "Cannot insert inside code";
    if (isObsidianBlocked(state, pos)) return "Cannot insert inside properties or a comment";
    if (inside(COMMENT_NODE)) return "Cannot insert inside a comment";
    if (ancestorMatching(before, /^HTMLBlock$/) ?? ancestorMatching(after, /^HTMLBlock$/) ?? inside(/^HTMLTag$/)) return "Cannot insert inside HTML";
    // Square brackets alone are no link.
    if (inside(INLINE_LINK)?.getChild("URL") || inside(ADDRESS)) return "Cannot insert inside another link";
  }
  return null;
}
