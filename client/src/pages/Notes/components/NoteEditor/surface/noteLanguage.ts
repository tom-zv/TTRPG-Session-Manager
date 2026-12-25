/** Markdown as the editor colours it. Obsidian's own syntax comes from the shared scanner, see `notePreviews.ts`. */
import { defineLanguageFacet, HighlightStyle, Language, languageDataProp, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { GFM, parser } from "@lezer/markdown";
import styles from "./NoteSurface.module.css";

const data = defineLanguageFacet();

const markdown = new Language(
  data,
  parser.configure([GFM, { props: [languageDataProp.add({ Document: data })] }]),
  [],
  "markdown",
);

const colours = HighlightStyle.define([
  { tag: tags.heading1, class: styles.h1 },
  { tag: tags.heading2, class: styles.h2 },
  { tag: tags.heading3, class: styles.h3 },
  { tag: [tags.heading4, tags.heading5, tags.heading6], class: styles.h4 },
  { tag: tags.strong, class: styles.strong },
  { tag: tags.emphasis, class: styles.emphasis },
  { tag: tags.strikethrough, class: styles.strike },
  { tag: tags.monospace, class: styles.code },
  { tag: tags.link, class: styles.link },
  { tag: tags.quote, class: styles.quote },
  { tag: [tags.processingInstruction, tags.url, tags.contentSeparator, tags.comment], class: styles.mark },
]);

export const noteLanguage = [markdown, syntaxHighlighting(colours)];
