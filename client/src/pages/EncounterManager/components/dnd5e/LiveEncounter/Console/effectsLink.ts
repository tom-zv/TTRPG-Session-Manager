import { createContext } from "react";

/** What the effects are listed by, and how far down the GM had scrolled. The console keeps it while a link leads away. */
export type EffectsPlace = { by: "target" | "source"; scroll: number };

/** Takes the GM from an effect to its save, and back to where they were reading. */
export const EffectsLinkContext = createContext<{
  place: EffectsPlace;
  move: (place: EffectsPlace) => void;
  /** Opens the list this save stands in, at the save. `from` finds the button again on the way back. */
  openSave: (save: { key: string; projected: boolean }, from: string) => void;
  /** The list on screen was opened from an effect. */
  leadsBack: boolean;
} | undefined>(undefined);
