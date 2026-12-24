import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { PcBuild, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { readRowsWithRulesByEntity } from "src/api/compendium/entities/dnd5e/dnd5eInventoryModel.js";
import { dnd5ePool, withReadSnapshot } from "src/db.js";
import { readPcBuilds } from "./pcSheetModel.js";

/** The number the character's sheet gives when none is typed. A typed Perception total counts, so this is not `derived`. */
const automaticNumber = (entity: DnD5eEntityDetails, build: PcBuild, rows: readonly PcInventoryRow[] = []): number =>
  calculatePcSheet(entity, { ...build, passivePerceptionOverride: null }, initialPcPlayState(), rows).passivePerception.total;

/** Before a first build: the number the stat block itself gives, from its Perception or its Wisdom. */
export const statBlockPassivePerception = (entity: DnD5eEntityDetails): number => automaticNumber(entity, initialPcBuild(entity));

/** Before a first build the stat block has only the number, so one that differs from what the stat block gives is typed. */
export const hasTypedStatBlockNumber = (entity: DnD5eEntityDetails): boolean =>
  entity.passivePerception != null && entity.passivePerception !== statBlockPassivePerception(entity);

/**
 * These entities for a GM, each player character with its `passivePerceptionState`: the number alone cannot say whether it
 * was typed. `campaignId` is the read's campaign; without one, items follow the character's own campaigns.
 */
export async function withPassivePerceptionState(entities: DnD5eEntityDetails[], campaignId: number | null): Promise<DnD5eEntityDetails[]> {
  const ids = entities.flatMap(({ role, templateId }) => role === "pc" ? [templateId] : []);
  if (ids.length === 0) return entities;
  const { builds, rows } = await withReadSnapshot(dnd5ePool, async connection => {
    const held = await readPcBuilds(connection, ids);
    return { builds: held, rows: await readRowsWithRulesByEntity(connection, [...held.keys()], { isGm: true, campaignId }) };
  });
  return entities.map(entity => {
    if (entity.role !== "pc") return entity;
    const build = builds.get(entity.templateId);
    const passivePerceptionState = build
      ? { typed: build.passivePerceptionOverride != null, automatic: automaticNumber(entity, build, rows.get(entity.templateId)) }
      : { typed: hasTypedStatBlockNumber(entity), automatic: statBlockPassivePerception(entity) };
    return { ...entity, passivePerceptionState };
  });
}
