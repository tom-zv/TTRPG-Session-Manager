import React, { Suspense, lazy, useRef, useState } from "react";
import { NO_SOUND_ICON } from "shared/audio/types.js";
import { Button } from "src/components/Button/Button.js";
import { padIcon, soundIcon } from "../../utils/soundIcon.js";
import { SoundIcon } from "./SoundIcon.js";
import styles from "./SoundIconField.module.css";

const IconPicker = lazy(async () => ({
  default: (await import("src/pages/Compendium/components/entities/art/IconPicker.js")).IconPicker,
}));

/** The first or last page disables the pager button just pressed, which would drop focus. */
function keepFocus(event: React.MouseEvent<HTMLDivElement>) {
  const picker = event.currentTarget;
  const button = (event.target as Element).closest("button");
  if (!button) return;
  requestAnimationFrame(() => {
    if (button.disabled) picker.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
  });
}

type SoundIconFieldProps = {
  /** The sound's name, as typed so far: it decides the automatic icon. */
  name: string;
  /** The stored icon, NO_SOUND_ICON, or null while it follows the name. */
  value: string | null;
  onChange: (icon: string | null) => void;
};

/** A sound's soundboard icon: automatic from the name, one from the catalog, or none. */
export const SoundIconField: React.FC<SoundIconFieldProps> = ({ name, value, onChange }) => {
  const [isPicking, setIsPicking] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const icon = padIcon({ name, icon: value });
  // Automatic and No icon go away once chosen, so focus moves to the button that stays.
  const choose = (next: string | null) => {
    onChange(next);
    triggerRef.current?.focus();
  };
  const state =
    value === NO_SOUND_ICON ? "No icon"
    : value !== null ? "Chosen"
    : soundIcon(name) ? "Automatic, from the name"
    : "Automatic, but nothing fits the name";

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape closes the open icons
    <fieldset
      className={styles.field}
      data-picking={isPicking || undefined}
      onKeyDown={(event) => {
        // Handled here, so that a dialog around the field stays as it is.
        if (event.key !== "Escape" || !isPicking) return;
        event.preventDefault();
        event.stopPropagation();
        setIsPicking(false);
        triggerRef.current?.focus();
      }}
    >
      <legend>Soundboard icon</legend>
      <div className={styles.row}>
        <span className={styles.icon} aria-hidden="true">{icon && <SoundIcon id={icon} />}</span>
        <span className={styles.state} role="status">{state}</span>
        <Button ref={triggerRef} size="sm" aria-expanded={isPicking} onClick={() => setIsPicking((open) => !open)}>
          {isPicking ? "Close icons" : "Choose icon"}
        </Button>
        {value !== null && <Button size="sm" variant="ghost" onClick={() => choose(null)}>Automatic</Button>}
        {value !== NO_SOUND_ICON && (
          <Button size="sm" variant="ghost" onClick={() => choose(NO_SOUND_ICON)}>No icon</Button>
        )}
      </div>
      {isPicking && (
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- watches the buttons inside
        <div onClick={keepFocus}>
          <Suspense fallback={<p className={styles.state}>Loading icons</p>}>
            <IconPicker optional value={icon} onChange={onChange} />
          </Suspense>
        </div>
      )}
    </fieldset>
  );
};
