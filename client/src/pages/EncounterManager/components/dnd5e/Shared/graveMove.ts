import { createContext, useContext } from "react";

/** The one way a GM's row, tile and menu move a combatant to the Grave. It asks first only when the move changes more. */
export const GraveMove = createContext<((instanceId: number) => void) | undefined>(undefined);

export const useGraveMove = () => useContext(GraveMove);
