import type {
  PcAttack, PcBuild, PcCalculatedSheet, PcFeature, PcFeatureId, PcPlayModule, PcPoolId, PcPoolView, PcInventoryRow, PcSheet, PcSpellView, PcTiming,
} from "shared/DTO/pcSheets/types.js";

export type Attack = PcCalculatedSheet["attacks"][number];

type Entry = {
  key: string;
  label: string;
  /** Whether Play shows it when the player has not chosen. */
  suggested: boolean;
  shown: boolean;
};

export type ActionEntry = Entry & { timing: PcTiming } & (
  /** `feature`: the feature the attack belongs to, whose uses and text its row carries. */
  | { kind: "attack"; attack: Attack; feature?: PcFeature }
  | { kind: "spell"; spell: PcSpellView }
  | { kind: "feature"; feature: PcFeature }
);

export type LimitedEntry = Entry & (
  | { kind: "pool"; pool: PcPoolView }
  | { kind: "item"; item: PcInventoryRow }
  | { kind: "slots"; slots: PcPoolView[] }
);

const shownBy = (build: PcBuild, module: PcPlayModule, key: string, suggested: boolean) => {
  const choices = build.playChoices?.[module];
  return choices && Object.hasOwn(choices, key) ? choices[key] : suggested;
};

/** "1 bonus action" → bonus action. Anything slower than an action ("10 minutes") is `other`. */
export function spellTiming(castingTime: string | undefined): PcTiming {
  const unit = /^\s*(?:\d+\s+)?(bonus action|reaction|action)\b/i.exec(castingTime ?? "")?.[1].toLowerCase();
  return unit === "bonus action" || unit === "reaction" || unit === "action" ? unit : "other";
}

const castable = (spell: PcSpellView) => spell.prepared || (spell.eligible && spell.availability === "learned");

/**
 * Whether an attack's row stands for this feature too: it is linked, and the feature has no other use
 * of its own. A bonus action that readies an attack (Dreadnaught) keeps its own row.
 */
const drawnBy = (attack: PcAttack, feature: PcFeature) =>
  attack.featureId === feature.id && (feature.timing === undefined || feature.timing === attack.timing);

/** Features an attack's row already covers, so neither Actions nor Features lists them again. */
export const featuresInAttacks = (build: PcBuild): ReadonlySet<PcFeatureId> =>
  new Set(build.features.filter(feature => build.attacks.some(attack => drawnBy(attack, feature))).map(feature => feature.id));

/**
 * Everything that can sit in Actions: attacks, the spells ready to cast, and timed features. Attacks and
 * features show by default. So do bonus-action and reaction spells: they are few and the easiest to
 * forget on a turn. Other spells wait for the player to pick them.
 */
export function actionEntries(
  sheet: PcSheet, features: PcFeature[], catalogCastingTime?: (spell: PcSpellView) => string | undefined,
): ActionEntry[] {
  const { attacks, spells } = sheet.calculated;
  const covered = featuresInAttacks(sheet.build);
  const timed = features.filter(feature => feature.timing && !covered.has(feature.id));
  const named = new Set([...attacks, ...timed].map(entry => entry.name.trim().toLowerCase()));
  const entry = (key: string, label: string, suggested: boolean): Entry =>
    ({ key, label, suggested, shown: shownBy(sheet.build, "actions", key, suggested) });
  return [
    ...attacks.map((attack): ActionEntry => ({
      ...entry(attack.id, attack.name, true), kind: "attack", timing: attack.timing, attack,
      feature: features.find(feature => drawnBy(attack, feature)),
    })),
    ...spells
      .filter(spell => castable(spell) && !attacks.some(({ roll }) =>
        roll.kind === "spell" && roll.sourceId === spell.sourceId && roll.spellId === spell.id))
      .map((spell): ActionEntry => {
        const timing = spellTiming(spell.details?.castingTime || catalogCastingTime?.(spell));
        const suggested = (timing === "bonus action" || timing === "reaction") && !named.has(spell.name.trim().toLowerCase());
        return { ...entry(`spell:${spell.sourceId}:${spell.id}`, spell.name, suggested), kind: "spell", timing, spell };
      }),
    ...timed.map((feature): ActionEntry => ({ ...entry(feature.id, feature.name, true), kind: "feature", timing: feature.timing ?? "other", feature })),
  ];
}

/** Pools a shown Actions row already counts. Hiding that row gives its counter back to Limited uses. */
export const poolsInActions = (entries: ActionEntry[]): ReadonlySet<PcPoolId> =>
  new Set(entries.flatMap(entry => entry.shown && entry.kind !== "spell" ? entry.feature?.poolIds ?? [] : []));

/** Everything Limited uses can count: pools, carried charges and the spell-slot summary. */
export function limitedEntries(sheet: PcSheet, inActions?: ReadonlySet<PcPoolId>): LimitedEntry[] {
  const { pools } = sheet.calculated;
  const isSlot = (pool: PcPoolView) => pool.kind === "slot" || pool.kind === "pact";
  const slots = pools.filter(isSlot);
  const entry = (key: string, label: string, suggested = true): Entry =>
    ({ key, label, suggested, shown: shownBy(sheet.build, "limitedUses", key, suggested) });
  return [
    ...pools.filter(pool => !isSlot(pool))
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
  build: PcBuild, module: PcPlayModule, entries: readonly Pick<Entry, "key" | "suggested">[], shown: ReadonlySet<string>,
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
