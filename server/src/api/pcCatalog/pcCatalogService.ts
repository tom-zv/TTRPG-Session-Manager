import type { PoolConnection } from "mysql2/promise";
import type { PcCatalogCreateInput, PcCatalogKind, PcCatalogOptionInput, PcCatalogSectionInput } from "shared/DTO/pcCatalog/types.js";
import { NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import type { UserDB } from "src/api/users/types.js";
import campaignService from "src/api/campaigns/campaignService.js";
import { dnd5ePool, withTransaction, type SqlExecutor } from "src/db.js";
import { readPcCatalogOption, type PcCatalogVisibility } from "src/services/pcCatalog/pcCatalogRepository.js";
import * as model from "./pcCatalogModel.js";
import type { PcCatalogLink, PcCatalogStoredOption } from "./types.js";

const parentKinds: Partial<Record<PcCatalogKind, readonly PcCatalogKind[]>> = {
  subclass: ["class"],
  classFeature: ["class", "classFeature"],
  subclassFeature: ["subclass", "subclassFeature"],
  lineage: ["species", "lineage"],
  feat: ["feat"],
};
const progressionKinds: Partial<Record<PcCatalogKind, PcCatalogKind>> = { class: "classFeature", subclass: "subclassFeature" };
const notFound = () => new NotFoundError("PC option not found");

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
  const visited = new Set<number>();
  const pending = [parentId];
  for (const ancestor of pending) {
    if (ancestor === optionId) throw new ValidationError("The parent would create a cycle.");
    if (visited.has(ancestor)) continue;
    visited.add(ancestor);
    pending.push(...await model.lockParents(connection, ancestor));
  }
}

async function buildOption(
  connection: PoolConnection, input: PcCatalogOptionInput, campaignId: number | null, id?: number,
): Promise<PcCatalogStoredOption> {
  const { parentId, choices = [], references = [], sections = [], prerequisites = [] } = input;
  const targetIds = new Set([
    ...(parentId === undefined ? [] : [parentId]),
    ...references.map(reference => reference.optionId),
    ...choices.flatMap(choice => "optionIds" in choice ? choice.optionIds : []),
    ...[...sections, ...prerequisites].flatMap(section => section.requiresOptionIds ?? []),
  ]);
  if (id !== undefined && targetIds.has(id)) throw new ValidationError("An option cannot link to itself.");
  // Use the destination's scope. A global option edited in a campaign can only link to global rows.
  const targetRows = await model.lockOptions(connection, { campaignId, includeHidden: true }, [...targetIds], "SHARE");
  if (targetRows.length !== targetIds.size) throw new ValidationError("A linked PC option is unavailable in this placement.");
  const targets = new Map(targetRows.map(target => [target.id, target]));
  const targetOf = (targetId: number) => targets.get(targetId)!;
  const links: PcCatalogLink[] = [];
  const positions = new Map<number, number>();
  const addLink = (link: PcCatalogLink): number => {
    const position = links.push(link) - 1;
    if (!positions.has(link.target.id)) positions.set(link.target.id, position);
    return position;
  };
  const positionOf = (targetId: number) => positions.get(targetId) ?? addLink({ relation: "mention", target: targetOf(targetId) });
  if (parentId !== undefined) {
    const parent = targetOf(parentId);
    if (!parentKinds[input.kind]?.includes(parent.kind)) throw new ValidationError("The parent has the wrong option kind.");
    if (id !== undefined) await assertAcyclicParent(connection, parentId, id);
    addLink({ relation: "parent", target: parent });
  }
  for (const { optionId, relation, level, grantsSubclass } of references) {
    const target = targetOf(optionId);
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
    addLink({ relation, target, level, grantsSubclass });
  }

  const storedChoices = choices.map(choice => {
    if (!("optionIds" in choice)) return choice;
    const { optionIds, ...definition } = choice;
    return { ...definition, positions: optionIds.map(targetId => {
      const target = targetOf(targetId);
      if (definition.kind === "lineage" && target.kind !== "lineage"
        || definition.kind === "variant" && !parentKinds[target.kind]?.includes(input.kind)) {
        throw new ValidationError("A choice links to the wrong option kind.");
      }
      return positionOf(targetId);
    }) };
  });
  const storedSection = ({ requiresOptionIds, ...section }: PcCatalogSectionInput) =>
    ({ ...section, requires: requiresOptionIds?.map(positionOf) });

  return {
    kind: input.kind, name: input.name, source: input.source, edition: input.edition, families: input.families, level: input.level,
    content: {
      sections: [...(input.description ? [{ text: input.description }] : []), ...sections.map(storedSection)],
      prerequisites: [...(input.prerequisiteText ? [{ text: input.prerequisiteText }] : []), ...prerequisites.map(storedSection)],
      metadata: input.metadata ?? {},
      choices: storedChoices,
    },
    links,
  };
}

async function createOption(scope: PcCatalogVisibility, input: PcCatalogCreateInput) {
  if (input.placement === "campaign" && scope.campaignId === null) throw new ValidationError("campaignId is required for campaign placement.");
  const campaignId = input.placement === "global" ? null : scope.campaignId;
  return writeInScope(scope, async connection => {
    const option = await buildOption(connection, input, campaignId);
    const id = await model.saveOption(connection, option, campaignId);
    return getOption(scope, id, connection);
  });
}

async function requireWriteOption(connection: PoolConnection, scope: PcCatalogVisibility, id: number) {
  const [option] = await model.lockOptions(connection, scope, [id], "UPDATE");
  if (!option) throw notFound();
  return option;
}

async function replaceOption(scope: PcCatalogVisibility, id: number, input: PcCatalogOptionInput) {
  return writeInScope(scope, async connection => {
    const current = await requireWriteOption(connection, scope, id);
    if (current.imported) throw new ValidationError("Imported PC option rules cannot be edited.");
    const incoming = await model.lockIncomingLinks(connection, id);
    if (current.kind !== input.kind && incoming.length) {
      throw new ValidationError("A referenced option cannot change kind.");
    }
    if (incoming.some(link => link.relation === "variant" && link.option_id !== input.parentId)) {
      throw new ValidationError("Remove the parent's variant link before changing this option's parent.");
    }
    const option = await buildOption(connection, input, current.campaign_id, id);
    await model.saveOption(connection, option, current.campaign_id, id);
    return getOption(scope, id, connection);
  });
}

async function setVisibility(scope: PcCatalogVisibility, id: number, hidden: boolean) {
  return writeInScope(scope, async connection => {
    await requireWriteOption(connection, scope, id);
    await model.updateVisibility(connection, id, hidden);
    return getOption(scope, id, connection);
  });
}

export default { viewerFor, listOptions: model.listOptions, getOption, createOption, replaceOption, setVisibility };
