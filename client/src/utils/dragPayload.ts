export interface DragType<T> {
  mime: string;
  parse: (raw: string) => T | null;
}

export function jsonDragType<T>(mime: string, valid: (value: unknown) => value is T): DragType<T> {
  return {
    mime,
    parse(raw) {
      try {
        const value: unknown = JSON.parse(raw);
        return valid(value) ? value : null;
      } catch {
        return null;
      }
    },
  };
}

/** During dragover the browser exposes formats only. Read the payload at drop time. */
export function acceptsDrag(transfer: Pick<DataTransfer, "types">, types: readonly DragType<unknown>[]) {
  return types.some(type => transfer.types.includes(type.mime));
}

export function readDrag<T>(transfer: Pick<DataTransfer, "getData" | "types">, types: readonly DragType<T>[]): T | null {
  for (const type of types) {
    if (transfer.types && !transfer.types.includes(type.mime)) continue;
    const raw = transfer.getData(type.mime);
    if (raw) return type.parse(raw);
  }
  return null;
}
