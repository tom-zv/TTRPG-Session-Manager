import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcClass } from "shared/DTO/pcSheets/types.js";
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

/** Match complete imported pools only. A named list, a typed answer or a custom option keeps its own limits. */
export function pcLanguageChoice(
  choice: PcCatalogChoice, option: PcCatalogOptionDetail,
  context: Pick<PcAcquireContext, "build" | "featureId" | "classId" | "persisted">, entry?: PcClass,
): PcCatalogChoice {
  if (choice.kind !== "proficiency" || option.origin !== "imported") return choice;
  const { build } = context;
  const warcraft = build.originLanguages && build.originLanguages.table !== "standard";
  // FTD p13 offers a language of choice. Both classes use the same PHB-parent feature.
  const disciple = option.metadata.monkRule === "disciple" && entry?.origin.applied?.includes(PC_MONK_MARK + "monk");
  if (!warcraft && !disciple && !build.originLanguages) return choice;
  const languages = choice.values.filter(value => value.category === "language");
  if (!languages.length) return choice;
  const keys = new Set(languages.map(offer => offer.value));
  const fixed = new Set(option.metadata.proficiencies?.filter(grant => grant.kind === "language").map(grant => languageIdentity(grant.label)));
  const offers = (pool: string[]) => pool.every(label => fixed.has(languageIdentity(label)) || keys.has(language(label).value));
  const names = warcraft ? offers(all) || offers(old) ? allAzeroth
    : offers(standard) || offers(classic) ? azeroth : offers(RARE_LANGUAGES["2014"]) ? azerothRare : undefined
    : disciple ? all : undefined;
  const learned = build.training.languages;
  const saved = (context.persisted ?? storedAnswers(option, context)).find(answer => answer.key === choice.key)?.selections ?? [];
  const available = (label: string) => !fixed.has(languageIdentity(label)) &&
    !learned.some(name => languageIdentity(name) === languageIdentity(label) && pcTrainingKey(name) !== pcTrainingKey(label));
  const offered = names?.filter(available).map(language) ?? languages.filter(value => available(value.label));
  // A later change of setting never invalidates or silently translates a saved answer.
  for (const answer of saved) {
    const held = [...all, ...allAzeroth].find(label => language(label).value === answer.key);
    if (held && !offered.some(value => value.value === answer.key)) offered.push(language(held));
  }
  if (!names && offered.length === languages.length && offered.every(value => keys.has(value.value))) return choice;
  return { ...choice, values: [...choice.values.filter(value => value.category !== "language"), ...offered] };
}
