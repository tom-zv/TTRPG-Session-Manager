import { http, HttpResponse, type UnhandledFrameHandle } from "msw";
import { setupServer } from "msw/node";
import { handlers } from "./handlers.js";

/*
 * Strict request handling (wired in `src/test/setup.ts`). A request no handler answers never
 * reaches the network: it fails as a network error, and the test that sent it fails afterwards
 * with the method and URL, even when the app caught the error. Only the method, path and query are
 * reported, never headers or bodies. That includes a request whose matching handlers all fall
 * through (return nothing), which MSW would otherwise send to the real network.
 *
 * A request belongs to the test running when `fetch` was called. MSW sees a Node fetch only some
 * turns later, possibly after that test ended, so `attributeFetches` notes each call's test until
 * MSW starts the request. A request that was sent outside any test, or that turns out unanswered
 * only after its test finished, fails the file when its tests are done rather than the next test.
 * A request sent by an earlier test's leftover timer while another test runs counts as the
 * running test's. Before the server closes, every call already made reaches MSW or settles; one
 * that turns out unanswered afterwards, or a `fetch` after the close, is refused and raised as an
 * uncaught error, which Vitest reports against the file.
 */
type UnhandledFrameCallback = Exclude<UnhandledFrameHandle, string>;
type Unanswered = { test: string; call: string };
type Sent = { method: string; url: string; test: string; leave: () => void; left: Promise<void> };

let runningTest: string | undefined;
let lastTest: string | undefined;
let fileFinished = false;
const awaitingStart: Sent[] = [];
const sentBy = new Map<string, string>();
const unanswered: Unanswered[] = [];

const currentSender = () => runningTest ?? (lastTest ? `after "${lastTest}" finished` : "before the first test");

const withoutHash = (url: string | URL) => {
  const parsed = new URL(url, location.href);
  parsed.hash = "";
  return parsed.href;
};

const describeUrl = (url: string | URL) => {
  const { origin, pathname, search } = new URL(url, location.href);
  return `${origin === location.origin ? "" : origin}${pathname}${search}`;
};

const describeFetch = (input: RequestInfo | URL, init?: RequestInit) => ({
  method: (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase(),
  url: withoutHash(input instanceof Request ? input.url : input),
});

const raiseAfterFile = (message: string) => queueMicrotask(() => {
  throw new Error(message);
});

const leaveAwaitingStart = (sent: Sent) => {
  const index = awaitingStart.indexOf(sent);
  if (index >= 0) awaitingStart.splice(index, 1);
  sent.leave();
};

/** Records an unanswered request against its test, or raises it once the file's tests are done. */
const refuse = (entry: Unanswered) => {
  if (fileFinished) raiseAfterFile(`A request without an MSW handler was refused after the file's tests finished: ${entry.call} (sent by ${quoteSender(entry.test)})`);
  else unanswered.push(entry);
};

/** One MSW server for the client project. Tests add handlers with `server.use(...)`. */
export const server = setupServer(
  ...handlers,
  // Last: whatever no handler answered, including fall-through handlers, fails as a network error.
  http.all("*", ({ request, requestId }) => {
    refuse({ test: sentBy.get(requestId) ?? currentSender(), call: `${request.method} ${describeUrl(request.url)}` });
    return HttpResponse.error();
  }),
);

server.events.on("request:start", ({ requestId, request }) => {
  const method = request.method.toUpperCase();
  const url = withoutHash(request.url);
  const sent = awaitingStart.find(entry => entry.method === method && entry.url === url);
  sentBy.set(requestId, sent?.test ?? currentSender());
  if (sent) leaveAwaitingStart(sent);
});
server.events.on("request:end", ({ requestId }) => void sentBy.delete(requestId));

/**
 * Wraps the intercepted `fetch` to note which test calls it; call after `server.listen`. Returns
 * the restore to call before `server.close`.
 */
export const attributeFetches = () => {
  const intercepted = globalThis.fetch;
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    let leave = () => {};
    const left = new Promise<void>(resolve => { leave = resolve; });
    const sent: Sent = { ...describeFetch(input, init), test: currentSender(), leave, left };
    awaitingStart.push(sent);
    const response = intercepted(input, init);
    // A call aborted or refused before MSW saw it never starts.
    const settled = () => leaveAwaitingStart(sent);
    response.then(settled, settled);
    return response;
  };
  return () => {
    globalThis.fetch = intercepted;
  };
};

/** Resolves once every `fetch` already called has reached MSW or settled. */
export const fetchesReachedServer = async () => {
  while (awaitingStart.length) await Promise.all(awaitingStart.map(sent => sent.left));
};

/** Once the server has closed, refuses every `fetch` and raises it as an uncaught error. */
export const refuseFetchesAfterClose = () => {
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const { method, url } = describeFetch(input, init);
    const call = `${method} ${describeUrl(url)}`;
    raiseAfterFile(`A request was sent after the file's tests finished and refused: ${call}`);
    return Promise.reject(new TypeError(`No MSW server for ${call}`));
  };
};

const describeFrame = (protocol: string, data: unknown): Unanswered => {
  if (typeof data === "object" && data !== null) {
    if ("request" in data && data.request instanceof Request) {
      const sender = "id" in data && typeof data.id === "string" ? sentBy.get(data.id) : undefined;
      return { test: sender ?? currentSender(), call: `${data.request.method} ${describeUrl(data.request.url)}` };
    }
    if ("connection" in data && typeof data.connection === "object" && data.connection !== null
      && "client" in data.connection && typeof data.connection.client === "object" && data.connection.client !== null
      && "url" in data.connection.client && data.connection.client.url instanceof URL) {
      return { test: currentSender(), call: `WebSocket ${describeUrl(data.connection.client.url)}` };
    }
  }
  return { test: currentSender(), call: `${protocol} frame` };
};

/**
 * `onUnhandledFrame` for `server.listen`: records the frame and refuses it as a network error. The
 * final handler answers every HTTP request, so this sees WebSocket frames, or HTTP after a test
 * replaced the whole handler list.
 */
export const refuseUnhandledFrame: UnhandledFrameCallback = ({ frame }) => {
  const entry = describeFrame(frame.protocol, frame.data);
  refuse(entry);
  throw new Error(`No MSW handler for ${entry.call}`);
};

const quoteSender = (test: string) => test.startsWith("after ") || test.startsWith("before ") ? test : `"${test}"`;

const report = (heading: string, entries: Unanswered[], bySender: boolean) => {
  const counts = new Map<string, number>();
  for (const { test, call } of entries) {
    const line = bySender ? `${call} (sent by ${quoteSender(test)})` : call;
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  const lines = [...counts].map(([line, count]) => `  ${line}${count > 1 ? ` ×${count}` : ""}`);
  return new Error(`${heading}\n${lines.join("\n")}\nServe each request the test expects with server.use(...), or stop the code sending it.`);
};

const take = (belongs: (entry: Unanswered) => boolean) => {
  const taken = unanswered.filter(belongs);
  const rest = unanswered.filter(entry => !belongs(entry));
  unanswered.splice(0, unanswered.length, ...rest);
  return taken;
};

/** Marks the start of a test: requests sent from now on are its own. */
export const startTest = (name: string) => {
  runningTest = name;
};

/** Marks the end of the running test, with an error for its requests that no handler answered. */
export const finishTest = (): Error | undefined => {
  const test = runningTest;
  lastTest = test;
  runningTest = undefined;
  const own = take(entry => entry.test === test);
  return own.length ? report("Requests without an MSW handler, refused as network errors:", own, false) : undefined;
};

/** After a file's tests: an error for unanswered requests sent outside a test or found after it ended. */
export const finishFile = (): Error | undefined => {
  fileFinished = true;
  const late = take(() => true);
  return late.length
    ? report("Requests without an MSW handler outside a running test, refused as network errors:", late, true)
    : undefined;
};
