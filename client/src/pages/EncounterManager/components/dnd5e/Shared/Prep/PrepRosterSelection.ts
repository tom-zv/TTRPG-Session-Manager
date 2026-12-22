import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";

type Modifiers = Pick<MouseEvent | KeyboardEvent, "ctrlKey" | "metaKey" | "shiftKey">;

/**
 * The combatants the GM gathered on the setup roster. Ctrl adds or drops one and Shift takes the range
 * from the last one, with a press or with Enter and Space. A plain press still only inspects.
 */
export function usePrepSelection(visible: readonly number[]) {
  const [picked, setPicked] = useState<readonly number[]>([]);
  const anchor = useRef<number | undefined>(undefined);
  const ids = visible.filter(id => picked.includes(id));
  // A combatant that left the opening board does not come back selected.
  useEffect(() => { if (ids.length !== picked.length) setPicked(ids); }, [ids, picked]);

  /** Whether the press was about the selection. */
  function press(id: number, { ctrlKey, metaKey, shiftKey }: Modifiers): boolean {
    if (!ctrlKey && !metaKey && !shiftKey) return false;
    const from = anchor.current === undefined ? -1 : visible.indexOf(anchor.current);
    if (shiftKey && from >= 0) {
      const to = visible.indexOf(id);
      setPicked([...new Set([...ids, ...visible.slice(Math.min(from, to), Math.max(from, to) + 1)])]);
    } else {
      setPicked(ids.includes(id) ? ids.filter(other => other !== id) : [...ids, id]);
      anchor.current = id;
    }
    return true;
  }
  const clear = () => { setPicked([]); anchor.current = undefined; };
  return { ids, press, clear };
}
