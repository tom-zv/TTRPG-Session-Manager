import { scanActions, scanObsidianSpans, type SourceRange } from "shared/domain/notes/actionScanner.js";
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
