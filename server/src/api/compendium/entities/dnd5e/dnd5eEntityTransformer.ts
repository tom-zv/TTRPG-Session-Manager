import type { EntityIdentity } from "shared/domain/dnd5e/references.js";
import { catalogFields } from "./catalogTransformer.js";
import { DnD5eEntityUpdateDB, DnD5eEntityWriteDB, DnD5eEntitySummaryDB, DnD5eEntityDB, EntitySpellcastingDB } from "./types.js";
import type { DnD5eEntityDetails, DnD5eEntitySummary, EntityOrigin, EntitySpellcasting } from "shared/domain/encounters/dnd5e/entity.js";
import type { CreateEntityRequest, UpdateEntityRequest } from "shared/domain/encounters/dnd5e/entityValidation.js";
import { readEntitySettings } from "shared/domain/encounters/dnd5e/settings.js";
import { readJsonNumberArrayColumn, readJsonObjectColumn } from "src/utils/jsonColumn.js";

export function dnd5eEntityToWriteDb(entity: CreateEntityRequest): DnD5eEntityWriteDB;
export function dnd5eEntityToWriteDb(entity: UpdateEntityRequest): DnD5eEntityUpdateDB;
export function dnd5eEntityToWriteDb(entity: UpdateEntityRequest): DnD5eEntityUpdateDB {
  return {
    name: entity.name,
    image_url: entity.imageUrl,

    role: entity.role,
    source: entity.source,
    settings: entity.settings,
    creature_type: entity.creatureType,
    type_tags: entity.typeTags,
    cr: entity.cr,
    ac: entity.ac,
    hp: entity.hp,
    hp_formula: entity.hpFormula,
    printed_details: entity.printedDetails && Object.keys(entity.printedDetails).length === 0 ? null : entity.printedDetails,
    speeds: entity.speeds,
    size: entity.size,
    alignment: entity.alignment,
    ability_scores: entity.abilityScores,
    saves: entity.saves,
    skills: entity.skills,
    passive_perception: entity.passivePerception,
    senses: entity.senses,
    languages: entity.languages,
    legendary_action_count: entity.legendaryActionCount,
    legendary_header: entity.legendaryHeader,

    resistances: entity.resistances?.map(r => ({ damage_type: r.damageType, condition_note: r.conditionNote })),
    immunities: entity.immunities?.map(r => ({ damage_type: r.damageType, condition_note: r.conditionNote })),
    vulnerabilities: entity.vulnerabilities?.map(r => ({ damage_type: r.damageType, condition_note: r.conditionNote })),
    condition_immunities: entity.conditionImmunities?.map(c => ({ condition_name: c.conditionName, condition_note: c.conditionNote })),

    traits: entity.traits?.map((t, i) => ({ name: t.name, description: t.description, ...(t.use && { use_rules: t.use }), sort_order: t.sortOrder ?? i })),
    actions: entity.actions?.map((a, i) => ({ name: a.name, description: a.description, ...(a.use && { use_rules: a.use }), action_type: a.actionType, sort_order: a.sortOrder ?? i })),
    spellcasting: entity.spellcasting?.map(spellcastingToDb),
  };
}

/**
 * An importer's write as the PUT body takes it (the stored `official` version). It leaves out what
 * the GM owns (`role`, `settings`) and the GM's image; lists and nullable columns are always present,
 * so applying it restores a field the GM changed or added.
 */
export function dnd5eEntityWriteDbToOfficial(db: DnD5eEntityWriteDB): UpdateEntityRequest {
  return {
    name: db.name,
    ...(db.image_url ? { imageUrl: db.image_url } : {}),
    source: db.source,
    creatureType: db.creature_type ?? null,
    typeTags: db.type_tags ?? null,
    cr: db.cr ?? null,
    ac: db.ac,
    hp: db.hp,
    hpFormula: db.hp_formula ?? null,
    // Only where the book says more than the numbers, so other creatures keep the version they have.
    ...(db.printed_details ? { printedDetails: db.printed_details } : {}),
    speeds: db.speeds,
    size: db.size,
    alignment: db.alignment,
    abilityScores: db.ability_scores,
    saves: db.saves ?? null,
    skills: db.skills ?? null,
    passivePerception: db.passive_perception ?? null,
    senses: db.senses ?? [],
    languages: db.languages ?? null,
    legendaryActionCount: db.legendary_action_count ?? 0,
    legendaryHeader: db.legendary_header ?? null,
    resistances: (db.resistances ?? []).map(r => ({ damageType: r.damage_type, ...(r.condition_note ? { conditionNote: r.condition_note } : {}) })),
    immunities: (db.immunities ?? []).map(r => ({ damageType: r.damage_type, ...(r.condition_note ? { conditionNote: r.condition_note } : {}) })),
    vulnerabilities: (db.vulnerabilities ?? []).map(r => ({ damageType: r.damage_type, ...(r.condition_note ? { conditionNote: r.condition_note } : {}) })),
    conditionImmunities: (db.condition_immunities ?? []).map(c => ({ conditionName: c.condition_name, ...(c.condition_note ? { conditionNote: c.condition_note } : {}) })),
    traits: (db.traits ?? []).map((t, i) => ({ name: t.name, description: t.description, ...(t.use_rules && { use: t.use_rules }), sortOrder: t.sort_order ?? i })),
    actions: (db.actions ?? []).map((a, i) => ({ name: a.name, description: a.description, ...(a.use_rules && { use: a.use_rules }), actionType: a.action_type, sortOrder: a.sort_order ?? i })),
    spellcasting: (db.spellcasting ?? []).map(spellcastingDbToDomain),
  };
}

const originOf = (db: DnD5eEntityDB | DnD5eEntitySummaryDB): EntityOrigin =>
  !db.imported ? "homebrew" : db.locally_edited ? "edited" : "imported";

export function gmEntity(db: DnD5eEntityDB): DnD5eEntityDetails {
  return { ...dnd5eEntityWithUses(db), ...catalogFields(db), ...classificationOf(db) };
}

/** Habitat, treasure and group, in alphabetical order. Never part of what a player's encounter reads. */
function classificationOf({ classification_tags: tags }: DnD5eEntityDB): Pick<DnD5eEntityDetails, "classification"> {
  if (!tags?.length) return {};
  const of = (type: string) => tags.filter(tag => tag.type === type).map(({ tag }) => tag).sort();
  const [habitat, treasure, group] = [of("environment"), of("treasure"), of("group")];
  return { classification: {
    ...(habitat.length ? { habitat } : {}), ...(treasure.length ? { treasure } : {}), ...(group.length ? { group } : {}),
  } };
}

/** Encounter templates carry public art inputs. Player composition still decides which copies may draw them. */
export function playerTemplate(db: DnD5eEntityDB): DnD5eEntityDetails {
  return { ...dnd5eEntityDbToDomain(db), iconKey: catalogFields(db).iconKey };
}

/** With what each action and trait could leave, for the GM and for a write that has to keep it. */
export function dnd5eEntityWithUses(db: DnD5eEntityDB): DnD5eEntityDetails {
  const { traits, actions, ...entity } = dnd5eEntityDbToDomain(db);
  return { ...entity,
    traits: traits?.map((trait, index) => ({ ...trait, ...(db.traits![index].use_rules && { use: db.traits![index].use_rules }) })),
    actions: actions?.map((action, index) => ({ ...action, ...(db.actions![index].use_rules && { use: db.actions![index].use_rules }) })) };
}

/** Everything but what its actions could leave. A copy on a sheet and whatever a player reads is made from this. */
export function dnd5eEntityDbToDomain(db: DnD5eEntityDB): DnD5eEntityDetails {
  return {
    templateId: db.id,
    name: db.name,
    imageUrl: db.image_url,
    createdAt: db.created_at,
    controllerRevision: db.controller_revision,
    controllerUserIds: readJsonNumberArrayColumn(db.controller_user_ids),

    role: db.role,
    settings: readEntitySettings(readJsonObjectColumn(db.settings)),
    creatureType: db.creature_type,
    typeTags: db.type_tags,
    cr: db.cr,
    ac: db.ac,
    hp: db.hp,
    hpFormula: db.hp_formula,
    // A player character's only line is the Initiative its sheet writes (`pcStatBlockFields`).
    ...(db.role !== "pc" ? db.printed_details ? { printedDetails: db.printed_details } : {}
      : db.printed_details?.initiative ? { printedDetails: { initiative: db.printed_details.initiative } } : {}),
    speeds: db.speeds,
    size: db.size,
    alignment: db.alignment,
    abilityScores: db.ability_scores,
    saves: db.saves,
    skills: db.skills,
    passivePerception: db.passive_perception,
    senses: db.senses,
    languages: db.languages,
    legendaryActionCount: db.legendary_action_count,
    legendaryHeader: db.legendary_header,
    ...provenanceDbToDomain(db),
    ...(db.derived_from_id != null ? { derivedFromId: db.derived_from_id } : {}),
    ...(db.import_revision ? { importRevision: db.import_revision } : {}),

    resistances: db.resistances?.map(r => ({ damageType: r.damage_type, conditionNote: r.condition_note })),
    immunities: db.immunities?.map(r => ({ damageType: r.damage_type, conditionNote: r.condition_note })),
    vulnerabilities: db.vulnerabilities?.map(r => ({ damageType: r.damage_type, conditionNote: r.condition_note })),
    conditionImmunities: db.condition_immunities?.map(c => ({ conditionName: c.condition_name, conditionNote: c.condition_note })),

    traits: db.traits?.map(t => ({ name: t.name, description: t.description, sortOrder: t.sort_order })),
    actions: db.actions?.map(a => ({ name: a.name, description: a.description, actionType: a.action_type, sortOrder: a.sort_order })),
    spellcasting: db.spellcasting?.map(spellcastingDbToDomain),
  };
}

/** A summary; `gm` carries a Compendium read's campaign state, for GM answers only. */
export function dnd5eEntitySummaryDbToDomain(db: DnD5eEntitySummaryDB, viewer?: { isGm: boolean }): DnD5eEntitySummary {
  return {
    ...(viewer?.isGm && db.scope ? { gm: db.scope } : {}),
    templateId: db.id,
    name: db.name,
    hp: db.hp,
    ...(db.hp_by_rule ? { hpByRule: true } : {}),
    role: db.role,
    cr: db.cr ?? undefined,
    creatureType: db.creature_type ?? undefined,
    size: db.size,
    featuredNpc: Boolean(db.featured_npc),
    source: db.source,
    imported: Boolean(db.imported),
    locallyEdited: Boolean(db.locally_edited),
  };
}

/** What a mention shows of an entity; `hidden` for GM answers only. */
export function dnd5eEntityIdentity(db: DnD5eEntitySummaryDB, viewer: { isGm: boolean }): EntityIdentity {
  return {
    templateId: db.id,
    name: db.name,
    role: db.role,
    creatureType: db.creature_type ?? undefined,
    size: db.size,
    source: db.source,
    ...(viewer.isGm && db.scope?.hidden ? { hidden: true } : {}),
  };
}

/**
 * What a player browsing the Compendium may read of an entity: its reference sheet, without the
 * GM's template settings or who runs it. Inventories have their own read.
 */
export function dnd5eEntityDbToReference(db: DnD5eEntityDB): DnD5eEntityDetails {
  const reference = { ...dnd5eEntityDbToDomain(db), ...classificationOf(db) };
  delete reference.controllerUserIds;
  delete reference.controllerRevision;
  delete reference.settings;
  delete reference.derivedFromId;
  delete reference.importRevision;
  return reference;
}

function provenanceDbToDomain(db: DnD5eEntityDB): Pick<DnD5eEntityDetails, "source" | "page" | "imported" | "locallyEdited" | "origin"> {
  return {
    source: db.source,
    ...(db.page != null ? { page: db.page } : {}),
    imported: Boolean(db.imported),
    locallyEdited: Boolean(db.locally_edited),
    origin: originOf(db),
  };
}

function spellcastingToDb(sc: EntitySpellcasting): EntitySpellcastingDB {
  return {
    name: sc.name,
    display_as: sc.displayAs,
    ability: sc.ability,
    save_dc: sc.saveDc,
    spell_attack_bonus: sc.spellAttackBonus,
    descriptions: sc.descriptions,
    hide_spell_list: sc.hideSpellList,
    levels: sc.levels?.map(l => ({ level: l.level, slots: l.slots, lower_level: l.lowerLevel, spells: l.spells })),
    frequency_groups: sc.frequencyGroups,
  };
}

function spellcastingDbToDomain(sc: EntitySpellcastingDB): EntitySpellcasting {
  return {
    name: sc.name,
    displayAs: sc.display_as,
    ability: sc.ability,
    saveDc: sc.save_dc,
    spellAttackBonus: sc.spell_attack_bonus,
    descriptions: sc.descriptions,
    hideSpellList: sc.hide_spell_list,
    levels: sc.levels?.map(l => ({ level: l.level, slots: l.slots, lowerLevel: l.lower_level, spells: l.spells })),
    frequencyGroups: sc.frequency_groups,
  };
}
