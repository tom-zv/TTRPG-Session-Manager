import type * as CompareModule from "./noteCompare.js";

type Loaded = typeof CompareModule;

let loading: Promise<Loaded> | null = null;

/** Fetches the code that compares two texts, once. A failed load is tried again with the next call. */
export function loadCompare(): Promise<Loaded> {
  loading ??= import("./noteCompare.js").catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}
