import { createContext } from "react";

/** The current Compendium tab's visit for a player. GMs and readers outside the Compendium use 0. */
export type ReferenceVisitKey = string | 0;
export const ReferenceVisit = createContext<ReferenceVisitKey>(0);
