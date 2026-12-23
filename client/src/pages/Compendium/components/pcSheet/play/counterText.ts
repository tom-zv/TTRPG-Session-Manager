import type { CounterValue } from "./ResourceCounter.js";

export const UNLIMITED_USES = "Unlimited";

/** "3 / 6", or the word when the uses have no limit. */
export const counterText = (value: CounterValue, separator = " / ") => value.unlimited ? UNLIMITED_USES : `${value.current}${separator}${value.capacity}`;

/** "3 of 6 left", or "unlimited uses". */
export const usesLeft = (value: CounterValue) => value.unlimited ? "unlimited uses" : `${value.current} of ${value.capacity} left`;
