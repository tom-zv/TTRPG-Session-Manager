import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";

type DropHandlers = {
  onDragEnter: (event: DragEvent) => void;
  onDragLeave: (event: DragEvent) => void;
  onDragOver: (event: DragEvent) => void;
  onDrop: (event: DragEvent) => void;
};

type Zone = {
  zoneId: string;
  register: (handlers: DropHandlers) => () => void;
  setActive: (active: boolean) => void;
};

const DropTargetContext = createContext<Zone | null>(null);

/** The panel around a list forwards events to that same list, including its pending frame. */
export function useDropTargetContext(zoneId: string | null, handlers: DropHandlers, active: boolean) {
  const zone = useContext(DropTargetContext);
  useLayoutEffect(() => {
    if (!zone || zone.zoneId !== zoneId) return;
    return zone.register(handlers);
  }, [zone, zoneId, handlers]);

  useLayoutEffect(() => {
    if (!zone || zone.zoneId !== zoneId) return;
    zone.setActive(active);
    return () => zone.setActive(false);
  }, [zone, zoneId, active]);
}

interface DropAreaProps {
  zoneId: string;
  className?: string;
  children: ReactNode;
}

export function DropArea({ zoneId, className = "drop-target", children }: DropAreaProps) {
  const handlers = useRef<DropHandlers | null>(null);
  const [active, setActive] = useState(false);
  const zone = useMemo(() => ({
    zoneId,
    setActive,
    register(target: DropHandlers) {
      handlers.current = target;
      return () => { handlers.current = null; };
    },
  }), [zoneId]);

  return (
    <DropTargetContext.Provider value={zone}>
      <div
        onDrop={event => handlers.current?.onDrop(event)}
        onDragOver={event => handlers.current?.onDragOver(event)}
        onDragEnter={event => handlers.current?.onDragEnter(event)}
        onDragLeave={event => handlers.current?.onDragLeave(event)}
        className={active ? `${className} registered active` : className}
      >
        {children}
      </div>
    </DropTargetContext.Provider>
  );
}
