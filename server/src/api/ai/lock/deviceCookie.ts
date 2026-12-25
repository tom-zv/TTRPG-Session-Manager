import { createHash } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import type { Response } from "express";

/** One cookie per account, so two GMs in one browser do not take each other's trust. */
const cookieName = (userId: number) => `ttrpg-ai-device-${userId}`;

export const hashDeviceSecret = (secret: string): string => createHash("sha256").update(secret).digest("hex");

/** Read by hand: nothing else in the app uses cookies, so there is no parser. */
export function readDeviceSecret(headers: IncomingHttpHeaders, userId: number): string | null {
  const start = `${cookieName(userId)}=`;
  const cookie = headers.cookie?.split(";").map(part => part.trim()).find(part => part.startsWith(start));
  return cookie?.slice(start.length) || null;
}

/** The headers the browser sends once it has the cookie. */
export const withDeviceSecret = (headers: IncomingHttpHeaders, userId: number, secret: string): IncomingHttpHeaders =>
  ({ ...headers, cookie: `${cookieName(userId)}=${secret}` });

/** `Secure` when the page itself is on HTTPS; a browser drops such a cookie from plain `http://localhost`. */
export function setDeviceCookie(res: Response, userId: number, secret: string, until: Date): void {
  res.cookie(cookieName(userId), secret, {
    httpOnly: true, sameSite: "strict", secure: Boolean(res.req.headers.origin?.startsWith("https:")), path: "/", expires: until,
  });
}

export function clearDeviceCookie(res: Response, userId: number): void {
  res.clearCookie(cookieName(userId), { httpOnly: true, sameSite: "strict", path: "/" });
}

const BROWSERS: [RegExp, string][] = [
  [/\bEdg(A|iOS)?\//, "Edge"], [/\bOPR\//, "Opera"], [/\b(Firefox|FxiOS)\//, "Firefox"], [/\b(Chrome|CriOS)\//, "Chrome"], [/\bSafari\//, "Safari"],
];
const SYSTEMS: [RegExp, string][] = [
  [/\b(iPhone|iPad)\b/, "iOS"], [/\bAndroid\b/, "Android"], [/\bWindows\b/, "Windows"], [/\bMac OS X\b/, "macOS"], [/\bLinux\b/, "Linux"],
];

/** What the list of devices calls a browser, for example "Chrome on Windows". */
export function deviceLabel(userAgent = ""): string {
  const find = (known: [RegExp, string][]) => known.find(([pattern]) => pattern.test(userAgent))?.[1];
  const [browser, system] = [find(BROWSERS) ?? "Browser", find(SYSTEMS)];
  return system ? `${browser} on ${system}` : browser;
}
