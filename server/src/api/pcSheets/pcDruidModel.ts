import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { PcDruidAction, PcDruidBeast, PcDruidBeastChoice } from "shared/DTO/pcSheets/druid.js";
import type { PcBuild, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { pcDruid } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { druidCallKind } from "shared/domain/encounters/dnd5e/pcDruid/calls.js";
import { druidStrikeKind } from "shared/domain/encounters/dnd5e/pcDruid/warcraft.js";
import { spellKey } from "shared/domain/dnd5e/spell.js";
import { fluidFormsPool } from "shared/domain/encounters/dnd5e/pcDruid/shapechanger.js";
import { guardianForm, type GuardianRank } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";
import { ENTITY_SCOPE_JOIN, entityVisibleTo } from "../compendium/entities/entityScopeModel.js";
import { readEntity } from "../compendium/entities/dnd5e/dnd5eEntityModel.js";
import { dnd5eEntityDbToDomain } from "../compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { readVisibleSpellIds } from "../compendium/spells/spellModel.js";

/** Existing custom or hidden spells retain ordinary casting. Only a matching official printing adds a profile. */
export async function readDruidCalls(db: PoolConnection, campaignId: number, build: PcBuild, only?: PcSpellId) {
  const druid = pcDruid(build);
  if (!druid) return;
  const copies = build.spellSources.filter(source => source.classId === druid.entry.id).flatMap(source =>
    source.spells.flatMap(spell => (!only || only === spell.id) && spell.spellId && (spell.source !== "WoW" || druid.warcraft)
      && (druidCallKind(spell) || druidStrikeKind(spell))
      ? [{ local: spell.id, id: spell.spellId, key: spellKey(spell.name, spell.source) }] : []));
  if (!copies.length) return;
  const visible = await readVisibleSpellIds(db, copies.map(copy => copy.id), { campaignId, isGm: false });
  if (!visible.size) return;
  const [rows] = await db.query<(RowDataPacket & { id: number; import_key: string })[]>(
    `SELECT id, import_key FROM dnd5e.spells WHERE id IN (?) AND locally_edited = 0
      AND deleted_at IS NULL AND official IS NOT NULL AND import_key IS NOT NULL`, [[...visible]]);
  const keys = new Map(rows.map(row => [row.id, row.import_key.toLowerCase()]));
  const allowed = copies.filter(copy => keys.get(copy.id) === copy.key).map(copy => copy.local);
  return allowed.length ? allowed : undefined;
}

// Appendix B, pp. 346–359. The importer stores these printings once, under XMM.
const HANDBOOK = new Set([
  "Ape", "Badger", "Bat", "Black Bear", "Boar", "Brown Bear", "Camel", "Cat", "Constrictor Snake", "Crab",
  "Crocodile", "Dire Wolf", "Draft Horse", "Elephant", "Elk", "Frog", "Giant Badger", "Giant Crab", "Giant Goat",
  "Giant Seahorse", "Giant Spider", "Giant Weasel", "Goat", "Hawk", "Lion", "Lizard", "Mastiff", "Mule",
  "Octopus", "Owl", "Panther", "Pony", "Rat", "Raven", "Reef Shark", "Riding Horse", "Scorpion", "Spider", "Tiger",
  "Venomous Snake", "Warhorse", "Weasel", "Wolf",
]);
const RATINGS = new Map([["0", 0], ["1/8", 0.125], ["1/4", 0.25], ["1/2", 0.5],
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(cr => [String(cr), cr] as const)]);

interface BeastRow extends RowDataPacket, Omit<PcDruidBeastChoice, "handbook" | "cr"> {
  cr: string;
  type_tags: string[] | null;
}

/** New choices use player scope even at the GM's desk. Re-check on the locked sheet's connection. */
export async function readDruidChoices(
  db: PoolConnection, campaignId: number, build: PcBuild, ids?: readonly number[], guardian?: GuardianRank,
): Promise<PcDruidBeastChoice[] | undefined> {
  const druid = pcDruid(build);
  const fluid = fluidFormsPool(build);
  const max = fluid ? 10 : druid && druid.level >= 2 ? druid.circle === "shepherd" && druid.level >= 14 ? 2 : druid.maxCr : undefined;
  if (max === undefined && !guardian) return;
  const level = build.classes.reduce((n, entry) => n + entry.level, 0);
  const types = fluid ? ["beast", "humanoid", "monstrosity"] : ["beast"];
  const ranks = [...RATINGS].filter(([, value]) => value <= (max ?? 0)).map(([label]) => label);
  const more = guardian ? "OR (e.source = 'XMM' AND c.name IN ('Giant Owl', 'Polar Bear')) OR (e.source = 'EGW' AND c.name = 'Guardian Wolf')" : "";
  const [rows] = await db.query<BeastRow[]>(
    `SELECT c.id, c.name, e.source, e.cr, e.ac, e.hp, e.size, e.speeds, e.type_tags, e.creature_type AS creatureType
       FROM core.entities c JOIN dnd5e.entities e ON e.id = c.id
       JOIN dnd5e.sources book ON book.code = e.source COLLATE utf8mb4_0900_as_ci AND book.kind = 'official' ${ENTITY_SCOPE_JOIN}
      WHERE e.deleted_at IS NULL AND e.role = 'creature' AND ((e.creature_type IN (?) AND e.cr IN (?)) ${more})
        AND e.import_key IS NOT NULL AND e.locally_edited = 0 AND e.official IS NOT NULL
        AND ${entityVisibleTo({ isGm: false, campaignId })}
        ${ids ? "AND e.id IN (?)" : ""} ORDER BY c.name, e.source`,
    [campaignId, types, ranks, ...(ids ? [ids] : [])],
  );
  return rows.flatMap(({ type_tags, cr, ...beast }) => {
    const rating = RATINGS.get(cr);
    if (rating === undefined || type_tags?.some(tag => tag.startsWith("swarm:")) || !beast.speeds
      || /^(MM|PHB|UA.*|PS[A-Z]|homebrew)$/i.test(beast.source) || (beast.source === "WoW" && !druid?.warcraft)) return [];
    if ((max === undefined || rating > max || !types.includes(beast.creatureType ?? ""))
      && !(guardian && guardianForm({ ...beast, cr: rating }, guardian, level))) return [];
    const handbook = beast.creatureType === "beast" && (beast.source === "XMM" || beast.source === "XPHB") && HANDBOOK.has(beast.name);
    return [{ ...beast, cr: rating, handbook }];
  });
}

/** The rules of a stat block that a character's own copy of the creature keeps. */
export async function readBeastSnapshot(db: PoolConnection, id: number) {
  const row = await readEntity(db, id);
  if (!row) return undefined;
  const {
    abilityScores, hpFormula, skills, saves, senses, resistances, immunities, conditionImmunities, vulnerabilities,
    passivePerception, actions, traits, spellcasting,
  } = dnd5eEntityDbToDomain(row);
  const spells = (entries: readonly { name: string }[]) => entries.map(({ name }) => ({ name }));
  return { abilityScores, hpFormula, skills, saves, senses, resistances, immunities,
    conditionImmunities, vulnerabilities, passivePerception, actions, traits,
    spellcasting: spellcasting?.map(block => ({
      ...block,
      levels: block.levels?.map(level => ({ ...level, spells: spells(level.spells) })),
      frequencyGroups: block.frequencyGroups?.map(group => ({ ...group, spells: spells(group.spells) })),
    })),
  };
}

export async function readDruidBeasts(db: PoolConnection, campaignId: number, build: PcBuild, action: PcDruidAction, guardian?: GuardianRank) {
  if (!("beastId" in action) && action.kind !== "summons") return;
  const ids = "beastId" in action ? [action.beastId] : [...new Set(action.beasts)];
  const choices = await readDruidChoices(db, campaignId, build, ids, action.kind === "guardian" ? guardian : undefined);
  const snapshots = new Map<number, PcDruidBeast>();
  for (const { id, ...choice } of choices ?? []) {
    const block = await readBeastSnapshot(db, id);
    if (block) snapshots.set(id, { ...choice, ...block });
  }
  return snapshots;
}
