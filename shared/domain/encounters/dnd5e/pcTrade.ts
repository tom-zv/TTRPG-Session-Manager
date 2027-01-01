import type { PcBuild, PcFeature, PcPoolId, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { timingSpends, type TurnKind } from "./combat/turnSpends.js";
import { pcFighterExchange } from "./pcFighterResources.js";
import { pcSlotConversion } from "./pcSlotConversion.js";

/** The commands that give one counter for another. In a fight each is a record of its own. */
export type PcTradeCommand = Extract<PcSheetCommand, { kind: "convertSlot" | "exchangePool" }>;

export const isPcTrade = (command: PcSheetCommand): command is PcTradeCommand => command.kind === "convertSlot" || command.kind === "exchangePool";

type HeldSheet = Pick<PcSheet, "build" | "featureCatalog">;

/** What using this counter takes of the turn: as its feature's own use has it in the catalog, else as the feature on the sheet does. */
function useTakes({ build, featureCatalog }: HeldSheet, feature: PcFeature, poolId: PcPoolId): TurnKind | null {
  const resourceKey = build.pools.find(pool => pool.id === poolId)?.resourceKey;
  const id = feature.source.catalogId;
  const use = id === undefined || resourceKey === undefined ? undefined
    : featureCatalog?.[id]?.uses?.find(({ cost, timing }) => timing && cost?.pool === resourceKey);
  return timingSpends(use?.timing ?? feature.timing);
}

/** What a trade is called, and what it takes of the turn as its feature has it. Nothing for one the build does not allow. */
export function pcTrade(sheet: HeldSheet, command: PcTradeCommand): { name: string; takes: TurnKind | null } | undefined {
  const build: PcBuild = sheet.build;
  if (command.kind === "convertSlot") {
    const conversion = pcSlotConversion(build, command.poolId);
    return conversion && { name: conversion.featureName, takes: conversion.takes?.[command.gain] ?? null };
  }
  const exchange = pcFighterExchange(build, command.poolId);
  const label = build.pools.find(pool => pool.id === command.poolId)?.label;
  if (!exchange || label === undefined) return undefined;
  // Giving a use back takes nothing. Where the price buys the next use itself, that use takes what its feature does.
  const feature = exchange.repeat && build.features.find(row => row.poolIds?.includes(command.poolId));
  return { name: label, takes: feature ? useTakes(sheet, feature, command.poolId) : null };
}
