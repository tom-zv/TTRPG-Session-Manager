/** What a client is told whose request came after the server was told to end. Nothing of it was done. */
export const SERVER_ENDING = "The server is restarting. Try again in a moment.";

let isEnding = false;
/** From here on the server takes no new work. It finishes what it has taken. */
export const markServerEnding = (): void => { isEnding = true; };
export const isServerEnding = (): boolean => isEnding;
