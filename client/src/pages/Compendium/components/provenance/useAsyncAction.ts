import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Runs one async action at a time for a dialog: `pending` while it runs and the error of the last
 * failure, which stays until the next run. A result that arrives after the dialog is gone (closed,
 * or its browser unmounted by an account or campaign change) is reported as not ok, so the caller
 * never navigates for an action the user has left; the mutation's own cache update still ran.
 */
export function useAsyncAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const mounted = useRef(true);
  const running = useRef(false);
  const succeeded = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const run = useCallback(async <Answer,>(action: () => Promise<Answer>): Promise<{ ok: true; answer: Answer } | { ok: false; error: Error }> => {
    // A dialog's action happens once: a second press after it worked, or while it runs, does nothing.
    if (running.current || succeeded.current) return { ok: false, error: new Error("Already running.") };
    running.current = true;
    setPending(true);
    setError(null);
    try {
      const answer = await action();
      if (!mounted.current) return { ok: false, error: new Error("The dialog was closed before the action finished.") };
      succeeded.current = true;
      return { ok: true, answer };
    } catch (caught) {
      const failure = caught instanceof Error ? caught : new Error(String(caught));
      if (mounted.current) setError(failure);
      return { ok: false, error: failure };
    } finally {
      running.current = false;
      if (mounted.current) setPending(false);
    }
  }, []);
  return { pending, error, run };
}
