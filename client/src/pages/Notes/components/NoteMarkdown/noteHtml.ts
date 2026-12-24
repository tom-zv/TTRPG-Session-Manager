import type { Element, ElementContent, Root } from "hast";
import { defaultSchema } from "rehype-sanitize";
import styles from "./NoteMarkdown.module.css";
import { EMBED_PREFIX } from "./noteUrls.js";

export const noteHtmlSchema: typeof defaultSchema = {
  ...defaultSchema,
  tagNames: [
    "a", "b", "blockquote", "br", "code", "del", "div", "em", "font", "h1", "h2", "h3", "h4", "h5", "h6",
    "hr", "i", "img", "input", "li", "ol", "p", "pre", "section", "span", "strong", "sub", "sup",
    "table", "tbody", "td", "th", "thead", "tr", "ul",
  ],
  attributes: {
    "*": ["title"],
    a: ["href", "id", "ariaDescribedBy", "ariaLabel", "dataFootnoteBackref", "dataFootnoteRef"],
    code: [["className", /^language-./]],
    div: [["className", "column-layout", "left-column", "right-column"]],
    font: [["color", /^#[a-f\d]{6}$/i]],
    h2: ["id", ["className", "sr-only"]],
    img: ["alt", "src", "width"],
    input: [["type", "checkbox"], ["disabled", true], "checked"],
    li: ["id", ["className", "task-list-item"]],
    ol: ["start", ["className", "contains-task-list"]],
    section: ["dataFootnotes", ["className", "footnotes"]],
    td: [["align", "left", "center", "right"]],
    th: [["align", "left", "center", "right"]],
    ul: [["className", "contains-task-list"]],
  },
  // ReactMarkdown's urlTransform validates the two allowed URL attributes, href and src.
  protocols: {},
  strip: ["script", "style", "iframe", "object", "embed"],
};

function normalizeElement(node: Element): void {
  const { properties } = node;
  if (node.tagName === "div" && Array.isArray(properties.className)) {
    const classNames = properties.className;
    properties.className = [
      classNames.includes("column-layout") ? styles.columnLayout : undefined,
      classNames.includes("left-column") ? styles.leftColumn : undefined,
      classNames.includes("right-column") ? styles.rightColumn : undefined,
    ].filter(name => name !== undefined);
  }
  if (node.tagName === "font") {
    node.tagName = "span";
    if (typeof properties.color === "string") properties.style = `color: ${properties.color.toLowerCase()}`;
    delete properties.color;
  }
  if (node.tagName === "img") {
    const width = /^(\d+)(?:px)?$/i.exec(String(properties.width ?? ""));
    delete properties.width;
    if (width) {
      const pixels = Number(width[1]);
      if (Number.isSafeInteger(pixels) && pixels > 0) properties.width = pixels;
    }
  }
}

export function rehypeNormalizeNoteHtml() {
  function normalizeChildren(parent: Root | Element): void {
    for (const child of parent.children) {
      if (child.type !== "element") continue;
      normalizeElement(child);
      normalizeChildren(child);
    }
  }

  return normalizeChildren;
}

const isEmbedLink = (node: ElementContent): boolean => node.type === "element" && node.tagName === "a"
  && typeof node.properties.href === "string" && node.properties.href.startsWith(EMBED_PREFIX);

/** Embeds and nothing else but space and line breaks. */
const onlyEmbeds = (nodes: ElementContent[]) => nodes.some(isEmbedLink) && nodes.every(node => isEmbedLink(node)
  || node.type === "comment" || (node.type === "text" && !node.value.trim()) || (node.type === "element" && node.tagName === "br"));

const markEmbeds = (nodes: ElementContent[]) => {
  for (const node of nodes) if (node.type === "element" && isEmbedLink(node)) node.properties.dataEmbedBlock = "";
};

/** A callout's title and the embeds on the lines below it are one paragraph; they are split in two. */
function splitCalloutTitle(quote: Element): void {
  const at = quote.children.findIndex(child => child.type === "element");
  const paragraph = quote.children[at];
  if (paragraph?.type !== "element" || paragraph.tagName !== "p") return;
  const [first] = paragraph.children;
  if (first?.type !== "text" || !/^\[![\w-]+\]/.test(first.value)) return;
  const index = paragraph.children.findIndex(child => child.type === "text" && child.value.includes("\n"));
  const node = paragraph.children[index];
  if (node?.type !== "text") return;
  const lineEnd = node.value.indexOf("\n");
  const rest: ElementContent[] = [{ type: "text", value: node.value.slice(lineEnd + 1) }, ...paragraph.children.slice(index + 1)];
  if (!onlyEmbeds(rest)) return;
  const start = rest.find(isEmbedLink)!.position?.start;
  paragraph.children = [...paragraph.children.slice(0, index), { type: "text", value: node.value.slice(0, lineEnd) }];
  markEmbeds(rest);
  quote.children.splice(at + 1, 0, {
    type: "element",
    tagName: "div",
    properties: paragraph.properties.dataSourceLine === undefined ? {} : {
      dataSourceLine: start?.line,
      dataSourceEndLine: paragraph.properties.dataSourceEndLine,
    },
    children: rest,
    ...(start && paragraph.position && { position: { start, end: paragraph.position.end } }),
  });
}

/**
 * Marks the embeds that fill their paragraph or list item, which the reader shows in place. Such a
 * paragraph becomes a `div`, since an embed holds blocks of its own.
 */
export function rehypeEmbeds() {
  function visit(parent: Root | Element): void {
    for (const child of parent.children) {
      if (child.type !== "element") continue;
      if (child.tagName === "blockquote") splitCalloutTitle(child);
      if (child.tagName === "p" && onlyEmbeds(child.children)) {
        markEmbeds(child.children);
        child.tagName = "div";
      } else if (child.tagName === "li") {
        const inline = child.children.filter(node => node.type !== "element" || !["ul", "ol", "p", "blockquote", "div"].includes(node.tagName));
        if (onlyEmbeds(inline)) markEmbeds(inline);
      }
      visit(child);
    }
  }
  return visit;
}
