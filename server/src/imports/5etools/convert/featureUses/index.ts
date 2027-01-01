import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import { artificer } from "./artificer.js";
import { barbarian } from "./barbarian.js";
import { bard } from "./bard.js";
import { cleric } from "./cleric.js";
import { deathKnight } from "./deathKnight.js";
import { demonHunter } from "./demonHunter.js";
import { druid } from "./druid.js";
import { fighter } from "./fighter.js";
import { monk } from "./monk.js";
import { origins } from "./origins.js";
import { paladin } from "./paladin.js";
import { ranger } from "./ranger.js";
import { rogue } from "./rogue.js";
import { sorcerer } from "./sorcerer.js";
import { warlock } from "./warlock.js";
import { wizard } from "./wizard.js";
import type { ClassUses } from "./shared.js";
import { reviewedKey } from "../featureValues.js";

/**
 * What the books let a feature's holder do, reviewed per record, in the format every use has, with a file for each class and one for feats and species.
 * The dice, DCs and attack bonuses are those of `featureValues.ts`, and the counter in `cost` is one of `resourceGrants.ts`.
 * Notes and reminders are our own short words for what the steps cannot say.
 */
const USES: ClassUses = { ...artificer, ...barbarian, ...bard, ...cleric, ...deathKnight, ...demonHunter, ...druid, ...fighter, ...monk, ...origins, ...paladin, ...ranger, ...rogue, ...sorcerer, ...warlock, ...wizard };

export function featureUseGrants(key: string, metadata: PcCatalogMetadata): void {
  const reviewed = reviewedKey(USES, key);
  if (Object.hasOwn(USES, reviewed)) metadata.uses = structuredClone(USES[reviewed]);
}

/** Every reviewed record, for the test that each still exists. */
export const FEATURE_USE_KEYS: readonly string[] = Object.keys(USES);
