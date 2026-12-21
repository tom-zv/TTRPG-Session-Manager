import { http } from "msw";
import { json } from "./handlers.js";

/** The two reads a board in setup makes on opening: template facts for the estimate and the private notes. */
export const notesRead = http.get("/api/dnd5e/encounters/library/notes/:id", () => json({ revision: 0, text: "" }));
export const prepReads = [
  http.get("/api/dnd5e/encounters/prep", () => json({ campaignId: 0, templates: [] })),
  notesRead,
];
