import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { PcBuild, PcPlayState } from "shared/DTO/pcSheets/types.js";
import type { WizardBeast, WizardBeastChoice } from "shared/DTO/pcSheets/wizard.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { warcraftSetting } from "shared/domain/encounters/dnd5e/pcWarcraft/identity.js";
import { wizardFeature } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { ENTITY_SCOPE_JOIN, entityVisibleTo } from "../compendium/entities/entityScopeModel.js";
import { readEntity } from "../compendium/entities/dnd5e/dnd5eEntityModel.js";
import { dnd5eEntityDbToDomain } from "../compendium/entities/dnd5e/dnd5eEntityTransformer.js";

interface BeastRow extends RowDataPacket, Omit<WizardBeastChoice, "cr"> {
  cr: string;
  type_tags: string[] | null;
}

const fractions = new Map([["1/8", 0.125], ["1/4", 0.25], ["1/2", 0.5]]);

/** Self-Polymorph checks the target's total level, not the class's level or Wild Shape CR.
 * Like a spell acquisition, recheck the visible official creature before spending either use. */
export async function wizardBeastChoices(
  db: PoolConnection, campaignId: number | null, build: PcBuild, play: PcPlayState, id?: number,
): Promise<WizardBeastChoice[] | undefined> {
  if (!build.classes.some(entry => wizardFeature(build, entry, "shapeShifter"))) return;
  const ranks = [...fractions.keys(), ...Array.from({ length: pcTotalLevel(build) + 1 }, (_, index) => String(index))];
  const [rows] = await db.query<BeastRow[]>(
    `SELECT c.id, c.name, e.source, e.cr, e.ac, e.hp, e.size, e.speeds, e.type_tags
       FROM core.entities c JOIN dnd5e.entities e ON e.id = c.id
       JOIN dnd5e.sources book ON book.code = e.source COLLATE utf8mb4_0900_as_ci AND book.kind = 'official' ${ENTITY_SCOPE_JOIN}
      WHERE e.deleted_at IS NULL AND e.role = 'creature' AND e.creature_type = 'beast' AND e.cr IN (?)
        AND e.import_key IS NOT NULL AND e.locally_edited = 0 AND e.official IS NOT NULL
        AND ${entityVisibleTo({ isGm: false, campaignId })}
        ${id === undefined ? "" : "AND e.id = ?"} ORDER BY c.name, e.source`,
    [campaignId, ranks, ...(id === undefined ? [] : [id])],
  );
  const warcraft = warcraftSetting(build, play);
  return rows.flatMap(({ type_tags, cr, ...beast }) => {
    if (type_tags?.some(tag => tag.startsWith("swarm:")) || !beast.speeds || beast.hp <= 0
      || /^(MM|PHB|UA.*|PS[A-Z]|homebrew)$/i.test(beast.source) || (beast.source === "WoW" && !warcraft)) return [];
    return [{ ...beast, cr: fractions.get(cr) ?? Number(cr) }];
  });
}

export async function readWizardBeast(db: PoolConnection, campaignId: number | null, build: PcBuild, play: PcPlayState, beastId: number) {
  const [choice] = await wizardBeastChoices(db, campaignId, build, play, beastId) ?? [];
  if (!choice) return;
  const row = await readEntity(db, choice.id);
  if (!row) return;
  const { id, ...summary } = choice;
  const { abilityScores, skills, saves, senses, actions, traits, resistances, immunities, vulnerabilities,
    conditionImmunities, passivePerception } = dnd5eEntityDbToDomain(row);
  const beast: WizardBeast = { ...summary, abilityScores, skills, saves, senses, actions, traits, resistances,
    immunities, vulnerabilities, conditionImmunities, passivePerception };
  return { id, beast };
}
