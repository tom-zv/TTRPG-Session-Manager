import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "../HttpErrors.js";
import { beginLogin, beginRegistration, forgetLogins, rememberAddress } from "./loginGuard.js";

const MINUTE = 60_000;
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { forgetLogins(); vi.useRealTimers(); });

const fail = (address: string, account?: number) => {
  const attempt = beginLogin(address);
  if (account !== undefined) attempt.forAccount(account);
};
const failTimes = (count: number, address: (index: number) => string, account?: number) => {
  for (let index = 0; index < count; index += 1) fail(address(index), account);
};
const refusal = (run: () => unknown): TooManyRequestsError => {
  try { run(); } catch (error) { if (error instanceof TooManyRequestsError) return error; }
  throw new Error("Expected a refusal");
};

test("the 21st failure of an address waits until the first is 15 minutes old, and other addresses do not", () => {
  fail("203.0.113.1");
  vi.advanceTimersByTime(5 * MINUTE);
  failTimes(19, () => "203.0.113.1");

  expect(refusal(() => fail("203.0.113.1")).retryAfterSeconds).toBe(600);
  expect(() => fail("203.0.113.2")).not.toThrow();
  vi.advanceTimersByTime(10 * MINUTE);
  expect(() => fail("203.0.113.1")).not.toThrow();
  expect(() => fail("203.0.113.1")).toThrow(TooManyRequestsError);
});

test("signing in counts nothing, however often", () => {
  for (let index = 0; index < 50; index += 1) {
    const attempt = beginLogin("203.0.113.1");
    attempt.forAccount(1);
    attempt.notWrong();
  }
  expect(() => failTimes(20, () => "203.0.113.1", 1)).not.toThrow();
});

test("guesses at once are counted before any of them is known to fail", () => {
  const attempts = Array.from({ length: 20 }, () => beginLogin("203.0.113.1"));
  expect(() => beginLogin("203.0.113.1")).toThrow(TooManyRequestsError);
  attempts[0].notWrong();
  expect(() => beginLogin("203.0.113.1")).not.toThrow();
});

test("guesses from everywhere close an account, but not to an address that used it in the last 30 days", () => {
  rememberAddress(1, "198.51.100.7");
  failTimes(100, index => `203.0.113.${index}`, 1);

  expect(() => fail("192.0.2.1", 1)).toThrow(TooManyRequestsError);
  expect(() => fail("192.0.2.1", 2)).not.toThrow();
  expect(() => fail("198.51.100.7", 1)).not.toThrow();

  vi.advanceTimersByTime(30 * 24 * 60 * MINUTE);
  failTimes(100, index => `203.0.113.${index}`, 1);
  expect(() => fail("198.51.100.7", 1)).toThrow(TooManyRequestsError);
});

test("an address refused for the account is not also counted as a failure of the address", () => {
  failTimes(100, index => `203.0.113.${index}`, 1);
  for (let index = 0; index < 25; index += 1) {
    const attempt = beginLogin("192.0.2.1");
    expect(() => attempt.forAccount(1)).toThrow(/this account/);
    attempt.notWrong();
  }
  expect(() => fail("192.0.2.1", 2)).not.toThrow();
});

test("the addresses of one IPv6 connection count together, and a mapped IPv4 address is that address", () => {
  failTimes(20, index => `2001:db8:0:1::${index.toString(16)}`);
  expect(() => fail("2001:0db8::1:ffff:0:0:1")).toThrow(TooManyRequestsError);
  expect(() => fail("2001:db8:0:2::1")).not.toThrow();
  failTimes(20, () => "::ffff:203.0.113.9");
  expect(() => fail("203.0.113.9")).toThrow(TooManyRequestsError);
});

test("an address makes ten accounts an hour, and one that was not made does not count", () => {
  beginRegistration("203.0.113.1")();
  for (let index = 0; index < 10; index += 1) beginRegistration("203.0.113.1");
  expect(refusal(() => beginRegistration("203.0.113.1")).retryAfterSeconds).toBe(3600);
  vi.advanceTimersByTime(60 * MINUTE);
  expect(() => beginRegistration("203.0.113.1")).not.toThrow();
});
