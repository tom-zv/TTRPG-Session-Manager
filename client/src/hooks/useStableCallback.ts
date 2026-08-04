import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * A callback whose identity never changes and which always runs the latest `callback`. For event
 * handlers passed to memoized rows, so a parent that re-renders with new closures leaves them alone.
 * Call it from events only, never while rendering.
 */
export function useStableCallback<Args extends unknown[], Result>(callback: (...args: Args) => Result): (...args: Args) => Result {
  const latest = useRef(callback);
  useLayoutEffect(() => {
    latest.current = callback;
  });
  return useCallback((...args: Args) => latest.current(...args), []);
}
