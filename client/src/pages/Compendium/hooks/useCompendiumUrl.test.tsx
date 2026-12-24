import { Suspense, use } from "react";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { BrowserRouter, useLocation, useNavigate, type NavigateFunction } from "react-router-dom";
import { describe, expect, test, vi } from "vitest";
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

describe("E24: a declined leave puts the browser history back as it was", () => {
  const address = (n: number) => `/compendium?entity=${n}`;
  const here = () => `${window.location.pathname}${window.location.search}`;
  const position = () => (window.history.state as { idx?: number } | null)?.idx;
  type Hook = { url: ReturnType<typeof useCompendiumUrl>; navigate: ReturnType<typeof useNavigate> };

  /**
   * The hook under the app's BrowserRouter, on history `[A, B, C]` (entities 1, 2, 3) with C current.
   * `guarded` starts false so the entries can be laid out; the test then opens the "editor".
   */
  async function renderOnHistory(mayLeave: LeaveGuard) {
    window.history.replaceState(null, "", address(1));
    const rendered = renderHook(({ guarded }: { guarded: boolean }): Hook => {
      const url = useCompendiumUrl(true, { guarded, mayLeave: (onLeave, onStay) => mayLeave(onLeave, onStay) });
      return { url, navigate: useNavigate() };
    }, { wrapper: ({ children }) => <BrowserRouter>{children}</BrowserRouter>, initialProps: { guarded: false } });
    await act(async () => rendered.result.current.navigate(address(2)));
    await act(async () => rendered.result.current.navigate(address(3)));
    return rendered;
  }

  /** Back or Forward in the browser, until the hook has seen the entry it lands on. */
  async function traverse(delta: number, expected: string, settled: () => void) {
    window.history.go(delta);
    await waitFor(() => expect(here()).toBe(expected));
    await waitFor(settled);
  }

  /** Declines the guard's latest question; the hook then has the editor's record and address. */
  async function stay(mayLeave: ReturnType<typeof vi.fn<LeaveGuard>>, result: { current: Hook }, record: number) {
    const [, onStay] = mayLeave.mock.calls.at(-1)!;
    act(() => onStay?.());
    await waitFor(() => expect(here()).toBe(address(record)));
    await waitFor(() => expect(result.current.url.selection.entities).toBe(record));
  }

  test("Back, declined: the browser steps forward to the editor's entry, so the next Back asks again", async () => {
    const mayLeave = vi.fn<LeaveGuard>();
    const { result, rerender } = await renderOnHistory(mayLeave);
    const length = window.history.length;
    rerender({ guarded: true });

    await traverse(-1, address(2), () => expect(mayLeave).toHaveBeenCalledTimes(1));
    await stay(mayLeave, result, 3);
    expect(position()).toBe(2);
    expect(window.history.length).toBe(length);
    // The step back is not a leave: nothing more is asked.
    expect(mayLeave).toHaveBeenCalledTimes(1);

    await traverse(-1, address(2), () => expect(mayLeave).toHaveBeenCalledTimes(2));
    await stay(mayLeave, result, 3);
    expect(position()).toBe(2);
  });

  test("Forward onto another record, declined: the browser steps back to the editor's entry", async () => {
    const mayLeave = vi.fn<LeaveGuard>();
    const { result, rerender } = await renderOnHistory(mayLeave);
    await traverse(-1, address(2), () => expect(result.current.url.selection.entities).toBe(2));
    rerender({ guarded: true });

    await traverse(1, address(3), () => expect(mayLeave).toHaveBeenCalledTimes(1));
    await stay(mayLeave, result, 2);
    expect(position()).toBe(1);
    expect(mayLeave).toHaveBeenCalledTimes(1);

    // C is still ahead: Forward asks again.
    await traverse(1, address(3), () => expect(mayLeave).toHaveBeenCalledTimes(2));
  });

  test.each([
    { action: "push", follow: (navigate: Hook["navigate"]) => navigate(address(4)) },
    { action: "replace", follow: (navigate: Hook["navigate"]) => navigate(address(4), { replace: true }) },
  ])("declined $action link restores the editor's entry and Back reaches the previous record", async ({ follow }) => {
    const mayLeave = vi.fn<LeaveGuard>();
    const { result, rerender } = await renderOnHistory(mayLeave);
    rerender({ guarded: true });

    await act(async () => follow(result.current.navigate));
    expect(mayLeave).toHaveBeenCalledTimes(1);
    await stay(mayLeave, result, 3);
    expect(position()).toBe(2);

    await traverse(-1, address(2), () => expect(mayLeave).toHaveBeenCalledTimes(2));
  });

  test("Back two entries, then a link that cuts off the editor's entry, declined: the editor's address is written back in place", async () => {
    const mayLeave = vi.fn<LeaveGuard>();
    const { result, rerender } = await renderOnHistory(mayLeave);
    rerender({ guarded: true });

    await traverse(-2, address(1), () => expect(mayLeave).toHaveBeenCalledTimes(1));
    // Pushed from A, so B and C are gone from the history.
    await act(async () => result.current.navigate(address(4)));
    expect(mayLeave).toHaveBeenCalledTimes(2);
    const length = window.history.length;
    await stay(mayLeave, result, 3);
    expect(position()).toBe(1);
    expect(window.history.length).toBe(length);
    expect(mayLeave).toHaveBeenCalledTimes(2);

    await traverse(-1, address(1), () => expect(mayLeave).toHaveBeenCalledTimes(3));
  });

  test("a link that replaced the editor's entry, then Back, declined: the editor's address is written back in place", async () => {
    const mayLeave = vi.fn<LeaveGuard>();
    const { result, rerender } = await renderOnHistory(mayLeave);
    rerender({ guarded: true });

    await act(async () => result.current.navigate(address(4), { replace: true }));
    expect(mayLeave).toHaveBeenCalledTimes(1);
    // C's entry now holds D: stepping forward to it would land on another record.
    await traverse(-1, address(2), () => expect(mayLeave).toHaveBeenCalledTimes(2));
    await stay(mayLeave, result, 3);
    expect(position()).toBe(1);
    expect(mayLeave).toHaveBeenCalledTimes(2);
  });

  test("Forward, then a link pushed after it, declined: the editor's entry is still behind, so the browser steps back to it", async () => {
    const mayLeave = vi.fn<LeaveGuard>();
    const { result, rerender } = await renderOnHistory(mayLeave);
    await traverse(-2, address(1), () => expect(result.current.url.selection.entities).toBe(1));
    rerender({ guarded: true });

    await traverse(1, address(2), () => expect(mayLeave).toHaveBeenCalledTimes(1));
    await act(async () => result.current.navigate(address(4)));
    expect(mayLeave).toHaveBeenCalledTimes(2);
    await stay(mayLeave, result, 1);
    expect(position()).toBe(0);
    expect(mayLeave).toHaveBeenCalledTimes(2);

    // The link's entry is ahead now: Forward reaches B, then the link.
    await traverse(1, address(2), () => expect(mayLeave).toHaveBeenCalledTimes(3));
  });
  test("mounted after earlier in-app links, the hook takes each entry's place from the router: Back, declined, steps forward", async () => {
    const mayLeave = vi.fn<LeaveGuard>();
    window.history.replaceState(null, "", address(1));
    let navigate: NavigateFunction | undefined;
    const result: { current: Hook | undefined } = { current: undefined };
    const Links = () => {
      navigate = useNavigate();
      return null;
    };
    const Compendium = ({ guarded }: { guarded: boolean }) => {
      const url = useCompendiumUrl(true, { guarded, mayLeave: (onLeave, onStay) => mayLeave(onLeave, onStay) });
      result.current = { url, navigate: useNavigate() };
      return null;
    };
    const app = (compendium?: { guarded: boolean }) => (
      <BrowserRouter>
        <Links />
        {compendium && <Compendium guarded={compendium.guarded} />}
      </BrowserRouter>
    );
    const { rerender } = render(app());
    // A and B are pushed before the Compendium mounts, so the first entry it sees, C, is not the first.
    await act(async () => navigate?.(address(2)));
    await act(async () => navigate?.(address(3)));
    expect(position()).toBe(2);
    rerender(app({ guarded: false }));
    await waitFor(() => expect(result.current?.url.selection.entities).toBe(3));
    rerender(app({ guarded: true }));
    const length = window.history.length;

    await traverse(-1, address(2), () => expect(mayLeave).toHaveBeenCalledTimes(1));
    await stay(mayLeave, result as { current: Hook }, 3);
    expect(position()).toBe(2);
    expect(window.history.length).toBe(length);
    expect(mayLeave).toHaveBeenCalledTimes(1);

    await traverse(-1, address(2), () => expect(mayLeave).toHaveBeenCalledTimes(2));
  });
});

test("an installed effect link follows history and switching sections removes only owned parameters", async () => {
  const { result } = renderGuarded(leave => leave());
  await act(async () => result.current.navigate("/compendium?keep=1&effect=42"));
  expect(result.current.url.selection.effects).toBe(42);
  act(() => result.current.url.showSection("items"));
  expect(result.current.address).toBe("/compendium?keep=1&section=items");
  await act(async () => result.current.navigate(-1));
  expect(result.current.url.section).toBe("effects");
  expect(result.current.address).toBe("/compendium?keep=1&effect=42");
});

/**
 * The router shows a new address in a transition, which a busy page finishes late. Here the gate holds
 * back every address in edit mode, as a slow render does.
 */
describe("edit mode left before the address that opened it is shown", () => {
  async function renderBehindGate() {
    window.history.replaceState(null, "", "/compendium?entity=1");
    let open = () => {};
    const gate = new Promise<void>(resolve => { open = resolve; });
    const Gate = () => {
      if (useLocation().search.includes("edit=1")) use(gate);
      return null;
    };
    const { result } = renderHook(() => useCompendiumUrl(true), {
      wrapper: ({ children }) => <BrowserRouter>{children}<Suspense><Gate /></Suspense></BrowserRouter>,
    });
    await act(async () => result.current.editRecord("entities", { target: 1, from: null }));
    expect(result.current.edits.entities).not.toBeNull();
    return { result, open: () => act(async () => open()) };
  }

  test("a save that ends first keeps the editor closed and its address goes", async () => {
    const { result, open } = await renderBehindGate();
    await act(async () => result.current.endEdit("entities", 1));
    await open();
    expect(result.current.edits.entities).toBeNull();
    expect(result.current.selection.entities).toBe(1);
    expect(window.location.search).toBe("?entity=1");
  });

  test("an editor still open stays open, and Back leaves it", async () => {
    const { result, open } = await renderBehindGate();
    await open();
    expect(result.current.edits.entities).toEqual({ target: 1, from: null });
    expect(window.location.search).toBe("?entity=1&edit=1");

    window.history.back();
    await waitFor(() => expect(result.current.edits.entities).toBeNull());
    window.history.forward();
    await waitFor(() => expect(result.current.edits.entities).toEqual({ target: 1, from: null }));
  });
});

test("EU-R1: a tab chosen while a followed link waits is where Discard goes", async () => {
  // The editor's guard: a second request replaces the first, whose answer is then "stay".
  let waiting: { leave: () => void; stay?: () => void } | null = null;
  const mayLeave = vi.fn<LeaveGuard>((leave, stay) => {
    waiting?.stay?.();
    waiting = { leave, stay };
  });
  const { result, rerender } = renderGuarded(mayLeave);
  await act(async () => result.current.navigate("/compendium?spell=5"));
  expect(mayLeave).toHaveBeenCalledTimes(1);

  // The tab's click asks the same guard; its Discard runs what was rendered at the click.
  const { showSection } = result.current.url;
  act(() => mayLeave(() => showSection("items")));
  rerender({ guarded: true });
  await act(async () => waiting?.leave());
  rerender({ guarded: false });

  expect(result.current.url.section).toBe("items");
  expect(result.current.address).toBe("/compendium?section=items");
  expect(mayLeave).toHaveBeenCalledTimes(2);
});

test("EU-R2: a link to the address last shown, followed before the written one is shown, is followed", async () => {
  window.history.replaceState(null, "", "/compendium?entity=1");
  let open = () => {};
  const gate = new Promise<void>(resolve => { open = resolve; });
  const Gate = () => {
    if (useLocation().search.includes("entity=2")) use(gate);
    return null;
  };
  const { result } = renderHook(() => ({ url: useCompendiumUrl(true), navigate: useNavigate() }), {
    wrapper: ({ children }) => <BrowserRouter>{children}<Suspense><Gate /></Suspense></BrowserRouter>,
  });
  // A row chosen: the address is written, and its render is held back.
  await act(async () => result.current.url.select("entities", 2));
  // The link on the page still shown names that page's address: React Router replaces the entry.
  await act(async () => result.current.navigate("/compendium?entity=1", { replace: true }));
  await act(async () => open());

  expect(result.current.url.selection.entities).toBe(1);
  expect(window.location.search).toBe("?entity=1");
});
