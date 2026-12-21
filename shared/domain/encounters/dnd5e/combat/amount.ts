// Exact fractions keep e.g. 1/3*3 at 1 until the single final floor.
// The input cap also bounds recursion and the size of intermediate products.
type Fraction = { numerator: bigint; denominator: bigint };
const limit = 2_147_483_647n;

export function parseAmount(input: string, allowZero = false): number | null {
  if (input.length > 128) return null;
  const tokens = input.match(/\d+|\S/g) ?? [];
  let index = 0;

  function expression(precedence = 0, depth = 0): Fraction | null {
    if (depth > 16) return null;
    const token = tokens[index++];
    let left: Fraction;
    if (token === "(") {
      const inner = expression(0, depth + 1);
      if (!inner || tokens[index++] !== ")") return null;
      left = inner;
    } else {
      if (!token || !/^\d+$/.test(token) || BigInt(token) > limit) return null;
      left = { numerator: BigInt(token), denominator: 1n };
    }
    while (index < tokens.length) {
      const op = tokens[index];
      const rank = op === "+" || op === "-" ? 1 : op === "*" || op === "/" ? 2 : 0;
      if (rank <= precedence) break;
      index++;
      const right = expression(rank, depth);
      if (!right) return null;
      const { numerator: a, denominator: b } = left;
      const { numerator: c, denominator: d } = right;
      if (op === "/") {
        if (c === 0n) return null;
        left = { numerator: a * d, denominator: b * c };
      } else if (op === "*") {
        left = { numerator: a * c, denominator: b * d };
      } else {
        left = { numerator: a * d + (op === "+" ? c : -c) * b, denominator: b * d };
      }
      if (left.denominator < 0n) {
        left = { numerator: -left.numerator, denominator: -left.denominator };
      }
      const bound = limit * left.denominator;
      if (left.numerator > bound || left.numerator < -bound) return null;
    }
    return left;
  }

  const result = expression();
  if (!result || index !== tokens.length || result.numerator < 0n) return null;
  const amount = Number(result.numerator / result.denominator);
  return amount || allowZero ? amount : null;
}
