import type { PcDruidAction, PcDruidBeast } from "shared/DTO/pcSheets/druid.js";
import type {
  PcBuild, PcClass, PcFeature, PcManualPoolId, PcPlayState, PcPoolId, PcSheet, PcSheetCommand, PcSpell, PcSpellId, PcSpellSourceId,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { initialPcBuild, initialPcPlayState, projectPcSheet } from "../pcSheet.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { pcSpellMark } from "../pcSpellGrants.js";
import { PC_DRUID_MARK } from "./rules.js";
import { druidCalls } from "./calls.js";

const entity: DnD5eEntityDetails = {
  templateId: 74, name: "Rowan", createdAt: "", role: "pc", size: "small", alignment: "", hp: 42, ac: 18,
  abilityScores: { str: 9, dex: 12, con: 14, int: 13, wis: 18, cha: 10 },
  speeds: { walk: 25 }, senses: ["Darkvision 60 ft."], resistances: [{ damageType: "acid" }],
  source: "homebrew", imported: false, locallyEdited: false,
};

export const beast: PcDruidBeast = {
  name: "Wolf", source: "XMM", handbook: true, cr: 0.25, size: "medium", hp: 10, hpFormula: "2d8 + 1", ac: 12,
  abilityScores: { str: 14, dex: 16, con: 13, int: 3, wis: 12, cha: 6 }, speeds: { walk: 40 },
  skills: { stealth: "+9", perception: "+3" }, saves: { dex: "+5" }, senses: ["Blindsight 10 ft."],
  resistances: [{ damageType: "cold" }], actions: [],
};
export const beasts = new Map<number, PcDruidBeast>([
  [1, beast],
  [2, { ...beast, name: "Hawk", cr: 0, speeds: { walk: 10, fly: 60 } }],
  [3, { ...beast, name: "Oar", handbook: false, cr: 2, speeds: { swim: 60 } }],
  [4, { ...beast, name: "Rat", cr: 0 }],
]);
const circles = {
  moon: ["Circle of the Moon", "XPHB"], stars: ["Circle of the Stars", "XPHB"], land: ["Circle of the Land", "XPHB"],
  sea: ["Circle of the Sea", "XPHB"], wildfire: ["Circle of Wildfire", "TCE"], spores: ["Circle of Spores", "TCE"],
  shepherd: ["Circle of the Shepherd", "XGE"], dreams: ["Circle of Dreams", "XGE"],
};
const counters = {
  moon: ["moonlight-step"], stars: ["cosmic-omen"], land: ["natural-recovery", "natural-recovery-free-cast"],
  sea: [], wildfire: ["blazing-revival", "cauterizing-flames"], spores: ["fungal-infestation"],
  shepherd: ["spirit-totem", "faithful-summons"], dreams: ["balm-of-the-summer-court", "hidden-paths"],
};
export const src = "source" as PcSpellSourceId;
export const id = (name: string) => name as PcSpellId;
export const counter = (key: string) => key as PcManualPoolId;
export const ws = counter("wild-shape");

export function druidFixture(level = 8, circle: keyof typeof circles = "moon", overrides: {
  build?: Partial<PcBuild>; play?: Partial<PcPlayState>; hp?: number; warcraft?: boolean; potent?: boolean; known?: PcDruidBeast[];
} = {}) {
  const book = overrides.warcraft ? "WoW" : "XPHB";
  const [name, source] = circles[circle];
  const entry: PcClass = {
    id: "druid" as PcClass["id"], level, hitDie: 8, spellcasting: "full",
    origin: { name: "Druid", catalogId: 1, choices: [], book, applied: [PC_DRUID_MARK + book, pcSpellMark(id("familiar"), "companion", 2, "classLevel")] },
    subclass: level < 3 ? undefined : {
      name, book: overrides.warcraft && source === "XPHB" && circle !== "sea" ? "WoW" : source,
      catalogId: 2, applied: [PC_DRUID_MARK + circle, pcSpellMark(id("circle"), "circle", 3, "classLevel")],
      choices: circle === "land" ? [{ key: "branch.spell-package", selections: [{ key: "spells-named-arid-land", label: "Arid Land" }] }] : [],
    },
  };
  const fury = overrides.potent ? "Potent Spellcasting" : "Primal Strike";
  const feature: PcFeature = {
    name: fury, id: "fury" as PcFeature["id"], classId: entry.id, choices: [], paragraphs: [], category: "class",
    from: { ref: `class:${entry.id}`, choice: "fury" }, source: { name: fury, book: "XPHB", applied: [PC_DRUID_MARK + fury] },
  };
  const detail = { castingTime: "Action", range: "60 feet", duration: "Instant", components: "S", paragraphs: [] };
  const spell = (key: string, name: string, rank = 1, extras?: Partial<PcSpell>): PcSpell =>
    ({ id: id(key), name, level: rank, availability: "alwaysPrepared", details: detail, ...extras });
  const keys = ["wild-shape", ...level >= 5 ? ["wild-resurgence"] : [], ...level === 20 ? ["nature-magician"] : [], ...counters[circle]];
  const build: PcBuild = {
    ...initialPcBuild(entity), classes: [entry], skills: { nature: { rank: "proficient" } }, saves: { wis: { rank: "proficient" } },
    spellSources: [{ id: src, origin: entry.origin, classId: entry.id, ability: "wis", spells: [
      spell("familiar", "Find Familiar"), spell("circle", "Cure Wounds"), spell("own", "Cure Wounds"),
      spell("costly", "Chromatic Orb", 1, { details: { ...detail, materialCost: "worth 50 GP" } }),
      spell("wisp", "Starry Wisp", 0), spell("prowl", "Feral Prowl", 2, { source: "WoW" }),
      spell("roar", "Roar of Ursoc", 2, { source: "WoW" }),
      spell("tree", "Tree of Life", 8, { source: "WoW" }), spell("innervate", "Innervate", 5, { source: "WoW" }),
    ] }],
    features: level >= 7 ? [feature] : [],
    pools: keys.map(key => ({
      id: counter(key), source: { name: key, catalogId: 1 }, label: key, resourceKey: key, capacity: 0,
      scaling: { kind: "fixed", classId: entry.id, amount: key === ws ? level >= 17 ? 4 : level >= 6 ? 3 : 2 : key.startsWith("balm") ? level : 1 },
      recovery: key === ws ? [{ on: "short", kind: "fixed", amount: 1 }, { on: "long", kind: "all" }] : [{ on: "long", kind: "all" }],
    })),
    ...overrides.build,
  };
  return projectPcSheet({
    entity, build, currentHp: overrides.hp, play: { ...initialPcPlayState(), druid: { classId: entry.id, known: overrides.known ?? [beast] }, ...overrides.play },
    context: { campaignId: 1, authority: { kind: "persistent" }, capabilities: { editBuild: true, liveActions: false,
      commands: ["cast", "rest", "spendPool", "restorePool", "setConditions", "setHp", "setTempHp", "damage", "druid"] } },
  });
}

type Body = PcSheetCommand extends infer C ? C extends { expected: unknown } ? Omit<C, "expected"> : never : never;
export const druidAction = (action: PcDruidAction): Body => ({ kind: "druid", action });
export const plan = (sheet: PcSheet, body: Body) => applyPcSheetCommand(sheet, { ...body, expected: sheet.revisions }, { druidBeasts: beasts });
export function run(sheet: PcSheet, body: Body) {
  const result = plan(sheet, body);
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  return projectPcSheet({
    entity: sheet.entity, build: sheet.build, play: result.change.play ?? sheet.play, currentHp: result.change.currentHp ?? sheet.vitals.currentHp,
    inventory: sheet.inventory.items, revisions: result.revisions, context: sheet.context,
  });
}
export const use = (sheet: PcSheet, action: PcDruidAction) => run(sheet, druidAction(action));
export const pool = (sheet: PcSheet, key: PcPoolId) => sheet.calculated.pools.find(entry => entry.id === key)!;
export const cast = (key: string, payment: Extract<PcSheetCommand, { kind: "cast" }>["payment"] = { kind: "slot", poolId: "slot:1" }): Body =>
  ({ kind: "cast", sourceId: src, spellId: id(key), payment });
export const rest = (kind: "short" | "long"): Body => ({ kind: "rest", rest: { kind, completed: true } });

export function summonerFixture(ready = druidFixture(18, "shepherd")) {
  const [source] = ready.build.spellSources;
  const spells = Object.entries(druidCalls).filter(([, profile]) => profile.source !== "WoW" || source.origin.book === "WoW")
    .map(([key, { name, level, source: book, minutes }], index): PcSpell => ({
    name, level, source: book, spellId: 200 + index, id: id(key), availability: "alwaysPrepared",
    details: { castingTime: "Action", components: "V, S", range: "90 feet", duration: `${minutes} minutes`,
      concentration: true, paragraphs: [] },
  }));
  const others = [
    ["speak", "Speak with Animals", 1, "1 action", false, true], ["awaken", "Awaken", 5, "8 hours"],
    ["entangle", "Entangle", 1, "Action", true], ["growth", "Plant Growth", 3, "1 action (Overgrowth) or 8 hours (Enrichment)"],
    ["meld", "Meld into Stone", 3, "1 action", false, true], ["reincarnate", "Reincarnate", 5, "1 hour"],
  ] as const;
  const more = others.map(([key, name, level, castingTime, concentration, ritual], index): PcSpell => ({
    name, level, id: id(key), source: "XPHB", spellId: 220 + index, availability: "alwaysPrepared", ritual,
    details: { castingTime, components: "V, S", range: "Touch", duration: "Instantaneous", concentration, paragraphs: [] },
  }));
  if (source.origin.book === "WoW") {
    for (const [name, level] of [["Wrath", 0], ["Moonfire", 1], ["Starfall", 4]] as const) {
      spells.push({ name, level, id: id(name.toLowerCase()), spellId: 230 + level, source: "WoW", availability: "alwaysPrepared",
        details: { castingTime: level === 1 ? "Bonus Action" : "Action", range: level === 4 ? "120 ft." : "60 ft.",
          components: "V", duration: level ? "1 round" : "Instantaneous", paragraphs: [] } });
    }
  }
  const build = { ...ready.build, spellSources: [{ ...source, spells: [...source.spells, ...spells, ...more] }] };
  return { ...projectPcSheet({ ...ready, build, currentHp: ready.vitals.currentHp, inventory: [] }), druidCalls: spells.map(entry => entry.id) };
}
