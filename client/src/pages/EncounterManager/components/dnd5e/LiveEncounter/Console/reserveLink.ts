import { createContext } from "react";

/** Takes a reminder to the reserves it names, and back to where it was read. */
export const ReserveLinkContext = createContext<{
  /** Opens Reserves on these members. `from` finds the button again when the GM comes back. */
  open: (memberIds: number[], from: string) => void;
  /** What Reserves was opened for, and what its way back is called. */
  opened?: { memberIds: number[]; back: string };
} | undefined>(undefined);
