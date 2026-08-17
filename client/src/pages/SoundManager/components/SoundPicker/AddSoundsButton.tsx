import { PiPlusBold } from "react-icons/pi";
import { Button } from "src/components/Button/Button.js";
import type { AddSounds } from "./useAddSounds.js";

interface AddSoundsButtonProps {
  addSounds: AddSounds;
  emptyState?: boolean;
  className?: string;
}

/** "+ Add" in a collection's panel, or the main button of its empty state. */
export function AddSoundsButton({ addSounds, emptyState = false, className }: AddSoundsButtonProps) {
  const opener = emptyState ? "emptyState" : "toolbar";
  return (
    <Button
      ref={emptyState ? undefined : addSounds.toolbarButtonRef}
      size="sm"
      className={className}
      variant={emptyState ? "primary" : "secondary"}
      icon={<PiPlusBold aria-hidden="true" />}
      aria-label={emptyState ? undefined : `Add sounds to ${addSounds.collectionName}`}
      aria-haspopup="dialog"
      aria-expanded={addSounds.openFrom === opener}
      onClick={event => addSounds.toggle(opener, event)}
    >
      {emptyState ? "Add sounds" : "Add"}
    </Button>
  );
}
