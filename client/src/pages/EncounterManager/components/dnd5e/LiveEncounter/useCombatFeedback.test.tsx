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
  view.rerender([3, 3, 1]);
  view.rerender([3, 3, 0]);
  view.rerender([3, 3, 1]);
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
  const pending = Promise.withResolvers<{ release: () => Promise<void> }>();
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
  await act(async () => pending.resolve({ release }));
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
