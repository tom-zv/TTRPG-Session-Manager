/**
 * Pure template discovery, placeholder filling, frontmatter stripping and relative-link checks.
 * Nothing in a template is ever executed; unknown braces stay verbatim.
 */
import { scanObsidianSpans } from "./actionScanner.js";
import { folderOf, nameOf, resolveReference, scanReferences, type VaultPaths } from "./noteReferences.js";

export interface TemplateEntry {
  path: string;
  /** File name without `.md`. */
  name: string;
  /** Vault-relative folder path containing the template. */
  folder: string;
}

export interface TemplateContext {
  /** Note name without `.md`. */
  title: string;
  /** Clock instant in the caller's local time zone. */
  now?: Date;
  /** Values of further fields, by the exact text between the braces. */
  fields?: Readonly<Record<string, string>>;
}

export interface StrippedFrontmatter {
  content: string;
  stripped: boolean;
}

const byLowerThenExact = (a: string, b: string): number => {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la !== lb) return la < lb ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
};

/**
 * Every visible note in a folder named `Templates` (any case, any depth, and its subfolders)
 * is a template. A note named `Templates.md` outside such a folder is not.
 */
export function isTemplatePath(path: string): boolean {
  const segments = path.split("/");
  if (segments.length < 2) return false;
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (segments[i]!.toLowerCase() === "templates") return true;
  }
  return false;
}

/** Note display name without `.md`. */
export function noteTitleFromPath(path: string): string {
  return nameOf(path).replace(/\.md$/i, "");
}

/** Lists every template path in `notePaths`, sorted by name then folder. */
export function listTemplates(notePaths: readonly string[]): TemplateEntry[] {
  const entries: TemplateEntry[] = [];
  for (const path of notePaths) {
    if (!isTemplatePath(path)) continue;
    entries.push({
      path,
      name: noteTitleFromPath(path),
      folder: folderOf(path),
    });
  }
  return entries.sort(
    (a, b) =>
      byLowerThenExact(a.name, b.name) ||
      byLowerThenExact(a.folder, b.folder) ||
      byLowerThenExact(a.path, b.path),
  );
}

const pad2 = (value: number): string => String(value).padStart(2, "0");
const pad4 = (value: number): string => String(value).padStart(4, "0");

const DATE_TOKEN_MAP: Record<string, (now: Date) => string> = {
  YYYY: now => pad4(now.getFullYear()),
  YY: now => pad2(Math.abs(now.getFullYear()) % 100),
  MM: now => pad2(now.getMonth() + 1),
  DD: now => pad2(now.getDate()),
  HH: now => pad2(now.getHours()),
  mm: now => pad2(now.getMinutes()),
  ss: now => pad2(now.getSeconds()),
};

const ALLOWED_FORMAT_CHAR = /^[\p{P} ]$/u;
const ASCII_LETTER = /^[A-Za-z]$/;

/**
 * Formats `now` when `format` contains only `YYYY YY MM DD HH mm ss` tokens and punctuation/spaces
 * (with at least one token). Returns `null` for any other format so the caller leaves it verbatim.
 */
function formatDatePattern(format: string, now: Date): string | null {
  if (!format) return null;
  let result = "";
  let hasToken = false;
  let i = 0;
  while (i < format.length) {
    const ch = format[i]!;
    if (ASCII_LETTER.test(ch)) {
      let end = i + 1;
      while (end < format.length && format[end] === ch) end += 1;
      const run = format.slice(i, end);
      const render = Object.hasOwn(DATE_TOKEN_MAP, run) ? DATE_TOKEN_MAP[run] : undefined;
      if (!render) return null;
      result += render(now);
      hasToken = true;
      i = end;
      continue;
    }
    if (!ALLOWED_FORMAT_CHAR.test(ch)) return null;
    result += ch;
    i += 1;
  }
  return hasToken ? result : null;
}

const PLACEHOLDER = /\{\{([^{}\r\n]+)\}\}/g;

/** What stands between the braces of a template's fields. */
export const templateFields = (source: string): ReadonlySet<string> => new Set([...source.matchAll(PLACEHOLDER)].map(match => match[1]!));

/**
 * Fills `{{title}}`, `{{date}}`, `{{time}}`, `{{date:FORMAT}}`, and `{{time:FORMAT}}` and
 * `context.fields` in a single pass, in the local time of `context.now`. Unknown or malformed braces stay exactly as written.
 */
export function fillTemplate(source: string, context: TemplateContext): string {
  const now = context.now ?? new Date();
  return source.replace(PLACEHOLDER, (match, raw: string) => {
    if (raw === "title") return context.title;
    if (raw === "date") return formatDatePattern("YYYY-MM-DD", now)!;
    if (raw === "time") return formatDatePattern("HH:mm", now)!;
    if (raw.startsWith("date:") || raw.startsWith("time:")) {
      return formatDatePattern(raw.slice(5), now) ?? match;
    }
    if (context.fields && Object.hasOwn(context.fields, raw)) return context.fields[raw]!;
    return match;
  });
}

/**
 * Removes a leading YAML properties block (frontmatter) from a template when inserting into a
 * non-empty note. Also removes any leading BOM so it is not injected mid-document.
 */
export function stripLeadingFrontmatter(source: string): StrippedFrontmatter {
  const [first] = scanObsidianSpans(source);
  if (first?.kind === "frontmatter") {
    return { content: source.slice(first.end), stripped: true };
  }
  return {
    content: source.startsWith("\uFEFF") ? source.slice(1) : source,
    stripped: false,
  };
}

/**
 * Returns relative Markdown link/image targets in `content` that would not resolve to the same
 * vault target from `targetPath` as from `templatePath`. Links are never rewritten.
 */
export function findBrokenTemplateLinks(
  content: string,
  templatePath: string,
  targetPath: string,
  vault: VaultPaths,
): string[] {
  if (folderOf(templatePath) === folderOf(targetPath)) return [];
  const { references } = scanReferences(content);
  const broken: string[] = [];
  const seen = new Set<string>();
  for (const ref of references) {
    if (ref.syntax !== "markdown" && ref.syntax !== "markdown-image") continue;
    if (!ref.target || seen.has(ref.target)) continue;
    const fromTemplate = resolveReference(ref, vault, templatePath);
    const fromTarget = resolveReference(ref, vault, targetPath);
    const targetMissing = fromTarget.resolution === null || fromTarget.resolution.status === "missing";
    const templatePathResolved = fromTemplate.resolution?.status === "resolved" ? fromTemplate.resolution.path : null;
    const explicitRelative = ref.target.startsWith("./") || ref.target.startsWith("../");
    const targetChanged =
      templatePathResolved !== null
      && fromTarget.resolution?.status === "resolved"
      && fromTarget.resolution.path !== templatePathResolved;
    if ((targetMissing && (templatePathResolved !== null || explicitRelative)) || targetChanged) {
      seen.add(ref.target);
      broken.push(ref.target);
    }
  }
  return broken;
}
