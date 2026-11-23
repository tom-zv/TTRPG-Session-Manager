import type { Element, Root } from "hast";
import { defaultSchema } from "rehype-sanitize";
import styles from "./NoteMarkdown.module.css";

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
