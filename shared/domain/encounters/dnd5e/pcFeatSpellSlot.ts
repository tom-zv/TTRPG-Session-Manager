import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcOrigin, PcPoolView, PcSpell, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { PC_SPELL_MARK, pcSpellMarks } from "./pcSpellGrants.js";

// ─── A spell slot a feat adds ─────────────────────────────────────────────────
// Potent Dragonmark: one slot of half the character level, rounded up, at most 5, that pays only for the spells of the
// held mark and of its own list. It is the feat's ordinary counter. The feat holds an `effect.featSpellSlot` mark naming
// the counter and the other feats whose spells it pays for, and the sheet gives the counter its slot level and spells
// each time it is calculated: nothing about the slot's level or its spells is stored.

const PREFIX = "effect.featSpellSlot=";
// What a sheet holds in their place where it hides one of the options (`pcWithLocalPayments`).
const [SLOT_POOL, SLOT_SPELL, USE_POOL, USE_SPELL] = ["effect.slotPool=", "effect.slotSpell=", "effect.usePool=", "effect.useSpell="];
const localSpells = (origin: PcOrigin, prefix: string) =>
  (origin.applied ?? []).flatMap(mark => mark.startsWith(prefix) ? [mark.slice(prefix.length) as PcSpellId] : []);
const grantedSpells = (origin: PcOrigin) => pcSpellMarks(origin).filter(mark => mark.mark.startsWith(PC_SPELL_MARK)).map(mark => mark.id);

export const pcFeatSpellSlotMark = (resourceKey: string, featIds: readonly number[]): string =>
  `${PREFIX}${resourceKey}:${featIds.join(",")}`;

/** The mark replaces the one the origin had: the held feats are those there at the last save (`BuildResolver.slotFeats`). */
export function pcWithFeatSpellSlot<T extends PcOrigin>(origin: T, resourceKey: string, featIds: readonly number[]): T {
  const kept = (origin.applied ?? []).filter(mark => !mark.startsWith(PREFIX));
  return { ...origin, applied: [...kept, pcFeatSpellSlotMark(resourceKey, featIds)] };
}

export const pcHoldsFeatSpellSlot = (origin: PcOrigin) => origin.applied?.some(mark => mark.startsWith(PREFIX) || mark.startsWith(SLOT_POOL)) ?? false;

/** Whether the origin's slot pays for a feat this sheet hides. */
export const pcHidesSlotFeat = (origin: PcOrigin) => origin.applied?.some(mark => mark.startsWith(SLOT_POOL)) ?? false;

/** The counter and spells of a payment by their local IDs, as a sheet that hides one of its options names them. */
interface PcLocalPayment {
  poolId: string;
  spellIds: PcSpellId[];
}

export interface PcFeatSpellSlot {
  resourceKey: string;
  /** The option whose counter it is, then the feats whose spells it pays for too. */
  catalogIds: number[];
  local?: PcLocalPayment;
}

export function pcHeldFeatSpellSlot(mark: string, origin: PcOrigin): PcFeatSpellSlot | undefined {
  if (mark.startsWith(SLOT_POOL)) return { resourceKey: "", catalogIds: [], local: { poolId: mark.slice(SLOT_POOL.length), spellIds: localSpells(origin, SLOT_SPELL) } };
  if (!mark.startsWith(PREFIX) || origin.catalogId === undefined) return undefined;
  const [resourceKey, ids = ""] = mark.slice(PREFIX.length).split(":");
  return { resourceKey, catalogIds: [origin.catalogId, ...ids.split(",").filter(Boolean).map(Number)] };
}

const slotPool = (pools: PcBuild["pools"], slot: PcFeatSpellSlot) =>
  pools.find(entry => slot.local ? entry.id === slot.local.poolId : entry.resourceKey === slot.resourceKey && entry.source.catalogId === slot.catalogIds[0]);

/** Only what those feats granted: a spell the player typed into their list is not one of them. */
const slotSpells = (build: PcBuild, slot: PcFeatSpellSlot): PcSpellId[] => slot.local?.spellIds
  ?? build.features.flatMap(({ source }) => source.catalogId !== undefined && slot.catalogIds.includes(source.catalogId) ? grantedSpells(source) : []);

export function pcWithFeatSpellSlots<T extends Omit<PcPoolView, "spent" | "current">>(
  pools: T[], build: PcBuild, slots: readonly PcFeatSpellSlot[], characterLevel: number,
): T[] {
  const slotLevel = Math.min(5, Math.ceil(characterLevel / 2));
  return pools.map(pool => {
    const slot = slots.find(held => slotPool(build.pools, held)?.id === pool.id);
    return slot ? { ...pool, label: `${pool.label} (level ${slotLevel})`, slotLevel, slotFor: slotSpells(build, slot) } : pool;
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
  /** The counter's local ID, where the sheet hides the option. */
  poolId?: string;
}

export function pcHeldSpellUse(mark: string, origin: PcOrigin): PcSpellUse | undefined {
  if (mark.startsWith(USE_POOL)) {
    const [levels, ...pool] = mark.slice(USE_POOL.length).split(":");
    return { resourceKey: "", castLevelAt: levels.split(",").map(Number), catalogId: 0, spellIds: localSpells(origin, USE_SPELL), poolId: pool.join(":") };
  }
  if (!mark.startsWith(PC_SPELL_USE_MARK) || origin.catalogId === undefined) return undefined;
  const [resourceKey, levels = ""] = mark.slice(PC_SPELL_USE_MARK.length).split(":");
  return { resourceKey, castLevelAt: levels.split(",").map(Number), catalogId: origin.catalogId, spellIds: grantedSpells(origin) };
}

const usePool = (build: PcBuild, use: PcSpellUse) => build.pools.find(entry => use.poolId !== undefined ? entry.id === use.poolId
  : entry.resourceKey === use.resourceKey && entry.source.catalogId === use.catalogId);

/**
 * An owner as a sheet that hides an option of one of its payments names them: by the local IDs of the counter and the
 * spells, so the sheet offers what the server accepts and names no hidden option (C14-4-R3, C6c-8-R3). Never stored: a save
 * keeps the owner's own marks.
 */
export function pcWithLocalPayments<T extends PcOrigin>(origin: T, build: PcBuild, hidden: (catalogId: number) => boolean): T {
  if (!origin.applied?.some(mark => mark.startsWith(PREFIX) || mark.startsWith(PC_SPELL_USE_MARK))) return origin;
  const applied = origin.applied.flatMap(mark => {
    const slot = pcHeldFeatSpellSlot(mark, origin);
    if (slot?.catalogIds.some(hidden)) {
      const pool = slotPool(build.pools, slot);
      return pool ? [SLOT_POOL + pool.id, ...slotSpells(build, slot).map(id => SLOT_SPELL + id)] : [];
    }
    const use = pcHeldSpellUse(mark, origin);
    if (!use || !hidden(use.catalogId)) return [mark];
    const pool = usePool(build, use);
    return pool ? [`${USE_POOL}${use.castLevelAt.join(",")}:${pool.id}`, ...use.spellIds.map(id => USE_SPELL + id)] : [];
  });
  return { ...origin, applied };
}

/**
 * The counter that pays for a spell and the level of that cast. Nothing while the counter is gone. These spells are not
 * prepared, so the Ritual rule (XPHB) does not reach them.
 */
export function pcSpellUsePayments(
  build: PcBuild, uses: readonly PcSpellUse[], characterLevel: number,
): Map<PcSpellId, Required<Pick<PcSpell, "freeUsePoolId" | "castLevel" | "withSlot" | "ritual">>> {
  return new Map(uses.flatMap(use => {
    const pool = usePool(build, use);
    if (!pool) return [];
    const castLevel = Math.max(1, use.castLevelAt.filter(from => from <= characterLevel).length);
    return use.spellIds.map(id => [id, { freeUsePoolId: pool.id, castLevel, withSlot: false, ritual: false }] as const);
  }));
}
