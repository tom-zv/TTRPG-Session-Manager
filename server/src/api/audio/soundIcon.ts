import { NO_SOUND_ICON } from "shared/audio/types.js";
import { catalogIcons } from "shared/domain/encounters/dnd5e/catalogIcons.js";

/** What a client may store as a sound's icon: a catalog key, NO_SOUND_ICON, or null to follow the name. */
export const isSoundIconChoice = (value: unknown): value is string | null =>
  value === null || value === NO_SOUND_ICON || (typeof value === "string" && catalogIcons.has(value));
