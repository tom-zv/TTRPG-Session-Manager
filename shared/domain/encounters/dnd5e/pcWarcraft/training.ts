import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import type { WarcraftCourse, WarcraftFaction, WarcraftRenown } from "shared/DTO/pcSheets/warcraft.js";
import { pcHoldsTraining } from "../pcTraining.js";
import { azerothLanguages, azerothRare, languageIdentity } from "../pcLanguages.js";

// WoW ch. 2. Either faction's languages and the rare table are available for this favor.
const languages = [...azerothLanguages.unaffiliated, ...azerothRare].sort();

// XPHB pp. 220–221 and the additional instruments in FRHoF and SCAG.
const tools = [
  "Alchemist's Supplies", "Brewer's Supplies", "Calligrapher's Supplies", "Carpenter's Tools", "Cartographer's Tools",
  "Cobbler's Tools", "Cook's Utensils", "Glassblower's Tools", "Jeweler's Tools", "Leatherworker's Tools", "Mason's Tools",
  "Painter's Supplies", "Potter's Tools", "Smith's Tools", "Tinker's Tools", "Weaver's Tools", "Woodcarver's Tools",
  "Disguise Kit", "Forgery Kit", "Herbalism Kit", "Navigator's Tools", "Poisoner's Kit", "Thieves' Tools",
  "Dice Set", "Dragonchess Set", "Playing Cards", "Three-Dragon Ante Set", "Bagpipes", "Drum", "Dulcimer", "Flute", "Horn",
  "Lute", "Lyre", "Pan Flute", "Shawm", "Viol", "Bandore", "Cittern", "Yarting", "Birdpipes", "Glaur", "Longhorn",
  "Songhorn", "Tantan", "Thelarr", "Tocken", "Wargong", "Zulkoon",
].sort();

export function trained(build: PcBuild, { subject, name }: WarcraftCourse) {
  return subject === "language" ? build.training.languages.some(held => languageIdentity(held) === languageIdentity(name))
    : pcHoldsTraining(build, subject, name);
}

export function trainingChoices(faction: WarcraftFaction, build: PcBuild, state: WarcraftRenown): WarcraftCourse[] {
  const options: WarcraftCourse[] = faction === "cenarion"
    ? [{ faction, subject: "language", name: "Druidic" }, { faction, subject: "skill", name: "Nature" }]
    : faction === "earthen" ? [{ faction, subject: "language", name: "Kalimag" }]
    : [...languages.map(name => ({ faction, subject: "language" as const, name })),
      ...tools.map(name => ({ faction, subject: "tool" as const, name }))];
  return options.filter(choice => !trained(build, choice) && !state.courses?.some(course =>
    course.subject === choice.subject && (course.name === choice.name || course.subject === "tool")));
}

export function graduate(build: PcBuild, course: WarcraftCourse): PcBuild {
  if (trained(build, course)) return build;
  if (course.subject === "skill") return { ...build, skills: { ...build.skills, nature: { ...build.skills.nature, rank: "proficient" } } };
  const list = course.subject === "language" ? "languages" : "tools";
  return { ...build, training: { ...build.training, [list]: [...build.training[list], course.name] } };
}
