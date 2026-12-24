import { createContext } from "react";

/** Set while the board asks this Play tab to show every named reaction. Called once they are in sight. */
export const RevealReactionsContext = createContext<(() => void) | undefined>(undefined);
