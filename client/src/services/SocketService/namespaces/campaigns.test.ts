import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { onCampaignWatch, watchCampaign } from "./campaigns.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const ASHES = 11;
const BRINE = 12;
const LONG = 10 * 60_000;

const socket = () => fakeSocket("/encounter");
const watches = () => socket().emitsOf("campaign:watch").map(([payload]) => (payload as { campaignId: number }).campaignId);
/** No reply for the oldest open watch: the client's own time limit ends it. */
const timeOut = () => vi.advanceTimersByTime(10_000);
const accept = () => socket().ack("campaign:watch", { success: true });

/** The connection died while the phone slept, and nothing has noticed yet. */
let pingExpired: boolean;

beforeEach(() => {
  vi.useFakeTimers();
  pingExpired = false;
  // Socket.IO's own rule: the first of the reply, the time limit and a lost connection settles an acknowledgement.
  // On a connection past its ping deadline it keeps what is sent and delivers it before the next "connect" event.
  const fake = socket();
  const kept: (() => void)[] = [];
  fake.on("connect", () => { for (const send of kept.splice(0)) send(); });
  Object.assign(fake.io, { engine: { _hasPingExpired: () => pingExpired } });
  fake.timeout = ((ms: number) => ({
    emit: (event: string, payload: unknown, ack: (error: Error | null, reply?: unknown) => void) => {
      let settled = false;
      const settle = (error: Error | null, reply?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fake.off("disconnect", lost);
        ack(error, reply);
      };
      const lost = () => settle(new Error("socket has been disconnected"));
      const timer = setTimeout(() => settle(new Error("operation has timed out")), ms);
      fake.on("disconnect", lost);
      const send = () => fake.emit(event, payload, (reply: unknown) => settle(null, reply));
      if (pingExpired) kept.push(send);
      else send();
      return fake;
    },
  })) as unknown as typeof fake.timeout;
});
afterEach(() => {
  resetFakeSockets();
  vi.useRealTimers();
});

describe("a watch without an answer", () => {
  test.each([
    { lost: "timed-out", lose: timeOut },
    { lost: "missing", lose: () => socket().ack("campaign:watch") },
  ])("a $lost reply reads at once, then watches again and reads what changed meanwhile", ({ lose }) => {
    const onChange = vi.fn();
    const confirmed = vi.fn();
    const off = onCampaignWatch(confirmed);
    const stop = watchCampaign(ASHES, onChange);
    lose();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(confirmed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(watches()).toEqual([ASHES, ASHES]);
    // The missing case leaves nothing open; the timed-out one still holds the first request in the fake.
    if (lose === timeOut) accept();
    accept();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(confirmed).toHaveBeenCalledExactlyOnceWith(ASHES);
    vi.advanceTimersByTime(LONG);
    expect(watches()).toHaveLength(2);
    stop();
    off();
  });

  test("never has two requests open, and stops after a few until the next connection", () => {
    const stop = watchCampaign(ASHES, vi.fn());
    const sentAt: number[] = [];
    const started = Date.now();
    for (let seen = 0; Date.now() - started < LONG; vi.advanceTimersByTime(500)) {
      if (watches().length > seen) { seen = watches().length; sentAt.push(Date.now()); }
    }
    expect(sentAt).toHaveLength(5);
    // Each waited for the time limit of the one before it.
    expect(sentAt.slice(1).every((at, index) => at - sentAt[index] > 10_000)).toBe(true);

    socket().serverDisconnect();
    socket().serverConnect();
    expect(watches()).toHaveLength(6);
    timeOut();
    vi.advanceTimersByTime(1_000);
    expect(watches()).toHaveLength(7);
    stop();
  });

  test("a refusal reads once and is not asked again", () => {
    const onChange = vi.fn();
    const stop = watchCampaign(ASHES, onChange);
    socket().ack("campaign:watch", { success: false, error: "Campaign not found" });
    vi.advanceTimersByTime(LONG);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(watches()).toEqual([ASHES]);
    stop();
  });
});

describe("recovery ends with its watch", () => {
  test.each([
    { when: "while the request is open", before: () => {} },
    { when: "between two requests", before: timeOut },
  ])("leaving the campaign $when", ({ before }) => {
    const onChange = vi.fn();
    const stop = watchCampaign(ASHES, onChange);
    before();
    const reads = onChange.mock.calls.length;
    stop();
    vi.advanceTimersByTime(LONG);
    expect(watches()).toEqual([ASHES]);
    expect(onChange).toHaveBeenCalledTimes(reads);
    expect(socket().emitsOf("campaign:unwatch")).toEqual([[{ campaignId: ASHES }]]);
  });

  test.each([
    { when: "while the request is open", before: () => {} },
    { when: "between two requests", before: timeOut },
  ])("a disconnect $when leaves one watch after the reconnect", ({ before }) => {
    const onChange = vi.fn();
    const stop = watchCampaign(ASHES, onChange);
    before();
    const reads = onChange.mock.calls.length;
    socket().serverDisconnect();
    vi.advanceTimersByTime(LONG);
    expect(watches()).toHaveLength(1);
    expect(onChange).toHaveBeenCalledTimes(reads);

    socket().autoAck("campaign:watch", () => ({ success: true }));
    socket().serverConnect();
    vi.advanceTimersByTime(LONG);
    expect(watches()).toHaveLength(2);
    expect(onChange).toHaveBeenCalledTimes(reads + 1);
    stop();
  });

  test.each([
    { left: "one watch while the campaign is open", leave: false, sent: [ASHES, ASHES] },
    { left: "none once it was left", leave: true, sent: [ASHES] },
  ])("a retry due on a connection that died in a sleeping phone leaves $left after the reconnect", ({ leave, sent }) => {
    const stop = watchCampaign(ASHES, vi.fn());
    timeOut();
    pingExpired = true;
    vi.advanceTimersByTime(1_000);
    socket().serverDisconnect("ping timeout");
    if (leave) stop();
    pingExpired = false;
    socket().serverConnect();
    expect(watches()).toEqual(sent);
    stop();
  });

  test("a newer watch keeps the socket: the older one neither asks again nor ends it", () => {
    const stopOlder = watchCampaign(ASHES, vi.fn());
    timeOut();
    socket().autoAck("campaign:watch", () => ({ success: true }));
    const stopNewer = watchCampaign(BRINE, vi.fn());
    vi.advanceTimersByTime(LONG);
    expect(watches()).toEqual([ASHES, BRINE]);
    socket().serverDisconnect();
    socket().serverConnect();
    expect(watches()).toEqual([ASHES, BRINE, BRINE]);
    stopOlder();
    expect(socket().emitsOf("campaign:unwatch")).toEqual([]);
    stopNewer();
    expect(socket().emitsOf("campaign:unwatch")).toEqual([[{ campaignId: BRINE }]]);
  });
});
