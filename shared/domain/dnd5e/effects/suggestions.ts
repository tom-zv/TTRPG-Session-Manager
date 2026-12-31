import { localEffectCandidate, type EffectSourceKind } from "../../../DTO/effects/library.js";
import type { EffectContext, EffectSource } from "../../../DTO/effects/types.js";
import type { PcClass, PcClassId, PcSheet, PcSpellId } from "../../../DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "../../encounters/dnd5e/entity.js";
import { pcPickAncestors, pcTrainingOwners, type PcTrainingOwner } from "../../encounters/dnd5e/pcAcquire/origins.js";
import { PC_AWARD_MARK } from "../../encounters/dnd5e/pcAcquire/marks.js";
import { classCasting } from "../../encounters/dnd5e/pcClassRules.js";
import { pcSpellItemBonuses } from "../../encounters/dnd5e/pcCastingItems.js";
import { pcSlotRank, pcSpellMarks, pcSpellRights } from "../../encounters/dnd5e/pcSpellGrants.js";

export interface Casting {
  ability?: string;
  dc?: number;
}

/** Null means conflicting grants, even if their DCs happen to agree. */
export interface ActorSources {
  /** What library effects can be linked to, by installation-local key. */
  grants: Map<string, Casting | null>;
  /** The spells it can cast, by ID. */
  spells: Map<number, Casting | null>;
  proficiency?: number;
}

function add<K>(held: Map<K, Casting | null>, key: K, casting: Casting) {
  const previous = held.get(key);
  if (previous === undefined) held.set(key, casting);
  else if (previous && (previous.ability !== casting.ability || previous.dc !== casting.dc)) held.set(key, null);
}

function grant(actor: ActorSources, kind: Exclude<EffectSourceKind, "spell">, id: number | undefined, casting: Casting = {}) {
  if (id !== undefined) add(actor.grants, localEffectCandidate(kind, id), casting);
}

// Mirror classCasting's rule selection. Redaction keeps the subclass snapshot
// (and the name used by legacy casters) even when its catalog link is gone.
function usesSubclassCasting(entry: PcClass): boolean {
  const { spellcasting, subclassSpellcasting } = entry.rules ?? {};
  if (spellcasting && spellcasting.progression !== "none") return false;
  if (subclassSpellcasting) return true;
  return !spellcasting && classCasting(entry).ability !== classCasting({ ...entry, subclass: undefined }).ability;
}

/** Only consume the scoped sheet projection. A hidden grant can still confer mechanical
 * casting rights on that sheet, so check its links again before suggesting it. */
export function pcEffectSources({ build, calculated, inventory, catalogStates }: Pick<PcSheet,
  "build" | "calculated" | "inventory" | "catalogStates">, hiddenGrants: ReadonlySet<PcSpellId> = new Set()): ActorSources {
  const actor: ActorSources = { grants: new Map(), spells: new Map(), proficiency: calculated.proficiency };
  const classes = new Map(build.classes.map(entry => [entry.id, entry]));
  const features = new Map(build.features.map(feature => [feature.id, feature]));
  const visibleClass = (id: PcClassId) => !catalogStates?.[`class:${id}`] || !!classes.get(id)?.origin.catalogId;
  const castingClasses = build.classes.filter(entry => visibleClass(entry.id)
    && (!catalogStates?.[`subclass:${entry.id}`] || entry.subclass?.catalogId !== undefined || !usesSubclassCasting(entry)));
  const classAbilities = new Map(castingClasses.map(entry => [entry.id, classCasting(entry).ability]));

  // A readable option may itself be an award of another feature. Follow local
  // copy references so an independent acquisition can still grant the same option.
  const owners = pcTrainingOwners(build);
  const byRef = new Map<string, PcTrainingOwner>(owners.map(owner => [owner.ref, owner]));
  const visibility = new Map<string, boolean>();
  function visibleOwner(ref: string): boolean {
    const cached = visibility.get(ref);
    if (cached !== undefined) return cached;
    const owner = byRef.get(ref);
    if (owner?.origin.catalogId === undefined || (owner.classId && !visibleClass(owner.classId))) return false;
    visibility.set(ref, false); // A cycle cannot establish ownership.
    const from = owner.featureId && features.get(owner.featureId)?.from;
    if (from && !visibleOwner(from.ref)) return false;
    for (const mark of owner.origin.applied ?? []) {
      if (mark.startsWith(PC_AWARD_MARK) && !visibleOwner(mark.slice(PC_AWARD_MARK.length))) return false;
    }
    visibility.set(ref, true);
    return true;
  }

  // A nested award can place a spell on a separate, still visible class list.
  const excluded = new Set(hiddenGrants);
  for (const { ref, origin } of owners) {
    if (visibleOwner(ref)) continue;
    for (const mark of pcSpellMarks(origin)) excluded.add(mark.id);
  }
  const visibleSources = build.spellSources.filter(source =>
    (!catalogStates?.[`spellSource:${source.id}`] || source.origin.catalogId !== undefined)
    && (!source.featureId || visibleOwner(`feature:${source.featureId}`)) && (!source.classId || classAbilities.has(source.classId)));
  const rights = pcSpellRights(build);
  for (const spell of calculated.spells) {
    if (!spell.eligible || !spell.prepared || spell.spellId === undefined || excluded.has(spell.id)) continue;
    const source = visibleSources.find(entry => entry.id === spell.sourceId);
    if (!source) continue;
    if (spell.binding) {
      const allowed = rights(source, spell, spell.binding);
      // Require a casting method, regardless of remaining uses or slots.
      if (!allowed) continue;
      if (!allowed.poolId && !allowed.atWill && !allowed.ritual
        && !(allowed.withSlot && spell.level > 0 && spell.level <= pcSlotRank(castingClasses))) continue;
    }
    add(actor.spells, spell.spellId, { ability: spell.ability, dc: spell.dc });
  }

  const heldPicks = new Set(build.features.flatMap(({ from, source }) => from && source.catalogId !== undefined ? [`${from.ref} ${from.choice} ${source.catalogId}`] : []));
  for (const { ref, origin, classId, featureId, selections } of owners) {
    if (!visibleOwner(ref)) continue;
    const feature = featureId && features.get(featureId);
    // A pick without a class of its own casts as the feature it was picked in did (Eldritch Adept's invocation).
    const casterId = classId ?? (feature && feature.from ? pcPickAncestors(build, feature).find(entry => entry.classId)?.classId : undefined);
    const classAbility = casterId ? classAbilities.get(casterId) : undefined;
    const direct = visibleSources.filter(source => featureId ? source.featureId === featureId
      : source.origin.catalogId === origin.catalogId);
    const sources = direct.length || !classId ? direct : visibleSources.filter(source =>
      source.classId === classId && !source.featureId);
    const castings = sources.length ? sources : [undefined];
    for (const source of castings) {
      const ability = source?.ability ?? classAbility;
      const owner = source?.classId ?? casterId;
      const { dc: bonus } = pcSpellItemBonuses(calculated.itemModifiers, owner ? classes.get(owner) : undefined);
      const dc = source?.dcOverride ?? (ability && 8 + calculated.proficiency + calculated.abilities[ability].modifier + bonus);
      grant(actor, "option", origin.catalogId, { ability, dc });
      for (const choice of selections) {
        // A pick held as its own feature grants its effect itself, with its own casting.
        for (const pick of choice.selections) if (!heldPicks.has(`${ref} ${choice.key} ${pick.catalogId}`)) grant(actor, "option", pick.catalogId, { ability, dc });
      }
    }
  }

  // The calculated sheet already applied per-effect carried/equipped/attuned requirements.
  // For items without structured effects use the same default requirement.
  const active = new Set([...calculated.itemModifiers.filter(item => item.featureId === undefined), ...calculated.itemSpells].map(item => item.rowId));
  const abilities = new Set([...classAbilities.values(),
    ...visibleSources.map(source => source.ability)].filter(ability => ability !== undefined));
  const ability = abilities.size === 1 ? [...abilities][0] : undefined;
  const unclear = new Set<number>();
  const { dc: bonus } = pcSpellItemBonuses(calculated.itemModifiers);
  for (const row of inventory.items) {
    if (!row.item || row.itemId === undefined) continue;
    const attunement = row.rules?.requiresAttunement || (row.attunement && !row.attunement.optional);
    const enabled = row.rules?.effects?.length ? active.has(row.rowId) : attunement ? row.copy?.attuned : row.equipped;
    if (!enabled) continue;
    grant(actor, "item", row.itemId);
    const casting = calculated.itemSpells.find(item => item.rowId === row.rowId);
    if (!casting) continue;
    // The item sheet normally chooses the highest modifier, which can include
    // a redacted class. Only use the single visible ability here.
    const dc = ability && 8 + calculated.proficiency + calculated.abilities[ability].modifier + bonus;
    for (const { spellId, saveDc } of casting.spells) {
      if (spellId === undefined) continue;
      if (saveDc === undefined && abilities.size > 1) {
        unclear.add(spellId);
        continue;
      }
      // A DC the item prints holds for every wearer, whatever they cast with.
      add(actor.spells, spellId, { ability, dc: saveDc ?? dc });
    }
  }
  // An item casts it with a DC that cannot be told, so no other grant's DC is certain either.
  for (const spellId of unclear) actor.spells.set(spellId, null);
  return actor;
}

export function monsterEffectSources(entity: DnD5eEntityDetails): ActorSources {
  const actor: ActorSources = { grants: new Map(), spells: new Map() };
  if (entity.role === "pc") return actor;
  // A creature that casts with two abilities gives an effect linked to it no DC that could be told.
  for (const block of entity.spellcasting?.length ? entity.spellcasting : [undefined]) {
    grant(actor, "entity", entity.templateId, { ability: block?.ability, dc: block?.saveDc });
  }
  for (const block of entity.spellcasting ?? []) {
    for (const group of [...block.levels ?? [], ...block.frequencyGroups ?? []]) {
      for (const { spellId } of group.spells) {
        if (spellId !== undefined) add(actor.spells, spellId, { ability: block.ability, dc: block.saveDc });
      }
    }
  }
  return actor;
}

export interface MatchedSource {
  source: EffectSource;
  kind: EffectSourceKind;
  casting: Casting;
}

/** What a spell's effect takes from whoever casts it. Conflicting castings leave the DC open, as no casting at all does. */
export function spellContext({ proficiency, spells }: ActorSources, spellId: number): EffectContext {
  const dc = spells.get(spellId)?.dc;
  return { proficiency, sourceDC: dc && dc > 0 ? dc : undefined };
}

/** A preset can link several options. Only a single consistent casting supplies a
 * source DC. A feature key is the exact linked option candidate, never a display name. */
export function effectContext(actor: ActorSources, matches: MatchedSource[]): EffectContext {
  const features = new Map<string, number>();
  for (const { kind, source, casting } of matches) {
    if (kind === "option" && casting.dc && casting.dc > 0) features.set(source.candidateId, casting.dc);
  }
  const first = matches[0]?.casting;
  const sourceDC = first?.dc && first.dc > 0 && matches.every(({ casting }) =>
    casting.ability === first.ability && casting.dc === first.dc) ? first.dc : undefined;
  return { proficiency: actor.proficiency, sourceDC, features };
}
