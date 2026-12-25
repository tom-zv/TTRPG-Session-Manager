/** Links to a heading that a move leaves without their passage, because the heading holds a link itself. */
import { listHeadings } from "shared/domain/notes/actionScanner.js";
import { findPassageLine } from "shared/domain/notes/linkTarget.js";

/**
 * The heading of `before` whose new link takes the passage away from `fragment`, or null when the passage is
 * found where it was, or was never there. New links add no lines, so a line names the same heading in both texts.
 */
export function headingThatLoses(before: string, after: string, fragment: string): string | null {
  const line = findPassageLine(before, fragment);
  if (line === null) return null;
  const lineAfter = findPassageLine(after, fragment);
  if (lineAfter === line) return null;

  const [old, now] = [listHeadings(before), listHeadings(after)];
  const names = fragment.split("#");
  const isNamed = (text: string) => names.some(name => findPassageLine(`# ${text}`, name) !== null);
  /** Of the heading on line `at` and those it lies under, the one that only one of the texts lets the link name. */
  const changedAbove = (at: number | null): string | undefined => {
    let level = Infinity;
    for (let index = old.findIndex(heading => heading.line === at); index >= 0; index--) {
      const heading = old[index]!;
      if (heading.level >= level) continue;
      level = heading.level;
      if (isNamed(heading.text) !== isNamed(now[index]?.text ?? "")) return heading.text;
    }
    return undefined;
  };
  // Else an earlier heading got the name, and the link leads there instead.
  return changedAbove(line) ?? changedAbove(lineAfter) ?? old.find(heading => heading.line === line)!.text;
}
