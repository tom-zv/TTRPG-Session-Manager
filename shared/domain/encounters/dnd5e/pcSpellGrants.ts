import type { PcCatalogBranch, PcCatalogSpellGrant, PcCatalogSuggestion } from "shared/DTO/pcCatalog/types.js";
import { pcSharedDailyListKey } from "shared/DTO/pcCatalog/spellGrants.js";
import type {
  PcBuild, PcBuildPatch, PcCalculatedSheet, PcClass, PcManualPoolId, PcOrigin, PcOriginRef, PcPoolDefinition, PcSpell, PcSpellId,
} from "shared/DTO/pcSheets/types.js";
import { classCasting } from "./pcClassRules.js";

export type PcGrantSpell = Extract<PcBuildPatch, { kind: "spell" }>["spell"];
type Grant = Pick<PcCatalogSuggestion, "spellGrant" | "level" | "mode">;

// Keep even a 128-character owner ID and arbitrary group/choice labels within local ID and mark limits.
export function pcSpellKey(...parts: unknown[]): string {
  let hash = 0xcbf29ce484222325n;
  for (const char of JSON.stringify(parts)) hash = BigInt.asUintN(64, (hash ^ BigInt(char.codePointAt(0)!)) * 0x100000001b3n);
  return hash.toString(36);
}

export const PC_SPELL_MARK = "spell.";
// Only a class-level award needs to survive redaction to calculate eligibility. It contains
// the local spell ID and class level alone, with no catalog, branch or choice identity.
const CLASS_MARK = "effect.spell.";
export const PC_SPELL_POOL = "spell-use-";

/** The owning origin records the exact local copy, not just a compendium ID or the current name.
 * A class award names its character-level record. An option line names the answer and branch it needs. */
export function pcSpellMark(
  id: PcSpellId, line: string, level = 0, basis: PcCatalogSpellGrant["levelBasis"] = "characterLevel",
  choice?: string, branch?: PcCatalogBranch,
): string {
  const prefix = line === "fixed" || line === "level" ? CLASS_MARK : PC_SPELL_MARK;
  return prefix + [line, basis === "classLevel" ? "c" : "p", level, choice ? pcSpellKey(choice) : "",
    branch ? pcSpellKey("branch." + branch.groupId, branch.alternativeId) : "", id].join(".");
}

export function pcSpellMarks(origin: PcOrigin | undefined) {
  return (origin?.applied ?? []).flatMap(mark => {
    const prefix = mark.startsWith(CLASS_MARK) ? CLASS_MARK : PC_SPELL_MARK;
    if (!mark.startsWith(prefix)) return [];
    const [line, basis, gate, choice, branch, ...parts] = mark.slice(prefix.length).split(".");
    return [{ mark, line, classLevel: basis === "c", level: Number(gate), choice, branch, id: parts.join(".") as PcSpellId }];
  });
}

export function pcFixedSpell(entry: PcClass, spell: PcSpell): boolean {
  return pcSpellMarks(entry.origin).some(mark => mark.id === spell.id && mark.line === "fixed"
    && classCasting(entry).fixed?.unlocks.some(row => row.level === mark.level && row.spellLevel === spell.level));
}

export function pcSpellPool(owner: PcOriginRef, source: PcOrigin, spell: PcSpell, line: string, grant?: Grant): PcPoolDefinition | undefined {
  const daily = grant?.spellGrant?.daily;
  if (grant && !daily) return undefined;
  const scope = grant ? daily!.per : "fixed";
  const list = grant && pcSharedDailyListKey(grant);
  const key = pcSpellKey(owner, source.catalogId, scope, list ?? [grant?.spellGrant?.groupId, line, spell.spellId ?? spell.name]);
  return {
    id: `${PC_SPELL_POOL}${scope}-${key}` as PcManualPoolId, source,
    label: list ? source.name : spell.name, capacity: daily?.uses ?? 1, recovery: [{ on: "long", kind: "all" }],
  };
}

/** A shared list keeps its remaining balance when another member joins or leaves. */
export function pcWithSpellPool(build: PcBuild, pool: PcPoolDefinition): PcBuild {
  const pools = build.pools.some(entry => entry.id === pool.id)
    ? build.pools.map(entry => entry.id === pool.id ? pool : entry) : [...build.pools, pool];
  return { ...build, pools };
}

type PcPreparationState = { build: PcBuild; calculated: Pick<PcCalculatedSheet, "spellPreparation" | "spells"> };

/**
 * The preparations a change takes back because it lowers a class's preparation limit (owner decision Q69): when a
 * class has fewer levels than before and its own spell source's limit falls below the spells it counts as prepared,
 * that source's newest preparations go until it meets the limit. Newest is latest in `prepared`, the stored order a
 * preparation is appended in. The spells stay in the book. Another source, an always-prepared or other uncounted
 * spell, a known caster's list and a limit that did not fall are never touched. `before` is read only when a class
 * lost a level. Change plans and the final write use this; reads, refreshes and score edits alone do not.
 */
export function pcExcessPreparations(before: { build: PcBuild; calculated: () => Pick<PcCalculatedSheet, "spellPreparation"> },
  after: PcPreparationState, prepared: readonly PcSpellId[]): PcSpellId[] {
  const lowered = after.build.classes.filter(entry => entry.level < (before.build.classes.find(was => was.id === entry.id)?.level ?? 0));
  if (lowered.length === 0) return [];
  const limits = before.calculated().spellPreparation;
  return after.calculated.spellPreparation.flatMap(({ sourceId, limit, count, known }) => {
    const source = after.build.spellSources.find(entry => entry.id === sourceId);
    const was = limits.find(entry => entry.sourceId === sourceId)?.limit;
    if (!source || source.featureId !== undefined || !lowered.some(entry => entry.id === source.classId)
      || known || limit === undefined || was === undefined || limit >= was || count <= limit) return [];
    const counted = new Set(after.calculated.spells.filter(spell => spell.sourceId === sourceId && spell.level > 0
      && spell.prepared && spell.availability === "preparable").map(spell => spell.id));
    return prepared.filter(id => counted.has(id)).slice(limit - count);
  });
}
