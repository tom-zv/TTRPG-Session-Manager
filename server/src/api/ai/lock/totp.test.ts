import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { codeAt, codeStep, matchCode, newCodeSecret, toBase32 } from "./totp.js";

const rfcSecret = Buffer.from("12345678901234567890");

test("codes are those of RFC 6238, appendix B", () => {
  const vectors: [seconds: number, code: string][] = [
    [59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"],
    [1234567890, "89005924"], [2000000000, "69279037"], [20000000000, "65353130"],
  ];
  expect(vectors.map(([seconds]) => codeAt(rfcSecret, codeStep(seconds * 1000), 8))).toEqual(vectors.map(([, code]) => code));
  expect(codeAt(rfcSecret, codeStep(1111111109_000))).toBe("081804");
});

test("a secret is spelled as RFC 4648 does, for typing it in", () => {
  expect(toBase32(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
  expect(toBase32(rfcSecret)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
});

beforeEach(() => { vi.useFakeTimers({ now: 1_800_000_000_000 }); });
afterEach(() => { vi.useRealTimers(); });

test("a code holds one step early and late, with or without a space, and never at or before the last used step", () => {
  const secret = newCodeSecret();
  const now = codeStep();
  const at = (step: number, last = 0) => matchCode(secret, codeAt(secret, step), last);
  expect([-2, -1, 0, 1, 2].map(offset => at(now + offset))).toEqual([null, now - 1, now, now + 1, null]);
  expect(matchCode(secret, `${codeAt(secret, now).slice(0, 3)} ${codeAt(secret, now).slice(3)}`, 0)).toBe(now);
  expect([at(now, now), at(now - 1, now), at(now + 1, now)]).toEqual([null, null, now + 1]);
  expect(["", "12345", "abcdef", "１２３４５６"].map(code => matchCode(secret, code, 0))).toEqual([null, null, null, null]);
});
