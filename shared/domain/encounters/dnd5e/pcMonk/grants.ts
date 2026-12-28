import type { PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClass, PcFeature, PcOrigin, PcSheet } from "shared/DTO/pcSheets/types.js";
import { replacedDisciplines } from "./disciplineChanges.js";

/** Only the reviewed printings. The older features still have a PHB parent when taken on the 2024 class. */
const paths = {
  shadow: ["shadow", "xphb"], elements: ["elements", "xphb"], mercy: ["mercy", "xphb"], open: ["open hand", "xphb"],
  mystic: ["mystic arts", "au"], brews: ["mystic brews", "wow"], dragon: ["ascendant dragon", "ftd"],
  death: ["long death", "scag"], astral: ["astral self", "tce"], olderMercy: ["mercy", "tce"],
  drunken: ["drunken master", "xge"], kensei: ["kensei", "xge"], sun: ["sun soul", "xge"],
  olderShadow: ["shadow", "phb"], four: ["four elements", "phb"], olderOpen: ["open hand", "phb"],
} as const;
type Path = keyof typeof paths;
const core = (level: number, name: string, optional = false) => ({
  level, key: `classFeature:${name}|monk|${optional ? "phb" : "xphb"}|${level}|${optional ? "tce" : "xphb"}`,
});
const path = (id: Path, level: number, name: string) => {
  const [subclass, source] = paths[id];
  const book = ["xphb", "wow", "au"].includes(source) ? "xphb" : "phb";
  return { level, path: id, key: `subclassFeature:${name}|monk|${book}|${subclass}|${source}|${level}|${source}` };
};
const feat = (name: string) => ({ level: 4, feat: true, key: `feat:${name}|wow` });
const discipline = (name: string, level = 3) => ({
  level, path: "four" as const, discipline: true, key: `optionalFeature:${name}|phb`,
});
export const disciplines = {
  oldAttune: discipline("elemental attunement"), fangs: discipline("fangs of the fire snake"),
  thunders: discipline("fist of four thunders"), air: discipline("unbroken air"), gale: discipline("rush of the gale spirits"),
  shape: discipline("shape the flowing river"), cinder: discipline("sweeping cinder strike"), whip: discipline("water whip"),
  clench: discipline("clench of the north wind", 6), gong: discipline("gong of the summit", 6),
  phoenix: discipline("flames of the phoenix", 11), mistStance: discipline("mist stance", 11), ride: discipline("ride the wind", 11),
  winter: discipline("breath of winter", 17), mountain: discipline("eternal mountain defense", 17),
  hungry: discipline("river of hungry flame", 17), wave: discipline("wave of rolling earth", 17),
};

/** Stable IDs for play and for server-owned marks on the saved origins. Exact keys include level and source. */
const grants = {
  martialArts: core(1, "martial arts"), unarmed: core(1, "bonus unarmed strike"), dexterous: core(1, "dexterous attacks"),
  focus: core(2, "monk's focus"), flurry: core(2, "flurry of blows"), step: core(2, "step of the wind"),
  patient: core(2, "patient defense"), metabolism: core(2, "uncanny metabolism"), deflect: core(3, "deflect attacks"),
  fall: core(4, "slow fall"), extra: core(5, "extra attack"), stun: core(5, "stunning strike"),
  empowered: core(6, "empowered strikes"), evasion: core(7, "evasion"), acrobatic: core(9, "acrobatic movement"),
  heightened: core(10, "heightened focus"), restoration: core(10, "self-restoration"), energy: core(13, "deflect energy"),
  disciplined: core(14, "disciplined survivor"), perfect: core(15, "perfect focus"), superior: core(18, "superior defense"),
  dedicated: core(2, "dedicated weapon", true), fueled: core(3, "ki-fueled attack", true),
  quickened: core(4, "quickened healing", true), aim: core(5, "focused aim", true),

  harm: path("mercy", 3, "hand of harm"), healing: path("mercy", 3, "hand of healing"),
  physician: path("mercy", 6, "physician's touch"), healingFlurry: path("mercy", 11, "flurry of healing and harm"),
  revive: path("mercy", 17, "hand of ultimate mercy"),
  darkness: path("shadow", 3, "darkness"), shadowStep: path("shadow", 6, "shadow step"),
  improvedStep: path("shadow", 11, "improved shadow step"), cloak: path("shadow", 17, "cloak of shadows"),
  attune: path("elements", 3, "elemental attunement"), burst: path("elements", 6, "elemental burst"),
  stride: path("elements", 11, "stride of the elements"), epitome: path("elements", 17, "elemental epitome"),
  technique: path("open", 3, "open hand technique"), whole: path("open", 6, "wholeness of body"),
  fleet: path("open", 11, "fleet step"), palm: path("open", 17, "quivering palm"),
  casting: path("mystic", 3, "spellcasting"), style: path("mystic", 6, "mystic fighting style"),
  exchange: path("mystic", 6, "mystic focus"), focused: path("mystic", 11, "focused strike"),
  improvedStyle: path("mystic", 17, "improved mystic fighting style"),
  brewTechnique: path("brews", 3, "drunken technique"), leap: path("brews", 6, "leap to your feet"),
  redirect: path("brews", 6, "redirect attack"), brew: path("brews", 6, "mystic brew"),
  wizened: path("brews", 11, "wizened brewer"), frenzy: path("brews", 17, "intoxicated frenzy"),
  masterBrewer: path("brews", 17, "master brewer"),

  disciple: path("dragon", 3, "draconic disciple"), breath: path("dragon", 3, "breath of the dragon"),
  wings: path("dragon", 6, "wings unfurled"), wyrm: path("dragon", 11, "aspect of the wyrm"),
  ascendant: path("dragon", 17, "ascendant aspect"),
  deathTouch: path("death", 3, "touch of death"), reaping: path("death", 6, "hour of reaping"),
  masteryDeath: path("death", 11, "mastery of death"), longDeath: path("death", 17, "touch of the long death"),
  arms: path("astral", 3, "arms of the astral self"), visage: path("astral", 6, "visage of the astral self"),
  body: path("astral", 11, "body of the astral self"), awakened: path("astral", 17, "awakened astral self"),
  oldHarm: path("olderMercy", 3, "hand of harm"), oldHealing: path("olderMercy", 3, "hand of healing"),
  oldPhysician: path("olderMercy", 6, "physician's touch"), oldHealingFlurry: path("olderMercy", 11, "flurry of healing and harm"),
  oldRevive: path("olderMercy", 17, "hand of ultimate mercy"),
  drunkenTechnique: path("drunken", 3, "drunken technique"), oldLeap: path("drunken", 6, "leap to your feet"),
  oldRedirect: path("drunken", 6, "redirect attack"), luck: path("drunken", 11, "drunkard's luck"),
  oldFrenzy: path("drunken", 17, "intoxicated frenzy"),
  kenseiWeapons: path("kensei", 3, "path of the kensei"), parry: path("kensei", 3, "agile parry"),
  shot: path("kensei", 3, "kensei's shot"), blade: path("kensei", 6, "one with the blade"),
  sharpen: path("kensei", 11, "sharpen the blade"), accuracy: path("kensei", 17, "unerring accuracy"),
  bolt: path("sun", 3, "radiant sun bolt"), arc: path("sun", 6, "searing arc strike"),
  sunburst: path("sun", 11, "searing sunburst"), sunShield: path("sun", 17, "sun shield"),

  oldTechnique: path("olderOpen", 3, "open hand technique"), oldWhole: path("olderOpen", 6, "wholeness of body"),
  tranquility: path("olderOpen", 11, "tranquility"), oldPalm: path("olderOpen", 17, "quivering palm"),
  shadowArts: path("olderShadow", 3, "shadow arts"), oldShadowStep: path("olderShadow", 6, "shadow step"),
  oldCloak: path("olderShadow", 11, "cloak of shadows"), opportunist: path("olderShadow", 17, "opportunist"),
  disciplines: path("four", 3, "disciple of the elements"),
  ...disciplines,
  elusive: feat("elusive brawler"), mist: feat("enveloping mist"), fists: feat("fists of fury"), sway: feat("stagger and sway"),
};
export type PcMonkGrant = keyof typeof grants;
export type PcMonkRule = "monk" | Path | PcMonkGrant;
export const PC_MONK_MARK = "effect.monk=";
export const isOptionalMonkRule = (rule?: PcMonkRule) =>
  rule === "dedicated" || rule === "fueled" || rule === "quickened" || rule === "aim";

export function monkPrintings(): ReadonlyMap<string, PcMonkRule> {
  const entries = new Map<string, PcMonkRule>([["class:monk|xphb", "monk"], ["class:monk|wow", "monk"]]);
  for (const [id, [name, book]] of Object.entries(paths)) entries.set(`subclass:${name}|monk|xphb|${book}`, id as Path);
  entries.set("subclass:mercy|monk|wow|wow", "mercy");
  entries.set("subclass:open hand|monk|wow|wow", "open");
  entries.set("subclass:mystic brews|monk|wow|wow", "brews");
  for (const [id, feature] of Object.entries(grants)) entries.set(feature.key, id as PcMonkGrant);
  return entries;
}
export const PC_MONK_RULES: PcMonkRule[] = ["monk", ...Object.keys(paths) as Path[], ...Object.keys(grants) as PcMonkGrant[]];

function ruleOf(origin: PcOrigin | undefined) {
  const marks = origin?.applied?.filter(mark => mark.startsWith(PC_MONK_MARK));
  return marks?.length === 1 ? marks[0].slice(PC_MONK_MARK.length) : undefined;
}

/** XPHB p44 and WoW p42. Another printing of this class is not another class. */
export const monkPrinting = (row: PcCatalogOptionIdentity) => row.kind === "class" && row.origin === "imported"
  && row.name === "Monk" && ["XPHB", "WoW", "PHB"].includes(row.source);

/** A snapshot can outlive its original catalog entry. A typed name grants no identity. */
export const holdsMonk = (entry: PcClass, linked?: PcCatalogOptionIdentity | null) =>
  ruleOf(entry.origin) === "monk" || (!!linked && linked.id === entry.origin.catalogId && monkPrinting(linked));

export interface PcMonk {
  entry: PcClass;
  features: ReadonlyMap<PcMonkGrant, PcFeature>;
  dormant: ReadonlySet<PcFeature["id"]>;
  has: (grant: PcMonkGrant) => boolean;
}

export function monkPool(monk: PcMonk, sheet: PcSheet, key: string) {
  const matches = sheet.build.pools.filter(row => row.resourceKey === key && row.scaling?.classId === monk.entry.id);
  if (matches.length !== 1) return;
  return sheet.calculated.pools.find(view => view.id === matches[0].id);
}

/** Typed names and detached features never grant class actions. A retained choice on a lost level is dormant. */
export function pcMonk(build: Pick<PcBuild, "classes" | "features">): PcMonk | undefined {
  const entry = build.classes.find(candidate => ruleOf(candidate.origin) === "monk");
  if (!entry) return;
  const subclass = ruleOf(entry.subclass);
  const total = build.classes.reduce((sum, row) => sum + row.level, 0);
  const features = new Map<PcMonkGrant, PcFeature>();
  const dormant = new Set<PcFeature["id"]>();
  const replaced = subclass === "four" ? replacedDisciplines(entry, build.features) : undefined;
  for (const feature of build.features) {
    const id = ruleOf(feature.source);
    if (!id || !Object.hasOwn(grants, id)) continue;
    const key = id as PcMonkGrant;
    const grant = grants[key];
    if ("discipline" in grant && entry.id === feature.classId && (subclass !== "four"
      || entry.level < grant.level || replaced?.(feature, key === "oldAttune"))) {
      dormant.add(feature.id);
      continue;
    }
    if ("feat" in grant ? total < grant.level : entry.id !== feature.classId || entry.level < grant.level) continue;
    if ("path" in grant && grant.path !== subclass) continue;
    features.set(key, feature);
  }
  return { entry, features, dormant, has: id => features.has(id) };
}
