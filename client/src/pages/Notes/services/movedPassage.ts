const linesOf = (text: string) => text.split(/\r\n|\r|\n/);

/**
 * The one-based line of `after` that shows what `line` of `before` showed. Lines above and below what
 * changed are followed exactly, a line inside it by its text, and otherwise it stays as near as it can.
 */
export function movedLine(before: string, after: string, line: number): number {
  const old = linesOf(before);
  const now = linesOf(after);
  const shorter = Math.min(old.length, now.length);
  let head = 0;
  while (head < shorter && old[head] === now[head]) head++;
  if (line <= head) return line;
  let tail = 0;
  while (tail < shorter - head && old[old.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  if (old.length - line < tail) return line + now.length - old.length;
  const text = old[line - 1];
  if (text?.trim()) {
    let nearest: number | null = null;
    for (let index = head; index < now.length - tail; index++) {
      if (now[index] === text && (nearest === null || Math.abs(index + 1 - line) < Math.abs(nearest - line))) nearest = index + 1;
    }
    if (nearest !== null) return nearest;
  }
  return Math.min(line, now.length);
}
