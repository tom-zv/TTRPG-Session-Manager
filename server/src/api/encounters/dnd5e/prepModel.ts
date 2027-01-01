import { chosen } from "shared/domain/encounters/dnd5e/catalog.js";
import { catalogFields } from "src/api/compendium/entities/dnd5e/catalogTransformer.js";
import { FEATURED_NPC_SQL, printedInitiative } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import type { DnD5eEntityDB } from "src/api/compendium/entities/dnd5e/types.js";
import type { RowDataPacket } from "mysql2/promise";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { ENTITY_SCOPE_JOIN, entityVisibleTo } from "src/api/compendium/entities/entityScopeModel.js";
import type { SqlExecutor } from "src/db.js";
import { readJsonObjectColumn } from "src/utils/jsonColumn.js";

interface PrepRow extends RowDataPacket, Pick<DnD5eEntityDB, "catalog" | "import_key" | "import_revision" | "locally_edited" | "derived_from_id"> {
  id: number;
  name: string;
  source: string;
  role: DnD5eEntityDetails["role"];
  hp: number;
  hp_formula: string | null;
  cr: string | null;
  ability_scores: unknown;
  printed_details: unknown;
  creature_type: string | null;
  size: string;
  featured_npc: number;
  party_member: number;
  build: PcBuild | string | null;
}

/** Party enrollment permits a roster add even when the GM cannot read that sheet in this campaign. */
export async function readPrepTemplates(db: SqlExecutor, campaignId: number) {
  const available = entityVisibleTo({ isGm: true, campaignId });
  const [rows] = await db.execute<PrepRow[]>(
    `SELECT c.id, c.name, e.source, e.role, e.hp, e.hp_formula, e.cr, e.ability_scores, e.printed_details,
            e.creature_type, e.size, ${FEATURED_NPC_SQL} AS featured_npc,
            e.catalog, e.import_key, e.import_revision, e.locally_edited, e.derived_from_id,
            cp.entity_id IS NOT NULL AS party_member, ps.build
     FROM core.entities c
     JOIN dnd5e.entities e ON e.id = c.id
     ${ENTITY_SCOPE_JOIN}
     LEFT JOIN core.campaign_party cp ON cp.campaign_id = cs.id AND cp.entity_id = c.id AND e.role = 'pc'
     LEFT JOIN dnd5e.pc_sheets ps ON ps.entity_id = c.id AND e.role = 'pc' AND ${available}
     WHERE e.deleted_at IS NULL AND (${available} OR cp.entity_id IS NOT NULL)
     ORDER BY c.name, c.id`, [campaignId],
  );
  return rows.map(row => {
    const build = typeof row.build === "string" ? JSON.parse(row.build) as PcBuild : row.build;
    const { catalog, iconKey } = catalogFields({ ...row, class_build: build });
    return {
      build,
      iconKey,
      tacticalRoles: chosen(catalog?.roles)?.map(entry => entry.role),
      templateId: row.id,
      name: row.name,
      source: row.source,
      role: row.role,
      hp: row.hp,
      hpFormula: row.hp_formula,
      cr: row.cr,
      creatureType: row.creature_type,
      size: row.size,
      featuredNpc: Boolean(row.featured_npc),
      imported: row.import_key !== null,
      locallyEdited: Boolean(row.locally_edited),
      printedInitiative: printedInitiative(row.printed_details),
      dexterity: readJsonObjectColumn(row.ability_scores).dex,
      partyMember: Boolean(row.party_member),
    };
  });
}
