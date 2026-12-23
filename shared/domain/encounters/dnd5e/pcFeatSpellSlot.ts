import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcOrigin, PcPoolView, PcSpell, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { PC_SPELL_MARK, pcSpellMarks } from "./pcSpellGrants.js";

// ─── A spell slot a feat adds ─────────────────────────────────────────────────
// Potent Dragonmark: one slot of half the character level, rounded up, at most 5, that pays only for the spells of the
// held mark and of its own list. It is the feat's ordinary counter. The feat holds an `effect.featSpellSlot` mark naming
// the counter and the other feats whose spells it pays for, and the sheet gives the counter its slot level and spells
// each time it is calculated: nothing about the slot's level or its spells is stored.

const PREFIX = "effect.featSpellSlot=";

export const pcFeatSpellSlotMark = (resourceKey: string, featIds: readonly number[]): string =>
  `${PREFIX}${resourceKey}:${featIds.join(",")}`;

/** The mark replaces the one the origin had: the held feats are the ones there when the feat was last acquired. */
export function pcWithFeatSpellSlot<T extends PcOrigin>(origin: T, resourceKey: string, featIds: readonly number[]): T {
  const kept = (origin.applied ?? []).filter(mark => !mark.startsWith(PREFIX));
  return { ...origin, applied: [...kept, pcFeatSpellSlotMark(resourceKey, featIds)] };
}

export interface PcFeatSpellSlot {
  resourceKey: string;
  /** The option whose counter it is, then the feats whose spells it pays for too. */
  catalogIds: number[];
}

export function pcHeldFeatSpellSlot(mark: string, origin: PcOrigin): PcFeatSpellSlot | undefined {
  if (!mark.startsWith(PREFIX) || origin.catalogId === undefined) return undefined;
  const [resourceKey, ids = ""] = mark.slice(PREFIX.length).split(":");
  return { resourceKey, catalogIds: [origin.catalogId, ...ids.split(",").filter(Boolean).map(Number)] };
}

export function pcWithFeatSpellSlots<T extends Omit<PcPoolView, "spent" | "current">>(
  pools: T[], build: PcBuild, slots: readonly PcFeatSpellSlot[], characterLevel: number,
): T[] {
  const slotLevel = Math.min(5, Math.ceil(characterLevel / 2));
  return pools.map(pool => {
    const resourceKey = build.pools.find(entry => entry.id === pool.id)?.resourceKey;
    const slot = slots.find(held => held.resourceKey === resourceKey && held.catalogIds[0] === pool.source.catalogId);
    if (!slot) return pool;
    // Only what those feats granted: a spell the player typed into their list is not one of them.
    const slotFor = build.features.flatMap(({ source }) => source.catalogId !== undefined && slot.catalogIds.includes(source.catalogId)
      ? pcSpellMarks(source).filter(mark => mark.mark.startsWith(PC_SPELL_MARK)).map(mark => mark.id) : []);
    return { ...pool, label: `${pool.label} (level ${slotLevel})`, slotLevel, slotFor };
  });
}

// ─── One counter for a feat's spells ──────────────────────────────────────────
// Genie Magic: its spells are not prepared and take no slot. Its counter pays for one of them at a level that follows the
// character's. The feat holds an `effect.spellUse` mark, and the sheet gives each of its spells the counter and that level
// each time it is calculated: a spent use is the counter's own.

export const PC_SPELL_USE_MARK = "effect.spellUse=";

export const pcSpellUseMark = ({ resourceKey, castLevelAt }: NonNullable<PcCatalogMetadata["spellUse"]>): string =>
  `${PC_SPELL_USE_MARK}${resourceKey}:${castLevelAt.join(",")}`;

export interface PcSpellUse {
  resourceKey: string;
  castLevelAt: number[];
  catalogId: number;
  /** The spells the origin granted and still records. */
  spellIds: PcSpellId[];
}

export function pcHeldSpellUse(mark: string, origin: PcOrigin): PcSpellUse | undefined {
  if (!mark.startsWith(PC_SPELL_USE_MARK) || origin.catalogId === undefined) return undefined;
  const [resourceKey, levels = ""] = mark.slice(PC_SPELL_USE_MARK.length).split(":");
  const spellIds = pcSpellMarks(origin).filter(entry => entry.mark.startsWith(PC_SPELL_MARK)).map(entry => entry.id);
  return { resourceKey, castLevelAt: levels.split(",").map(Number), catalogId: origin.catalogId, spellIds };
}

/**
 * The counter that pays for a spell and the level of that cast. Nothing while the counter is gone. These spells are not
 * prepared, so the Ritual rule (XPHB) does not reach them.
 */
export function pcSpellUsePayments(
  build: PcBuild, uses: readonly PcSpellUse[], characterLevel: number,
): Map<PcSpellId, Required<Pick<PcSpell, "freeUsePoolId" | "castLevel" | "withSlot" | "ritual">>> {
  return new Map(uses.flatMap(use => {
    const pool = build.pools.find(entry => entry.resourceKey === use.resourceKey && entry.source.catalogId === use.catalogId);
    if (!pool) return [];
    const castLevel = Math.max(1, use.castLevelAt.filter(from => from <= characterLevel).length);
    return use.spellIds.map(id => [id, { freeUsePoolId: pool.id, castLevel, withSlot: false, ritual: false }] as const);
  }));
}
