import type { BuildPack, Family } from "./packTypes.js";

// Populated only once every family has been reviewed.
export const registry: Partial<Record<Family, BuildPack>> = {};
