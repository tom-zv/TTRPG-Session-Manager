import type { PcCatalogPoolRule } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeatureChoice, PcPoolDefinition } from "shared/DTO/pcSheets/types.js";
import { PC_SPELL_POOL } from "./pcSpellGrants.js";
import { ABILITY_KEYS } from "./playerCharacter.js";

// ─── A counter a later option raises ──────────────────────────────────────────
// A Greater Mark changes the counter its earlier Mark gave. The stored counter is never rewritten: the later option holds
// an `effect.poolRule` mark and the sheet reads it each time, so taking it back gives the old counter again, whichever of
// the two was taken first. Spent uses stay, counted within the maximum the counter has now. The player's own value wins: a
// counter made manual follows no rule, and a recovery changed from the Long Rest a rule adds to stays as set.

const PREFIX = "effect.poolRule=";

export const pcPoolRuleMark = (rule: PcCatalogPoolRule): string => PREFIX + JSON.stringify(rule);

/** A mark's rule with the answers of the option that holds it. */
export interface PcHeldPoolRule {
  rule: PcCatalogPoolRule;
  choices: readonly PcFeatureChoice[];
}

/** Only the server writes these marks. One that does not parse counts for nothing. */
export function pcHeldPoolRule(mark: string, choices: readonly PcFeatureChoice[] = []): PcHeldPoolRule | undefined {
  if (!mark.startsWith(PREFIX)) return undefined;
  try {
    const rule = JSON.parse(mark.slice(PREFIX.length)) as PcCatalogPoolRule;
    return { rule, choices };
  } catch {
    return undefined;
  }
}

/** A rule mark whose earlier option is now called `to`, unchanged when it names another one. */
export function pcRenamedPoolRule(mark: string, from: { name: string; book?: string }, to: { name: string; book?: string }): string {
  const rule = pcHeldPoolRule(mark)?.rule;
  if (!rule || !("of" in rule) || rule.of.name !== from.name || rule.of.book !== from.book) return mark;
  return pcPoolRuleMark({ ...rule, of: { ...rule.of, name: to.name, ...(to.book !== undefined ? { book: to.book } : {}) } });
}

/** Whether the pool is the counter the rule names: by its key, or the free cast of its spell from its option. */
function names(rule: PcCatalogPoolRule, pool: PcPoolDefinition, build: PcBuild): boolean {
  if ("resourceKey" in rule) return pool.resourceKey === rule.resourceKey;
  return pool.source.name === rule.of.name && pool.source.book === rule.of.book && build.spellSources.some(source =>
    source.spells.some(spell => spell.freeUsePoolId === pool.id && spell.name.toLowerCase() === rule.spell.toLowerCase()));
}

/** The maximum the rule sets. An ability not answered yet gives none, never another ability's number. */
function usesOf({ rule: { uses }, choices }: PcHeldPoolRule): PcPoolDefinition["scaling"] | undefined {
  if (uses === undefined) return undefined;
  if (uses === "proficiency") return { kind: "formula", by: "proficiency", factor: 1 };
  const answered = choices.find(choice => choice.key === uses.abilityOf)?.selections[0]?.key;
  const ability = ABILITY_KEYS.find(key => key === answered);
  return { kind: "formula", by: "proficiency", factor: 0, ...(ability ? { ability } : {}) };
}

/** A maximum that follows an ability not answered yet: there is no number to show. */
export const pcAwaitsAbility = (scaling: PcPoolDefinition["scaling"]): boolean =>
  scaling?.kind === "formula" && scaling.factor === 0 && !scaling.ability && !scaling.plus && !scaling.minimum;

/** A player makes a counter manual by dropping its scaling. A spell's free cast is the server's, with or without one. */
const isManual = (pool: PcPoolDefinition) => pool.scaling === undefined && !pool.id.startsWith(PC_SPELL_POOL);

export function pcRuledPools(build: PcBuild, rules: readonly PcHeldPoolRule[]): PcPoolDefinition[] {
  return build.pools.map(pool => rules.reduce((next, held) => {
    if (isManual(pool) || !names(held.rule, pool, build)) return next;
    const scaling = usesOf(held);
    const short = held.rule.shortRest === true && !next.recovery.some(rule => rule.on === "short")
      && next.recovery.some(rule => rule.on === "long" && rule.kind === "all");
    return {
      ...next, ...(scaling ? { scaling } : {}),
      ...(short ? { recovery: [{ on: "short", kind: "all" } as const, ...next.recovery] } : {}),
    };
  }, pool));
}
