import { isDeepStrictEqual } from "node:util";
import type { PoolConnection } from "mysql2/promise";
import { dnd5ePool, isDuplicateEntryError, withReadSnapshot, withTransaction } from "src/db.js";
import { HttpError, NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import { findTerm, listTerms } from "src/api/compendium/dnd5eLibrary/dnd5eLibraryModel.js";
import { registerSource } from "src/api/compendium/dnd5eLibrary/dnd5eLibraryService.js";
import { SOURCE_CODE_LIMIT, validateLibraryCode } from "shared/DTO/dnd5eLibrary/validation.js";
import { defaultPlacement, type CompendiumPlacement } from "shared/domain/compendiumScope.js";
import type { PcCatalogSpellList, PcCatalogSuggestion } from "shared/DTO/pcCatalog/types.js";
import { PC_LIST_LINEAGE_CHOICE, type PcSpellListOwner, type PcSpellListQuery } from "shared/domain/encounters/dnd5e/pcSpellLists.js";
import { pcOffersLineage } from "shared/domain/encounters/dnd5e/pcAcquire/lineage.js";
import {
  SPELL_LIMITS, buildSpellLookup, resolveSpell, spellKey, type SpellCampaignsInput, type SpellDuplicateInput, type SpellInput, type SpellLists,
  type SpellListsChange, type SpellUsage, type SpellUsageScope, type SpellVisibilityInput,
} from "shared/domain/dnd5e/spell.js";
import { validateSpellCast, type SpellCast } from "shared/domain/dnd5e/spellCast.js";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import { pcTakesSubclass } from "shared/domain/encounters/dnd5e/pcSubclasses.js";
import { notifyRenameRepair, planSpellRename, prepareSpellRename, retryRename, StaleRename } from "src/api/compendium/references/renameReferences.js";
import { spellInputToDb } from "./spellTransformer.js";
import { checkCampaigns } from "../compendiumScope.js";
import { readSubclassLenders } from "../pcCatalog/pcCatalogModel.js";
import { readPcCatalogOption } from "../pcCatalog/pcCatalogOptionModel.js";
import {
  changeSpellLists,
  fetchAllSpells,
  fetchExpandedSpellIds,
  fetchExpansionOptions,
  fetchListOptionIds,
  fetchSpellById,
  fetchSpellRefIndex,
  fetchSpellUsage,
  findSpellIdByNameSource,
  insertSpell,
  lockSpell,
  lockSpellCampaigns,
  readSpellForWrite,
  replaceSpellCampaigns,
  replaceSpellTags,
  setCampaignSpellHidden,
  setSpellHidden,
  softDeleteSpell,
  updateSpell as updateSpellRow,
  type ExpansionOption,
  type SpellWithTags,
  type SpellSummaryWithTags,
} from "./spellModel.js";
import type { SpellLockDB, SpellTagDB, SpellViewer, SpellWriteDB } from "./types.js";

// The same answer for a hidden spell (to a player), one not in the read's campaign and one that
// never existed.
const notFound = () => new NotFoundError("Spell not found");
const noOfficial = () => new HttpError(409, "This spell has no official version.");

/** The stored cast for a write that brings none, so rules the app no longer reads are never saved again or copied. */
function keptCast(input: { cast?: SpellCast }, { cast_rules }: SpellWriteDB): SpellCast {
  if (input.cast || validateSpellCast(cast_rules).ok) return cast_rules;
  throw new HttpError(409, "This spell has cast rules this app no longer reads. Reset it to the official version or import it again.");
}

/** Each lineage must link back to the visible species or lineage offering it. */
async function visibleLineages(
  connection: PoolConnection, viewer: SpellViewer, owners: PcSpellListOwner[], options: ReadonlyMap<number, ExpansionOption>,
): Promise<number[]> {
  const ids: number[] = [];
  for (const owner of owners) {
    if (owner.kind !== "lineage") continue;
    const { optionId, speciesId } = owner;
    const parentId = ids.at(-1) ?? speciesId;
    const option = options.get(optionId);
    if (option?.kind !== "lineage" || option.parentId !== parentId) break;
    const parent = await readPcCatalogOption({
      optionId: parentId, campaignId: viewer.campaignId, includeHidden: viewer.isGm,
    }, connection);
    if (parent?.kind !== (ids.length ? "lineage" : "species") || !pcOffersLineage(parent, optionId, PC_LIST_LINEAGE_CHOICE)) break;
    ids.push(optionId);
  }
  return ids;
}

/** The picker supplies candidate owners. A Level save derives them independently from the reconciled sheet. */
export async function expandedSpellIds(
  connection: PoolConnection, viewer: SpellViewer, listOptionId: number, owners: PcSpellListOwner[],
): Promise<number[]> {
  const options = new Map((await fetchExpansionOptions(connection, viewer, [listOptionId, ...owners.map(owner => owner.optionId)]))
    .map(option => [option.id, option]));
  const base = options.get(listOptionId);
  if (base?.kind !== "class" && base?.kind !== "subclass") return [];
  const classIds = [...new Set([...base.kind === "class" ? [base.id] : [],
    ...owners.flatMap(owner => owner.kind === "class" ? owner.optionId : [])])];
  const lenders = new Map<number, number[]>();
  for (const id of classIds) lenders.set(id, await readSubclassLenders(connection, id));
  const takes = (classId: number, parentId: number | null) =>
    parentId !== null && pcTakesSubclass(classId, lenders.get(classId) ?? [], parentId);
  // A subclass's class is the casting one that has it as its own or lent.
  const classId = base.kind === "class" ? base.id : classIds.find(id => takes(id, base.parentId));
  // Without any class the player's sheet left out the link to a hidden one, which the save knows.
  if (base.kind === "subclass" && base.parentId && classIds.length && classId === undefined) return [];
  const lineages = await visibleLineages(connection, viewer, owners, options);
  const lists: PcCatalogSpellList[] = [];
  const named: { ref: PcCatalogSuggestion; imported: boolean }[] = [];
  for (const { optionId, kind, classLevel, branches } of owners) {
    const option = options.get(optionId);
    if (!option || option.kind !== kind) continue;
    if (kind === "lineage" && !lineages.includes(optionId)) continue;
    if (kind === "class" && optionId !== classId) continue;
    if (kind === "subclass" && (base.kind === "subclass" ? optionId !== base.id : !takes(base.id, option.parentId))) continue;
    const { spellGroups, spellLists, spellSuggestions } = option.metadata;
    const active = new Set(spellGroups?.filter(({ branch }) => !branch ||
      branches?.find(pick => pick.groupId === branch.groupId)?.alternativeId === branch.alternativeId).map(group => group.id));
    for (const list of spellLists ?? []) {
      if (active.has(list.groupId) && (list.level ?? 0) <= classLevel) lists.push(list);
    }
    for (const ref of spellSuggestions ?? []) {
      if (ref.mode === "expanded" && ref.spellGrant && active.has(ref.spellGrant.groupId) && (ref.level ?? 0) <= classLevel) {
        named.push({ ref, imported: option.origin === "imported" });
      }
    }
  }

  // Match fixed grants. Even a hidden exact printing blocks fallback, then the viewer's scope filters the result.
  const lookup = buildSpellLookup(await fetchSpellRefIndex(connection, [...new Set(named.map(({ ref }) => ref.name.trim()))]));
  const exact: number[] = [];
  const fallback = new Map<number, string>();
  for (const { ref, imported } of named) {
    const found = resolveSpell(lookup, ref);
    if (found) exact.push(found.id);
    else if (imported && ref.source.trim().toLowerCase() === "phb") {
      const candidates = lookup.byName.get(ref.name.trim().toLowerCase())?.filter(row => row.source.trim().toLowerCase() === "xphb");
      if (candidates?.length === 1) fallback.set(candidates[0].id, spellKey(ref.name, "XPHB"));
    }
  }
  return fetchExpandedSpellIds(connection, viewer, lists, exact, fallback);
}

async function getAllSpells(viewer: SpellViewer, filter: PcSpellListQuery = {}): Promise<SpellSummaryWithTags[]> {
  return withReadSnapshot(dnd5ePool, async connection => {
    const expanded = filter.listOptionId && filter.listOwners?.length
      ? await expandedSpellIds(connection, viewer, filter.listOptionId, filter.listOwners) : [];
    return fetchAllSpells(connection, viewer, filter, expanded);
  });
}

/** The codes a spell's school may have. */
async function getSchools(): Promise<string[]> {
  return (await listTerms()).filter(term => term.kind === "spellSchool").map(term => term.code);
}

async function requireSpell(connection: PoolConnection, id: number, viewer: SpellViewer): Promise<SpellWithTags> {
  const spell = await fetchSpellById(connection, id, viewer);
  if (!spell) throw notFound();
  return spell;
}

async function getSpellById(id: number, viewer: SpellViewer): Promise<SpellWithTags> {
  return withReadSnapshot(dnd5ePool, connection => requireSpell(connection, id, viewer));
}

// The spell must be available to the GM making the read, even when checking all affected campaigns.
async function getSpellUsage(id: number, viewer: SpellViewer, scope: SpellUsageScope): Promise<SpellUsage> {
  return withReadSnapshot(dnd5ePool, async connection => {
    const { spell, tags } = await requireSpell(connection, id, viewer);
    const aliases = tags.filter(tag => tag.tag_type === "alias").map(tag => tag.tag);
    return fetchSpellUsage(connection, spell, [spell.name, ...aliases],
      scope === "affected" ? { spellId: id } : { campaignId: viewer.campaignId });
  });
}

const duplicateError = (spell: Pick<SpellWriteDB, "name" | "source">) =>
  new HttpError(409, `A spell named "${spell.name}" already exists in ${spell.source}.`);

/**
 * A GM write reaches only spells available in its campaign: every-campaign spells and those listed
 * for it. Returns the spell's campaign rows, locked, for a write that needs them.
 */
async function lockInScope(
  connection: PoolConnection,
  id: number,
  viewer: SpellViewer,
): Promise<{ locked: SpellLockDB; rows: Map<number, boolean> }> {
  const locked = await lockSpell(connection, id);
  if (!locked || locked.deleted) throw notFound();
  const rows = await lockSpellCampaigns(connection, id);
  if (locked.availability === "listed" && (viewer.campaignId === null || !rows.has(viewer.campaignId))) throw notFound();
  return { locked, rows };
}

/** Locks the school's term, so it is not deleted before the write commits. */
async function lockSchool(connection: PoolConnection, spell: SpellWriteDB): Promise<void> {
  if (!await findTerm(connection, "spellSchool", spell.school, true)) {
    throw new ValidationError("Invalid spell data.", [{ path: "school", message: "Choose a school of magic." }]);
  }
}

async function registerSpellSource(connection: PoolConnection, spell: SpellWriteDB): Promise<void> {
  const source = validateLibraryCode(spell.source, SOURCE_CODE_LIMIT);
  if (!source.ok) throw new ValidationError("Invalid spell data.", source.issues.map(issue => ({ ...issue, path: "source" })));
  await registerSource(connection, source.value);
}

// Spells made in the app are marked as edited, so an import never adopts them (findImportedSpellId).
async function insertHomebrew(
  connection: PoolConnection, { spell, tags }: StoredSpell, placement: CompendiumPlacement, derivedFromId?: number,
): Promise<number> {
  await lockSchool(connection, spell);
  await registerSpellSource(connection, spell);
  if (await findSpellIdByNameSource(connection, spell.name, spell.source) !== undefined) throw duplicateError(spell);
  try {
    const id = await insertSpell(connection, spell, true, placement, derivedFromId);
    await replaceSpellTags(connection, id, tags);
    return id;
  } catch (error) {
    if (isDuplicateEntryError(error)) throw duplicateError(spell);
    throw error;
  }
}

// A new spell is in every campaign or in the listed ones, which include the campaign it is created
// in, and the answer reads it there. `derivedFromId` (a duplicate's full input, see
// SpellDuplicateRequest) must be a spell the viewer can write, as for a short duplicate; it is
// recorded, and its cast is kept where the input has none.
async function createSpell(
  input: SpellInput, placement: CompendiumPlacement, viewer: SpellViewer, derivedFromId?: number,
): Promise<SpellWithTags> {
  if (placement.campaignIds !== null && (viewer.campaignId === null || !placement.campaignIds.includes(viewer.campaignId))) {
    throw new ValidationError("A new spell's campaigns must include the campaign it is created in.");
  }
  return withTransaction(dnd5ePool, async connection => {
    const original = derivedFromId === undefined ? undefined : (await lockInScope(connection, derivedFromId, viewer)).locked.spell;
    if (placement.campaignIds !== null) await checkCampaigns(connection, placement.campaignIds);
    return requireSpell(connection, await insertHomebrew(connection, spellInputToDb(input, original && keptCast(input, original)), placement, derivedFromId), viewer);
  });
}

/** A homebrew copy on the same spell lists of the read's campaign, placed like a new spell. */
async function duplicateSpell(id: number, { name, source = "homebrew" }: SpellDuplicateInput, viewer: SpellViewer): Promise<SpellWithTags> {
  return withTransaction(dnd5ePool, async connection => {
    const { locked } = await lockInScope(connection, id, viewer);
    keptCast({}, locked.spell);
    const copyName = async () => {
      for (let copy = 1; ; copy += 1) {
        const suffix = copy === 1 ? " (copy)" : ` (copy ${copy})`;
        const candidate = locked.spell.name.slice(0, SPELL_LIMITS.name - suffix.length) + suffix;
        if (await findSpellIdByNameSource(connection, candidate, source.trim()) === undefined) return candidate;
      }
    };
    const spell = { ...locked.spell, name: name?.trim() ?? await copyName(), source: source.trim(), page: null };
    const copyId = await insertHomebrew(connection, { spell, tags: locked.tags }, defaultPlacement(viewer.campaignId), id);
    // Only the lists this read shows: the copy starts in this campaign, not in those of the others.
    await changeSpellLists(connection, copyId, [], await fetchListOptionIds(connection, viewer, { spellId: id }));
    return requireSpell(connection, copyId, viewer);
  });
}

interface StoredSpell {
  spell: SpellWriteDB;
  tags: SpellTagDB[];
}

const sortedTags = (tags: SpellTagDB[]) => tags.map(({ tag_type, tag }) => `${tag_type}|${tag}`).sort();
const sameSpell = (a: StoredSpell, b: StoredSpell) => isDeepStrictEqual(a.spell, b.spell) && isDeepStrictEqual(sortedTags(a.tags), sortedTags(b.tags));

/**
 * Replaces a spell's content, keeping its campaigns and visibility; null or unchanged content writes
 * nothing. A new name or source also repairs the references to the spell. Those records are locked
 * before the spell (see prepareSpellRename), so the rename is planned from an unlocked read.
 */
async function writeSpell(
  id: number, viewer: SpellViewer, edited: boolean, contentOf: (locked: SpellLockDB) => StoredSpell | null,
): Promise<SpellWithTags & { renamed?: RenameResult }> {
  const { saved, repaired } = await retryRename(() => withTransaction(dnd5ePool, async connection => {
    await requireSpell(connection, id, viewer);
    const before = await readSpellForWrite(connection, id);
    const planned = before && contentOf(before);
    const rename = planned && await planSpellRename(connection, id, before.spell, planned.spell);
    const repair = rename && await prepareSpellRename(connection, id, rename);

    const { locked } = await lockInScope(connection, id, viewer);
    const next = contentOf(locked);
    const keys = [before, planned, locked, next].map(entry => entry && spellKey(entry.spell.name, entry.spell.source));
    if (keys[0] !== keys[2] || keys[1] !== keys[3]) {
      throw new StaleRename("The spell was renamed at the same time. Try again.");
    }
    if (!next || edited && sameSpell(next, locked)) return { saved: await requireSpell(connection, id, viewer), repaired: undefined };

    await lockSchool(connection, next.spell);
    // A reset restores an upstream code, which would register as homebrew here.
    if (edited) await registerSpellSource(connection, next.spell);
    const clash = await findSpellIdByNameSource(connection, next.spell.name, next.spell.source);
    if (clash !== undefined && clash !== id) throw duplicateError(next.spell);
    try {
      await updateSpellRow(connection, id, next.spell, edited);
    } catch (error) {
      if (isDuplicateEntryError(error)) throw duplicateError(next.spell);
      throw error;
    }
    await replaceSpellTags(connection, id, next.tags);
    const repaired = repair ? await repair() : undefined;
    return {
      saved: { ...await requireSpell(connection, id, viewer), renamed: repaired?.counts },
      repaired,
    };
  }, "READ COMMITTED"));
  await notifyRenameRepair(repaired);
  return saved;
}

/** Marks an imported spell as edited. An unchanged snapshot writes nothing. */
const updateSpell = (id: number, input: SpellInput, viewer: SpellViewer) => writeSpell(id, viewer, true, ({ spell }) => spellInputToDb(input, keptCast(input, spell)));

async function getOfficial(id: number, viewer: SpellViewer): Promise<SpellInput> {
  return withReadSnapshot(dnd5ePool, async connection => {
    await requireSpell(connection, id, viewer);
    const official = (await readSpellForWrite(connection, id))?.official;
    if (!official) throw noOfficial();
    return official;
  });
}

/** Restores the official version. Spell lists, campaigns and visibility stay. */
const resetSpell = (id: number, viewer: SpellViewer) => writeSpell(id, viewer, false, ({ official, locally_edited }) => {
  if (!official) throw noOfficial();
  if (!locally_edited) return null;
  if (!validateSpellCast(official.cast).ok) throw new HttpError(409, "The official version has cast rules this app no longer reads. Import the spells again.");
  return spellInputToDb(official);
});

/** See CompendiumVisibilityInput. */
async function setSpellVisibility(id: number, change: SpellVisibilityInput, viewer: SpellViewer): Promise<SpellWithTags> {
  if (change.scope === "campaign" && viewer.campaignId === null) {
    throw new ValidationError("A campaign visibility change needs a campaignId.");
  }
  return withTransaction(dnd5ePool, async connection => {
    const { locked } = await lockInScope(connection, id, viewer);
    if (locked.availability === "listed") {
      if (change.scope !== "campaign" || change.hidden === null) {
        throw new ValidationError("A spell listed for some campaigns has no library default.");
      }
      await setCampaignSpellHidden(connection, id, viewer.campaignId!, change.hidden);
    } else if (change.scope === "campaign") {
      await setCampaignSpellHidden(connection, id, viewer.campaignId!, change.hidden);
    } else {
      await setSpellHidden(connection, id, change.hidden);
    }
    return requireSpell(connection, id, viewer);
  });
}

/** See CompendiumCampaignsInput. Null: the read's campaign no longer has the spell. */
async function setSpellCampaigns(id: number, change: SpellCampaignsInput, viewer: SpellViewer): Promise<SpellWithTags | null> {
  return withTransaction(dnd5ePool, async connection => {
    const { locked, rows } = await lockInScope(connection, id, viewer);
    if (change.campaignIds === null) {
      if (locked.availability === "listed") {
        await replaceSpellCampaigns(connection, id, "all", [...rows].map(([campaignId, hidden]) => ({ campaignId, hidden })));
      }
    } else {
      await checkCampaigns(connection, change.campaignIds);
      const listed = change.campaignIds.map(campaignId => ({ campaignId, hidden: rows.get(campaignId) ?? locked.library_hidden }));
      await replaceSpellCampaigns(connection, id, "listed", listed);
    }
    return fetchSpellById(connection, id, viewer);
  });
}

/** Soft deletion. Monsters and sheets keep the stored name, which then shows as plain text. */
async function deleteSpell(id: number, viewer: SpellViewer): Promise<void> {
  await withTransaction(dnd5ePool, async connection => {
    await lockInScope(connection, id, viewer);
    await softDeleteSpell(connection, id);
  });
}

async function getLists(id: number, viewer: SpellViewer): Promise<SpellLists> {
  return withReadSnapshot(dnd5ePool, async connection => {
    await requireSpell(connection, id, viewer);
    return { optionIds: await fetchListOptionIds(connection, viewer, { spellId: id }) };
  });
}

async function requireListOptions(connection: PoolConnection, viewer: SpellViewer, path: string, optionIds: number[]): Promise<void> {
  const available = new Set(await fetchListOptionIds(connection, viewer, optionIds));
  if (optionIds.some(optionId => !available.has(optionId))) {
    throw new ValidationError("Invalid spell lists.", [{ path, message: "Choose classes or subclasses available here." }]);
  }
}

/**
 * Replaces the spell's lists among the classes and subclasses in the read's campaign; its lists
 * elsewhere stay. A list is not part of the spell's text, so this does not mark the spell as edited.
 */
async function setLists(id: number, { optionIds }: SpellLists, viewer: SpellViewer): Promise<SpellLists> {
  return retryRename(() => withTransaction(dnd5ePool, async connection => {
    await lockInScope(connection, id, viewer);
    await requireListOptions(connection, viewer, "optionIds", optionIds);
    const current = await fetchListOptionIds(connection, viewer, { spellId: id });
    await changeSpellLists(connection, id, current.filter(optionId => !optionIds.includes(optionId)), optionIds);
    return { optionIds: await fetchListOptionIds(connection, viewer, { spellId: id }) };
  }));
}

/**
 * Adds and removes only the named lists, so changes made at the same time in other tabs stay. A list
 * to remove that the read's campaign does not have is left as it is. Like setLists, not an edit.
 */
async function changeLists(id: number, { add, remove }: Required<SpellListsChange>, viewer: SpellViewer): Promise<SpellLists> {
  return retryRename(() => withTransaction(dnd5ePool, async connection => {
    await lockInScope(connection, id, viewer);
    await requireListOptions(connection, viewer, "add", add);
    await changeSpellLists(connection, id, await fetchListOptionIds(connection, viewer, remove), add);
    return { optionIds: await fetchListOptionIds(connection, viewer, { spellId: id }) };
  }));
}

export default {
  getAllSpells,
  getSpellById,
  getSchools,
  getSpellUsage,
  createSpell,
  duplicateSpell,
  updateSpell,
  getOfficial,
  resetSpell,
  setSpellVisibility,
  setSpellCampaigns,
  deleteSpell,
  getLists,
  setLists,
  changeLists,
};
