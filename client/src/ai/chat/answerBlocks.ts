const FENCE = /^ {0,3}(`{3,}|~{3,}|\$\$)/;
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;
/** What the last line of a growing answer can be before it is seen to be one. */
const LIST_ITEM_BEGUN = /^ {0,3}\d{1,9}$/;

/**
 * An answer cut into the blocks it is drawn in: at empty lines, but never inside a code block, nor between
 * the items of a list or what is indented under them. Only the last block of a growing answer can still
 * change, so links in the others keep their hover and focus. Together the blocks are the whole text.
 */
export function answerBlocks(text: string): string[] {
  const blocks: string[] = [];
  let block: string[] = [];
  let fence: string | null = null;
  let hasGap = false;
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    const isItem = LIST_ITEM.test(line) || (index === lines.length - 1 && LIST_ITEM_BEGUN.test(line));
    const isIndented = /^(?: {2}|\t)/.test(line) || (index === lines.length - 1 && line === " ");
    const mark = FENCE.exec(line)?.[1];
    if (!fence && hasGap && line.trim() && !isIndented && !(isItem && LIST_ITEM.test(block[0] ?? ""))) {
      blocks.push(block.join("\n"));
      block = [];
    }
    if (fence ? mark?.startsWith(fence) && line.trim() === mark : mark) {
      // Math that opens and closes in one line is no fence.
      const isWhole: boolean = !fence && mark === "$$" && line.trim().length > 4 && line.trim().endsWith("$$");
      fence = fence || isWhole ? null : mark!;
    }
    if (line.trim() || block.length > 0) block.push(line);
    hasGap = !line.trim() && block.length > 0;
  }
  if (block.some(line => line.trim())) blocks.push(block.join("\n"));
  return blocks;
}
