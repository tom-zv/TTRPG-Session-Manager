import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach } from "vitest";
import {
  attributeFetches, fetchesReachedServer, finishFile, finishTest, refuseFetchesAfterClose, refuseUnhandledFrame, server, startTest,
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
// `server.ts`). The check runs after cleanup, so requests sent while unmounting count. Calls the
// test already made reach MSW (or settle) before its handlers reset, so the test's own handlers
// answer them; before the server closes, none can slip out once it stops listening.
let restoreFetch = () => {};
beforeAll(() => {
  server.listen({ onUnhandledFrame: refuseUnhandledFrame });
  restoreFetch = attributeFetches();
});
beforeEach(({ task }) => startTest(task.fullTestName ?? task.name));
afterEach(async () => {
  cleanup();
  await fetchesReachedServer();
  server.resetHandlers();
  localStorage.clear();
  const unanswered = finishTest();
  if (unanswered) throw unanswered;
});
afterAll(async () => {
  await fetchesReachedServer();
  restoreFetch();
  server.close();
  refuseFetchesAfterClose();
  const unanswered = finishFile();
  if (unanswered) throw unanswered;
});
