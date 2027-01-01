import type { PcCatalogSlotConversion } from "shared/DTO/pcCatalog/types.js";
import { PC_EFFECT_MARK } from "shared/DTO/pcSheets/types.js";
import type { PcBuild, PcFeature, PcFeatureId, PcOrigin, PcPlayState, PcPoolId, PcSlotPoolId } from "shared/DTO/pcSheets/types.js";
import type { TurnKind } from "./combat/turnSpends.js";
import { setSpentCount } from "./pcPoolCounts.js";

/**
 * Server-owned on a linked feature's `applied`: the option's `slotConversion` as one mark,
 * `effect.slotConversion=<resourceKey>:<create|recover>:<points>[@<class level>],…[;slot=<turn kind>][;points=<turn kind>]` from slot
 * level one, the last two for what each direction takes of a turn. A mark from before they were told has neither. `pcWithOptionMarks`
 * writes it on first link and refresh, so it goes with its feature. A typed feature never holds one.
 */
export const PC_SLOT_CONVERSION_MARK = `${PC_EFFECT_MARK}slotConversion=`;

/** The most created slots of one level a character holds at once. */
export const PC_CREATED_SLOT_LIMIT = 99;

const MARK = /^(.+):(create|recover):((?:[1-9]\d?(?:@[1-9]\d?)?)(?:,[1-9]\d?(?:@[1-9]\d?)?){0,8})(?:;slot=(action|bonus|reaction))?(?:;points=(action|bonus|reaction))?$/;

export const pcSlotConversionMark = ({ resourceKey, slot, costs, takes }: PcCatalogSlotConversion): string =>
  `${PC_SLOT_CONVERSION_MARK}${resourceKey}:${slot}:${costs.map(({ points, level }) => level === undefined ? points : `${points}@${level}`).join(",")}${
    takes?.slot ? `;slot=${takes.slot}` : ""}${takes?.points ? `;points=${takes.points}` : ""}`;

/** What an origin's mark says. A malformed or repeated mark reads as none. */
export function pcSlotConversionOf(origin: Pick<PcOrigin, "applied">): PcCatalogSlotConversion | undefined {
  const marks = (origin.applied ?? []).filter(mark => mark.startsWith(PC_SLOT_CONVERSION_MARK));
  const match = marks.length === 1 ? MARK.exec(marks[0].slice(PC_SLOT_CONVERSION_MARK.length)) : null;
  if (!match) return undefined;
  const costs = match[3].split(",").map(cell => {
    const [points, level] = cell.split("@").map(Number);
    return { points, ...(level === undefined ? {} : { level }) };
  });
  const [making, melting] = match.slice(4) as (TurnKind | undefined)[];
  const takes = { ...(making && { slot: making }), ...(melting && { points: melting }) };
  return { resourceKey: match[1], slot: match[2] as PcCatalogSlotConversion["slot"], costs, ...((making || melting) && { takes }) };
}

export interface PcSlotConversion {
  featureId: PcFeatureId;
  /** The feature whose text says when each direction is allowed. */
  featureName: string;
  slot: PcCatalogSlotConversion["slot"];
  /** Points for one slot, by slot level: only the levels the class level allows now. */
  costs: ReadonlyMap<number, number>;
  takes?: PcCatalogSlotConversion["takes"];
}

type HeldBuild = Pick<PcBuild, "features" | "classes">;

/** The held features that convert, each at the level of the class it follows, never the character level. */
function heldConversions({ features, classes }: HeldBuild): (PcSlotConversion & { resourceKey: string; classId: PcFeature["classId"] })[] {
  return features.flatMap(feature => {
    const rule = pcSlotConversionOf(feature.source);
    const level = rule && classes.find(entry => entry.id === feature.classId)?.level;
    if (!rule || level === undefined) return [];
    const costs = new Map(rule.costs.flatMap((cost, index) => level >= (cost.level ?? 1) ? [[index + 1, cost.points] as const] : []));
    return [{ featureId: feature.id, featureName: feature.name, slot: rule.slot, costs, ...(rule.takes && { takes: rule.takes }), resourceKey: rule.resourceKey, classId: feature.classId }];
  });
}

/** How `poolId` converts to and from spell slots. Nothing without the feature, or once the counter was made manual. */
export function pcSlotConversion(build: HeldBuild & Pick<PcBuild, "pools">, poolId: PcPoolId): PcSlotConversion | undefined {
  const pool = build.pools.find(entry => entry.id === poolId);
  if (!pool?.resourceKey) return undefined;
  return heldConversions(build).find(entry => entry.resourceKey === pool.resourceKey && entry.classId === pool.scaling?.classId);
}

export const pcSlotPoolId = (level: number): PcSlotPoolId => `slot:${level}`;

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= PC_CREATED_SLOT_LIMIT;

/** The slot levels that a held feature can create now. */
export const pcCreatableLevels = (build: HeldBuild): ReadonlySet<number> =>
  new Set(heldConversions(build).flatMap(entry => entry.slot === "create" ? [...entry.costs.keys()] : []));

/**
 * The created slots that count, by spell level: whole bounded numbers of a level a held feature can still create. Stored
 * play is JSON, so anything else reads as none.
 */
export function pcCreatedSlots(build: HeldBuild, play: Pick<PcPlayState, "createdSlots">): ReadonlyMap<number, number> {
  const created = new Map<number, number>();
  const { createdSlots } = play;
  if (typeof createdSlots !== "object" || createdSlots === null) return created;
  for (const level of pcCreatableLevels(build)) {
    const count = Object.hasOwn(createdSlots, pcSlotPoolId(level)) ? createdSlots[pcSlotPoolId(level)] : undefined;
    if (isCount(count)) created.set(level, count);
  }
  return created;
}

/**
 * The play state without the created slots the build no longer supports. One that goes takes a use spent at its level with
 * it, so the ordinary slots are never left with more spent than the level has.
 */
export function withoutLostCreatedSlots(build: HeldBuild, play: PcPlayState): PcPlayState {
  if (play.createdSlots === undefined) return play;
  const kept = pcCreatedSlots(build, play);
  const stored = Object.entries(play.createdSlots ?? {}) as [PcSlotPoolId, unknown][];
  const lost = stored.filter(([id]) => !kept.has(Number(id.slice("slot:".length))));
  if (stored.length > 0 && lost.length === 0) return play;
  const spent = { ...play.spent };
  for (const [id, count] of lost) {
    const left = (spent[id] ?? 0) - (isCount(count) ? count : 0);
    setSpentCount(spent, id, left);
  }
  const next: PcPlayState = { ...play, spent, createdSlots: Object.fromEntries([...kept].map(([level, count]) => [pcSlotPoolId(level), count])) };
  if (kept.size === 0) delete next.createdSlots;
  return next;
}
