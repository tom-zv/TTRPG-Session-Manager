// Level factors are shown and typed as fractions: a typed 0.33 × level 3 would round down to 0.

const FRACTIONS: ReadonlyArray<readonly [string, number, number]> = [
  ["¼", 1, 4], ["⅓", 1, 3], ["½", 1, 2], ["⅔", 2, 3], ["¾", 3, 4],
];

/** The factors offered as suggestions. */
export const FACTOR_SUGGESTIONS = ["¼", "⅓", "½", "⅔", "¾", "1", "1½", "2", "3", "4", "5"].map(value => ({ value, label: value }));
export const WEIGHT_SUGGESTIONS = ["0", "¼", "⅓", "½", "⅔", "¾", "1"].map(value => ({ value, label: value }));

/** A factor as text: "⅓", "1½", "2". A number that is not exactly a common fraction shows as it is stored. */
export function formatFactor(factor: number): string {
  const whole = Math.floor(factor);
  const fraction = FRACTIONS.find(([, top, bottom]) => Math.abs(factor - whole - top / bottom) < 1e-9);
  return fraction ? `${whole || ""}${fraction[0]}` : String(factor);
}

/**
 * "⅓", "1/3", "1½", "1 1/2", "0.5" or "2" as a number, or undefined. A decimal that stands for a
 * third (0.33, 0.667) becomes the exact third.
 */
export function parseFactor(text: string): number | undefined {
  let source = text.trim().replace(",", ".");
  for (const [symbol, top, bottom] of FRACTIONS) source = source.replace(symbol, ` ${top}/${bottom}`);
  const match = /^(?:(\d+(?:\.\d+)?|\.\d+)|(?:(\d+)\s+)?(\d+)\s*\/\s*(\d+))$/.exec(source.trim());
  if (!match) return undefined;
  const [, plain, whole, top, bottom] = match;
  if (plain === undefined) return Number(bottom) === 0 ? undefined : Number(whole ?? 0) + Number(top) / Number(bottom);
  const value = Number(plain);
  const third = /\.(3{2,}|6+7?)$/.exec(plain);
  if (!third || third[1] === "6") return value;
  return Math.floor(value) + (third[1].startsWith("3") ? 1 / 3 : 2 / 3);
}
