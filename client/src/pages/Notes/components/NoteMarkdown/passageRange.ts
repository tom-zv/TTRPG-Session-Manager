import type { Element, ElementContent, Root } from "hast";
import type { PassageRange } from "shared/domain/notes/linkTarget.js";

/** Elements that may cross a passage's edge and then keep only what is inside it. */
const WRAPPERS = new Set(["aside", "blockquote", "div", "li", "ol", "section", "table", "tbody", "thead", "tr", "ul"]);

export const WHOLE_NOTE: PassageRange = { start: 1, end: Number.MAX_SAFE_INTEGER };

export interface PassageOptions {
  range: PassageRange;
  /** The most top-level blocks to keep; a line says when the rest was left out. */
  limit?: number;
}

const hasContent = (nodes: ElementContent[]) => nodes.some(node => node.type === "element" || (node.type === "text" && node.value.trim()));

// Ids would repeat across the passages shown on one page.
function withoutIds(node: Element): void {
  delete node.properties.id;
  for (const child of node.children) if (child.type === "element") withoutIds(child);
}

function cut(nodes: ElementContent[], { start, end }: PassageRange): ElementContent[] {
  return nodes.flatMap((node): ElementContent[] => {
    const at = node.position;
    const outside = at && (at.end.line < start || at.start.line > end);
    if (node.type !== "element") {
      if (node.type === "text" && !node.value.trim()) return [node];
      return at && !outside ? [node] : [];
    }
    if (outside) return [];
    // A block that is not a wrapper is shown whole or not at all.
    if (at && ((at.start.line >= start && at.end.line <= end) || !WRAPPERS.has(node.tagName))) {
      withoutIds(node);
      return [node];
    }
    const items = node.tagName === "ol" ? node.children.filter(child => child.type === "element") : [];
    const children = cut(node.children, { start, end });
    if (!hasContent(children)) return [];
    // A numbered list keeps the numbers its items have in the note.
    const first = items.findIndex(item => children.includes(item));
    if (first > 0) node.properties.start = Number(node.properties.start ?? 1) + first;
    delete node.properties.id;
    node.children = children;
    return [node];
  });
}

/**
 * Keeps the rendered blocks of one passage. The whole note is parsed first, so that reference
 * definitions, comments and fences outside the passage still mean what they mean in the note.
 */
export function rehypePassage({ range, limit }: PassageOptions) {
  return (root: Root): void => {
    let kept = cut(root.children.filter((node): node is ElementContent => node.type !== "doctype"), range);
    const blocks = kept.filter(node => node.type === "element");
    if (limit !== undefined && blocks.length > limit) {
      kept = [
        ...kept.slice(0, kept.indexOf(blocks[limit]!)),
        {
          type: "element",
          tagName: "p",
          properties: { className: ["passage-cut"] },
          children: [{ type: "text", value: "The preview stops here. Open the note to read the rest." }],
        },
      ];
    }
    root.children = kept;
  };
}
