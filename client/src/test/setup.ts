import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll } from "vitest";
import { server } from "./msw/server.js";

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

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());
