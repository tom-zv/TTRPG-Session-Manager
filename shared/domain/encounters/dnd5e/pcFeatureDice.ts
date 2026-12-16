import type { PcCatalogDice } from "shared/DTO/pcCatalog/types.js";
import type { PcClass, PcFeature, PcOrigin } from "shared/DTO/pcSheets/types.js";
import { PC_HIT_DICE } from "./pcClassRules.js";
import { PC_EFFECT_MARK } from "./pcSheet.js";

/**
 * Server-owned on a linked feature's `applied` (design §4): the option's `featureDice`, a class-level table from level one,
 * as one `effect.dice=1d6,1d6,2d6,…` mark. `pcWithOptionMarks` writes it on first link and refresh and drops it when the
 * option no longer has one, so it goes with its feature. A typed feature (a manual namesake) never holds one.
 */
export const PC_FEATURE_DICE_MARK = `${PC_EFFECT_MARK}dice=`;

const MAX_ENTRIES = 20;
const MAX_COUNT = 20;
const DIE = /^(\d{1,2})d(\d{1,2})$/;

export const pcDiceLabel = ({ count, faces }: PcCatalogDice): string => `${count}d${faces}`;

export const pcFeatureDiceMark = (table: readonly PcCatalogDice[]): string => PC_FEATURE_DICE_MARK + table.map(pcDiceLabel).join(",");

function parseDie(text: string): PcCatalogDice | undefined {
  const match = DIE.exec(text);
  if (!match) return undefined;
  const count = Number(match[1]);
  const faces = PC_HIT_DICE.find(die => die === Number(match[2]));
  return faces && count >= 1 && count <= MAX_COUNT ? { count, faces } : undefined;
}

/** The dice table an origin's mark holds. A malformed, out-of-bounds or repeated mark reads as none. */
export function pcFeatureDiceTable(origin: Pick<PcOrigin, "applied">): PcCatalogDice[] | undefined {
  const marks = (origin.applied ?? []).filter(mark => mark.startsWith(PC_FEATURE_DICE_MARK));
  if (marks.length !== 1) return undefined;
  const cells = marks[0].slice(PC_FEATURE_DICE_MARK.length).split(",");
  if (cells.length < 1 || cells.length > MAX_ENTRIES) return undefined;
  const table = cells.map(parseDie);
  return table.every(entry => entry !== undefined) ? table : undefined;
}

/**
 * The current dice of a held feature (design §4, 04 amendment): its table's entry at the level of the class it is linked
 * to (`classId`), never the character level, so Rogue 6 / Fighter 1 reads Rogue 6. Nothing without a mark, without a
 * class link or below the level the feature is held from (`feature.level`, its catalog or class level): a table starts
 * at class level one and its entries below the feature's level are filler. A table shorter than the level keeps its last
 * entry, as class tables do (`pcClassRules.ts` `atLevel`).
 */
export function pcFeatureDice(
  feature: Pick<PcFeature, "classId" | "level" | "source">, classes: readonly Pick<PcClass, "id" | "level">[],
): PcCatalogDice | undefined {
  if (feature.classId === undefined) return undefined;
  const level = classes.find(entry => entry.id === feature.classId)?.level;
  if (level === undefined || level < 1 || level < (feature.level ?? 1)) return undefined;
  const table = pcFeatureDiceTable(feature.source);
  return table ? { ...table[Math.min(level, table.length) - 1] } : undefined;
}
