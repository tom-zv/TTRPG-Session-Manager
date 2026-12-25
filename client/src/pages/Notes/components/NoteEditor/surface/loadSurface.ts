import type * as SurfaceModule from "./noteSurface.js";

type Loaded = typeof SurfaceModule;

let loaded: Loaded | null = null;
let loading: Promise<Loaded> | null = null;

/** The editor's code, if it is here already. */
export const loadedSurface = () => loaded;

/** Fetches the editor's code once. A failed load is tried again with the next call. */
export function loadSurface(): Promise<Loaded> {
  loading ??= import("./noteSurface.js").then(
    surface => (loaded = surface),
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}
