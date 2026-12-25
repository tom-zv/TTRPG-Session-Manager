import { expect, test } from "vitest";
import { isAllowedWayIn } from "./wayIn.js";

const local = "127.0.0.1";
const serve = { "x-forwarded-for": "100.64.0.9", "x-forwarded-proto": "https", "tailscale-user-login": "gm@example.test", "x-forwarded-host": "pc.tail1.ts.net:8443", host: "localhost:3000", origin: "https://pc.tail1.ts.net:8443" };

test.each([
  ["this PC", local, { host: "localhost:3000" }],
  ["this PC over IPv6", "::1", { host: "[::1]:3000", origin: "http://[::1]:5173" }],
  ["this PC as a mapped address", "::ffff:127.0.0.1", { origin: "http://localhost:5173" }],
  ["Tailscale Serve", local, serve],
  ["a plain read through Serve", local, { ...serve, origin: undefined }],
])("%s is a way in", (_way, peer, headers) => {
  expect(isAllowedWayIn({ peer, headers })).toBe(true);
});

test.each([
  ["Tailscale Funnel", local, { ...serve, "tailscale-user-login": undefined, "tailscale-funnel-request": "?1" }],
  ["Funnel with a login beside it", local, { ...serve, "tailscale-funnel-request": "?1" }],
  ["a proxy that names nobody", local, { "x-forwarded-for": "203.0.113.5" }],
  ["a proxy that only says the host", local, { "x-forwarded-host": "pc.example.test" }],
  ["an empty login", local, { ...serve, "tailscale-user-login": "" }],
  ["another device", "192.168.1.5", {}],
  ["another device with forged headers", "192.168.1.5", serve],
  ["a page opened at the network address", local, { origin: "http://192.168.1.5:5173" }],
  ["a page of a lookalike host", local, { origin: "http://localhost.example.test" }],
  ["a page without an origin of its own", local, { origin: "null" }],
  ["a name made to lead to this PC", local, { host: "rebind.example.test:3000" }],
  ["another website through Serve", local, { ...serve, origin: "https://example.test" }],
  ["a page without an origin of its own through Serve", local, { ...serve, origin: "null" }],
  ["a closed connection", undefined, {}],
])("%s is not", (_way, peer, headers) => {
  expect(isAllowedWayIn({ peer, headers })).toBe(false);
});
