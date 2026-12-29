import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { PC_EFFECT_MARK, type PcBuild, type PcClass, type PcPlayState } from "shared/DTO/pcSheets/types.js";
import type { WarcraftRule } from "shared/DTO/pcSheets/warcraft.js";
import { BARBARIAN_MARK } from "../pcClassPrintings.js";
import { isWizard, WIZARD_MARK } from "../pcWizard/features.js";

export const WARCRAFT_MARK = PC_EFFECT_MARK + "warcraft=";

export function warcraftMarks(option: PcCatalogOptionDetail) {
  const rule = option.metadata.warcraftRule;
  return option.origin === "imported" && rule ? [WARCRAFT_MARK + rule] : [];
}

/** WoW pp. 39–40. The three General feats are available to any level 4+ character. */
export function mageFeats(build: PcBuild) {
  const eligible = build.classes.reduce((sum, entry) => sum + entry.level, 0) >= 4;
  const taken = (rule: WarcraftRule) => eligible && build.features.some(row =>
    row.category === "feat" && row.source.applied?.includes(WARCRAFT_MARK + rule));
  return { clearcasting: taken("clearcasting"), frost: taken("frost"), streak: taken("streak") };
}

const held = (entry: PcClass, rule: WarcraftRule) => entry.origin.applied?.includes(WARCRAFT_MARK + rule);
export const hasCenarionClass = (build: PcBuild) => build.classes.some(entry => held(entry, "druid") || held(entry, "azerothDruid"));
export const hasEarthenClass = (build: PcBuild) => build.classes.some(entry => entry.origin.applied?.includes(BARBARIAN_MARK + "WoW"));
export const hasKirinClass = (build: PcBuild) => build.classes.some(isWizard);

/** The class and the setting are separate choices (WoW, pp. 22, 38).
 * Only a Warcraft class, its language table or a deliberate campaign choice establishes the setting. */
export function warcraftSetting(build: PcBuild, play?: PcPlayState) {
  const table = build.originLanguages?.table;
  return play?.warcraftRenown?.optedIn === true || table === "alliance" || table === "horde" || table === "unaffiliated"
    || hasEarthenClass(build) || build.classes.some(entry => held(entry, "azerothClass") || held(entry, "azerothDruid") || entry.origin.applied?.includes(WIZARD_MARK + "mage"));
}

export const hasRenownClass = (build: PcBuild) => hasCenarionClass(build) || hasKirinClass(build) || hasEarthenClass(build);
