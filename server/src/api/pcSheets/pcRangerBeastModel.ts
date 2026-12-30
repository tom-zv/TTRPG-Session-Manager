import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { BondedBeast, CompanionBeastChoice } from "shared/DTO/pcSheets/ranger.js";
import { BOND_RATINGS, BOND_SIZES } from "shared/domain/encounters/dnd5e/pcBondedBeast.js";
import { ENTITY_SCOPE_JOIN, entityVisibleTo } from "../compendium/entities/entityScopeModel.js";
import { readBeastSnapshot } from "./pcDruidModel.js";

interface BeastRow extends RowDataPacket, Omit<CompanionBeastChoice, "cr"> {
  cr: string;
  type_tags: string[] | null;
}

/**
 * The Beasts a 2014 Beast Master may bond with: Medium or smaller, CR 1/4 or lower, no swarm. Any book and the GM's own
 * creatures count. They are read as the campaign's players see them, also at the GM's desk.
 */
export async function readCompanionChoices(db: PoolConnection, campaignId: number, id?: number): Promise<CompanionBeastChoice[]> {
  const [rows] = await db.query<BeastRow[]>(
    `SELECT c.id, c.name, e.source, e.cr, e.ac, e.hp, e.size, e.speeds, e.type_tags
       FROM core.entities c JOIN dnd5e.entities e ON e.id = c.id ${ENTITY_SCOPE_JOIN}
      WHERE e.deleted_at IS NULL AND e.role = 'creature' AND e.creature_type = 'beast' AND e.size IN (?) AND e.cr IN (?)
        AND ${entityVisibleTo({ isGm: false, campaignId })}
        ${id === undefined ? "" : "AND e.id = ?"} ORDER BY c.name, e.source, c.id`,
    [campaignId, BOND_SIZES, [...BOND_RATINGS.keys()], ...(id === undefined ? [] : [id])],
  );
  return rows.flatMap(({ type_tags, cr, ...beast }) => type_tags?.some(tag => tag.startsWith("swarm:")) ? []
    : [{ ...beast, speeds: beast.speeds ?? {}, cr: BOND_RATINGS.get(cr)! }]);
}

/** The chosen Beast as it is now, judged again on the locked sheet's connection. */
export async function readCompanionBeast(db: PoolConnection, campaignId: number, beastId: number) {
  const [choice] = await readCompanionChoices(db, campaignId, beastId);
  const block = choice && await readBeastSnapshot(db, beastId);
  const beasts = new Map<number, BondedBeast["beast"]>();
  if (!block) return beasts;
  const { id, ...printed } = choice;
  return beasts.set(id, { ...printed, ...block });
}
