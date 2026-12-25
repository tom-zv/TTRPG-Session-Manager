export const noteName = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");

/** The places in typed text that name a note: `[[Name]]`, `[[Name#Heading|words]]`, `@[[Name]]`. */
const NOTE_WORDS = /@?\[\[([^\]\n]+)\]\]/g;

export interface TypedLink { start: number; end: number; label: string; path: string | undefined }

export function linksIn(text: string, notePaths: string[]): TypedLink[] {
  return [...text.matchAll(NOTE_WORDS)].map(match => {
    const [target = "", words] = match[1]!.split("|");
    const wanted = target.split("#")[0]!.replace(/\.md$/, "").toLowerCase();
    return {
      start: match.index, end: match.index + match[0].length, label: words ?? target,
      path: notePaths.find(path => path.replace(/\.md$/, "").toLowerCase() === wanted) ?? notePaths.find(path => noteName(path).toLowerCase() === wanted),
    };
  });
}
