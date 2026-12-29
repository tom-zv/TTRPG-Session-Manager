import type { PcAttack, PcBuild, PcCalculatedSheet, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { PC_EFFECT_MARK } from "shared/DTO/pcSheets/types.js";

/**
 * Attacks per Attack action. Server-owned on a linked feature's `applied`, as its dice are (`pcFeatureDice.ts`):
 * `effect.attacks=1,1,1,1,2` is the option's `attacksByLevel`, a class-level table from level one, and
 * `effect.pactAttacks=2` its `pactWeaponAttacks`, the number with the character's pact weapon only. Both are written on
 * link and Update and go with their feature. A typed feature never holds one.
 */
const ATTACKS_MARK = `${PC_EFFECT_MARK}attacks=`;
const PACT_ATTACKS_MARK = `${PC_EFFECT_MARK}pactAttacks=`;
export const PC_ATTACK_COUNT_MARKS: readonly string[] = [ATTACKS_MARK, PACT_ATTACKS_MARK];
export const PC_ATTACKS_MAX = 10;

const MAX_LEVELS = 20;

export const pcAttacksMark = (byLevel: readonly number[]): string => ATTACKS_MARK + byLevel.join(",");
export const pcPactAttacksMark = (attacks: number): string => `${PACT_ATTACKS_MARK}${attacks}`;

function parseCount(text: string): number | undefined {
  const count = /^[1-9]\d?$/.test(text) ? Number(text) : 0;
  return count >= 1 && count <= PC_ATTACKS_MAX ? count : undefined;
}

/** The numbers a mark holds. A malformed or out-of-bounds mark reads as none. */
function parseMark(mark: string, prefix: string, most: number): number[] {
  if (!mark.startsWith(prefix)) return [];
  const counts = mark.slice(prefix.length).split(",").map(parseCount);
  return counts.length <= most && counts.every(count => count !== undefined) ? counts : [];
}

/**
 * The attacks the build's held features give: with any weapon, and with the pact weapon where a feature names one. The
 * highest number counts and nothing adds up. A table is read at the level of the class its feature is linked to, never the
 * character level, and counts for nothing without that link or below the level the feature is held from.
 */
export function pcAttackCounts(build: Pick<PcBuild, "classes" | "features">): { attacks: number; pact?: number } {
  let attacks = 1;
  let pact = 0;
  for (const { source, classId, level: from = 1 } of build.features) {
    const level = build.classes.find(entry => entry.id === classId)?.level ?? 0;
    for (const mark of source.applied ?? []) {
      const table = parseMark(mark, ATTACKS_MARK, MAX_LEVELS);
      if (table.length > 0 && level >= Math.max(1, from)) attacks = Math.max(attacks, table[Math.min(level, table.length) - 1]);
      pact = Math.max(pact, ...parseMark(mark, PACT_ATTACKS_MARK, 1));
    }
  }
  return { attacks, ...(pact ? { pact: Math.max(attacks, pact) } : {}) };
}

/** Whether an attack can be the pact weapon's: made with the Attack action, and not a spell or a saving throw. */
export const canBePactWeapon = ({ timing, roll }: Pick<PcAttack, "timing" | "roll">): boolean =>
  timing === "action" && (roll.kind === "attack" || roll.kind === "manual");

type AttackSource = Pick<PcAttack, "id" | "followsItem">;
type AttackRow = Pick<PcInventoryRow, "rowId" | "equipped" | "itemId" | "rules">;

/**
 * The carried row an attack was added from. A row linked to another item since is not the one a marked attack follows. That is
 * told from a row with readable rules alone: without them a player does not see the link, and must read the sheet the GM does.
 */
export const pcAttackRow = <Row extends AttackRow>({ id, followsItem }: AttackSource, rows: readonly Row[]): Row | undefined =>
  rows.find(row => `item:${row.rowId}` === id && (followsItem === undefined || !row.rules || row.itemId === followsItem));

/** Whether the item an attack was added from (`item:<row>`) is equipped. An attack of no item is always at hand. */
export const isPcAttackAtHand = (attack: AttackSource, items: readonly AttackRow[]): boolean =>
  !attack.id.startsWith("item:") || !!pcAttackRow(attack, items)?.equipped;

/**
 * What the sheet says about attacks per action. The saved pact weapon (`build.pactWeaponId`) is named only while a feature
 * gives it a number or a weapon rule (`pactRule`), its attack is among the build's, and the item it was added from
 * (`item:<row>`) is still equipped.
 */
export function pcAttacksPerAction(
  build: PcBuild, items: readonly AttackRow[], pactRule = false,
): Pick<PcCalculatedSheet, "attacksPerAction" | "pactWeapon"> {
  const { attacks, pact } = pcAttackCounts(build);
  if (pact === undefined && !pactRule) return { attacksPerAction: attacks };
  const id = build.pactWeaponId;
  const held = build.attacks.some(attack => attack.id === id && canBePactWeapon(attack) && isPcAttackAtHand(attack, items));
  return { attacksPerAction: attacks, pactWeapon: { ...(pact ? { attacks: pact } : {}), ...(held ? { attackId: id } : {}) } };
}
