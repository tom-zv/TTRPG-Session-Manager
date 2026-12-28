import type { PcBuild, PcBuildSave, PcClass } from "shared/DTO/pcSheets/types.js";
import { EVIL_ALIGNMENTS, OTHER_ALIGNMENTS, needsOathApproval, oathAlignment, oathChoice } from "shared/domain/encounters/dnd5e/pcPaladin/oath.js";
import { PALADIN_OATHS, deathKnight, paladinOf } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { pcSubclassLenders, pcTakesSubclass } from "shared/domain/encounters/dnd5e/pcSubclasses.js";
import { ValidationError } from "src/api/HttpErrors.js";
import type { BuildResolver } from "./pcBuildResolver.js";

function refuse(message: string): never {
  throw new ValidationError("Invalid character build.", [{ path: "paladinOath", message }]);
}

const changedOath = (entry: PcClass, previous?: PcClass) =>
  entry.subclass?.catalogId !== previous?.subclass?.catalogId || !!entry.subclass !== !!previous?.subclass;

/** Even before an older character accepts an Update, new choices must meet the new option's requirements. */
async function priorPrinting(resolver: BuildResolver, stored: PcBuild | null, build: PcBuild) {
  for (const entry of build.classes) {
    const previous = stored?.classes.find(row => row.id === entry.id);
    if (!entry.origin.catalogId) continue;
    if (entry.origin.catalogId !== previous?.origin.catalogId && (await resolver.ownedDetail(entry.origin.catalogId))?.metadata.paladin === "deathKnight") return entry;
    if (!changedOath(entry, previous)) continue;
    const option = entry.subclass?.catalogId && await resolver.option(entry.subclass.catalogId);
    if ((option && option.metadata.paladin && option.origin === "imported") ||
      (previous?.subclass?.catalogId && needsOathApproval(await resolver.option(previous.subclass.catalogId)))) {
      const base = await resolver.ownedDetail(entry.origin.catalogId);
      if (base?.metadata.paladin !== "paladin" && base?.metadata.paladin !== "deathKnight") refuse("Update the Paladin class before choosing this oath.");
      return entry;
    }
  }
}

async function validateTrial(resolver: BuildResolver, entry: PcClass, id: number) {
  const replacement = await resolver.option(id);
  const base = entry.origin.catalogId;
  const rule = replacement?.metadata.paladin;
  if (!replacement?.parent || replacement.kind !== "subclass" || replacement.origin !== "imported" || !rule
    || !Object.hasOwn(PALADIN_OATHS, rule) || rule === "oathbreaker" || rule === "ebon" || base === undefined
    || !pcTakesSubclass(base, pcSubclassLenders((await resolver.ownedDetail(base))?.references), replacement.parent.id)) {
    refuse("Choose a visible Sacred Oath for this Paladin.");
  }
}

/** Decide against the locked, resolved class and the newly linked printing. A held oath needs no repeat approval. */
export async function resolvePaladinOath(
  resolver: BuildResolver, stored: PcBuild | null, build: PcBuild, save: PcBuildSave, currentAlignment: string, availableLevel: number,
): Promise<PcBuild> {
  const next = { ...build };
  delete next.paladinAtonement;
  const decision = save.paladinOath;
  const old = stored && paladinOf(stored);
  const entry = paladinOf(build)?.entry ?? await priorPrinting(resolver, stored, build);
  const previous = stored?.classes.find(row => row.id === entry?.id);
  const history = stored?.paladinAtonement;
  // Atonement follows the character. Undoing or rebuilding a class cannot erase a completed trial.
  if (history) next.paladinAtonement = entry ? { ...history, classId: entry.id } : history;
  const id = entry?.subclass?.catalogId;
  const changed = entry && changedOath(entry, previous);
  const option = changed && id !== undefined ? await resolver.option(id) : undefined;
  const newClass = entry && entry.origin.catalogId !== previous?.origin.catalogId;
  const hero = entry && (deathKnight(entry) || (entry.origin.catalogId && (newClass || changed)
    && (await resolver.ownedDetail(entry.origin.catalogId))?.metadata.paladin === "deathKnight"));
  if (entry && hero) {
    // Keep lifetime history without imposing a former Paladin's trial on the hero's fixed oath.
    if (!newClass && !changed && !decision) return next;
    // Previously saved loans leave with their level. Never strip the fixed oath on Undo.
    if (!newClass && !decision && !entry.subclass && entry.level < 3 && previous && previous.level >= 3 && previous.subclass?.catalogId) {
      const loan = await resolver.ownedDetail(previous.subclass.catalogId);
      if (loan?.parent && loan.parent.id !== entry.origin.catalogId) return next;
    }
    if (option?.origin !== "imported" || option.metadata.paladin !== "ebon" || option.parent?.id !== entry.origin.catalogId) {
      refuse("Death Knight requires the Oath of the Ebon Blade from creation.");
    }
    if (newClass && entry.level < 3 && availableLevel < 3 && (decision?.kind !== "earlyHero" || !decision.approved)) {
      refuse("Confirm DM permission to start a Death Knight below level 3.");
    }
    if (decision && (decision.kind !== "earlyHero" || !newClass)) refuse("Review the fixed Death Knight oath.");
    return next;
  }
  if (option?.metadata.paladin === "ebon") refuse("Choose the Death Knight printing to take this fixed oath.");
  const leaving = changed && (old?.oath === "oathbreaker" && old.entry.id === entry.id
    || !old?.oath && previous?.subclass?.catalogId && needsOathApproval(await resolver.option(previous.subclass.catalogId)));
  const problem = oathChoice(option, entry?.level);
  if (problem) refuse(problem);
  const alignment = oathAlignment(build.story.alignment ?? currentAlignment);
  if (decision && save.entity?.alignment !== undefined && oathAlignment(save.entity.alignment) !== alignment) {
    refuse("Choose the same alignment for the character and Story.");
  }
  if (decision?.kind === "cancelTrial") {
    if (!entry || !history?.trial || !needsOathApproval(option) || !decision.approved || !decision.mistaken) {
      refuse("Correct only a mistaken pending trial, with DM approval and the Oathbreaker choice.");
    }
    if (!EVIL_ALIGNMENTS.some(value => value === alignment)) refuse("Choose an evil alignment to return to Oathbreaker.");
    delete next.paladinAtonement;
  } else if (decision?.kind === "replaceTrial") {
    if (!entry || entry.level < 3 || entry.subclass || !history?.trial || entry.id !== history.classId || !decision.approved) {
      refuse("Choose a replacement only for a pending trial, with DM approval.");
    }
    await validateTrial(resolver, entry, decision.replacement);
    next.paladinAtonement = { ...history, trial: decision.replacement };
  } else if (next.paladinAtonement?.trial !== undefined && entry?.subclass) {
    if (!changed || id !== next.paladinAtonement.trial || decision?.kind !== "trial" || !decision.completed) {
      refuse("Complete the DM’s trial before gaining the chosen oath.");
    }
    await validateTrial(resolver, entry, id);
    if (!OTHER_ALIGNMENTS.some(value => value === alignment)) refuse("Choose a non-evil alignment to complete the trial.");
    next.paladinAtonement = { classId: entry.id, deity: next.paladinAtonement.deity };
  } else if (needsOathApproval(option)) {
    if (decision?.kind !== "fall" || !decision.approved) refuse("Confirm that your DM approved becoming an Oathbreaker.");
    if (!EVIL_ALIGNMENTS.some(value => value === alignment)) refuse("An Oathbreaker must choose an evil alignment.");
  } else if (leaving && entry && entry.level >= 3) {
    if (decision?.kind === "atone") {
      if (entry.subclass) refuse("The new oath grants no benefits until the trial is complete.");
      if (history) refuse("After a second fall you can no longer atone.");
      if (!decision.approved || !decision.demonstrated || !decision.deity.trim()) refuse("Confirm the change of conduct, deity and DM approval.");
      if (!OTHER_ALIGNMENTS.some(value => value === alignment)) refuse("Choose a non-evil alignment to atone.");
      await validateTrial(resolver, entry, decision.replacement);
      next.paladinAtonement = { classId: entry.id, deity: decision.deity.trim(), trial: decision.replacement };
    } else if (decision?.kind !== "correct" || !decision.mistaken) {
      refuse("Distinguish correcting a mistaken choice from atoning for a broken oath.");
    }
  } else if (decision) refuse("The Paladin’s oath changed. Review this decision again.");
  return next;
}
