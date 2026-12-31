import type { Decisions } from "../featureVariants.js";
import { backgrounds } from "./backgrounds.js";
import { barbarian } from "./barbarian.js";
import { bard } from "./bard.js";
import { cleric } from "./cleric.js";
import { druid } from "./druid.js";
import { feats } from "./feats.js";
import { fighter } from "./fighter.js";
import { monk } from "./monk.js";
import { optionalFeatures } from "./optionalFeatures.js";
import { paladin } from "./paladin.js";
import { species } from "./species.js";
import { ranger } from "./ranger.js";
import { rogue } from "./rogue.js";
import { sorcerer } from "./sorcerer.js";
import { warlock } from "./warlock.js";
import { wizard } from "./wizard.js";

/**
 * The reviewed effects of the 2024 features and what leaves none, with a file for each class. Reviewed inventory identities
 * omit only the common edition and source prefix. The lists are independent of the scan, including every version and child.
 */
export const decisions: Decisions[] = [
  backgrounds, barbarian, bard, cleric, druid, feats, fighter, monk,
  optionalFeatures, paladin, species, ranger, rogue, sorcerer, warlock, wizard,
];
