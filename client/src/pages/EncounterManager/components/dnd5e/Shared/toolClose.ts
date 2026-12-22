import { createContext } from "react";

/** Closes the tool a panel is shown in. A panel with a header of its own puts the button there. */
export const ToolClose = createContext<(() => void) | undefined>(undefined);
