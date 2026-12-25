import { isIPv6 } from "node:net";
import { TooManyRequestsError } from "../HttpErrors.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const KNOWN_ADDRESS_MS = 30 * 24 * HOUR_MS;

/** Counts events per key over a sliding window. */
class RecentCounts<Key> {
  private readonly times = new Map<Key, number[]>();
  constructor(private readonly most: number, private readonly windowMs: number) {}

  /** Milliseconds until another event of `key` fits; 0 when it does now. */
  wait(key: Key): number {
    const recent = this.recent(key);
    return recent.length < this.most ? 0 : recent[recent.length - this.most] + this.windowMs - Date.now();
  }

  /** Counts one event now. The answer takes it back. */
  add(key: Key): () => void {
    this.forgetOld();
    const now = Date.now();
    // Older ones than the last `most` never decide anything.
    this.times.set(key, [...this.recent(key), now].slice(-this.most));
    return () => {
      const times = this.times.get(key) ?? [];
      const index = times.lastIndexOf(now);
      if (index >= 0) times.splice(index, 1);
    };
  }

  clear(): void {
    this.times.clear();
  }

  private recent(key: Key): number[] {
    return (this.times.get(key) ?? []).filter(time => time > Date.now() - this.windowMs);
  }

  private forgetOld(): void {
    for (const [key, times] of this.times) {
      if ((times.at(-1) ?? 0) <= Date.now() - this.windowMs) this.times.delete(key);
    }
  }
}

const failuresByAddress = new RecentCounts<string>(20, 15 * MINUTE_MS);
const failuresByAccount = new RecentCounts<number>(100, HOUR_MS);
const accountsByAddress = new RecentCounts<string>(10, HOUR_MS);
/** `<user id> <address>` to when that address last used the account. */
const knownAddresses = new Map<string, number>();

/**
 * One address per household: a whole IPv6 /64 belongs to one connection, so its single addresses
 * would be an endless supply of new ones.
 */
function household(address: string | undefined): string {
  if (!address) return "unknown";
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return mapped[1];
  if (!isIPv6(address)) return address;
  const [head, tail] = address.split("%")[0].split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    const after = tail ? tail.split(":") : [];
    while (groups.length + after.length < 8) groups.push("0");
    groups.push(...after);
  }
  return groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(":");
}

function refuseFor(waitMs: number, what: string): void {
  if (waitMs <= 0) return;
  const minutes = Math.ceil(waitMs / MINUTE_MS);
  throw new TooManyRequestsError(
    `Too many ${what}. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`, Math.ceil(waitMs / 1000),
  );
}

/**
 * Slows down guessing passwords. Everything is in memory: a restart forgets it.
 *
 * Only failures count. An attempt is counted when it starts and taken back unless the password was
 * wrong, so many guesses at once cannot all pass before the first one is known to fail.
 */
export function beginLogin(rawAddress: string | undefined) {
  const address = household(rawAddress);
  refuseFor(failuresByAddress.wait(address), "failed sign-ins");
  const takeBack = [failuresByAddress.add(address)];
  return {
    /**
     * The account the attempt is for, before its password is checked. An address that used the
     * account lately passes its limit: otherwise a stranger's guesses would keep the owner out.
     */
    forAccount(userId: number): void {
      if (!isKnown(userId, address)) refuseFor(failuresByAccount.wait(userId), "failed sign-ins to this account");
      takeBack.push(failuresByAccount.add(userId));
    },
    /** The attempt did not fail on its password. */
    notWrong(): void {
      for (const undo of takeBack.splice(0)) undo();
    },
  };
}

/** Counts a new account of an address, or refuses it. The answer takes it back. */
export function beginRegistration(rawAddress: string | undefined): () => void {
  const address = household(rawAddress);
  refuseFor(accountsByAddress.wait(address), "new accounts");
  return accountsByAddress.add(address);
}

/** The account was signed in at this address just now. */
export function rememberAddress(userId: number, rawAddress: string | undefined): void {
  const now = Date.now();
  const key = `${userId} ${household(rawAddress)}`;
  if (!knownAddresses.has(key)) {
    for (const [known, time] of knownAddresses) if (time <= now - KNOWN_ADDRESS_MS) knownAddresses.delete(known);
  }
  knownAddresses.set(key, now);
}

const isKnown = (userId: number, address: string): boolean =>
  (knownAddresses.get(`${userId} ${address}`) ?? 0) > Date.now() - KNOWN_ADDRESS_MS;

/** For tests, whose accounts reuse IDs and share one address. */
export function forgetLogins(): void {
  failuresByAddress.clear();
  failuresByAccount.clear();
  accountsByAddress.clear();
  knownAddresses.clear();
}
