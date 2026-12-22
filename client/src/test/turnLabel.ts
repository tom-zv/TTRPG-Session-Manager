import type { MatcherFunction } from "@testing-library/react";

/** Finds a name in the player's turn bar by the label above it, as in "Up next" over "Scout". */
export const turnLabel = (label: string | RegExp, name?: string): MatcherFunction => (_content, element) =>
  element?.tagName === "B" && matches(element.previousElementSibling?.textContent ?? "", label) &&
  (name === undefined || element.textContent === name);

const matches = (text: string, label: string | RegExp) => typeof label === "string" ? text === label : label.test(text);
