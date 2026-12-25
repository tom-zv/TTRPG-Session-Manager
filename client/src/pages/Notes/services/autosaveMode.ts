import { createBrowserSwitch } from "./browserSwitch.js";

/** Whether the notes being edited are saved by themselves. */
export const useAutosaveMode = createBrowserSwitch("ttrpg:notes:autosave", true);
