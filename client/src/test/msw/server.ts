import { AsyncLocalStorage } from "node:async_hooks";
import { http, HttpResponse, type UnhandledFrameHandle } from "msw";
import { setupServer } from "msw/node";
import { handlers } from "./handlers.js";

/*
 * Strict request handling (wired in `src/test/setup.ts`). A request no handler answers never
 * reaches the network: it fails as a network error, and the test that sent it fails afterwards
 * with the method and URL, even when the app caught the error. Only the method, path and query are
 * reported, never headers or bodies, and query values that look like credentials or URLs are
 * redacted. That includes a request whose matching handlers all fall through (return nothing),
 * which MSW would otherwise send to the real network.
 *
 * A request belongs to the test whose code called `fetch`: each test runs in its own async context
 * (`runAsTest`), which its timers, promises and effects carry along. A `fetch` from a test that has
 * already finished, such as a leftover timer firing during the next test, is refused before any
 * handler sees it, so the next test's handlers never answer it. MSW sees a Node fetch only some
 * turns later, so each call is followed until MSW starts the request or the call settles. A request
 * sent outside any test, or found unanswered only after its test finished, fails the file when its
 * tests are done, naming its test, rather than failing the next test. Before the server closes,
 * every call already made reaches MSW or settles; one that turns out unanswered afterwards, or a
 * `fetch` after the close, is refused and raised as an uncaught error, which Vitest reports against
 * the file.
 */
type UnhandledFrameCallback = Exclude<UnhandledFrameHandle, string>;
type TestRun = { name: string; finished: boolean };
/** Who sent a request: a test run when known, and how reports name it. */
type Sender = { run?: TestRun; label: string };
type Unanswered = { sender: Sender; call: string };
type Sent = { method: string; url: string; sender: Sender; leave: () => void; left: Promise<void> };

const testRuns = new AsyncLocalStorage<TestRun>();
const fetchCalls = new AsyncLocalStorage<Sent>();
let runningTest: TestRun | undefined;
let lastTest: string | undefined;
let fileFinished = false;
const awaitingStart: Sent[] = [];
const sentBy = new Map<string, Sender>();
const unanswered: Unanswered[] = [];

/**
 * The test whose code is running. Code that lost its async context (none known in this app) falls
 * back to the test running now.
 */
const currentSender = (): Sender => {
  const run = testRuns.getStore() ?? runningTest;
  if (run) return { run, label: `"${run.name}"` };
  return { label: lastTest ? `after "${lastTest}" finished` : "before the first test" };
};

const withoutHash = (url: string | URL) => {
  const parsed = new URL(url, location.href);
  parsed.hash = "";
  return parsed.href;
};

// Query values never printed: credentials by name, URLs (which carry their own query) and long
// opaque values.
const sensitiveKey = /token|secret|passw|auth|session|cookie|credential|signature|^sig$|key|code|jwt/i;
const redact = (part: string) => {
  const separator = part.indexOf("=");
  if (separator < 0) return part;
  const decode = (text: string) => {
    try {
      return decodeURIComponent(text.replaceAll("+", " "));
    } catch {
      return text;
    }
  };
  const key = decode(part.slice(0, separator));
  const value = decode(part.slice(separator + 1));
  const unsafe = sensitiveKey.test(key) || /^([a-z][a-z\d+.-]*:|\/\/)/i.test(value) || value.length > 64;
  return unsafe ? `${part.slice(0, separator)}=[redacted]` : part;
};

const describeUrl = (url: string | URL) => {
  const { origin, pathname, search } = new URL(url, location.href);
  const query = search && `?${search.slice(1).split("&").map(redact).join("&")}`;
  return `${origin === location.origin ? "" : origin}${pathname}${query}`;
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
  if (fileFinished) raiseAfterFile(`A request without an MSW handler was refused after the file's tests finished: ${entry.call} (sent by ${entry.sender.label})`);
  else unanswered.push(entry);
};

/** One MSW server for the client project. Tests add handlers with `server.use(...)`. */
export const server = setupServer(
  ...handlers,
  // Last: whatever no handler answered, including fall-through handlers, fails as a network error.
  http.all("*", ({ request, requestId }) => {
    refuse({ sender: sentBy.get(requestId) ?? currentSender(), call: `${request.method} ${describeUrl(request.url)}` });
    return HttpResponse.error();
  }),
);

server.events.on("request:start", ({ requestId, request }) => {
  const method = request.method.toUpperCase();
  const url = withoutHash(request.url);
  // A `fetch` call carries its own entry; anything else is matched by method and URL.
  const sent = fetchCalls.getStore() ?? awaitingStart.find(entry => entry.method === method && entry.url === url);
  sentBy.set(requestId, sent?.sender ?? currentSender());
  if (sent) leaveAwaitingStart(sent);
});
server.events.on("request:end", ({ requestId }) => void sentBy.delete(requestId));

/** Runs one test, with everything it starts, as that test's code. */
export const runAsTest = (name: string, runTest: () => Promise<void>) => {
  const run: TestRun = { name, finished: false };
  runningTest = run;
  return testRuns.run(run, runTest);
};

/**
 * Wraps the intercepted `fetch` to note which test calls it, and to refuse calls from a test that
 * has finished; call after `server.listen`. Returns the restore to call before `server.close`.
 */
export const attributeFetches = () => {
  const intercepted = globalThis.fetch;
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const { method, url } = describeFetch(input, init);
    const sender = currentSender();
    if (sender.run?.finished) {
      const call = `${method} ${describeUrl(url)}`;
      refuse({ sender, call });
      return Promise.reject(new TypeError(`Refused ${call}: its test ${sender.label} has finished`));
    }
    let leave = () => {};
    const left = new Promise<void>(resolve => { leave = resolve; });
    const sent: Sent = { method, url, sender, leave, left };
    awaitingStart.push(sent);
    // A call aborted or refused before MSW saw it never starts. The caller gets a promise of its
    // own, so a rejection it ignores still surfaces as unhandled.
    return fetchCalls.run(sent, () => intercepted(input, init)).finally(() => leaveAwaitingStart(sent));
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
    raiseAfterFile(`A request was sent after the file's tests finished and refused: ${call} (sent by ${currentSender().label})`);
    return Promise.reject(new TypeError(`No MSW server for ${call}`));
  };
};

const describeFrame = (protocol: string, data: unknown): Unanswered => {
  if (typeof data === "object" && data !== null) {
    if ("request" in data && data.request instanceof Request) {
      const sender = "id" in data && typeof data.id === "string" ? sentBy.get(data.id) : undefined;
      return { sender: sender ?? currentSender(), call: `${data.request.method} ${describeUrl(data.request.url)}` };
    }
    if ("connection" in data && typeof data.connection === "object" && data.connection !== null
      && "client" in data.connection && typeof data.connection.client === "object" && data.connection.client !== null
      && "url" in data.connection.client && data.connection.client.url instanceof URL) {
      return { sender: currentSender(), call: `WebSocket ${describeUrl(data.connection.client.url)}` };
    }
  }
  return { sender: currentSender(), call: `${protocol} frame` };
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

const report = (heading: string, entries: Unanswered[], bySender: boolean) => {
  const counts = new Map<string, number>();
  for (const { sender, call } of entries) {
    const line = bySender ? `${call} (sent by ${sender.label})` : call;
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

/**
 * Marks the end of the running test, with an error for its requests that no handler answered. Its
 * code can no longer send requests.
 */
export const finishTest = (): Error | undefined => {
  const run = runningTest;
  runningTest = undefined;
  if (!run) return undefined;
  run.finished = true;
  lastTest = run.name;
  const own = take(entry => entry.sender.run === run);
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
