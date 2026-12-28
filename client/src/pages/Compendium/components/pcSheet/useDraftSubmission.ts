import { useLayoutEffect, useRef } from "react";

/** The command still settles on the sheet. Only its unchanged, still-open draft may finish editing. */
export function useDraftSubmission() {
  const revision = useRef(0);
  const changed = () => { revision.current += 1; };
  useLayoutEffect(() => () => { revision.current += 1; }, []);

  const begin = () => {
    const submitted = ++revision.current;
    return () => revision.current === submitted;
  };
  return { begin, changed };
}
