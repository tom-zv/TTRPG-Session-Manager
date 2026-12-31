import type { BuildPack } from "./packTypes.js";

/** What an action leaves is on the action, and what a spell leaves on the spell, so the library has nothing of a creature. */
export const buildPack: BuildPack = candidates => ({
  family: "monsters", inputDigest: "16bcb0b4c42573c4512c95069a0ff11be2ca46d2852a395fe1ffc14d0940c301", effects: [],
  reviews: candidates.map(({ id }) => ({ candidateId: id, outcomes: [{ key: "base", excluded: "On the action or the spell itself" }] })),
});
