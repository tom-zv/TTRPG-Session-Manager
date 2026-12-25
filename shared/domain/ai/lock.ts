/** What still stands between a GM and the AI, in the order it is dealt with. */
export type AiStep = "elsewhere" | "off" | "notSetUp" | "locked";

export const AI_PASSWORD_MIN_LENGTH = 12;

/** The command that sets up the lock. It runs on the PC with the server; the web never does it. */
export const AI_LOCK_SETUP_COMMAND = "npm run ai:lock -- setup";

/** What a GM reads for each step. */
export const AI_STEP_MESSAGES: Record<AiStep, string> = {
  elsewhere: "AI works only on this PC or through Tailscale",
  off: "AI is switched off",
  notSetUp: `The AI lock is not set up yet. Run "${AI_LOCK_SETUP_COMMAND}" on the PC`,
  locked: "AI is locked",
};
