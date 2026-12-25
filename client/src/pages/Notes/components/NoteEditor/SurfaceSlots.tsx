import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { kindIcon } from "src/components/Picker/pickerParts.js";
import type { SurfaceSlot } from "../../services/noteSurface.js";
import { AuthImage } from "../NoteMarkdown/AuthImage.js";
import { assetUrl } from "../NoteMarkdown/noteUrls.js";

/** The places in the editor's text that React fills. They come and go with what is in view. */
export function createSlots() {
  let slots: ReadonlyMap<HTMLElement, { key: number; slot: SurfaceSlot }> = new Map();
  let nextKey = 0;
  const listeners = new Set<() => void>();
  return {
    set(element: HTMLElement, slot: SurfaceSlot | null) {
      const next = new Map(slots);
      if (slot) next.set(element, { key: nextKey++, slot });
      else next.delete(element);
      slots = next;
      listeners.forEach(listener => listener());
    },
    get: () => slots,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export function SurfaceSlots({ slots }: { slots: ReturnType<typeof createSlots> }) {
  const shown = useSyncExternalStore(slots.subscribe, slots.get);
  return [...shown].map(([element, { key, slot }]) => createPortal(
    slot.kind === "picture"
      ? <AuthImage src={assetUrl(slot.path)} alt={slot.path.slice(slot.path.lastIndexOf("/") + 1)} />
      : slot.effects.map(type => <span key={type}>{kindIcon(type)}</span>),
    element,
    String(key),
  ));
}
