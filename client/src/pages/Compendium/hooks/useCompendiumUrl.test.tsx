import { act } from "@testing-library/react";
import { useLocation, useNavigate } from "react-router-dom";
import { expect, test, vi } from "vitest";
import { renderHookWithProviders } from "src/test/render.js";
import { useCompendiumUrl, type LeaveGuard } from "./useCompendiumUrl.js";

/** The hook on /compendium with an open build editor's guard, plus the router to follow links with. */
function renderGuarded(mayLeave: LeaveGuard) {
  return renderHookWithProviders(({ guarded }: { guarded: boolean }) => {
    // A new function each render, as the Compendium passes it.
    const url = useCompendiumUrl(true, { guarded, mayLeave: (onLeave, onStay) => mayLeave(onLeave, onStay) });
    const location = useLocation();
    return { url, navigate: useNavigate(), address: `${location.pathname}${location.search}` };
  }, { route: "/compendium?entity=1", initialProps: { guarded: true } });
}

/** The answers the guard was given, in order. */
const answers = (mayLeave: ReturnType<typeof vi.fn<LeaveGuard>>) =>
  mayLeave.mock.calls.map(([onLeave, onStay]) => ({ leave: onLeave, stay: () => onStay?.() }));

test("a followed link waits for the guard's answer; staying puts the editor's address back", async () => {
  const mayLeave = vi.fn<LeaveGuard>();
  const { result, rerender } = renderGuarded(mayLeave);

  await act(async () => result.current.navigate("/compendium?entity=2"));
  rerender({ guarded: true });
  expect(mayLeave).toHaveBeenCalledTimes(1);
  expect(result.current.url.selection.entities).toBe(1);

  act(() => answers(mayLeave)[0].stay());
  expect(result.current.url.selection.entities).toBe(1);
  expect(result.current.address).toBe("/compendium?entity=1");
});

test("a second link replaces a held one: only the last one's answer applies", async () => {
  const mayLeave = vi.fn<LeaveGuard>();
  const { result } = renderGuarded(mayLeave);

  await act(async () => result.current.navigate("/compendium?entity=2"));
  await act(async () => result.current.navigate("/compendium?entity=3"));
  expect(mayLeave).toHaveBeenCalledTimes(2);
  const [first, second] = answers(mayLeave);

  // The editor declines the replaced leave; that neither follows nor puts back the newer link.
  act(() => first.stay());
  act(() => first.leave());
  expect(result.current.url.selection.entities).toBe(1);
  expect(result.current.address).toBe("/compendium?entity=3");

  act(() => second.leave());
  expect(result.current.url.selection.entities).toBe(3);
  expect(result.current.address).toBe("/compendium?entity=3");
});

test("a held link is followed when the editor closes without answering", async () => {
  const mayLeave = vi.fn<LeaveGuard>();
  const { result, rerender } = renderGuarded(mayLeave);

  await act(async () => result.current.navigate("/compendium?entity=2"));
  expect(result.current.url.selection.entities).toBe(1);

  rerender({ guarded: false });
  expect(result.current.url.selection.entities).toBe(2);
  expect(result.current.address).toBe("/compendium?entity=2");
  expect(mayLeave).toHaveBeenCalledTimes(1);
});
