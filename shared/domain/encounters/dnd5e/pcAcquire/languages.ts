import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcClass, PcFeatureChoiceSelection } from "shared/DTO/pcSheets/types.js";
import { demonHunterPrinting } from "../pcClassPrintings.js";
import { azerothLanguages, azerothRare, languageIdentity, RARE_LANGUAGES, STANDARD_LANGUAGES } from "../pcLanguages.js";
import { PC_MONK_MARK } from "../pcMonk/grants.js";
import { pcTrainingKey } from "../pcTraining.js";
import { owningClass, storedAnswers, type PcAcquireContext } from "./origins.js";

const standard = STANDARD_LANGUAGES["2024"];
const classic = STANDARD_LANGUAGES["2014"];
const all = [...standard, ...RARE_LANGUAGES["2024"]];
const old = [...classic, ...RARE_LANGUAGES["2014"]];
const azeroth = azerothLanguages.unaffiliated;
const allAzeroth = [...azeroth, ...azerothRare];
const language = (label: string): PcCatalogValue => ({ category: "language", value: "language:" + pcTrainingKey(label), label });

// The WoW import added these names to the ordinary list. Check the whole original set after
// a GM edit so that even a restriction affecting only those extra names is respected.
const originalWow = [...all,
  "Darnassian", "Eredun", "Forsaken", "Furbolg", "Kalimag", "Moonkin", "Nathrezim", "Nazja", "Nerglish", "Nerubian",
  "Ogre", "Quilboar", "Shath'Yar", "Taur-ahe", "Thalassian",
];

// Only the two printed Deft Explorer features have this level and language question.
// A rename or extra capacity leaves held answers valid while every original key remains.
function deftExplorerLanguages(choice: PcCatalogChoice, option: PcCatalogOptionDetail) {
  if (option.origin === "homebrew" || option.kind !== "classFeature" || option.level !== 2
    || choice.kind !== "proficiency" || choice.key !== "language-1" || choice.count < 2) return false;
  const { parent } = option;
  // WoW Hunter uses the XPHB Ranger feature.
  const ranger = option.source === "XPHB" && parent?.kind === "class" && parent.origin !== "homebrew"
    && parent.source === "XPHB";
  const demonHunter = option.source === "WoW" && demonHunterPrinting(parent);
  if (!ranger && !demonHunter) return false;
  const pool = demonHunter && option.origin === "edited" ? originalWow : all;
  const keys = new Set(choice.values.filter(value => value.category === "language").map(value => value.value));
  return pool.every(label => keys.has(language(label).value));
}

/** Update and text-edited features use the raw import, which omits some Warcraft languages. */
export function pcHeldLanguageChoice(
  choice: PcCatalogChoice, option: PcCatalogOptionDetail, picks: readonly PcFeatureChoiceSelection[],
): PcCatalogChoice {
  if (!picks.length || choice.kind !== "proficiency" || !deftExplorerLanguages(choice, option)) return choice;
  const missing = allAzeroth.map(language).filter(offer => picks.some(pick => pick.key === offer.value)
    && !choice.values.some(value => value.value === offer.value));
  return missing.length ? { ...choice, values: [...choice.values, ...missing] } : choice;
}

/** Match complete imported pools only. A named list, a typed answer or a custom option keeps its own limits. */
export function pcLanguageChoice(
  choice: PcCatalogChoice, option: PcCatalogOptionDetail,
  context: Pick<PcAcquireContext, "build" | "featureId" | "classId" | "persisted">, entry?: PcClass,
): PcCatalogChoice {
  if (choice.kind !== "proficiency" || option.origin === "homebrew") return choice;
  const { build } = context;
  const languages = choice.values.filter(value => value.category === "language");
  if (!languages.length) return choice;
  const saved = (context.persisted ?? storedAnswers(option, context)).find(answer => answer.key === choice.key)?.selections ?? [];
  if (option.origin === "edited") return pcHeldLanguageChoice(choice, option, saved);
  // WoW pp16–20. A direct add with "Its own class" omits the class ID, as does editing that feature later.
  const explorer = option.source === "WoW" && option.name === "Deft Explorer" && choice.count === 2
    && deftExplorerLanguages(choice, option)
    && (entry ?? owningClass(option, context))?.origin.catalogId === option.parent?.id;
  const warcraft = build.originLanguages && build.originLanguages.table !== "standard";
  // FTD p13 offers a language of choice. Both classes use the same PHB-parent feature.
  const disciple = option.metadata.monkRule === "disciple" && entry?.origin.applied?.includes(PC_MONK_MARK + "monk");
  if (!explorer && !disciple && !build.originLanguages) return pcHeldLanguageChoice(choice, option, saved);
  const keys = new Set(languages.map(offer => offer.value));
  const fixed = new Set(option.metadata.proficiencies?.filter(grant => grant.kind === "language").map(grant => languageIdentity(grant.label)));
  const offers = (pool: string[]) => pool.every(label => fixed.has(languageIdentity(label)) || keys.has(language(label).value));
  const fullWarcraft = explorer || (warcraft && (offers(all) || offers(old)));
  const names = fullWarcraft ? allAzeroth
    : warcraft ? offers(standard) || offers(classic) ? azeroth : offers(RARE_LANGUAGES["2014"]) ? azerothRare : undefined
    : disciple ? all : undefined;
  const learned = build.training.languages;
  const available = (label: string) => !fixed.has(languageIdentity(label)) &&
    !learned.some(name => languageIdentity(name) === languageIdentity(label) && pcTrainingKey(name) !== pcTrainingKey(label));
  const offered = names?.filter(available).map(language) ?? languages.filter(value => available(value.label));
  // Keep saved answers across setting changes. The old Deft Explorer pool also included Moonkin and Quilboar.
  for (const answer of saved) {
    if (offered.some(value => value.value === answer.key)) continue;
    const held = explorer && languages.find(value => value.value === answer.key);
    const label = held ? held.label : [...all, ...allAzeroth].find(name => language(name).value === answer.key);
    if (label) offered.push(language(label));
  }
  if (!names && offered.length === languages.length && offered.every(value => keys.has(value.value))) return choice;
  return { ...choice, values: [...choice.values.filter(value => value.category !== "language"), ...offered] };
}
