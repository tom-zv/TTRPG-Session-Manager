import type { PoolConnection } from "mysql2/promise";
import { localEffectCandidate, type EffectSourceKind } from "shared/DTO/effects/library.js";
import type { EffectSource } from "shared/DTO/effects/types.js";
import type { PcItemSpellSource } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import {
  monsterEffectSources, pcEffectSources, type ActorSources, type Casting, type MatchedSource,
} from "shared/domain/dnd5e/effects/suggestions.js";
import { buildSpellLookup, resolveSpell } from "shared/domain/dnd5e/spell.js";
import { pcBuildOrigins } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcSpellMarks } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { canRead, contextFor, inventoryViewer, type PcSheetViewer } from "src/api/pcSheets/pcSheetAccess.js";
import { readPcCurrentHp, readPcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import { project } from "src/api/pcSheets/pcSheetView.js";
import { render5eToolsText } from "src/imports/5etools/convert/text-renderer.js";
import entityModel from "../entities/dnd5e/dnd5eEntityModel.js";
import { dnd5eEntityDbToDomain } from "../entities/dnd5e/dnd5eEntityTransformer.js";
import { readInventory } from "../entities/dnd5e/dnd5eInventoryModel.js";
import { fetchSpellRefIndex, readVisibleSpellIds } from "../spells/spellModel.js";
import type { SourceBinding } from "./effectModel.js";

export interface SuggestionActor extends ActorSources {
  monster?: DnD5eEntityDetails;
}

/**
 * An imported item names its spells without IDs. Resolve those here, among the spells players can
 * read: a GM gets the same spell, as when the item is saved. The stored item stays by name, because
 * its spent uses are keyed by the ID once it has one.
 */
async function linkItemSpells(db: PoolConnection, viewer: PcSheetViewer, sources: PcItemSpellSource[]): Promise<PcItemSpellSource[]> {
  const names = new Set(sources.flatMap(({ spells }) => spells.flatMap(spell => spell.spellId === undefined ? spell.name : [])));
  if (names.size === 0) return sources;
  const known = await fetchSpellRefIndex(db, [...names]);
  const visible = await readVisibleSpellIds(db, known.map(spell => spell.id), { ...viewer, isGm: false });
  const lookup = buildSpellLookup(known.filter(spell => visible.has(spell.id)));
  return sources.map(source => ({ ...source, spells: source.spells.map(spell => {
    const found = spell.spellId === undefined ? resolveSpell(lookup, spell) : undefined;
    return found ? { ...spell, spellId: found.id } : spell;
  }) }));
}

/** The campaign has already been checked in this snapshot. Encounter control never
 * substitutes for a sheet read, even when the PC's template is browsable. */
export async function readSuggestionActor(db: PoolConnection, { userId, isGm, campaignId }: Omit<PcSheetViewer, "campaignId"> & { campaignId: number | null },
  entityId: number): Promise<SuggestionActor | null> {
  // A sheet is read in a campaign. Without one there are only the creatures of the whole Compendium.
  const viewer = campaignId === null ? null : { userId, isGm, campaignId };
  if (viewer && await canRead(db, entityId, viewer)) {
    const entity = await entityModel.readEntity(db, entityId);
    if (entity?.role !== "pc") return null;
    const inventory = await readInventory(db, entityId, inventoryViewer(viewer));
    if (!inventory) return null;
    const row = await readPcSheetRow(db, entityId);
    const sheet = await project(db, viewer, entity, row, await readPcCurrentHp(db, entityId), inventory,
      await contextFor(db, entityId, viewer, row));
    // An always-prepared grant may sit in the ordinary class spell list.
    // Use the stored ownership marks only to exclude rows whose grant was redacted.
    const hiddenGrants = new Set(row.build && pcBuildOrigins(row.build).flatMap(({ origin }) =>
      origin.catalogId !== undefined && !sheet.featureCatalog?.[origin.catalogId]
        ? pcSpellMarks(origin).map(mark => mark.id) : []));
    const itemSpells = await linkItemSpells(db, viewer, sheet.calculated.itemSpells);
    return pcEffectSources({ ...sheet, calculated: { ...sheet.calculated, itemSpells } }, hiddenGrants);
  }
  const summary = await entityModel.getEntitySummaryById({ isGm, campaignId }, entityId, db);
  if (!summary || summary.role === "pc") return null;
  const entity = await entityModel.readEntity(db, entityId);
  if (!entity || entity.role === "pc") return null;
  const monster = dnd5eEntityDbToDomain(entity);
  return { ...monsterEffectSources(monster), monster };
}

export function matches(source: EffectSource, binding: SourceBinding) {
  return binding.candidateId === source.candidateId && binding.disambiguator === source.disambiguator;
}

// The installation binds the parent. Check the authored section and key against
// the current template too. A rename of the parent doesn't change either one.
function monsterCasting(monster: DnD5eEntityDetails, candidateId: string): Casting | undefined {
  const path = candidateId.split("/");
  if (path[1] === "version") path.splice(1, 2);
  if (path.length === 1) {
    const [first, ...others] = monster.spellcasting ?? [];
    if (!first) return {};
    if (others.some(block => block.ability !== first.ability || block.saveDc !== first.saveDc)) return;
    return { ability: first.ability, dc: first.saveDc };
  }
  const [, section, key] = path;
  if (!key) return;
  const name = render5eToolsText(decodeURIComponent(key)).slice(0, 64).toLowerCase();
  const named = (entry: { name: string }) => entry.name.trim().toLowerCase() === name;
  if (section === "spellcasting") {
    const blocks = monster.spellcasting?.filter(named);
    if (blocks?.length === 1) return { ability: blocks[0].ability, dc: blocks[0].saveDc };
    return;
  }
  const entries = section === "trait" ? monster.traits
    : monster.actions?.filter(action => action.actionType === (section === "bonus" ? "bonus action" : section));
  if (entries?.filter(named).length === 1) return {};
}

const LOCAL = /^local:(spell|item|option|entity):([1-9]\d*)$/;
const kindOf = (source: EffectSource, bindings: SourceBinding[]) =>
  bindings.find(binding => matches(source, binding))?.kind ?? LOCAL.exec(source.candidateId)?.[1] as EffectSourceKind | undefined;

/** A link to a spell says where a homemade effect comes from. Whoever has the spell is offered the spell's own. */
export const linksSpell = (source: EffectSource, bindings: SourceBinding[]) => kindOf(source, bindings) === "spell";

/** Only match a viewer-projected preset. Hidden links must not influence
 * whether the remaining visible castings are ambiguous. */
export function matchSources(actor: SuggestionActor, sources: EffectSource[] = [], bindings: SourceBinding[] = []): MatchedSource[] {
  const result: MatchedSource[] = [];
  for (const source of sources) {
    const found = bindings.filter(binding => matches(source, binding));
    const kind = kindOf(source, bindings);
    if (found.length > 1 || !kind) continue;
    let casting = actor.grants.get(found[0] ? localEffectCandidate(kind, found[0].id) : source.candidateId);
    if (!casting) continue;
    if (kind === "entity" && actor.monster) casting = monsterCasting(actor.monster, source.candidateId);
    if (casting) result.push({ source, casting, kind });
  }
  const casters = result.map(match => match.casting).filter(casting =>
    casting.ability !== undefined || casting.dc !== undefined);
  if (casters.some(casting => casting.ability !== casters[0].ability || casting.dc !== casters[0].dc)) return [];
  return result;
}
