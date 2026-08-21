import { isDeepStrictEqual } from "node:util";
import type { PoolConnection } from "mysql2/promise";
import { defaultPlacement, type CompendiumCampaigns, type CompendiumPlacement } from "shared/domain/compendiumScope.js";
import type {
  PcCatalogCampaigns, PcCatalogCampaignsResult, PcCatalogChoiceInput, PcCatalogCreateInput, PcCatalogDeleteConflict, PcCatalogDuplicateInput, PcCatalogKind,
  PcCatalogOptionAuthoring, PcCatalogOptionInput, PcCatalogSectionInput, PcCatalogVisibilityInput,
} from "shared/DTO/pcCatalog/types.js";
import { validateLibraryCode } from "shared/DTO/dnd5eLibrary/validation.js";
import { PC_CATALOG_LIMITS } from "shared/DTO/pcCatalog/validation.js";
import { HttpError, NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import type { UserDB } from "src/api/users/types.js";
import campaignService from "src/api/campaigns/campaignService.js";
import { registerSource } from "src/api/dnd5eLibrary/dnd5eLibraryService.js";
import { dnd5ePool, withTransaction, type SqlExecutor } from "src/db.js";
import {
  insertPcCatalogOption, isPendingLink, lockStoredPcCatalogOption, pcCatalogAuthoring, pcCatalogParentId, readPcCatalogOption,
  resolvePcCatalogOfficial, updatePcCatalogOption, type PcCatalogStoredLink, type PcCatalogStoredOption, type PcCatalogVisibility,
} from "src/services/pcCatalog/pcCatalogRepository.js";
import * as model from "./pcCatalogModel.js";
import type { PcCatalogIncomingLink } from "./types.js";

const parentKinds: Partial<Record<PcCatalogKind, readonly PcCatalogKind[]>> = {
  subclass: ["class"],
  classFeature: ["class", "classFeature"],
  subclassFeature: ["subclass", "subclassFeature"],
  lineage: ["species", "lineage"],
  feat: ["feat"],
};
const progressionKinds: Partial<Record<PcCatalogKind, PcCatalogKind>> = { class: "classFeature", subclass: "subclassFeature" };
const notFound = () => new NotFoundError("PC option not found");
const noOfficial = () => new HttpError(409, "This PC option has no official version.");

async function viewerFor(user: Pick<UserDB, "id" | "is_gm">, campaignId: number | null): Promise<PcCatalogVisibility> {
  if (campaignId !== null) await campaignService.assertCampaignAccess(user, campaignId);
  else if (!user.is_gm) throw new ValidationError("campaignId is required.");
  return { campaignId, includeHidden: user.is_gm };
}

async function getOption(scope: PcCatalogVisibility, optionId: number, executor?: SqlExecutor) {
  const option = await readPcCatalogOption({ ...scope, optionId }, executor);
  if (!option) throw notFound();
  return option;
}

/**
 * One transaction, retried on a deadlock. Every write of an option's rules, here and in the importer,
 * locks in one order: the option, its links, the links to it, its targets by ID, then their parents.
 */
async function writeInScope<T>(scope: PcCatalogVisibility, write: (connection: PoolConnection) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await withTransaction(dnd5ePool, async connection => {
        if (scope.campaignId !== null && !await model.lockActiveCampaign(connection, scope.campaignId)) {
          throw new NotFoundError("Campaign not found");
        }
        return write(connection);
      });
    } catch (error) {
      // Two edits can lock the same linked options in opposite orders.
      if (attempt >= 3 || typeof error !== "object" || error === null || !("code" in error)
        || error.code !== "ER_LOCK_DEADLOCK") throw error;
    }
  }
}

async function assertAcyclicParent(connection: PoolConnection, parentId: number, optionId: number): Promise<void> {
  if (await model.isAtOrBelow(connection, parentId, optionId)) throw new ValidationError("The parent would create a cycle.");
}

/** Registers the option's source code, reporting an unusable one on the option's own field. */
async function registerOptionSource(connection: PoolConnection, source: string): Promise<void> {
  const checked = validateLibraryCode(source, PC_CATALOG_LIMITS.source);
  if (!checked.ok) throw new ValidationError("Invalid PC option input.", checked.issues.map(issue => ({ ...issue, path: "source" })));
  await registerSource(connection, checked.value);
}

const sameLink = (a: PcCatalogStoredLink, b: PcCatalogStoredLink) => a.relation === b.relation && a.target.id === b.target.id
  && a.level === b.level && Boolean(a.grantsSubclass) === Boolean(b.grantsSubclass);

/** Same rules, text and links, whatever their key order in the JSON columns. */
function sameOption(a: PcCatalogStoredOption, b: PcCatalogStoredOption): boolean {
  const plain = (option: PcCatalogStoredOption): unknown => JSON.parse(JSON.stringify(pcCatalogAuthoring(option)));
  return isDeepStrictEqual(plain(a), plain(b));
}

/** What other options hold a replacement to: its kind while they link to it, and its parent while that parent lists it as a variant. */
function assertIncomingLinks(
  incoming: PcCatalogIncomingLink[], stored: PcCatalogStoredOption, next: { kind: PcCatalogKind; parentId?: number },
): void {
  if (stored.kind !== next.kind && incoming.length) throw new ValidationError("A referenced option cannot change kind.");
  const parentId = pcCatalogParentId(stored);
  if (parentId !== next.parentId && incoming.some(link => link.relation === "variant" && link.option_id === parentId)) {
    throw new ValidationError("Remove the parent's variant link before changing this option's parent.");
  }
}

/**
 * The stored form of a write. A new link needs a live target in every campaign the option is in, and
 * the right kind. The links `current` already has are accepted back as they are, since an import, a
 * deletion or a placement change may have left one that could not be added today. Its pending links
 * are server-owned: they stay in place, and a request can only point a guard or a choice at one.
 */
async function buildOption(
  connection: PoolConnection, input: PcCatalogOptionInput, campaignIds: CompendiumCampaigns,
  current?: { id: number; stored: PcCatalogStoredOption },
): Promise<PcCatalogStoredOption> {
  const { parentId, choices = [], references = [], sections = [], prerequisites = [] } = input;
  const id = current?.id;
  const stored = current?.stored.kind === input.kind ? current.stored : undefined;
  const targetIds = new Set([
    ...(parentId === undefined ? [] : [parentId]),
    ...references.map(reference => reference.optionId),
    ...choices.flatMap(choice => "optionIds" in choice ? choice.optionIds : []),
    ...[...sections, ...prerequisites].flatMap(section => section.requiresOptionIds ?? []),
  ]);
  if (id !== undefined && targetIds.has(id)) throw new ValidationError("An option cannot link to itself.");
  const storedParentId = current && pcCatalogParentId(current.stored);
  const storedTargets = new Map(current?.stored.links.flatMap(link => link.target.id === null ? [] : [[link.target.id, link.target.key] as const]));
  const targets = new Map((await model.lockTargets(connection, [...targetIds], campaignIds)).map(target => [target.id, target]));
  for (const targetId of targetIds) {
    const target = targets.get(targetId);
    const kept = storedTargets.has(targetId) && (targetId !== parentId || parentId === storedParentId);
    if (!target || !target.available && !kept) throw new ValidationError("A linked PC option is unavailable in this placement.");
  }
  const targetOf = (targetId: number) => ({ id: targetId, kind: targets.get(targetId)!.kind, key: storedTargets.get(targetId) ?? null });

  const links: PcCatalogStoredLink[] = [];
  if (parentId !== undefined) {
    const target = targetOf(parentId);
    if (!parentKinds[input.kind]?.includes(target.kind)) throw new ValidationError("The parent has the wrong option kind.");
    if (id !== undefined) await assertAcyclicParent(connection, parentId, id);
    links.push({ relation: "parent", target });
  }
  for (const { optionId, relation, level, grantsSubclass } of references) {
    const target = targetOf(optionId);
    const link = { relation, target, level, grantsSubclass };
    links.push(link);
    if (stored?.links.some(entry => sameLink(entry, link))) continue;
    if (relation === "progression" && (target.kind !== progressionKinds[input.kind] || level === undefined)) {
      throw new ValidationError("Progression requires an appropriate feature and level.");
    }
    if (relation === "feature" && !["classFeature", "subclassFeature", "optionalFeature"].includes(target.kind)) {
      throw new ValidationError("A feature link requires a feature option.");
    }
    if (grantsSubclass !== undefined && (relation !== "progression" || input.kind !== "class")) {
      throw new ValidationError("grantsSubclass only applies to class progression.");
    }
    if (relation === "variant" && (id === undefined || !(await model.lockParents(connection, optionId)).includes(id))) {
      throw new ValidationError("A variant must name this option as its parent.");
    }
  }
  // In stored order, so an unchanged body puts every pending link back where it was. A new parent
  // replaces a pending one.
  stored?.links.forEach((link, position) => {
    if (isPendingLink(link) && (link.relation !== "parent" || parentId === undefined)) links.splice(position, 0, link);
  });

  const checkChoiceTarget = (choice: PcCatalogChoiceInput["kind"], target: PcCatalogKind) => {
    if (choice === "lineage" && target !== "lineage" || choice === "variant" && !parentKinds[target]?.includes(input.kind)) {
      throw new ValidationError("A choice links to the wrong option kind.");
    }
  };
  const positionOf = (targetId: number) => {
    const position = links.findIndex(link => link.target.id === targetId);
    return position >= 0 ? position : links.push({ relation: "mention", target: targetOf(targetId) }) - 1;
  };
  const pendingPositionOf = (key: string, path: string) => {
    const position = links.findIndex(link => isPendingLink(link) && link.target.key === key);
    if (position < 0) throw new ValidationError("Invalid PC option input.", [{ path, message: "This option has no such pending link. Reload it and try again." }]);
    return position;
  };
  const storedChoices = choices.map((choice, index) => {
    if (!("optionIds" in choice)) return choice;
    const { optionIds, pendingKeys = [], ...definition } = choice;
    const positions = optionIds.map(targetId => {
      checkChoiceTarget(definition.kind, targetOf(targetId).kind);
      return positionOf(targetId);
    });
    if (!pendingKeys.length) return { ...definition, positions };
    // Link order is the imported choice's order, so a pending option later appears in its own place.
    const pending = pendingKeys.map(key => pendingPositionOf(key, `choices.${index}.pendingKeys`));
    for (const position of pending) checkChoiceTarget(definition.kind, links[position].target.kind);
    return { ...definition, positions: [...positions, ...pending].sort((a, b) => a - b) };
  });
  const storedSections = (entries: PcCatalogSectionInput[], path: string) =>
    entries.map(({ requiresOptionIds = [], requiresPendingKeys = [], ...section }, index) => {
      const requires = [
        ...requiresOptionIds.map(positionOf),
        ...requiresPendingKeys.map(key => pendingPositionOf(key, `${path}.${index}.requiresPendingKeys`)),
      ];
      return { ...section, requires: requires.length ? requires : undefined };
    });

  return {
    kind: input.kind, name: input.name, source: input.source ?? "homebrew", edition: input.edition, level: input.level,
    families: input.families ?? [], page: current?.stored.page,
    content: {
      sections: [...(input.description ? [{ text: input.description }] : []), ...storedSections(sections, "sections")],
      prerequisites: [...(input.prerequisiteText ? [{ text: input.prerequisiteText }] : []), ...storedSections(prerequisites, "prerequisites")],
      metadata: input.metadata ?? {},
      choices: storedChoices,
    },
    links,
  };
}

async function checkCampaigns(connection: PoolConnection, campaignIds: number[]): Promise<void> {
  const found = new Set(await model.lockCampaigns(connection, campaignIds));
  const missing = campaignIds.filter(id => !found.has(id));
  if (missing.length) throw new ValidationError(`Campaign ${missing.join(", ")} does not exist.`);
}

function createPlacement(scope: PcCatalogVisibility, placement: PcCatalogCreateInput["placement"]): CompendiumPlacement {
  const { campaignId } = scope;
  if (typeof placement === "object") {
    if (placement.campaignIds !== null && (campaignId === null || !placement.campaignIds.includes(campaignId))) {
      throw new ValidationError("A new option's campaigns must include the campaign it is created in.");
    }
    return placement;
  }
  if (placement === "campaign" && campaignId === null) throw new ValidationError("campaignId is required for campaign placement.");
  return { campaignIds: placement === "global" || campaignId === null ? null : [campaignId], hidden: false };
}

async function createOption(scope: PcCatalogVisibility, input: PcCatalogCreateInput) {
  const placement = createPlacement(scope, input.placement);
  return writeInScope(scope, async connection => {
    if (placement.campaignIds) await checkCampaigns(connection, placement.campaignIds);
    const option = await buildOption(connection, input, placement.campaignIds);
    await registerOptionSource(connection, option.source);
    return getOption(scope, await insertPcCatalogOption(connection, option, { placement }), connection);
  });
}

async function requireWriteOption(connection: PoolConnection, scope: PcCatalogVisibility, id: number) {
  const option = await model.lockOption(connection, scope, id);
  if (!option) throw notFound();
  return option;
}

/** Edits any option in place. A change marks an imported one as edited, so imports keep it; an unchanged body writes nothing. */
async function replaceOption(scope: PcCatalogVisibility, id: number, input: PcCatalogOptionInput) {
  return writeInScope(scope, async connection => {
    const { availability } = await requireWriteOption(connection, scope, id);
    const stored = await lockStoredPcCatalogOption(connection, id);
    assertIncomingLinks(await model.lockIncomingLinks(connection, id), stored, input);
    const campaignIds = availability === "all" ? null : [...(await model.lockOptionCampaigns(connection, id)).keys()];
    const option = await buildOption(connection, input, campaignIds, { id, stored });
    if (!sameOption(stored, option)) {
      await registerOptionSource(connection, option.source);
      await updatePcCatalogOption(connection, id, option, { edited: true });
    }
    return getOption(scope, id, connection);
  });
}

async function getOfficial(scope: PcCatalogVisibility, id: number): Promise<PcCatalogOptionAuthoring> {
  const official = await model.fetchOfficial(scope, id);
  if (official === undefined) throw notFound();
  if (official === null) throw noOfficial();
  return pcCatalogAuthoring(await resolvePcCatalogOfficial(dnd5ePool, official));
}

/** Restores the official version, with its pending links. Campaigns and visibility stay. */
async function resetOption(scope: PcCatalogVisibility, id: number) {
  return writeInScope(scope, async connection => {
    const { official, locally_edited } = await requireWriteOption(connection, scope, id);
    if (!official) throw noOfficial();
    if (locally_edited) {
      const stored = await lockStoredPcCatalogOption(connection, id);
      const incoming = await model.lockIncomingLinks(connection, id);
      const option = await resolvePcCatalogOfficial(connection, official, { lock: true });
      const parentId = pcCatalogParentId(option);
      assertIncomingLinks(incoming, stored, { kind: option.kind, parentId });
      if (parentId !== undefined) {
        await assertLiveParent(connection, parentId);
        await assertAcyclicParent(connection, parentId, id);
      }
      await updatePcCatalogOption(connection, id, option, { edited: false });
    }
    return getOption(scope, id, connection);
  });
}

async function assertLiveParent(connection: PoolConnection, parentId: number): Promise<void> {
  const [parent] = await model.lockTargets(connection, [parentId], null);
  if (!parent || parent.deleted) throw new HttpError(409, "This option belongs to a deleted option.");
}

/**
 * A homebrew copy under the same parent, with its guards, choices and links. The original's variants
 * name the original as their parent, so the copy only mentions them; its choices still offer them.
 */
async function duplicateOption(scope: PcCatalogVisibility, id: number, { name, source = "homebrew" }: PcCatalogDuplicateInput) {
  return writeInScope(scope, async connection => {
    await requireWriteOption(connection, scope, id);
    const stored = await lockStoredPcCatalogOption(connection, id);
    const parentId = pcCatalogParentId(stored);
    if (parentId !== undefined) await assertLiveParent(connection, parentId);
    await registerOptionSource(connection, source);
    const copyId = await insertPcCatalogOption(connection, {
      ...stored, source, page: undefined,
      name: name ?? `${stored.name.slice(0, PC_CATALOG_LIMITS.name - " (copy)".length)} (copy)`,
      links: stored.links.map(link => link.relation === "variant" ? { ...link, relation: "mention" } : link),
    }, { placement: defaultPlacement(scope.campaignId), derivedFromId: id });
    return getOption(scope, copyId, connection);
  });
}

/** Soft deletion. Characters keep their snapshots. `cascade` also deletes every option below this one, in any campaign. */
async function deleteOption(scope: PcCatalogVisibility, id: number, cascade: boolean): Promise<void> {
  await writeInScope(scope, async connection => {
    await requireWriteOption(connection, scope, id);
    const descendants = await model.lockDescendants(connection, id);
    if (descendants.length && !cascade) {
      const details: PcCatalogDeleteConflict = { descendants: descendants.length };
      throw new HttpError(409, `${descendants.length} other PC option(s) belong to this one.`, details);
    }
    await model.softDeleteOptions(connection, [id, ...descendants]);
  });
}

/** See CompendiumVisibilityInput. */
async function setVisibility(scope: PcCatalogVisibility, id: number, change: PcCatalogVisibilityInput) {
  const { campaignId } = scope;
  const { hidden, scope: target = campaignId === null ? "library" : "campaign" } = change;
  if (target === "campaign" && campaignId === null) throw new ValidationError("A campaign visibility change needs a campaignId.");
  return writeInScope(scope, async connection => {
    const { availability } = await requireWriteOption(connection, scope, id);
    if (availability === "listed" && (target === "library" || hidden === null)) {
      throw new ValidationError("An option listed for some campaigns has no library default.");
    }
    if (target === "campaign") await model.setCampaignHidden(connection, id, campaignId!, hidden);
    else await model.setLibraryHidden(connection, id, Boolean(hidden));
    return getOption(scope, id, connection);
  });
}

async function getCampaigns(scope: PcCatalogVisibility, id: number): Promise<PcCatalogCampaigns> {
  const { placement } = await getOption(scope, id);
  return { campaignIds: placement?.campaignIds ?? null };
}

/**
 * See CompendiumCampaignsInput. Linked options may end up in different campaigns, so a class and its
 * features can be moved one by one; where a target is missing, the link reads as hidden.
 */
async function setCampaigns(scope: PcCatalogVisibility, id: number, { campaignIds }: PcCatalogCampaigns): Promise<PcCatalogCampaignsResult> {
  return writeInScope(scope, async connection => {
    const { availability, is_hidden } = await requireWriteOption(connection, scope, id);
    const rows = await model.lockOptionCampaigns(connection, id);
    if (campaignIds !== null) {
      await checkCampaigns(connection, campaignIds);
      await model.replaceOptionCampaigns(connection, id, "listed",
        campaignIds.map(campaignId => ({ campaignId, hidden: rows.get(campaignId) ?? Boolean(is_hidden) })));
    } else if (availability === "listed") {
      // Each listed campaign's flag becomes its override; other campaigns follow the library default.
      await model.replaceOptionCampaigns(connection, id, "all", [...rows].map(([campaignId, hidden]) => ({ campaignId, hidden })));
    }
    return { option: await readPcCatalogOption({ ...scope, optionId: id }, connection) };
  });
}

export default {
  viewerFor, listOptions: model.listOptions, getOption, createOption, replaceOption, getOfficial, resetOption, duplicateOption, deleteOption,
  setVisibility, getCampaigns, setCampaigns,
};
