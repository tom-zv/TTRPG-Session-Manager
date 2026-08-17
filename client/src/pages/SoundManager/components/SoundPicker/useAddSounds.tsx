import { useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { useLocation } from "react-router-dom";
import type { AudioCollection } from "../../types/AudioItem.js";
import { SoundPicker, type SoundDestination } from "./SoundPicker.js";

/** Which of the two buttons the picker was opened from. */
type Opener = "toolbar" | "emptyState";

export interface AddSounds {
  collectionName: string;
  openFrom: Opener | null;
  /** The button that stays on screen once the collection has sounds. */
  toolbarButtonRef: RefObject<HTMLButtonElement | null>;
  toggle: (opener: Opener, event: MouseEvent<HTMLButtonElement>) => void;
  /** Rendered by the caller, outside anything that goes away when the first sound is added. */
  picker: ReactNode;
}

/** The add-sounds picker of one collection, opened by its `AddSoundsButton`s. */
export function useAddSounds(type: SoundDestination, collection: AudioCollection | undefined): AddSounds {
  const { pathname } = useLocation();
  const [open, setOpen] = useState<{ from: Opener; collectionId: number; pathname: string } | null>(null);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const toolbarButtonRef = useRef<HTMLButtonElement>(null);

  // The Sound Manager stays mounted behind other pages; the popup must not float over them.
  if (open && (open.pathname !== pathname || open.collectionId !== collection?.id)) setOpen(null);

  return {
    collectionName: collection?.name ?? "",
    openFrom: open?.from ?? null,
    toolbarButtonRef,
    toggle: (from, event) => {
      anchorRef.current = event.currentTarget;
      setOpen(open || !collection ? null : { from, collectionId: collection.id, pathname });
    },
    picker: open && collection && (
      <SoundPicker
        type={type}
        collection={collection}
        anchorRef={anchorRef}
        returnFocusRef={toolbarButtonRef}
        onClose={() => setOpen(null)}
      />
    ),
  };
}
