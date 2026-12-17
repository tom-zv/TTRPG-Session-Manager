import type { RosterChange } from "./rosterTypes.js";

/** The server fills in template, party and carry facts. Removal and grave commands
 * keep their existing event shapes and authority hooks. */
export type RosterRequest =
  | { type: "add"; templateId: number; hidden?: boolean; inReserve?: boolean }
  | Extract<RosterChange, { type: "edit" | "initiative" | "group" | "join" | "split" | "editGroup" | "order" | "park" | "deploy" }>;

export type ResolvedRosterChange = Exclude<RosterChange, { type: "remove" | "bury" | "restore" }>;
