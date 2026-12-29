import "@testing-library/jest-dom/vitest";
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import { afterAll, afterEach, aroundEach, beforeAll } from "vitest";
import {
  attributeFetches, fetchesReachedServer, finishFile, finishTest, refuseFetchesAfterClose, refuseUnhandledFrame, runAsTest, server,
} from "./msw/server.js";

/*
 * React runs renders and effects as tasks of its scheduler, one loop shared by every test in the
 * file. The loop's next turn is a `setImmediate` it schedules only when it is idle, so it carries
 * the async context of the test that started it: a task the next test queues before that turn runs
 * would run as the earlier test, and its requests would be refused as that test's late calls. Each
 * task runs as the code that scheduled it instead, continuations included, so a test's own renders
 * belong to it while work an earlier test left behind still runs, and is refused, as that test.
 * React DOM reads the scheduler when it loads, so this runs before Testing Library is imported.
 */
type SchedulerCallback = (didTimeout: boolean) => unknown;
type Scheduler = { unstable_scheduleCallback: (priority: number, callback: SchedulerCallback, options?: unknown) => unknown };
const tasksInCallerContext = Symbol.for("ttrpg.test.schedulerTasksInCallerContext");
const bindSchedulerTasks = () => {
  const fromReactDom = createRequire(createRequire(import.meta.url).resolve("react-dom"));
  const scheduler: unknown = fromReactDom("scheduler");
  if (typeof scheduler !== "object" || scheduler === null || !("unstable_scheduleCallback" in scheduler)
    || typeof scheduler.unstable_scheduleCallback !== "function") {
    throw new Error("React's scheduler no longer exposes unstable_scheduleCallback; review src/test/setup.ts");
  }
  if (tasksInCallerContext in scheduler) return;
  if (Object.keys(fromReactDom.cache).some(path => /react-dom[\\/]cjs[\\/]react-dom-client\./.test(path))) {
    throw new Error("React DOM loaded before src/test/setup.ts could bind its scheduler tasks to their tests");
  }
  const target = scheduler as Scheduler;
  const schedule = target.unstable_scheduleCallback;
  const inContext = (callback: SchedulerCallback, run = AsyncLocalStorage.snapshot()): SchedulerCallback => didTimeout => {
    const next = run(callback, didTimeout);
    return typeof next === "function" ? inContext(next as SchedulerCallback, run) : next;
  };
  target.unstable_scheduleCallback = (priority, callback, options) => schedule(priority, inContext(callback), options);
  Object.defineProperty(scheduler, tasksInCallerContext, { value: true });
};
bindSchedulerTasks();
const { cleanup, configure, getByRole } = await import("@testing-library/react");
configure({ asyncUtilTimeout: 3_000 });

// The first role query that meets an element compiles the selector of every ARIA role, once per file:
// about 45 ms idle and 100 to 300 ms on a contended CPU. Left to the tests, the first one in the file
// pays it inside its first `findByRole`, using up part of the page load deadline.
const compileRoleSelectors = () => {
  const host = document.createElement("div");
  host.append(document.createElement("button"));
  document.body.append(host);
  getByRole(host, "button", { name: "" });
  host.remove();
};
compileRoleSelectors();

// jsdom runs animation frames on its own 16 ms clock, but user-event waits only one macrotask
// between actions, so a test can act several times inside one frame, which no person can. Code
// that moves focus in a frame (Dialog's initial focus, an editor's dismiss) then lands after the
// test's next click and takes focus from the field it chose. Each frame runs on the next
// macrotask instead, so one always passes between two user actions. Tests that install fake
// timers drive these frames with them.
const frames = new Map<number, ReturnType<typeof setTimeout>>();
let lastFrame = 0;
window.requestAnimationFrame = (callback) => {
  const id = ++lastFrame;
  frames.set(
    id,
    setTimeout(() => {
      frames.delete(id);
      callback(performance.now());
    }, 0)
  );
  return id;
};
window.cancelAnimationFrame = (id) => {
  clearTimeout(frames.get(id));
  frames.delete(id);
};

// A request without a handler fails as a network error and fails the test that sent it (see
// `server.ts`). Each test runs as its own async context, so a leftover timer cannot send as the next
// test. The check runs after cleanup, so requests sent while unmounting count. Calls the test
// already made reach MSW (or settle) before its handlers reset, so the test's own handlers answer
// them; before the server closes, none can slip out once it stops listening.
let restoreFetch = () => {};
beforeAll(() => {
  server.listen({ onUnhandledFrame: refuseUnhandledFrame });
  restoreFetch = attributeFetches();
});
aroundEach((runTest, { task }) => runAsTest(task.fullTestName ?? task.name, runTest));

/**
 * Unmounts every rendered root. `cleanup` stops at the first unmount that throws and keeps the
 * rest; that root is already unmounted, so calling it again carries on with the others.
 */
const unmountAll = () => {
  const errors: unknown[] = [];
  for (;;) {
    try {
      cleanup();
      break;
    } catch (error) {
      errors.push(error);
      if (errors.length > 50) break;
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, "Unmounting the test's roots threw");
};

// Every step runs even if an earlier one throws, so the next test starts clean; all failures show.
afterEach(async () => {
  const failures: unknown[] = [];
  const step = async (run: () => unknown) => {
    try {
      await run();
    } catch (error) {
      failures.push(error);
    }
  };
  await step(unmountAll);
  await step(fetchesReachedServer);
  await step(() => server.resetHandlers());
  await step(() => localStorage.clear());
  const unanswered = finishTest();
  if (unanswered) failures.push(unanswered);
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "The test's teardown failed");
});
afterAll(async () => {
  await fetchesReachedServer();
  restoreFetch();
  server.close();
  refuseFetchesAfterClose();
  const unanswered = finishFile();
  if (unanswered) throw unanswered;
});
