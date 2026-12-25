import { parse } from "yaml";
import { splitFrontmatter, type NoteProperties } from "shared/domain/ai/library.js";

/** The properties of a note and its text. Null properties: there are some and they cannot be read. */
export function readNoteProperties(content: string): { properties: NoteProperties | null; body: string } {
  const { yaml, body } = splitFrontmatter(content);
  if (yaml === null) return { properties: {}, body };
  try {
    // Plain values only: no aliases, which can grow without end, and no tags that make other things.
    const parsed: unknown = parse(yaml, { schema: "core", maxAliasCount: 0, customTags: [], resolveKnownTags: false, merge: false, logLevel: "error" });
    if (parsed === null) return { properties: {}, body };
    return { properties: typeof parsed === "object" && !Array.isArray(parsed) ? parsed as NoteProperties : null, body };
  } catch {
    return { properties: null, body };
  }
}
