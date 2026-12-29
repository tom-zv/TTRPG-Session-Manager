import type { PcCatalogOptionDetail, PcCatalogResource } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireEntity, PcAcquireLine, PcBuild, PcClass, PcFeatureChoice, PcFeatureId, PcManualPoolId, PcPoolDefinition, PcSpell, PcSpellId, PcSpellSourceId, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { isPcBookChoice, pcSpellMark } from "../pcSpellGrants.js";
import { pcEffectMark, pcOptionResource, pcRestingPools, pcWalkingMark } from "../pcSheet.js";
import { pcHeldIdentity } from "../pcTraining.js";
import { pcWithFeatSpellSlot } from "../pcFeatSpellSlot.js";
import {
  CLASS_KINDS, followsOneClass, isPcBuildOriginRef, pcHoldsClassSpells, isPcOriginKind, ownerFeature, owningClass, PC_KIND_CATEGORY, type PcAcquireContext, pcAcquireOwner,
  pcCatalogOrigin, pcCatalogParagraphs, pcGrantClassId, pcOriginAt, pcPickedLine, pcPickIsFeature, pcWithoutOriginAnswers, replaceWhere, same, selectionsOf, storedAnswers,
  updateOwnerOrigin,
} from "./origins.js";
import {
  bindSpell, castingAbility, castsWithClass, grantedSpell, dragonmarkAbility, ownSource, pcClassSpellSources, pcDetachScionList, pcSlotFeats,
  pcGivenBranch, pcRetireChangedScionPick, pcScionReplacementList, selectedCastingChoice, spellLine, withRules,
} from "./casting.js";
import { pcChoiceDefinition, selectedBranches } from "./branches.js";
import { clampScore, pcAbilityAward, pcAbilityIssue } from "./scores.js";
import { resolveAcquirePlan } from "./plan.js";
import { fixedLineKey, isPcCappedMarkOf, PC_AWARD_MARK, PC_RANK_MARK, pcCappedMark, pcGrantMark, pcPickedSpeedMark, pcTrainingMark, pcHasBranchEffects, pcWithBranchEffects, pcWithOptionMarks, pcWithOwnershipMarks } from "./marks.js";
import { pcPlainMark } from "../pcBranchMarks.js";
import { pcReconcileTraits, recordTrait } from "./traits.js";
import { isPoolOf, joinSharedPools, linkCosts, pcManualClassPool, pcWithFeatureMarks, withoutLostPoolLinks } from "./pools.js";
import { pcResourceGrant, pcSpeciesLineageIds, speciesLineage } from "./lineage.js";
import { pcDisplacedBranchKeys, pcWithLineageReplacement } from "./replacements.js";
import { pcReconcileSpellGrants } from "./grants.js";
import { withoutReplacedClassFeatures } from "./refresh.js";

// ─── Applying lines ───────────────────────────────────────────────────────────

/** The catalog data a plan line names but does not hold. */
export interface PcAcquireData {
  /** The server records who awarded the actual copy, never a preview's temporary ID. */
  recordAwards?: boolean;
  options: ReadonlyMap<number, PcCatalogOptionDetail>;
  /** By line key. */
  spells: ReadonlyMap<string, Omit<PcSpell, "id" | "availability">>;
  newId: (prefix: "feature" | "pool" | "source" | "spell") => string;
  /**
   * The build the save starts from, when known (the server's stored build, the preview's saved one). A species it held
   * replays its lineage answer only when the chain changed (14b-R9), and records a declined increase the lineage
   * replaces as zero points (14b-R7). Without it, every lineage answer applies and a species is judged new.
   */
  stored?: PcBuild | null;
}

/** The build without this mark, wherever it is held. */
function pcWithoutMark(build: PcBuild, mark: string): PcBuild {
  const refs: PcOriginRef[] = ["species", "background", ...build.classes.flatMap(entry => [`class:${entry.id}`, `subclass:${entry.id}`] as PcOriginRef[]),
    ...build.features.map(feature => `feature:${feature.id}` as PcOriginRef)];
  return refs.reduce((held, ref) => pcOriginAt(held, ref)?.applied?.includes(mark)
    ? updateOwnerOrigin(held, ref, origin => ({ ...origin, applied: origin.applied?.filter(entry => entry !== mark) })) : held, build);
}

/**
 * Applies confirmed plan lines in plan order. The caller has checked the keys and loaded `data` for them. `prior`: the
 * plan's training lines the owner does not own (`pcUnownedLines`), recorded as `prior.` marks.
 */
export function applyAcquireLines(
  option: PcCatalogOptionDetail, context: PcAcquireContext & { entity: PcAcquireEntity }, lines: readonly PcAcquireLine[], data: PcAcquireData,
  prior: readonly PcAcquireLine[] = [],
): { build: PcBuild; entity: PcAcquireEntity } {
  let { build, entity } = context;
  const classId = owningClass(option, context)?.id;
  const classEntry = () => build.classes.find(entry => entry.id === classId);
  const editClass = (update: (entry: PcClass) => PcClass) => {
    build = { ...build, classes: replaceWhere(build.classes, entry => entry.id === classId, update) };
  };
  let owner = pcAcquireOwner(option, context);
  // A held feature added with its own class records the class it follows, so its costs link that class's pools (13-F001),
  // its maximum HP counts that class's levels and its spells wait on that class's level. With two holding its parent and
  // none named, spells alone name none.
  const held = ownerFeature(build, owner);
  const namedOrOnly = context.classId !== undefined || build.classes.filter(entry =>
    entry.origin.catalogId === option.parent?.id || entry.subclass?.catalogId === option.parent?.id).length === 1;
  if (held && held.classId === undefined && classId !== undefined
    && (followsOneClass(option) || (pcHoldsClassSpells(option) && namedOrOnly))) {
    build = { ...build, features: replaceWhere(build.features, feature => feature.id === held.id, feature => ({ ...feature, classId })) };
  }
  const selections = context.selections ?? ownerFeature(build, owner)?.choices ?? [];
  const selected = selectedBranches(option, context);
  const castingChoice = selectedCastingChoice(option, selected);
  const spellAnswers = [...selections, ...storedAnswers(option, context)];

  // Preview and direct callers also apply a subset of the plan. Never apply half a linked award.
  if (selections.some(answer => pcAbilityAward(option, answer.key)) && lines.some(line => line.kind === "abilityIncrease" || line.kind === "save")) {
    const plan = resolveAcquirePlan(option, context);
    if (pcAbilityIssue(option, selections, plan.lines, new Set(lines.map(line => line.key)), entity.abilityScores)) return { build, entity };
  }

  const ensureSource = (): PcSpellSourceId => {
    const entry = classEntry();
    const withClass = castsWithClass(option, entry);
    const [existing] = withClass ? pcClassSpellSources(build, entry) : build.spellSources.filter(ownSource(option, owner));
    if (existing) {
      if (withClass && existing.classId === undefined) {
        build = { ...build, spellSources: replaceWhere(build.spellSources, source => source === existing, source => ({ ...source, classId })) };
      }
      return existing.id;
    }
    const reuse = owner && data.stored && data.spells.size ? pcScionReplacementList(build, data.stored, owner, option) : undefined;
    if (reuse) {
      const featureId = ownerFeature(build, owner)?.id;
      build = { ...build, spellSources: replaceWhere(build.spellSources, source => source === reuse,
        source => ({ ...source, featureId, origin: pcCatalogOrigin(option) })) };
      return reuse.id;
    }
    const id = data.newId("source") as PcSpellSourceId;
    const ability = withClass ? undefined : castingAbility(option, spellAnswers, castingChoice)
      // A feat with a slot for another feat's spells casts with that feat's ability.
      ?? (option.metadata.featSpellSlot ? dragonmarkAbility({ ...context, build }) : undefined);
    const featureId = withClass ? undefined : ownerFeature(build, owner)?.id;
    // Class features and school awards use the class's source. The class's marks and answers
    // stay on the class alone: a copy here would be read past the class's redaction (10cut-A2).
    const origin = withClass && (!isPcOriginKind(option.kind) || option.choices.some(isPcBookChoice))
      ? { ...entry.origin, applied: undefined, choices: undefined } : pcCatalogOrigin(option);
    build = { ...build, spellSources: [...build.spellSources, {
      id, origin, ...(withClass ? { classId } : {}), ...(featureId ? { featureId } : {}), ...(ability ? { ability } : {}), spells: [],
    }] };
    return id;
  };

  /** The held feature a class resource belongs to, by its name: Rages to Rage. */
  const granted = new Set(option.references.map(reference => reference.option.id));
  const namesake = ({ label }: PcCatalogResource) => build.features.find(({ classId: follows, source: { catalogId, name } }) => catalogId !== undefined
    && follows === classId && granted.has(catalogId) && (same(name, label) || same(`${name}s`, label)));

  const rankMarks: string[] = [];
  for (const { key, apply, alreadyPresent } of lines) {
    if (!apply || alreadyPresent) continue;
    switch (apply.kind) {
      case "hitDie":
        editClass(entry => ({ ...entry, hitDie: apply.hitDie }));
        break;
      case "classRules":
        editClass(entry => withRules(entry, apply.block, apply.spellcasting, option.metadata));
        break;
      case "save":
        // A half rank set by hand comes back when the grant goes (15-R9).
        if (build.saves[apply.ability]?.rank === "half") rankMarks.push(`${PC_RANK_MARK}save:${apply.ability}=half`);
        build = { ...build, saves: { ...build.saves, [apply.ability]: { ...build.saves[apply.ability], rank: "proficient" } } };
        break;
      case "skill": {
        // Expertise needs the proficiency: one the confirmed lines left out is not raised.
        const rank = build.skills[apply.skill]?.rank;
        if (apply.rank === "expertise" && rank !== "proficient" && rank !== "expertise") break;
        // A half rank set by hand comes back when the proficiency goes (15-R11). An Expertise line raises no baseline.
        if (!apply.rank && rank === "half") rankMarks.push(`${PC_RANK_MARK}skill:${apply.skill}=half`);
        build = { ...build, skills: { ...build.skills, [apply.skill]: { ...build.skills[apply.skill], rank: apply.rank ?? "proficient" } } };
        break;
      }
      case "training": {
        const identity = pcHeldIdentity(apply.list, apply.value);
        const held = build.training[apply.list].find(known => pcHeldIdentity(apply.list, known) === identity);
        if (apply.rank === "expertise") {
          // Expertise needs the proficiency: a tool the confirmed lines left out is not raised.
          if (apply.list !== "tools" || held === undefined || (build.toolExpertise ?? []).some(known => pcHeldIdentity("tools", known) === identity)) break;
          build = { ...build, toolExpertise: [...build.toolExpertise ?? [], held] };
        } else if (held === undefined) {
          build = { ...build, training: { ...build.training, [apply.list]: [...build.training[apply.list], apply.value] } };
        }
        break;
      }
      case "speed":
        if ("relativeTo" in apply) {
          // One mark per mode on its owner; the stat block keeps its own value, which wins over the derived one.
          const mark = pcWalkingMark(apply);
          const mode = pcEffectMark("walking", apply.mode);
          if (owner) build = updateOwnerOrigin(build, owner, origin => ({ ...origin, applied: [
            ...(origin.applied ?? []).filter(entry => pcPlainMark(entry) !== mode && !entry.startsWith(`${mode}/`)), mark,
          ] }));
          break;
        }
        if (apply.branch) {
          if (owner) build = recordTrait(build, owner, entity, { ...apply, branch: apply.branch });
          break;
        }
        entity = { ...entity, speeds: { ...entity.speeds, [apply.mode]: apply.distance } };
        if (owner && apply.mode === "walk" && (option.kind === "species" || option.kind === "lineage")) {
          const mark = `speed.walk.${apply.distance}`;
          build = updateOwnerOrigin(build, owner, origin => {
            const kept = (origin.applied ?? []).filter(entry => !entry.startsWith("speed.walk."));
            return { ...origin, applied: [...kept, mark] };
          });
        } else if (owner && apply.mode !== "walk" && ownerFeature(build, owner)?.from?.ref.startsWith("feature:")) {
          const mark = pcPickedSpeedMark(apply.mode, apply.distance);
          build = updateOwnerOrigin(build, owner, origin => ({ ...origin, applied: [...(origin.applied ?? []).filter(entry => entry !== mark), mark] }));
        }
        break;
      case "defense":
      case "sense":
        if (owner) build = recordTrait(build, owner, entity, apply);
        break;
      case "abilityIncrease": {
        if (!owner) break;
        const score = entity.abilityScores[apply.ability];
        const raised = clampScore(score + apply.amount);
        entity = { ...entity, abilityScores: { ...entity.abilityScores, [apply.ability]: raised } };
        build = updateOwnerOrigin(build, owner, origin => ({ ...origin, applied: [
          ...(origin.applied ?? []).filter(mark => !isPcCappedMarkOf(mark, apply.mark)), apply.mark,
          // What it really gave, when its maximum or the 1 to 30 of a score cut it short: its release gives back only that.
          ...(apply.capped || raised - score !== apply.amount ? [pcCappedMark(apply.mark, raised - score)] : []),
        ] }));
        break;
      }
      case "feature": {
        const detail = data.options.get(apply.optionId);
        if (!detail) break;
        const pickPrefix = `${option.id}:feature:choice.`;
        // A feature left out takes the picks its choices made along with it.
        if (!owner && !isPcOriginKind(option.kind) && key.startsWith(pickPrefix)) break;
        const entry = classEntry();
        // Only a feature of the level just reached was surely gained at the character's current level.
        const gainedNow = apply.optionId === option.id
          || (entry !== undefined && apply.level === entry.level && (context.classLevel ?? entry.level) === entry.level);
        const id = data.newId("feature") as PcFeatureId;
        const isOwner = apply.optionId === option.id;
        const grantClass = isPcOriginKind(option.kind) ? classId : ownerFeature(build, owner)?.classId;
        const classSpells = pcHoldsClassSpells(detail);
        // Costs, counters and per-class-level HP follow one class, also on a feature acquired fresh (catalog-vitals 02-R1).
        const resourceClass = classSpells || followsOneClass(detail) ? (isOwner ? classId : grantClass) : undefined;
        const featureClassId = isOwner ? resourceClass : pcGrantClassId(option.kind, detail.kind, grantClass) ?? resourceClass;
        // A pick held as a feature names the choice it answers (10-r7).
        const choice = owner && pcPickIsFeature(option.kind, detail.kind) ? pcPickedLine(option.id, key, apply.optionId)?.choice : undefined;
        const walk = detail.kind === "lineage" ? detail.metadata.speeds?.walk : undefined;
        // A granted feature carries its own option's attunement limit from creation (15-R1): no request of its own needed.
        const source = pcWithFeatureMarks(walk !== undefined && entity.speeds.walk === walk
          ? { ...pcCatalogOrigin(detail), applied: [`speed.walk.${walk}`] }
          : pcCatalogOrigin(detail), detail);
        if (data.recordAwards && owner && !isOwner && !key.startsWith(pickPrefix)) {
          source.applied = [...source.applied ?? [], PC_AWARD_MARK + owner];
        }
        build = { ...build, features: [...build.features, {
          id, name: detail.name, source, category: PC_KIND_CATEGORY[detail.kind],
          ...(apply.level !== undefined ? { level: apply.level } : {}),
          ...(gainedNow && build.classes.length > 0 ? { acquiredAtLevel: context.characterLevel } : {}),
          ...(featureClassId !== undefined ? { classId: featureClassId } : {}),
          ...(choice && owner ? { from: { ref: owner, choice } } : {}),
          choices: isOwner ? selections : [], paragraphs: pcCatalogParagraphs(detail),
        }] };
        if (isOwner) owner = `feature:${id}`;
        // One that comes after its class's counter, as an update adds it, takes that counter all the same.
        const counters = isOwner || ownerFeature(build, owner) ? [] : (option.metadata.resources ?? []).filter(resource => namesake(resource)?.id === id)
          .flatMap(resource => build.pools.filter(pool => isPoolOf(pool, option, resource, classId)));
        if (counters.length > 0) {
          build = { ...build, features: replaceWhere(build.features, feature => feature.id === id, feature => ({ ...feature, poolIds: counters.map(pool => pool.id) })) };
        }
        break;
      }
      case "spellSource":
        ensureSource();
        break;
      case "spell": {
        const spell = data.spells.get(key);
        if (!spell) break;
        const sourceId = ensureSource();
        const source = build.spellSources.find(entry => entry.id === sourceId);
        const entry = classEntry();
        if (!owner || !source) break;
        const book = apply.spell.choice && isPcBookChoice(pcChoiceDefinition(option, apply.spell.choice));
        const line = book ? "book" : spellLine(key, apply.spell);
        const copy = { ...spell, id: data.newId("spell") as PcSpellId };
        const added: PcSpell = book ? { ...copy, availability: "preparable", inSpellbook: true } : grantedSpell(copy, apply.spell, source, entry);
        build = bindSpell(build, owner, option, added, line, apply.spell, entry);
        const basis = apply.spell.spellGrant?.levelBasis ?? (CLASS_KINDS.includes(option.kind) ? "classLevel" : "characterLevel");
        const mark = pcSpellMark(added.id, line, apply.spell.level, basis, apply.spell.choice, pcGivenBranch(option, owner, apply.spell.branch));
        build = updateOwnerOrigin(build, owner, origin => ({ ...origin, applied: [...origin.applied ?? [], mark] }));
        build = { ...build, spellSources: replaceWhere(build.spellSources, entry => entry.id === sourceId, entry => ({
          ...entry, ...(book || added.inSpellbook ? { ritualFromSpellbook: true } : {}), spells: [...entry.spells, added],
        })) };
        break;
      }
      case "pool": {
        const { resource } = apply;
        // Reuse the manual pool's id so every feature and spell still points to the restored counter, and the ID of one the
        // lineage set aside, for its spent uses.
        const manual = pcManualClassPool(build, option, resource);
        const grantId = option.kind === "species" ? pcResourceGrant(resource.key) : pcOptionResource(option.id, resource.key);
        const rested = pcRestingPools(build).find(entry => entry.grantId === grantId && !build.pools.some(pool => pool.id === entry.poolId));
        if (rested) build = pcWithoutMark(build, rested.mark);
        const id = manual?.id ?? rested?.poolId as PcManualPoolId | undefined ?? data.newId("pool") as PcManualPoolId;
        const restored: PcPoolDefinition = {
          id, label: resource.label, capacity: 0, scaling: { ...resource.capacity, ...(classId ? { classId } : {}) },
          source: pcCatalogOrigin(option), resourceKey: resource.key, recovery: resource.recovery,
        };
        build = { ...build, pools: manual ? build.pools.map(pool => pool === manual ? restored : pool) : [...build.pools, restored] };
        const feature = ownerFeature(build, owner) ?? namesake(resource);
        build = { ...build, features: replaceWhere(build.features, candidate => candidate === feature && !candidate.poolIds?.includes(id),
          candidate => ({ ...candidate, poolIds: [...candidate.poolIds ?? [], id] })) };
      }
    }
  }
  // Ownership marks: fixed grants the option gave itself (`grant.`), the lines it does not own (`prior.`, `pcUnownedLines`),
  // and no `prior.` mark on a line applied now.
  const appliedLines = lines.filter(line => line.apply && !line.alreadyPresent);
  const applied = new Set(appliedLines.map(line => line.key));
  const marks = [...option.metadata.proficiencies ?? [], ...option.metadata.startingProficiencies ?? [], ...option.metadata.multiclassProficiencies ?? []]
    .flatMap(entry => entry.grantId && applied.has(fixedLineKey(option, entry)) ? [pcGrantMark({ ...entry, grantId: entry.grantId })] : []);
  marks.push(...rankMarks);
  if (owner && marks.length > 0) {
    build = updateOwnerOrigin(build, owner, origin => ({ ...origin, applied: [...new Set([...origin.applied ?? [], ...marks])] }));
  }
  if (owner) build = pcWithOwnershipMarks(build, owner, prior, appliedLines.filter(line => pcTrainingMark(line.apply) !== undefined || line.apply?.kind === "speed"));
  // The option's attunement limit and effects are its owner's while held (15, 08). An owner of another option is never
  // marked. Only a first link takes them from the catalog as it is now: an owner the stored build already held for this
  // option keeps what it accepted through an acquisition of other lines, and only an explicit refresh
  // (`refreshPcOrigin`) reconciles them, with its revision (08-R5). A speed line accepted here still sets its own mark.
  const heldBefore = owner !== undefined && data.stored != null && pcOriginAt(data.stored, owner)?.catalogId === option.id;
  if (owner && !heldBefore && pcOriginAt(build, owner)?.catalogId === option.id) {
    build = updateOwnerOrigin(build, owner, origin => pcWithOptionMarks(origin, option));
  }
  // The feats whose spells the option's slot pays for are read again at each acquisition of its lines.
  const { featSpellSlot } = option.metadata;
  if (owner && featSpellSlot && pcOriginAt(build, owner)?.catalogId === option.id) {
    const feats = pcSlotFeats(option, { ...context, build }).map(feat => feat.id);
    build = updateOwnerOrigin(build, owner, origin => pcWithFeatSpellSlot(origin, featSpellSlot.resourceKey, feats));
  }
  // An answer given here gives its alternative's effects, also on an owner held before.
  if (owner && pcHasBranchEffects(option)) {
    build = updateOwnerOrigin(build, owner, origin => pcWithBranchEffects(origin, option, spellAnswers));
  }
  // A casting ability answered after the option's own spell source was made (its spells added before the answer) reaches
  // that source, which had none: with or without lines, so the answer alone repairs it. An ability the source holds stays.
  const answered = castingChoice && selectionsOf(castingChoice, selections).length > 0;
  const ability = (answered || option.metadata.spellGroups?.length) && !castsWithClass(option, classEntry()) ? castingAbility(option, spellAnswers, castingChoice) : undefined;
  if (ability) {
    build = { ...build, spellSources: replaceWhere(build.spellSources, source => ownSource(option, owner)(source) && (source.ability === undefined || !!option.metadata.spellGroups?.length),
      source => ({ ...source, ability })) };
  }
  // A species taken with its lineage, or given one by its answer here, records what the lineage replaces (14b). Only a
  // species new to the stored build had its increases decided here, never offering the replaced ones (14b-R7). A held
  // species replays an unchanged chain without effect: only an explicit refresh reads the catalog's edits (14b-R9).
  const lineageKey = option.kind === "species" ? option.choices.find(choice => choice.kind === "lineage")?.key : undefined;
  if (lineageKey !== undefined && selections?.some(answer => answer.key === lineageKey)) {
    const held = data.stored?.species?.catalogId === option.id ? data.stored : undefined;
    const ids = pcSpeciesLineageIds(option, build, selections);
    const before = held ? pcSpeciesLineageIds(option, held) : undefined;
    const changed = !before || before.length !== ids.length || before.some((id, at) => id !== ids[at]);
    const lineage = speciesLineage(option, { build, selections, options: new Map([...context.options ?? [], ...data.options]) });
    const offered = !held && lines.some(line => line.apply?.kind === "abilityIncrease" && line.apply.mark.startsWith("fixed."));
    if (changed && lineage.known) ({ build, entity } = pcWithLineageReplacement({ build, entity }, option, lineage.details, offered));
  }
  if (owner && option.metadata.spellGroups?.length) {
    const displaced = pcDisplacedBranchKeys(option, selected);
    const keep = (answer: PcFeatureChoice) => !displaced.has(answer.key);
    if (isPcBuildOriginRef(owner)) build = pcWithoutOriginAnswers(build, owner, displaced);
    else build = { ...build, features: replaceWhere(build.features, feature => `feature:${feature.id}` === owner,
      feature => ({ ...feature, choices: feature.choices.filter(keep) })) };
  }
  if (owner && (option.metadata.spellGroups?.length || option.choices.some(isPcBookChoice))) {
    build = pcRetireChangedScionPick(build, owner, selected);
    build = pcReconcileSpellGrants(context.build, build, { ref: owner, option });
    build = pcDetachScionList(build, owner, option);
  }
  // A subclass linked by this save takes the place of class features the class gave before it. One held already keeps
  // what it has: only an update from the Compendium takes it, with its line in the review.
  if (option.kind === "subclass" && classId && data.stored && pcOriginAt(data.stored, `subclass:${classId}`)?.catalogId !== option.id) {
    build = withoutReplacedClassFeatures(build, classId, option);
  }
  return pcReconcileTraits(context.build, { build: linkCosts(context.build, joinSharedPools(withoutLostPoolLinks(context.build, build))), entity });
}
