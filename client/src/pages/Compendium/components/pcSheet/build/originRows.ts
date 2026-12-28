import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcLanguageTable, PcOrigin } from "shared/DTO/pcSheets/types.js";
import { pcBackgroundGrantCounts } from "shared/domain/encounters/dnd5e/pcAcquire/branches.js";
import { pcTrainingOwners } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { fixedLanguage } from "shared/domain/encounters/dnd5e/pcLanguages.js";
import { pcTrainingKey } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { customDraftOf, customPartStates, owedParts } from "./BackgroundCustom.js";
import { languagesAnswer } from "./LanguagesChooser.js";
import { heldIncreases, readScores, scoresProgress, type Scores, type ScoresDraft } from "./scores.js";

// The Origin stop's own rows (Background, a background's custom parts, Species, Languages, Ability scores) as the
// stored build answers them. The stop draws them from these rules and the build's open count counts them by the
// same rules (D17), so the Origin badge, the stop's foot and the sheet's total agree.

export type LanguageRules = "2024" | "2014";

/** A background or species with no Compendium entry and no book: typed by the player. */
export const isTypedOrigin = (origin: PcOrigin | undefined) => origin !== undefined && origin.catalogId === undefined && origin.book === undefined;

/**
 * The 2024 rules ask Common and two standard languages; a 2014 background or species, or one that gives languages
 * of its own, asks its languages as its choices and lines (N11).
 */
export const originLanguageRules = (options: readonly (PcCatalogOptionDetail | undefined)[]): LanguageRules =>
  options.some(option => option?.edition === "2014" || option?.metadata.proficiencies?.some(entry => entry.kind === "language")) ? "2014" : "2024";

/**
 * Languages edited at the stop: what this view added and removed, and the saved list it started from. `agreed`: those put in
 * here while the saved list held them, so another view taking one is said though nothing is left to save.
 */
export type LanguagesEdit = {
  added: string[]; removed: string[]; from: string[]; agreed: string[];
  table: PcLanguageTable; fromTable: PcLanguageTable;
};

const without = (list: readonly string[], other: readonly string[]) => {
  const names = new Set(other.map(name => name.trim().toLowerCase()));
  return list.filter(name => !names.has(name.trim().toLowerCase()));
};

/**
 * `shown` changed to `next` by the player, over the saved list `saved`. What `next` holds beyond the saved list is
 * chosen here, also the Common the 2024 rules showed as held: a background picked later must not take it away.
 */
export function editLanguages(edit: LanguagesEdit | undefined, shown: readonly string[], next: readonly string[], table: PcLanguageTable, build: PcBuild): LanguagesEdit {
  const saved = build.training.languages;
  const settled = without(saved, edit?.added ?? []);
  // A name put in and taken out again here is no removal: another view may add it.
  const taken = without(shown, next).filter(name => without([name], saved).length === 0);
  const put = without(next, without(shown, edit?.agreed ?? []));
  return {
    table, fromTable: edit?.fromTable ?? build.originLanguages?.table ?? "standard",
    added: without(next, settled), removed: [...without(edit?.removed ?? [], next), ...taken], from: edit?.from ?? saved,
    // One another view took stays named until it is put in again.
    agreed: [...without(without(edit?.agreed ?? [], saved), next), ...put.filter(name => without([name], saved).length === 0)],
  };
}

/**
 * What the stop shows for an edit once the saved list is `saved`: the saved one with what this view added and removed.
 * `moved` words what another save added or removed since the edit began; `taken` says that one of them was put in here.
 */
function mergeLanguages(edit: LanguagesEdit | undefined, held: string[], saved: readonly string[]): { languages: string[]; moved: string[]; taken: boolean } {
  if (!edit) return { languages: held, moved: [], taken: false };
  const taken = without(edit.agreed, saved);
  return {
    taken: taken.length > 0,
    languages: [...without(held, edit.removed), ...without(edit.added, held)],
    moved: [
      ...without(without(saved, edit.from), edit.added).map(name => `${name} added`),
      ...[...without(without(without(edit.from, saved), edit.removed), taken), ...taken].map(name => `${name} removed`),
    ],
  };
}

/** A language known from a class or feature doesn't use up an Origin pick. Never remove such a language on a table change. */
function grantedLanguages(build: PcBuild): string[] {
  const keys = new Set<string>();
  for (const { origin, selections } of pcTrainingOwners(build)) {
    for (const mark of origin.applied ?? []) {
      const match = /^(?:own\.training:language\.|(?:grant|share)\.[^=]+=language:|claim\.language:)(.+)$/.exec(mark);
      if (match) keys.add(match[1]);
    }
    for (const answer of selections) {
      for (const pick of answer.selections) {
        if (pick.key.startsWith("language:") || answer.category === "language") keys.add(pcTrainingKey(pick.label));
      }
    }
  }
  return build.training.languages.filter(name => keys.has(pcTrainingKey(name)));
}

/** The selected table lives on the character. Only languages added at Origin may leave when switching tables. */
export function originLanguages(build: PcBuild, rules: LanguageRules, edit?: LanguagesEdit) {
  const saved = build.training.languages;
  const savedTable = build.originLanguages?.table ?? "standard";
  const table = edit?.table ?? savedTable;
  const fixed = fixedLanguage[table];
  const first = !build.background || !build.species;
  const hold = fixed && (table !== "standard" || (first && rules === "2024")) && without([fixed], saved).length;
  const result = mergeLanguages(edit, hold ? [fixed, ...saved] : saved, saved);
  const granted = grantedLanguages(build);
  const learned = without(result.languages, [...without(saved, build.originLanguages?.learned ?? []), ...granted]);
  const selection = table !== "standard" || learned.length || build.originLanguages ? { table, learned } : undefined;
  if (edit && edit.fromTable !== savedTable && table !== savedTable) result.moved.push(`table changed to ${savedTable}`);
  return { ...result, selection, granted };
}

/**
 * Scores are answered once chosen in full at Origin by the rule the stop's row uses (N5): stored point buy with points
 * unspent stays open, and counted, after it is saved (P5c-R3). A character with class levels from before origin scores
 * existed has its scores from its levels, kept as they are (p4e-R7, D17), when they were set: `stored` (the scores as
 * `readScores` reads them) is typed in, not every base the untouched 10. Scores nobody chose stay open after a class
 * level (P6-N6).
 */
export const originScoresAnswered = (build: PcBuild, stored: ScoresDraft) =>
  build.originScores ? scoresProgress(build.originScores).complete : build.classes.length > 0 && stored.method === "manual";

/** The stored scores as Origin's row reads them: the entity's, less the increases the build applied (its options read). */
const storedScores = (build: PcBuild, scores: Scores, options: ReadonlyMap<number, PcCatalogOptionDetail>): ScoresDraft =>
  readScores(build, scores, heldIncreases(build, options).increases);

/** One of the Origin stop's own rows: its key on the stop and its label. */
export type OriginRow = { key: string; label: string };

/**
 * The Origin stop's own rows the stored build leaves unfinished, in the stop's order (D17). A choice of a held
 * background or species is not among them: those are the plan's lines, counted once by `openDecisions`.
 */
export function openOriginRows(build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>, scores: Scores): OriginRow[] {
  const optionOf = (origin: PcOrigin | undefined) => origin?.catalogId === undefined ? undefined : options.get(origin.catalogId);
  const backgroundOption = optionOf(build.background);
  const rows: OriginRow[] = [];
  if (!build.background) rows.push({ key: "background", label: "Background" });
  else {
    const parts = customPartStates(customDraftOf(build.background.custom, build), isTypedOrigin(build.background),
      pcBackgroundGrantCounts(backgroundOption, build.background.choices), owedParts(build, options));
    rows.push(...parts.filter(part => !part.done).map(({ key, label }) => ({ key, label })));
  }
  if (!build.species) rows.push({ key: "species", label: "Species" });
  const rules = originLanguageRules([backgroundOption, optionOf(build.species)]);
  const { languages, granted, selection } = originLanguages(build, rules);
  if (!languagesAnswer(languages, granted, rules, selection).done) rows.push({ key: "languages", label: "Languages" });
  if (!originScoresAnswered(build, storedScores(build, scores, options))) rows.push({ key: "scores", label: "Ability scores" });
  return rows;
}
