/**
 * The original-text range of a match found at `lowerStart` in `line.toLowerCase()`. Lowercasing
 * can lengthen a character ("İ" becomes "i̇"), so offsets in the lowered text are mapped back one
 * code point at a time.
 */
export function originalRange(line: string, lowerStart: number, lowerLength: number): { start: number; end: number } {
  const lowerEnd = lowerStart + lowerLength;
  let start = line.length;
  let end = line.length;
  let lowerPos = 0;
  for (let i = 0; i < line.length; ) {
    const char = String.fromCodePoint(line.codePointAt(i) ?? 0);
    const nextLowerPos = lowerPos + char.toLowerCase().length;
    if (start === line.length && nextLowerPos > lowerStart) start = i;
    i += char.length;
    if (nextLowerPos >= lowerEnd) {
      end = i;
      break;
    }
    lowerPos = nextLowerPos;
  }
  return { start: Math.min(start, end), end };
}
