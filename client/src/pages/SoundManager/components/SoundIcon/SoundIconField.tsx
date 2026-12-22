import React, { Suspense, lazy, useState } from "react";
import { NO_SOUND_ICON } from "shared/audio/types.js";
import { Button } from "src/components/Button/Button.js";
import { padIcon, soundIcon } from "../../utils/soundIcon.js";
import { SoundIcon } from "./SoundIcon.js";
import styles from "./SoundIconField.module.css";

const IconPicker = lazy(async () => ({
  default: (await import("src/pages/Compendium/components/entities/art/IconPicker.js")).IconPicker,
}));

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
  const icon = padIcon({ name, icon: value });
  const state =
    value === NO_SOUND_ICON ? "No icon"
    : value !== null ? "Chosen"
    : soundIcon(name) ? "Automatic, from the name"
    : "Automatic, but nothing fits the name";

  return (
    <fieldset className={styles.field}>
      <legend>Soundboard icon</legend>
      <div className={styles.row}>
        <span className={styles.icon} aria-hidden="true">{icon && <SoundIcon id={icon} />}</span>
        <span className={styles.state} role="status">{state}</span>
        <Button size="sm" aria-expanded={isPicking} onClick={() => setIsPicking((open) => !open)}>
          {isPicking ? "Close icons" : "Choose icon"}
        </Button>
        {value !== null && <Button size="sm" variant="ghost" onClick={() => onChange(null)}>Automatic</Button>}
        {value !== NO_SOUND_ICON && (
          <Button size="sm" variant="ghost" onClick={() => onChange(NO_SOUND_ICON)}>No icon</Button>
        )}
      </div>
      {isPicking && (
        <Suspense fallback={<p className={styles.state}>Loading icons</p>}>
          <IconPicker optional value={icon} onChange={onChange} />
        </Suspense>
      )}
    </fieldset>
  );
};
