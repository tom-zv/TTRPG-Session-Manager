import { localEffectCandidate, type EffectSourceKind } from "../../../DTO/effects/library.js";
import type { EffectContext, EffectSource } from "../../../DTO/effects/types.js";
import type { PcClass, PcClassId, PcFeatureId, PcOrigin, PcSheet, PcSpellId } from "../../../DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "../../encounters/dnd5e/entity.js";
import { pcOriginAt } from "../../encounters/dnd5e/pcAcquire.js";
import { classCasting } from "../../encounters/dnd5e/pcClassRules.js";
import { itemBonuses, itemBonusTotal } from "../../encounters/dnd5e/pcItemEffects.js";
import { pcSlotRank, pcSpellRights } from "../../encounters/dnd5e/pcSpellGrants.js";

export interface Casting {
  ability?: string;
  dc?: number;
}

/** Keys are installation-local. Null means conflicting grants, even if their DCs happen to agree. */
export interface ActorSources {
  grants: Map<string, Casting | null>;
  proficiency?: number;
}

function grant(actor: ActorSources, kind: EffectSourceKind, id: number | undefined, casting: Casting = {}) {
  if (id === undefined) return;
  const key = localEffectCandidate(kind, id);
  const previous = actor.grants.get(key);
  if (previous === undefined) actor.grants.set(key, casting);
  else if (previous && (previous.ability !== casting.ability || previous.dc !== casting.dc)) actor.grants.set(key, null);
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
  const actor: ActorSources = { grants: new Map(), proficiency: calculated.proficiency };
  const classes = new Map(build.classes.map(entry => [entry.id, entry]));
  const features = new Map(build.features.map(feature => [feature.id, feature]));
  const visibleClass = (id: PcClassId) => !catalogStates?.[`class:${id}`] || !!classes.get(id)?.origin.catalogId;
  const castingClasses = build.classes.filter(entry => visibleClass(entry.id)
    && (!catalogStates?.[`subclass:${entry.id}`] || entry.subclass?.catalogId !== undefined || !usesSubclassCasting(entry)));
  const classAbilities = new Map(castingClasses.map(entry => [entry.id, classCasting(entry).ability]));
  const visibleFeature = (id: PcFeatureId) => {
    const feature = features.get(id);
    return feature?.source.catalogId !== undefined && (!feature.classId || visibleClass(feature.classId))
      && (!feature.from || pcOriginAt(build, feature.from.ref)?.catalogId !== undefined);
  };
  const visibleSources = build.spellSources.filter(source =>
    (!catalogStates?.[`spellSource:${source.id}`] || source.origin.catalogId !== undefined)
    && (!source.featureId || visibleFeature(source.featureId)) && (!source.classId || classAbilities.has(source.classId)));
  const rights = pcSpellRights(build);
  for (const spell of calculated.spells) {
    if (!spell.eligible || !spell.prepared || spell.spellId === undefined || hiddenGrants.has(spell.id)) continue;
    const source = visibleSources.find(entry => entry.id === spell.sourceId);
    if (!source) continue;
    if (spell.binding) {
      const allowed = rights(source, spell, spell.binding);
      // Require a casting method, regardless of remaining uses or slots.
      if (!allowed) continue;
      if (!allowed.poolId && !allowed.atWill && !allowed.ritual
        && !(allowed.withSlot && spell.level > 0 && spell.level <= pcSlotRank(castingClasses))) continue;
    }
    grant(actor, "spell", spell.spellId, { ability: spell.ability, dc: spell.dc });
  }

  const bonus = itemBonusTotal(itemBonuses(calculated.itemModifiers, "spellDc"));
  function acquire(origin: PcOrigin, classId?: PcClassId, featureId?: PcFeatureId, choices = origin.choices) {
    if (origin.catalogId === undefined) return;
    const classAbility = classId ? classAbilities.get(classId) : undefined;
    const direct = visibleSources.filter(source => featureId ? source.featureId === featureId
      : source.origin.catalogId === origin.catalogId);
    const sources = direct.length || !classId ? direct : visibleSources.filter(source =>
      source.classId === classId && !source.featureId);
    const castings = sources.length ? sources : [undefined];
    for (const source of castings) {
      const ability = source?.ability ?? classAbility;
      const dc = source?.dcOverride ?? (ability && 8 + calculated.proficiency + calculated.abilities[ability].modifier + bonus);
      grant(actor, "option", origin.catalogId, { ability, dc });
      for (const choice of choices ?? []) {
        for (const pick of choice.selections) grant(actor, "option", pick.catalogId, { ability, dc });
      }
    }
  }
  for (const entry of build.classes) {
    if (!visibleClass(entry.id)) continue;
    acquire(entry.origin, entry.id);
    if (entry.subclass) acquire(entry.subclass, entry.id);
  }
  if (build.species) acquire(build.species);
  if (build.background) acquire(build.background);
  for (const feature of build.features) {
    if (visibleFeature(feature.id)) acquire(feature.source, feature.classId, feature.id, feature.choices);
  }

  // The calculated sheet already applied per-effect carried/equipped/attuned requirements.
  // For items without structured effects use the same default requirement.
  const active = new Set([...calculated.itemModifiers, ...calculated.itemSpells].map(item => item.rowId));
  const abilities = new Set([...classAbilities.values(),
    ...visibleSources.map(source => source.ability)].filter(ability => ability !== undefined));
  const [ability] = abilities;
  for (const row of inventory.items) {
    if (!row.item || row.itemId === undefined) continue;
    const attunement = row.rules?.requiresAttunement || (row.attunement && !row.attunement.optional);
    const enabled = row.rules?.effects?.length ? active.has(row.rowId) : attunement ? row.copy?.attuned : row.equipped;
    if (!enabled) continue;
    grant(actor, "item", row.itemId);
    const casting = calculated.itemSpells.find(item => item.rowId === row.rowId);
    if (!casting || abilities.size > 1) continue;
    // The item sheet normally chooses the highest modifier, which can include
    // a redacted class. Only use the single visible ability here.
    const dc = ability && 8 + calculated.proficiency + calculated.abilities[ability].modifier + bonus;
    for (const spell of casting.spells) grant(actor, "spell", spell.spellId, { ability, dc });
  }
  return actor;
}

export function monsterEffectSources(entity: DnD5eEntityDetails): ActorSources {
  const actor: ActorSources = { grants: new Map() };
  if (entity.role === "pc") return actor;
  grant(actor, "entity", entity.templateId);
  for (const block of entity.spellcasting ?? []) {
    for (const group of [...block.levels ?? [], ...block.frequencyGroups ?? []]) {
      for (const spell of group.spells) grant(actor, "spell", spell.spellId, { ability: block.ability, dc: block.saveDc });
    }
  }
  return actor;
}

export interface MatchedSource {
  source: EffectSource;
  kind: EffectSourceKind;
  casting: Casting;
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
