import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcClass, PcFeatureChoiceSelection } from "shared/DTO/pcSheets/types.js";
import { demonHunterPrinting } from "../pcClassPrintings.js";
import { azerothLanguages, azerothRare, languageIdentity, RARE_LANGUAGES, STANDARD_LANGUAGES } from "../pcLanguages.js";
import { PC_MONK_MARK } from "../pcMonk/grants.js";
import { pcTrainingKey } from "../pcTraining.js";
import { storedAnswers, type PcAcquireContext } from "./origins.js";

const standard = STANDARD_LANGUAGES["2024"];
const classic = STANDARD_LANGUAGES["2014"];
const all = [...standard, ...RARE_LANGUAGES["2024"]];
const old = [...classic, ...RARE_LANGUAGES["2014"]];
const azeroth = azerothLanguages.unaffiliated;
const allAzeroth = [...azeroth, ...azerothRare];
const language = (label: string): PcCatalogValue => ({ category: "language", value: "language:" + pcTrainingKey(label), label });

// WoW pp16–20. Deft Explorer uses Warcraft languages even before Origin is saved.
function isDemonHunterLanguageChoice(choice: PcCatalogChoice, option: PcCatalogOptionDetail) {
  return option.origin === "imported" && option.kind === "classFeature" && option.source === "WoW"
    && option.name === "Deft Explorer" && option.level === 2 && demonHunterPrinting(option.parent)
    && choice.kind === "proficiency" && choice.key === "language-1" && choice.count === 2
    && all.map(language).every(offer => choice.values.some(value => value.category === "language" && value.value === offer.value));
}

/** Update judges saved picks against the raw import, which omits some Warcraft languages. */
export function pcHeldLanguageChoice(
  choice: PcCatalogChoice, option: PcCatalogOptionDetail, picks: readonly PcFeatureChoiceSelection[],
): PcCatalogChoice {
  if (choice.kind !== "proficiency" || !isDemonHunterLanguageChoice(choice, option)) return choice;
  const missing = allAzeroth.map(language).filter(offer => picks.some(pick => pick.key === offer.value)
    && !choice.values.some(value => value.value === offer.value));
  return missing.length ? { ...choice, values: [...choice.values, ...missing] } : choice;
}

/** Match complete imported pools only. A named list, a typed answer or a custom option keeps its own limits. */
export function pcLanguageChoice(
  choice: PcCatalogChoice, option: PcCatalogOptionDetail,
  context: Pick<PcAcquireContext, "build" | "featureId" | "classId" | "persisted">, entry?: PcClass,
): PcCatalogChoice {
  if (choice.kind !== "proficiency" || option.origin !== "imported") return choice;
  const { build } = context;
  const explorer = entry && entry.origin.catalogId === option.parent?.id && isDemonHunterLanguageChoice(choice, option);
  const warcraft = build.originLanguages && build.originLanguages.table !== "standard";
  // FTD p13 offers a language of choice. Both classes use the same PHB-parent feature.
  const disciple = option.metadata.monkRule === "disciple" && entry?.origin.applied?.includes(PC_MONK_MARK + "monk");
  if (!explorer && !disciple && !build.originLanguages) return choice;
  const languages = choice.values.filter(value => value.category === "language");
  if (!languages.length) return choice;
  const keys = new Set(languages.map(offer => offer.value));
  const fixed = new Set(option.metadata.proficiencies?.filter(grant => grant.kind === "language").map(grant => languageIdentity(grant.label)));
  const offers = (pool: string[]) => pool.every(label => fixed.has(languageIdentity(label)) || keys.has(language(label).value));
  const fullWarcraft = explorer || (warcraft && (offers(all) || offers(old)));
  const names = fullWarcraft ? allAzeroth
    : warcraft ? offers(standard) || offers(classic) ? azeroth : offers(RARE_LANGUAGES["2014"]) ? azerothRare : undefined
    : disciple ? all : undefined;
  const learned = build.training.languages;
  const saved = (context.persisted ?? storedAnswers(option, context)).find(answer => answer.key === choice.key)?.selections ?? [];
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
