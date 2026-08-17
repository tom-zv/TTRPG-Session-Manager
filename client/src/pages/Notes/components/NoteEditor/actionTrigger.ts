import { scanActions, scanObsidianSpans, type SourceRange } from "shared/domain/notes/actionScanner.js";
import type { PopoverAnchor } from "src/components/Popover/Popover.js";
import { sourceOffset } from "../../hooks/useNoteDraft.js";

/** Is this newly typed pair an opening delimiter in editable prose? */
export function actionTrigger(source: string, caret: number): SourceRange | null {
  if (caret < 2) return null;
  const start = sourceOffset(source, caret - 2);
  const end = sourceOffset(source, caret);
  if (source.slice(start, end) !== "%%") return null;
  if (!scanObsidianSpans(source).some(span => span.start === start && (span.kind === "comment" || span.kind === "unclosedComment"))) {
    return null;
  }
  // A link's prose is outside the delimiter spans, but a nested action would break the link.
  const without = source.slice(0, start) + source.slice(end);
  if (scanActions(without).actions.some(action => action.range.start < start && start < action.range.end)) return null;
  return { start, end };
}

/** Measure a textarea caret using a hidden copy of its wrapping and typography. */
function caretRect(field: HTMLTextAreaElement, caret: number) {
  const rect = field.getBoundingClientRect();
  const computed = getComputedStyle(field);
  const mirror = document.createElement("div");
  const point = document.createElement("span");
  for (const property of [
    "direction", "font-family", "font-size", "font-style", "font-weight", "font-variant", "line-height",
    "letter-spacing", "word-spacing", "tab-size", "text-align", "text-indent", "text-transform",
    "white-space", "overflow-wrap", "word-break", "padding",
  ]) {
    mirror.style.setProperty(property, computed.getPropertyValue(property));
  }
  Object.assign(mirror.style, {
    position: "fixed",
    visibility: "hidden",
    pointerEvents: "none",
    boxSizing: "border-box",
    left: `${rect.left + field.clientLeft}px`,
    top: `${rect.top + field.clientTop}px`,
    width: `${field.clientWidth}px`,
  });
  point.textContent = "\u200b";
  mirror.append(field.value.slice(0, caret), point, field.value.slice(caret));
  document.body.append(mirror);
  const position = point.getBoundingClientRect();
  mirror.remove();

  const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
  const left = clamp(position.left - field.scrollLeft, rect.left, rect.right);
  return {
    left,
    right: left,
    top: clamp(position.top - field.scrollTop, rect.top, rect.bottom),
    bottom: clamp(position.bottom - field.scrollTop, rect.top, rect.bottom),
  };
}

/** A popup anchor at a text caret. It follows the text as the field scrolls. */
export const caretAnchor = (field: HTMLTextAreaElement, caret: number): PopoverAnchor => ({
  getBoundingClientRect: () => caretRect(field, caret),
  // A press in the text is outside the popup.
  contains: () => false,
  focus: options => field.focus(options),
});
