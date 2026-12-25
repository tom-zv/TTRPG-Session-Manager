import { createBrowserSwitch } from "./browserSwitch.js";

/** Whether the editor shows only the text, without pictures and cue chips. Every open editor follows it. */
export const useSourceMode = createBrowserSwitch("ttrpg:notes:source-mode", false);
