import { act, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useCombatFeedback } from "./useCombatFeedback.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const all = { sound: true, vibration: true, keepAwake: true };

test("a live turn sounds only after a gesture and never repeats on grants, unrelated edits or foregrounding", () => {
  const start = vi.fn();
  const close = vi.fn(async () => {});
  vi.stubGlobal("AudioContext", class {
    state = "running";
    currentTime = 1;
    close = close;
    createOscillator = () => ({ frequency: {}, connect: vi.fn(), start, stop: vi.fn() });
    createGain = () => ({ gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() });
  });
  const vibrate = vi.fn();
  vi.stubGlobal("navigator", { vibrate });
  const view = renderHook(([version, turn, own]) => useCombatFeedback(all, version, turn, !!own),
    { initialProps: [1, 1, 1] });
  expect(vibrate).not.toHaveBeenCalled();
  view.rerender([2, 2, 1]);
  expect(vibrate).toHaveBeenCalledWith(100);
  expect(start).not.toHaveBeenCalled();
  fireEvent.click(document);
  view.rerender([2, 3, 0]);
  view.rerender([4, 3, 1]);
  view.rerender([4, 3, 0]);
  view.rerender([4, 3, 1]);
  expect(start).toHaveBeenCalledTimes(1);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  expect(close).toHaveBeenCalledOnce();
  view.rerender([5, 5, 1]);
  hidden.mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  expect(vibrate.mock.calls.filter(([ms]) => ms > 0)).toEqual([[100], [100]]);
  expect(vibrate).toHaveBeenLastCalledWith(0);
});

test("a denied lock leaves cues usable and a late grant after leaving is released", async () => {
  const pending = Promise.withResolvers<EventTarget & { release: () => Promise<void> }>();
  const request = vi.fn().mockRejectedValueOnce(new Error("Denied")).mockReturnValueOnce(pending.promise);
  const vibrate = vi.fn();
  vi.stubGlobal("navigator", { wakeLock: { request }, vibrate });
  const view = renderHook(({ keepAwake, version }) => useCombatFeedback({ ...all, keepAwake }, version, version, true),
    { initialProps: { keepAwake: true, version: 1 } });
  await waitFor(() => expect(view.result.current.wakeDenied).toBe(true));
  view.result.current.unlock();
  view.rerender({ keepAwake: false, version: 2 });
  expect(vibrate).toHaveBeenCalledWith(100);
  view.rerender({ keepAwake: true, version: 2 });
  view.unmount();
  const release = vi.fn(async () => {});
  await act(async () => pending.resolve(Object.assign(new EventTarget(), { release })));
  expect(release).toHaveBeenCalledOnce();
});

test("returning to a previously activated board restores saved sound without replaying the current turn", () => {
  vi.stubGlobal("navigator", { userActivation: { hasBeenActive: true } });
  const resume = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  vi.stubGlobal("AudioContext", class {
    state = "suspended";
    resume = resume;
    close = close;
  });
  const view = renderHook((sound: boolean) => useCombatFeedback({ ...all, sound }, 8, 8, true), { initialProps: false });
  expect(resume).not.toHaveBeenCalled();
  view.rerender(true);
  expect(resume).toHaveBeenCalledOnce();
  view.rerender(false);
  expect(close).toHaveBeenCalledOnce();
});

const lock = () => Object.assign(new EventTarget(), { release: vi.fn(async () => {}) });

test("a lock the browser drops in view is asked for once more, then left to Try again", async () => {
  const locks = [lock(), lock(), lock()];
  const request = vi.fn(async () => locks[request.mock.calls.length - 1]);
  vi.stubGlobal("navigator", { wakeLock: { request } });
  const view = renderHook(() => useCombatFeedback(all, 1, undefined, true));
  await waitFor(() => expect(view.result.current.wakeHeld).toBe(true));
  await act(async () => { locks[0].dispatchEvent(new Event("release")); });
  expect(request).toHaveBeenCalledTimes(2);
  expect(view.result.current.wakeDenied).toBe(false);
  await act(async () => { locks[1].dispatchEvent(new Event("release")); });
  expect(request).toHaveBeenCalledTimes(2);
  expect(view.result.current.wakeDenied).toBe(true);
  await act(async () => view.result.current.retryWake());
  expect(request).toHaveBeenCalledTimes(3);
  expect(view.result.current.wakeHeld).toBe(true);
});

test("a lock dropped as the page hides is not asked for until it is back", async () => {
  const locks = [lock(), lock()];
  const request = vi.fn(async () => locks[request.mock.calls.length - 1]);
  vi.stubGlobal("navigator", { wakeLock: { request } });
  const view = renderHook(() => useCombatFeedback(all, 1, undefined, true));
  await waitFor(() => expect(view.result.current.wakeHeld).toBe(true));
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await act(async () => { locks[0].dispatchEvent(new Event("release")); });
  expect(request).toHaveBeenCalledTimes(1);
  hidden.mockReturnValue(false);
});

test("a refused lock is asked again only on Try again, and a grant after leaving is released", async () => {
  const late = Promise.withResolvers<ReturnType<typeof lock>>();
  const request = vi.fn().mockRejectedValueOnce(new Error("Denied")).mockReturnValueOnce(late.promise);
  vi.stubGlobal("navigator", { wakeLock: { request } });
  const view = renderHook(() => useCombatFeedback(all, 1, undefined, true));
  await waitFor(() => expect(view.result.current.wakeDenied).toBe(true));
  expect(request).toHaveBeenCalledTimes(1);
  act(() => view.result.current.retryWake());
  expect(view.result.current.wakeDenied).toBe(false);
  view.unmount();
  const granted = lock();
  await act(async () => late.resolve(granted));
  expect(granted.release).toHaveBeenCalledOnce();
});
