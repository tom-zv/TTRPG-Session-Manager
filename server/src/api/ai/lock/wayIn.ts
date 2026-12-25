import type { IncomingHttpHeaders } from "node:http";

/** Where a request or a socket's handshake came from. `peer` is the connection's own address, never `req.ip`. */
export interface WayIn {
  peer: string | undefined;
  headers: IncomingHttpHeaders;
}

const isLoopback = (address: string | undefined): boolean =>
  address !== undefined && /^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/i.test(address);

/** Host and port of a page's origin; null for "null" and anything else that names no host. */
const hostOf = (origin: string): string | null => (URL.canParse(origin) && new URL(origin).host) || null;

const isLoopbackHost = (host: string | null): boolean =>
  host !== null && /^(localhost|\[::1\]|127\.\d+\.\d+\.\d+)(:\d+)?$/i.test(host);

/**
 * Whether the AI may be reached this way: on this PC, or from the owner's tailnet through Tailscale
 * Serve. Never through Tailscale Funnel, which is open to the internet, nor over the plain network.
 *
 * Serve sets `Tailscale-User-Login` and Funnel `Tailscale-Funnel-Request`, and both drop what the
 * client sent under those names. Whoever reaches the port directly can write any header, so only a
 * peer on this PC is believed. The development proxy names callers from elsewhere (vite.config.ts).
 *
 * A website open in the owner's browser is on this PC too. A socket it opens names its `Origin`, and
 * one whose name was made to lead here (DNS rebinding) shows it in `Host`.
 */
export function isAllowedWayIn({ peer, headers }: WayIn): boolean {
  if (!isLoopback(peer) || headers["tailscale-funnel-request"] !== undefined) return false;
  const { origin, host } = headers;
  if (headers["tailscale-user-login"]) {
    return origin === undefined || hostOf(origin) === (headers["x-forwarded-host"] ?? host);
  }
  return !Object.keys(headers).some(name => name.startsWith("x-forwarded-"))
    && (host === undefined || isLoopbackHost(host))
    && (origin === undefined || isLoopbackHost(hostOf(origin)));
}
