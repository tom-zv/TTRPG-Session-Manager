import type { PcCatalogUseRestore, PcSlotPrice } from "shared/DTO/pcCatalog/types.js";
import { TURN_KINDS, type TurnKind } from "./combat/turnSpends.js";
import { PC_EFFECT_MARK, type PcBuild, type PcFeature, type PcPoolId, type PcPoolView } from "shared/DTO/pcSheets/types.js";
import { pcFighterExchange } from "./pcFighterResources.js";
import { poolIsOf } from "./pcClassRules.js";
import { paysFor } from "./pcSpellGrants.js";

/**
 * Server-owned on a linked feature's `applied`: each of the option's `useRestores` as one mark,
 * `effect.useRestore=<resourceKey>:<price>[:again[=action]][:during]`, the price `slot3+`, `slot5`, `pact` or `sorcery-points*5`.
 * `pcWithOptionMarks` writes it on first link and refresh, so it goes with its feature.
 */
export const PC_USE_RESTORE_MARK = `${PC_EFFECT_MARK}useRestore=`;

const MARK = /^(.+):(?:slot([1-9])(\+?)|(pact)|(.+)\*([1-9]\d?))(:again(?:=([^:]+))?)?(:during)?$/;

const priceText = (price: PcCatalogUseRestore["price"]) =>
  price.kind === "pact" ? "pact" : price.kind === "slot" ? `slot${price.level}${price.exact ? "" : "+"}` : `${price.resourceKey}*${price.amount}`;

export const pcUseRestoreMark = ({ resourceKey, price, again, takes, during }: PcCatalogUseRestore): string =>
  `${PC_USE_RESTORE_MARK}${resourceKey}:${priceText(price)}${again ? `:again${takes ? `=${takes}` : ""}` : ""}${during ? ":during" : ""}`;

/** What a feature's marks say. A malformed one reads as none. */
export function pcUseRestoresOf({ applied = [] }: Pick<PcFeature["source"], "applied">): PcCatalogUseRestore[] {
  return applied.flatMap(mark => {
    const match = mark.startsWith(PC_USE_RESTORE_MARK) ? MARK.exec(mark.slice(PC_USE_RESTORE_MARK.length)) : null;
    if (!match) return [];
    const [, resourceKey, level, more, pact, payer, amount, again, time, during] = match;
    const takes = TURN_KINDS.find(kind => kind === time);
    if (time && !takes) return [];
    const price: PcCatalogUseRestore["price"] = pact ? { kind: "pact" }
      : level ? { kind: "slot", level: Number(level), ...(!more && { exact: true }) } : { kind: "points", resourceKey: payer, amount: Number(amount) };
    return [{ resourceKey, price, ...(again && { again: true }), ...(takes && { takes }), ...(during && { during: true }) }];
  });
}

/** What buys a use of a spent counter: a fixed number from one other counter, or one spell slot. */
export interface PcExchange {
  /** What the trade is called, where that is not the counter's own name. */
  name?: string;
  price: { payerId: PcPoolId; amount: number; label: string } | PcSlotPrice;
  /** It pays for the next use itself. The counter stays spent. */
  repeat?: true;
  /** What that use takes of the turn, where no use of its feature says it. */
  takes?: TurnKind;
  /** With `repeat`: the feature that sells it, whose use it is. */
  featureId?: PcFeature["id"];
  /** The feature that has to be running for it. */
  during?: string;
}

/** The class's own counter of this key, or one that hangs on the feature. Nothing where two could be meant. */
function counterOf({ pools }: PcBuild, { classId, poolIds }: PcFeature, key: string) {
  const named = pools.filter(pool => paysFor(pool.resourceKey, key));
  const own = named.filter(pool => pool.scaling && classId !== undefined && poolIsOf(pool.scaling, classId));
  const [found, second] = own.length ? own : named.filter(pool => poolIds?.includes(pool.id));
  return second ? undefined : found;
}

/** How a use of this counter can be bought. Who may do that is data on the held feature. */
export function pcExchange(build: PcBuild, poolId: PcPoolId): PcExchange | undefined {
  const own = pcFighterExchange(build, poolId);
  if (own) return { price: { payerId: own.payerId, amount: own.amount, label: own.cost }, ...(own.repeat && { repeat: true }) };
  for (const feature of build.features) {
    for (const { resourceKey, price, again, takes, during } of pcUseRestoresOf(feature.source)) {
      if (counterOf(build, feature, resourceKey)?.id !== poolId) continue;
      const payer = price.kind === "points" ? counterOf(build, feature, price.resourceKey) : undefined;
      if (price.kind === "points" && !payer) continue;
      return {
        ...(again ? { repeat: true, featureId: feature.id, ...(takes && { takes }) } : { name: feature.name }),
        price: price.kind === "points" ? { payerId: payer!.id, amount: price.amount, label: payer!.label } : price,
        ...(during && { during: feature.name }),
      };
    }
  }
}

/** The slots that can pay, spent ones too, the lowest first. A slot kept for certain spells pays for nothing else. */
export const slotPayers = <Pool extends PcPoolView>(price: PcSlotPrice, pools: readonly Pool[]): Pool[] =>
  pools.filter(({ kind, slotLevel, slotFor }) => slotLevel !== undefined && !slotFor && (price.kind === "pact" ? kind === "pact"
    : (kind === "slot" || kind === "pact") && (price.exact ? slotLevel === price.level : slotLevel >= price.level)))
    .sort((a, b) => a.slotLevel! - b.slotLevel!);

/** The counters that can pay, spent ones too. */
export function exchangePayers<Pool extends PcPoolView>({ price }: PcExchange, pools: readonly Pool[]): Pool[] {
  return "payerId" in price ? pools.filter(pool => pool.id === price.payerId) : slotPayers(price, pools);
}

export const exchangeAmount = ({ price }: PcExchange) => "payerId" in price ? price.amount : 1;
