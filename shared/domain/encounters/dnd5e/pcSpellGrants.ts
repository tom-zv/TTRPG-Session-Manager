import { HOMEBREW_SPELL_SOURCE } from "../../dnd5e/spell.js";
import { pcMonk } from "./pcMonk/grants.js";
import { inactiveMysticSpells } from "./pcMonk/mysticSpells.js";
import type { PcCatalogBranch, PcCatalogChoice, PcCatalogOptionDetail, PcCatalogSpellGrant, PcCatalogSuggestion, PcSpellAllowance } from "shared/DTO/pcCatalog/types.js";
import { pcSharedDailyListKey } from "shared/DTO/pcCatalog/spellGrants.js";
import type {
  PcBuild, PcBuildPatch, PcCalculatedSheet, PcClass, PcClassId, PcFeature, PcFeatureChoice, PcManualPoolId, PcOrigin, PcOriginRef, PcPoolDefinition, PcPoolId, PcPoolView,
  PcSheet, PcSpell, PcSpellBinding, PcSpellId, PcSpellSource, PcSpellView,
} from "shared/DTO/pcSheets/types.js";
import { isToolCantrip } from "./artificer/rules.js";
import { classCasting, poolIsOf, spellcastingSlots, type PcClassCasting } from "./pcClassRules.js";

/** Level choices count known spells or filled preparation places. A spell kept after a swap
 * still has its own row on the class source, but uses no preparation while it is unprepared. */
export function pcOccupiedSpellPlaces(
  casting: PcClassCasting, rows: readonly PcSpell[], place: ReturnType<typeof pcSpellPlaces>, prepared: ReadonlySet<PcSpellId>,
  covered: ReadonlySet<PcSpellId>,
): number {
  return rows.filter(spell => place(spell) === "spell" && (casting.knowsSpells
    ? spell.availability !== "alwaysPrepared" && spell.withSlot !== false
    : spell.availability === "preparable" && !spell.binding && spell.level <= casting.maxSpellLevel && prepared.has(spell.id) && !covered.has(spell.id))).length;
}

export type PcGrantSpell = Extract<PcBuildPatch, { kind: "spell" }>["spell"];
type Grant = Pick<PcCatalogSuggestion, "spellGrant" | "level" | "mode">;

export type PcBookChoice = Extract<PcCatalogChoice, { kind: "spell" }> & { destination: "book"; level: number };
export const isPcBookChoice = (choice: PcCatalogChoice | undefined): choice is PcBookChoice =>
  choice?.kind === "spell" && choice.destination === "book" && choice.level !== undefined;

export type PcStartingSpellCandidate = {
  name: string;
  source?: string;
  level?: number;
  importKey?: string | null;
  hidden?: boolean;
  gm?: { hidden?: boolean };
};

export type PcStartsAsMode = "exact" | "fallback" | "held";

/**
 * Whether `candidate` matches a spell choice's `startsAs` target by name, level and book:
 * - `"exact"`: exact book match only
 * - `"fallback"`: exact book, or `PHB` -> `XPHB`
 * - `"held"`: exact book, or any official printing (for re-judging a stored answer)
 */
export function pcSpellMatchesStartsAs(
  choice: Extract<PcCatalogChoice, { kind: "spell" }>,
  candidate: PcStartingSpellCandidate,
  mode: PcStartsAsMode = "fallback",
): boolean {
  const { startsAs, filter } = choice;
  if (!startsAs || (candidate.level !== undefined && filter.levels?.length && !filter.levels.includes(candidate.level))) return false;
  const lower = (value: string) => value.trim().toLowerCase();
  if (lower(startsAs.name) !== lower(candidate.name)) return false;
  const source = lower(candidate.source ?? "");
  if (lower(startsAs.source) === source) return true;
  if (mode === "exact") return false;
  if (mode === "held") {
    if (!source || source === HOMEBREW_SPELL_SOURCE) return false;
    return candidate.importKey === undefined || candidate.importKey === null
      || lower(candidate.importKey) === `${lower(startsAs.name)}|${source}`;
  }
  if (lower(startsAs.source) !== "phb" || source !== "xphb") return false;
  return candidate.importKey === undefined || candidate.importKey === null
    || lower(candidate.importKey) === `${lower(startsAs.name)}|xphb`;
}

/** Picks the single visible spell matching `choice.startsAs` from `candidates`: exact book first, else PHB -> XPHB. */
export function pcStartingSpell<T extends PcStartingSpellCandidate>(
  choice: Extract<PcCatalogChoice, { kind: "spell" }>,
  candidates: readonly T[],
): T | undefined {
  if (!choice.startsAs) return undefined;
  const visible = candidates.filter(candidate => !candidate.hidden && !candidate.gm?.hidden);
  return visible.find(candidate => pcSpellMatchesStartsAs(choice, candidate, "exact"))
    ?? visible.find(candidate => pcSpellMatchesStartsAs(choice, candidate, "fallback"));
}

/** A late answer uses the class's own slots at the award, even on a multiclass character. */
export function pcBookRankFits(entry: PcClass, choice: PcBookChoice, rank: number): boolean {
  const casting = classCasting({ ...entry, level: choice.level });
  return entry.level >= choice.level && !!casting.book && rank >= 1 && rank <= casting.maxSpellLevel;
}

/** The highest spell rank the character's shared or pact slots include: what a `slotLevel` grant waits for. */
export function pcSlotRank(classes: readonly PcClass[]): number {
  const shared = spellcastingSlots(classes).slots.reduce((rank, count, index) => count > 0 ? index + 1 : rank, 0);
  return classes.reduce((rank, entry) => {
    const { pact } = classCasting(entry);
    return pact && pact.slots > 0 ? Math.max(rank, pact.slotLevel) : rank;
  }, shared);
}

// Keep even a 128-character owner ID and arbitrary group/choice labels within local ID and mark limits.
export function pcSpellKey(...parts: unknown[]): string {
  let hash = 0xcbf29ce484222325n;
  for (const char of JSON.stringify(parts)) hash = BigInt.asUintN(64, (hash ^ BigInt(char.codePointAt(0)!)) * 0x100000001b3n);
  return hash.toString(36);
}

/** The four Mystic Arcanum choice and bucket keys (spell levels 6–9), shared by the converter and Undo marking. */
export const PC_MYSTIC_ARCANUM_LEVELS = [6, 7, 8, 9] as const;
export const pcMysticArcanumKey = (spellLevel: number): string => `mystic-arcanum-${spellLevel}`;
export const PC_MYSTIC_ARCANUM_KEYS: readonly string[] = PC_MYSTIC_ARCANUM_LEVELS.map(pcMysticArcanumKey);
const MYSTIC_ARCANUM_MARK_KEYS: ReadonlySet<string> = new Set(PC_MYSTIC_ARCANUM_KEYS.map(key => pcSpellKey(key)));

/** Whether a parsed `pcSpellMarks` entry carries one of the four Mystic Arcanum choice keys. */
export const isPcMysticArcanumChoiceMark = (choice: string): boolean => MYSTIC_ARCANUM_MARK_KEYS.has(choice);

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
  return prefix + [line, basis === "classLevel" ? "c" : basis === "slotLevel" ? "s" : "p", level, choice ? pcSpellKey(choice) : "",
    branch ? pcSpellKey("branch." + branch.groupId, branch.alternativeId) : "", id].join(".");
}

export function pcSpellMarks(origin: PcOrigin | undefined) {
  return (origin?.applied ?? []).flatMap(mark => {
    const prefix = mark.startsWith(CLASS_MARK) ? CLASS_MARK : PC_SPELL_MARK;
    if (!mark.startsWith(prefix)) return [];
    const [line, basis, gate, choice, branch, ...parts] = mark.slice(prefix.length).split(".");
    return [{ mark, line, classLevel: basis === "c", slotLevel: basis === "s", level: Number(gate), choice, branch, id: parts.join(".") as PcSpellId }];
  });
}

/** An independent copy on the very same list never answers the school question. */
export function pcBookChoiceOwns(
  marks: ReturnType<typeof pcSpellMarks>, sources: readonly PcSpellSource[], choice: string, spellId: number,
): boolean {
  const key = pcSpellKey(choice);
  return marks.some(mark => mark.line === "book" && mark.choice === key
    && sources.some(source => source.spells.some(spell => spell.id === mark.id && spell.spellId === spellId)));
}

export function pcFixedSpell(entry: PcClass, spell: PcSpell): boolean {
  return pcSpellMarks(entry.origin).some(mark => mark.id === spell.id && mark.line === "fixed"
    && classCasting(entry).fixed?.unlocks.some(row => row.level === mark.level && row.spellLevel === spell.level));
}

/**
 * Which of a class's allowances a spell on its own source takes: a cantrip, a known or prepared spell, or neither.
 * A cantrip or learned spell that another option granted, or the class itself without a choice (Mending), is extra.
 * What a known caster picks through its class's own choice (the 2014 Bard's Magical Secrets) is one of its spells
 * known, even as a cantrip. A spell without a mark, as in a view whose owner is hidden, counts. Callers still leave
 * out the always prepared and slotless spells that take no known or prepared place.
 */
export function pcSpellPlaces(build: PcBuild, entry: PcClass): (spell: PcSpell) => "cantrip" | "spell" | undefined {
  const inactive = inactiveMysticSpells(build, entry);
  const knows = classCasting(entry).knowsSpells === true;
  const own = pcSpellMarks(entry.origin);
  const awards = new Set(knows ? own.filter(mark => mark.choice).map(mark => mark.id) : []);
  const others = [
    ...build.classes.flatMap(other => [other.id === entry.id ? undefined : other.origin, other.subclass]),
    build.species, build.background, ...build.features.map(feature => feature.source),
  ];
  const extra = new Set([...own.filter(mark => !mark.choice), ...others.flatMap(pcSpellMarks)]
    .filter(mark => mark.mark.startsWith(PC_SPELL_MARK)).map(mark => mark.id));
  return spell => {
    if (isToolCantrip(spell.id)) return undefined;
    if (inactive.has(spell.id)) return undefined;
    if (awards.has(spell.id)) return "spell";
    if (extra.has(spell.id) && (spell.level === 0 || spell.availability === "learned")) return undefined;
    return spell.level === 0 ? "cantrip" : "spell";
  };
}

/**
 * The places a known caster's reached class choices still hold while unanswered: the class table counts those
 * picks among its spells known, so they are not offered as ordinary ones, now or at a later level.
 */
export function pcOpenSpellAwards(entry: PcClass, option: Pick<PcCatalogOptionDetail, "choices"> | undefined): number {
  if (!option || !classCasting(entry).knowsSpells) return 0;
  return option.choices.reduce((open, choice) => {
    if (choice.kind !== "spell" || choice.filter.known || choice.branch || isPcBookChoice(choice) || (choice.level ?? 1) > entry.level) return open;
    const mode = choice.mode ?? /-(innate|prepared)-/.exec(choice.key)?.[1];
    if (mode === "innate" || mode === "prepared" || choice.key.includes("-expanded-")) return open;
    const answered = entry.origin.choices?.find(answer => answer.key === choice.key)?.selections.length ?? 0;
    return open + Math.max(0, choice.count - answered);
  }, 0);
}

/** A retained row keeps its allowance across refreshes. A shared bucket outlives any one row. */
export function pcSpellAllowanceId(owner: PcOriginRef, source: PcOrigin, id: PcSpellId, terms: PcSpellAllowance): PcManualPoolId {
  const key = pcSpellKey(owner, source.catalogId, terms.per, terms.per === "group" ? terms.bucketId : id);
  return `${PC_SPELL_POOL}limited-${key}` as PcManualPoolId;
}

export function pcSpellPool(owner: PcOriginRef, source: PcOrigin, spell: PcSpell, line: string, grant?: Grant, single?: boolean): PcPoolDefinition | undefined {
  const terms = grant?.spellGrant?.terms;
  if (terms?.kind === "limited") {
    const { capacity } = terms;
    const scaling: PcPoolDefinition["scaling"] = capacity.kind === "fixed" ? { kind: "fixed", amount: capacity.uses }
      : capacity.kind === "proficiency" ? { kind: "formula", by: "proficiency", factor: 1 }
      : { kind: "formula", by: "characterLevel", factor: 0, ability: capacity.ability, minimum: 1 };
    const recovery: PcPoolDefinition["recovery"] = [{ on: "long", kind: "all" }];
    if (terms.recovery === "short") recovery.unshift({ on: "short", kind: "all" });
    return {
      id: pcSpellAllowanceId(owner, source, spell.id, terms), source, label: terms.per === "group" && !single ? source.name : spell.name,
      capacity: 0, scaling, recovery,
    };
  }
  const daily = grant?.spellGrant?.daily;
  if (grant && !daily) return undefined;
  const scope = grant ? daily!.per : "fixed";
  const list = grant && pcSharedDailyListKey(grant);
  const key = pcSpellKey(owner, source.catalogId, scope, list ?? [grant?.spellGrant?.groupId, line, spell.spellId ?? spell.name]);
  return {
    id: `${PC_SPELL_POOL}${scope}-${key}` as PcManualPoolId, source,
    label: list ? source.name : spell.name, capacity: daily?.uses ?? 1,
    recovery: [...(daily?.recovery === "short" ? [{ on: "short", kind: "all" } as const] : []), { on: "long", kind: "all" }],
  };
}

/**
 * A list's counter is stored under its source's name. Where one source has several (a species with two daily spells), and
 * where the source is a subclass, whose name says nothing of what it pays for, each also names its spells. Told from the
 * held spells, so the stored counter and its spent uses stay as they are.
 */
export function pcWithSpellPoolNames<T extends Pick<PcPoolDefinition, "label" | "source"> & { id: PcPoolId }>(pools: T[], build: Pick<PcBuild, "spellSources" | "classes">): T[] {
  const lists = pools.filter(pool => pool.id.startsWith(PC_SPELL_POOL));
  const subclasses = new Set(build.classes.flatMap(({ subclass }) => subclass?.catalogId ?? []));
  return pools.map(pool => {
    const ofSubclass = pool.source.catalogId !== undefined && subclasses.has(pool.source.catalogId) && pool.label === pool.source.name;
    if (!lists.includes(pool) || !ofSubclass && lists.filter(entry => entry.label === pool.label).length < 2) return pool;
    const spells = new Set(build.spellSources.flatMap(source => source.spells.filter(spell => spell.freeUsePoolId === pool.id).map(spell => spell.name)));
    spells.delete(pool.label);
    return spells.size > 0 ? { ...pool, label: `${pool.label}: ${[...spells].join(", ")}` } : pool;
  });
}

/** An older option's Ki is paid from the Focus Points of a Monk that has those instead. */
export const paysFor = (key: string | undefined, cost: string) => key === cost || (cost === "ki-points" && key === "focus-points");

/** The counter that pays a feature's printed price: the linked one of its class, which several classes can fill together, or a manual one when no other is linked.
 * The entry with the species' own text holds no links: the species gave its counters itself. Without a counter the feature cannot be used. It never becomes free. */
export function linkedPayer(
  { build, calculated }: { build: PcBuild; calculated: Pick<PcSheet["calculated"], "pools"> }, { poolIds, classId, source: { catalogId } }: Pick<PcFeature, "poolIds" | "classId" | "source">, cost: string,
): PcPoolView | undefined {
  const ofSpecies = catalogId !== undefined && catalogId === build.species?.catalogId;
  const linked = build.pools.filter(pool => (poolIds?.includes(pool.id) || (ofSpecies && pool.source.catalogId === catalogId)) && paysFor(pool.resourceKey, cost));
  const own = linked.filter(pool => pool.scaling && poolIsOf(pool.scaling, classId));
  const [payer, second] = own.length ? own : linked;
  return payer && !second && (own.length || !payer.scaling) ? calculated.pools.find(view => view.id === payer.id) : undefined;
}

/** These costs all draw from the acquired class itself. A detached or ambiguous tracker cannot pay. */
export function pcSpellResourcePool(build: PcBuild, binding: Extract<PcSpellBinding, { kind: "resource" }>) {
  const entry = build.classes.find(candidate => candidate.id === binding.classId);
  if (entry?.origin.catalogId === undefined) return undefined;
  const matches = build.pools.filter(pool => paysFor(pool.resourceKey, binding.resourceKey)
    && pool.scaling?.classId === entry.id && pool.source.catalogId === entry.origin.catalogId);
  return matches.length === 1 ? matches[0] : undefined;
}

/** Index only active package marks. Class awards and book picks never authorize a binding. */
export function pcSpellRights(build: PcBuild) {
  const dormant = pcMonk(build)?.dormant;
  const total = Math.max(1, build.classes.reduce((sum, entry) => sum + entry.level, 0));
  const active = new Map<PcSpellId, {
    ref: PcOriginRef; origin: PcOrigin; classId?: PcClassId; picks?: PcFeatureChoice["selections"];
  }>();
  function index(ref: PcOriginRef, origin: PcOrigin, classId?: PcClassId, answers = origin.choices ?? []) {
    if (origin.catalogId === undefined) return;
    const entry = build.classes.find(candidate => candidate.id === classId);
    if (classId && !entry) return;
    for (const mark of pcSpellMarks(origin)) {
      if (mark.line === "book" || !mark.mark.startsWith(PC_SPELL_MARK)) continue;
      const level = mark.slotLevel ? pcSlotRank(build.classes) : mark.classLevel ? entry?.level : total;
      if (level === undefined || !(mark.level <= level)) continue;
      if (mark.branch && !answers.some(answer => pcSpellKey(answer.key, answer.selections[0]?.key) === mark.branch)) continue;
      const picks = mark.choice ? answers.find(answer => pcSpellKey(answer.key) === mark.choice)?.selections : undefined;
      if (mark.choice && !picks) continue;
      active.set(mark.id, { ref, origin, classId, picks });
    }
  }
  for (const entry of build.classes) {
    index(`class:${entry.id}`, entry.origin, entry.id);
    if (entry.subclass) index(`subclass:${entry.id}`, entry.subclass, entry.id);
  }
  if (build.species) index("species", build.species);
  if (build.background) index("background", build.background);
  for (const feature of build.features) index(`feature:${feature.id}`, feature.source, feature.classId, feature.choices);

  return (source: PcSpellSource, spell: PcSpell, binding: PcSpellBinding): PcSpellView["rights"] => {
    if (source.featureId && dormant?.has(source.featureId)) return;
    const owner = active.get(spell.id);
    if (!owner || (owner.picks && (spell.spellId === undefined || !owner.picks.some(pick => pick.spellId === spell.spellId)))) return undefined;
    if (source.classId ? source.classId !== owner.classId : source.origin.catalogId !== owner.origin.catalogId) return undefined;
    if (source.featureId && owner.ref !== `feature:${source.featureId}`) return undefined;
    const withSlot = (binding.kind === "limited" || binding.kind === "atWill") && binding.withSlot;
    const ritual = binding.kind === "ritual" || (binding.kind === "chain" && !binding.noRitual) || (withSlot && spell.ritual === true);
    const rights = { withSlot, ritual, atWill: binding.kind === "chain" || binding.kind === "atWill" };
    if (binding.kind === "resource" && binding.classId === owner.classId) {
      const pool = pcSpellResourcePool(build, binding);
      if (pool) return { ...rights, poolId: pool.id };
    }
    if (binding.kind === "limited" && binding.poolId === pcSpellAllowanceId(owner.ref, owner.origin, spell.id, binding)
      && build.pools.some(pool => pool.id === binding.poolId && pool.source.catalogId === owner.origin.catalogId)) {
      return { ...rights, poolId: binding.poolId };
    }
    // The use keeps the pool it had while it was a free one, so only the server's own row says which that is.
    if (binding.kind === "pactSlot" && binding.poolId === spell.freeUsePoolId && binding.poolId.startsWith(PC_SPELL_POOL)
      && build.pools.some(pool => pool.id === binding.poolId && pool.source.catalogId === owner.origin.catalogId)) {
      return { ...rights, poolId: binding.poolId };
    }
    return rights;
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
 * class has fewer levels than before, each surviving class spell source whose own limit falls below the spells it
 * counts as prepared gives back its newest preparations until it meets the limit. The source's limit may fall with its
 * own class's level or with an ability increase another class's lost level gave. Newest is latest in `prepared`, the
 * stored order a preparation is appended in. The spells stay in the book. A feature source, an always-prepared or
 * other uncounted spell, a known caster's list and a limit that did not fall are never touched. `before` is read only
 * when a class lost a level. Change plans and the final write use this; reads, refreshes and score edits alone do not.
 */
export function pcExcessPreparations(before: { build: PcBuild; calculated: () => Pick<PcCalculatedSheet, "spellPreparation"> },
  after: PcPreparationState, prepared: readonly PcSpellId[]): PcSpellId[] {
  const lowered = before.build.classes.some(was => was.level > (after.build.classes.find(entry => entry.id === was.id)?.level ?? 0));
  if (!lowered) return [];
  const limits = before.calculated().spellPreparation;
  return after.calculated.spellPreparation.flatMap(({ sourceId, limit, count, known }) => {
    const source = after.build.spellSources.find(entry => entry.id === sourceId);
    const was = limits.find(entry => entry.sourceId === sourceId)?.limit;
    if (!source || source.featureId !== undefined || source.classId === undefined
      || known || limit === undefined || was === undefined || limit >= was || count <= limit) return [];
    const counted = new Set(after.calculated.spells.filter(spell => spell.sourceId === sourceId && spell.level > 0
      && spell.prepared && spell.availability === "preparable").map(spell => spell.id));
    return prepared.filter(id => counted.has(id)).slice(limit - count);
  });
}
