import { spellDetails } from "shared/domain/encounters/dnd5e/artificer/spellRolls.js";
import type { PoolConnection } from "mysql2/promise";
import type { ArtificerAction, ArtificerItem, ArtificerOptions } from "shared/DTO/pcSheets/artificer.js";
import type { PcBuild, PcSheet } from "shared/DTO/pcSheets/types.js";
import { OPTIONAL_ITEM_ATTUNEMENT } from "shared/domain/dnd5e/item.js";
import { artificerOf } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { sameJson } from "shared/domain/sameJson.js";
import { reconcileWorkshop } from "shared/domain/encounters/dnd5e/artificer/build.js";
import { pruneArtificerItems } from "../compendium/entities/dnd5e/dnd5eInventoryModel.js";
import { itemPlans, planFits } from "shared/domain/encounters/dnd5e/artificer/plans.js";
import { classCasting } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { pcSpellListOwners } from "shared/domain/encounters/dnd5e/pcSpellLists.js";
import { pcSpellMarks } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { dnd5ePool, withReadSnapshot } from "src/db.js";
import { fetchArtificerItems } from "../compendium/items/itemModel.js";
import { fetchArtificerSpells, fetchSpellById, fetchToolCantrips } from "../compendium/spells/spellModel.js";
import { expandedSpellIds } from "../compendium/spells/spellService.js";
import { canRead, notFound, viewerFor, type LockedSheet, type SheetUser } from "./pcSheetAccess.js";
import { acquiredSpell } from "./pcBuildResolver.js";
import { readPcSheetRow } from "./pcSheetModel.js";

export async function artificerItems(
  connection: PoolConnection, campaignId: number, filter?: Parameters<typeof fetchArtificerItems>[2],
): Promise<ArtificerItem[]> {
  const rows = await fetchArtificerItems(connection, campaignId, filter);
  return rows.flatMap(row => {
    const plans = itemPlans(row.key, row, row.wondrous, row.curse);
    if (!filter && !plans.length) return [];
    const optional = row.note === OPTIONAL_ITEM_ATTUNEMENT;
    return [{
      id: row.id, name: row.name, source: row.source, category: row.category, rarity: row.rarity, plans,
      family: row.family, valueCp: row.valueCp, baseCostCp: row.baseCostCp, baseName: row.baseName, baseId: row.baseId,
      ...row.attuned || optional ? {
        attunement: optional ? { optional: true as const } : row.note ? { prerequisite: row.note } : {},
      } : {},
      ...row.consumable || row.category === "potion" || row.category === "scroll" ? { consumable: true as const } : {},
      ...row.martial && row.category === "ranged weapon" ? { martialRanged: true as const } : {},
      ...row.spells?.length ? { casts: row.spells.map(spell => spell.name) } : {},
    }];
  });
}

async function spells(connection: PoolConnection, campaignId: number, build: PcBuild | null) {
  const owner = build && artificerOf(build);
  if (!owner || !owner.entry.origin.catalogId) return { spells: [], preparations: [] };
  const classId = owner.entry.origin.catalogId;
  const expanded = await expandedSpellIds(connection, { campaignId, isGm: false }, classId, pcSpellListOwners(build, owner.entry));
  const granted = new Set(pcSpellMarks(owner.entry.subclass).map(mark => mark.id));
  const always = build.spellSources.filter(source => source.classId === owner.id).flatMap(source => source.spells.flatMap(spell =>
    granted.has(spell.id) && spell.spellId && spell.availability === "alwaysPrepared" && spell.withSlot !== false ? [spell.spellId] : []));
  const rows = await fetchArtificerSpells(connection, campaignId, classId, expanded, always);
  const maxLevel = classCasting(owner.entry).maxSpellLevel;
  const spells = rows.flatMap(({ storable, ...spell }) => storable || spell.level === 0 ? [spell] : []);
  const preparations = rows.filter(spell => spell.level > 0 && spell.level <= maxLevel && !always.includes(spell.id));
  return { spells, preparations };
}

export async function getArtificerOptions(
  user: SheetUser, campaignId: number, entityId: number, craft?: string,
): Promise<ArtificerOptions> {
  const viewer = await viewerFor(user, campaignId);
  return withReadSnapshot(dnd5ePool, async connection => {
    if (!await canRead(connection, entityId, viewer)) throw notFound();
    if (craft !== undefined) return { items: await artificerItems(connection, campaignId, { craft }), spells: [] };
    const { build } = await readPcSheetRow(connection, entityId);
    return {
      items: await artificerItems(connection, campaignId), ...await spells(connection, campaignId, build),
      toolCantrips: build && artificerOf(build) ? await fetchToolCantrips(connection, campaignId) : [],
    };
  });
}

/** Re-read only the facts this action needs, under the existing character lock. */
export async function resolveArtificerAction(connection: PoolConnection, sheet: PcSheet, action: ArtificerAction): Promise<ArtificerOptions> {
  const { campaignId } = sheet.context;
  const project = sheet.play.artificer?.project;
  const itemId = "itemId" in action ? action.itemId : action.type === "work" ? project?.itemId
    : "rowId" in action && ["refuel", "shapeTool", "borrowCantrip", "sharpener", "repel", "dazzle", "dazzlingLight", "windingPath"].includes(action.type)
      ? sheet.inventory.items.find(row => row.rowId === action.rowId)?.itemId : undefined;
  const names = action.type === "tinker" ? [action.item] : undefined;
  const items = itemId ? await artificerItems(connection, campaignId, { ids: [itemId] })
    : names ? await artificerItems(connection, campaignId, { names }) : [];
  const scroll = action.type === "craft" ? action.scroll : action.type === "work" ? project?.scroll : undefined;
  if (scroll) {
    const held = sheet.calculated.spells.find(spell => spell.id === scroll);
    const entry = held?.spellId && await fetchSpellById(connection, held.spellId, { campaignId, isGm: false });
    if (!entry || !entry.spell.import_key || entry.spell.locally_edited || entry.spell.name !== held?.name || entry.spell.level !== held.level) {
      throw new ValidationError("Choose a visible, published spell to scribe.");
    }
  }
  if (action.type === "borrowCantrip") {
    const [chosen] = await fetchToolCantrips(connection, campaignId, action.spellId);
    const entry = chosen && await fetchSpellById(connection, chosen.id, { campaignId, isGm: false });
    return { items, spells: [], toolCantrips: entry ? [{ ...chosen, ...spellDetails(acquiredSpell(entry)) }] : [] };
  }
  if (action.type === "prepare") {
    const { preparations } = await spells(connection, campaignId, sheet.build);
    const prepared = [];
    for (const id of new Set(action.changes.map(change => change.spellId))) {
      const chosen = preparations.find(spell => spell.id === id);
      const entry = chosen && await fetchSpellById(connection, id, { campaignId, isGm: false });
      if (entry && chosen) prepared.push({ ...chosen, ...spellDetails(acquiredSpell(entry)) });
    }
    return { items, spells: [], preparations: prepared };
  }
  if (action.type === "store" || action.type === "swapCantrip") {
    const chosen = (await spells(connection, campaignId, sheet.build)).spells.find(spell => spell.id === action.spellId);
    const entry = chosen && await fetchSpellById(connection, chosen.id, { campaignId, isGm: false });
    return { items, spells: chosen && entry ? [{ ...chosen, ...spellDetails(acquiredSpell(entry)) }] : [] };
  }
  return { items, spells: [] };
}

/** Validate new open-category plans on the resolved Build, even on an edit without an acquisition. */
export async function reconcileArtificerBuild(connection: PoolConnection, locked: LockedSheet, build: PcBuild, pending?: PcSheet["play"]) {
  const original = locked.row.play ?? initialPcPlayState();
  const update = reconcileWorkshop(locked.row.build, build, pending ?? original, locked.inventory.items);
  const invalid = (message: string) => new ValidationError("Invalid character build.", [{ path: "build.features", message }]);
  if (update.issue) throw invalid(update.issue);
  const added = update.added.filter(plan => plan.alternative.endsWith("-item"));
  if (added.length) {
    const items = await artificerItems(connection, locked.context.campaignId, { names: added.map(plan => plan.label) });
    for (const plan of added) {
      if (!items.some(item => planFits(plan, item))) {
        throw invalid(`Choose a visible official item for ${plan.armorOnly ? "the extra armor plan" : plan.label} that fits the selected table.`);
      }
    }
  }
  const inventory = update.lost.length
    ? await pruneArtificerItems(connection, locked.inventory, new Set(update.lost.map(row => row.rowId)))
    : locked.inventory;
  const play = update.play === original || sameJson(original, update.play) ? original : update.play;
  return { build: update.build, inventory, original, play };
}
