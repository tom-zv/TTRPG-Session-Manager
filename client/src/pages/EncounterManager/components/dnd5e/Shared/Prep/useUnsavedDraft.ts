import { useEffect, useState, type RefObject } from "react";

/** Marks the ref while the fields differ from what the form opened with. Putting them back clears it. */
export function useUnsavedDraft(unsaved: RefObject<boolean>, fields: readonly unknown[]) {
  const now = JSON.stringify(fields);
  const [opened] = useState(now);
  useEffect(() => {
    unsaved.current = now !== opened;
    return () => { unsaved.current = false; };
  }, [unsaved, now, opened]);
}
