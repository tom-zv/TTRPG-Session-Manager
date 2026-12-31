import type { PcBuild, PcInventoryRow, PcPlayModule, PcPoolId, PcPoolView, PcSheet } from "shared/DTO/pcSheets/types.js";
import { shownBy, type ActionEntry, type PlayEntry } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { INNERVATE_SLOT } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { guardianPool, wornGuardian } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";
import { stowedStarMapPool } from "shared/domain/encounters/dnd5e/pcDruid/spells.js";

export type LimitedEntry = PlayEntry & (
  | { kind: "pool"; pool: PcPoolView }
  | { kind: "item"; item: PcInventoryRow }
  | { kind: "slots"; slots: PcPoolView[] }
);

/** A counter that several features draw on belongs to none of their rows, so Limited uses always lists it by name. */
export const isShared = (build: PcBuild, poolId: PcPoolId) =>
  build.features.filter(feature => feature.poolIds?.includes(poolId)).length > 1;

/** Pools a shown Actions row already counts. Hiding that row gives its counter back to Limited uses. */
export const poolsInActions = (build: PcBuild, entries: ActionEntry[]): ReadonlySet<PcPoolId> =>
  new Set(entries.flatMap(entry => entry.shown && entry.kind !== "spell" ? entry.feature?.poolIds ?? [] : []).filter(id => !isShared(build, id)));

/** Everything Limited uses can count: pools, carried charges and the spell-slot summary. */
export function limitedEntries(sheet: PcSheet, inActions?: ReadonlySet<PcPoolId>): LimitedEntry[] {
  const { pools } = sheet.calculated;
  const hide = wornGuardian(sheet.inventory.items, sheet.play.druid);
  const guardian = hide && guardianPool(hide, sheet.play).id;
  const stowedMap = stowedStarMapPool(sheet.calculated.spells);
  const isSlot = (pool: PcPoolView) => pool.kind === "slot" || pool.kind === "pact";
  const slots = pools.filter(isSlot);
  const entry = (key: string, label: string, suggested = true): PlayEntry =>
    ({ key, label, suggested, shown: shownBy(sheet.build, "limitedUses", key, suggested) });
  return [
    ...pools.filter(pool => !isSlot(pool) && pool.id !== INNERVATE_SLOT && pool.id !== guardian && pool.id !== stowedMap)
      .map((pool): LimitedEntry => ({ ...entry(pool.id, pool.label, !inActions?.has(pool.id)), kind: "pool", pool })),
    ...sheet.inventory.items.filter(item => item.copy?.charges)
      .map((item): LimitedEntry => ({ ...entry(`item:${item.rowId}`, `${item.name} charges`), kind: "item", item })),
    ...(slots.length > 0 ? [{ ...entry("slots", "Spell slots"), kind: "slots", slots } as const] : []),
  ];
}

/**
 * The build with the module's choices. Only choices that differ from the default are kept, and keys
 * of entries not listed now (a spell that is not prepared today) are left as they are.
 */
export function withModuleChoices(
  build: PcBuild, module: PcPlayModule, entries: readonly Pick<PlayEntry, "key" | "suggested">[], shown: ReadonlySet<string>,
): PcBuild {
  const choices = { ...build.playChoices?.[module] };
  for (const { key, suggested } of entries) {
    if (shown.has(key) === suggested) delete choices[key];
    else choices[key] = shown.has(key);
  }
  const playChoices = { ...build.playChoices, [module]: choices };
  if (Object.keys(choices).length === 0) delete playChoices[module];
  const next = { ...build, playChoices };
  if (Object.keys(playChoices).length === 0) delete (next as PcBuild).playChoices;
  return next;
}
