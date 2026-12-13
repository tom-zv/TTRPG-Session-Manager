import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, aroundEach, beforeAll } from "vitest";
import {
  attributeFetches, fetchesReachedServer, finishFile, finishTest, refuseFetchesAfterClose, refuseUnhandledFrame, runAsTest, server,
} from "./msw/server.js";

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
