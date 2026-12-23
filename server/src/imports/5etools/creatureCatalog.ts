import fs from "node:fs/promises";
import { citations, statBlockHash, type CatalogReview, type ReviewedRole } from "./catalogReview.js";
import { monsterProvenance } from "./5eToolsEntityImportService.js";
import type { Replacements } from "./convert/replacements.js";
import type { FiveEToolsMonster } from "./convert/types.js";

/** Reviewed encounter icon and tactical roles by import key. A creature without roles was left unassigned. */
export type ReviewedCreatures = Record<string, { icon: string; roles?: ReviewedRole[] }>;

/** The reviewed creatures, and the upstream commit whose stat blocks were reviewed. */
export async function readCreatureCatalog() {
  return JSON.parse(await fs.readFile(new URL("./creatureCatalog.json", import.meta.url), "utf8")) as {
    revision: string;
    creatures: ReviewedCreatures;
  };
}

/**
 * Approvals for a run that stores `revision`. `monsters` holds the creatures as the reviewed commit prints
 * them. Converting them again here means a converter change keeps an approval, while a stat block that
 * changed upstream no longer matches its hash and loses it. `uncited` lists the creatures whose roles cite
 * a name the converter no longer writes: the import drops those roles.
 */
export function catalogReviews(
  creatures: ReviewedCreatures, monsters: FiveEToolsMonster[], revision: string, replacements?: Replacements,
) {
  const reviews = new Map<string, CatalogReview>();
  const uncited: string[] = [];
  for (const monster of monsters) {
    if (!monster.source) continue;
    const { importKey, source, official } = monsterProvenance(monster, revision, replacements);
    if (!Object.hasOwn(creatures, importKey)) continue;
    const { icon, roles } = creatures[importKey];
    const quotes = citations(official);
    if (roles?.some(role => !quotes.has(role.cites))) uncited.push(importKey);
    reviews.set(importKey, {
      importKey, source, importRevision: revision, statBlockHash: statBlockHash(official), approvedIcon: icon, approvedRoles: roles,
    });
  }
  return { reviews, uncited };
}
