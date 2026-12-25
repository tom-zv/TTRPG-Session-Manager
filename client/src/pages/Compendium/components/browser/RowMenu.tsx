import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ActionMenu, type ActionMenuHandle } from "../ActionMenu/ActionMenu.js";
import { leavesContextMenu, menuPointOf, type MenuPoint } from "../ActionMenu/contextMenu.js";

type RowMenuRequest = { id: number; point: MenuPoint };

type RowMenuValue = {
  request: RowMenuRequest | null;
  ask: (request: RowMenuRequest) => void;
  settle: () => void;
};

const RowMenuContext = createContext<RowMenuValue | null>(null);

/**
 * A right click on a list row selects it, as a press does, and opens the menu of its record. That menu
 * belongs to the reader, which may still be loading the record, so the click waits here for it.
 */
export const RowMenuProvider: React.FC<{ enabled: boolean; children: React.ReactNode }> = ({ enabled, children }) => {
  const [request, setRequest] = useState<RowMenuRequest | null>(null);
  // Anything done meanwhile gives the menu up, such as answering a question that kept the selection.
  useEffect(() => {
    if (!request) return;
    const drop = () => setRequest(null);
    window.addEventListener("pointerdown", drop, true);
    window.addEventListener("keydown", drop, true);
    return () => {
      window.removeEventListener("pointerdown", drop, true);
      window.removeEventListener("keydown", drop, true);
    };
  }, [request]);
  const value = useMemo(() => ({ request, ask: setRequest, settle: () => setRequest(null) }), [request]);
  return <RowMenuContext value={enabled ? value : null}>{children}</RowMenuContext>;
};

/** Asks for the menu of a row's record; null where rows have none. */
export const useAskRowMenu = (): RowMenuValue["ask"] | null => useContext(RowMenuContext)?.ask ?? null;

/** The "⋮" menu of the record in the reader, which a right click on its row opens too. */
export const RecordMenu: React.FC<Omit<React.ComponentProps<typeof ActionMenu>, "ref"> & { recordId: number }> = ({ recordId, ...menu }) => {
  const rowMenu = useContext(RowMenuContext);
  const handle = useRef<ActionMenuHandle>(null);
  const asked = rowMenu?.request?.id === recordId ? rowMenu.request : null;
  const settle = rowMenu?.settle;
  useEffect(() => {
    if (!asked) return;
    handle.current?.openFrom(asked.point);
    settle?.();
  }, [asked, settle]);
  return <ActionMenu ref={handle} {...menu} />;
};

/** A row of a list that is not a `BrowserList`; `onPick` selects it. */
export const RowMenuItem: React.FC<{ recordId: number; onPick: () => void; children: React.ReactNode }> = ({ recordId, onPick, children }) => {
  const ask = useAskRowMenu();
  return (
    <li onContextMenu={ask ? event => {
      if (leavesContextMenu(event)) return;
      event.preventDefault();
      const point = menuPointOf(event);
      onPick();
      ask({ id: recordId, point });
    } : undefined}>
      {children}
    </li>
  );
};
