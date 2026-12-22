import { classRecords } from "shared/domain/encounters/dnd5e/testSupport.js";
import type { PcCatalogMetadata, PcCatalogOptionDetail, PcCatalogReference } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClass, PcClassId } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { type PcAcquireContext } from "./origins.js";
import { resolveAcquirePlan } from "./plan.js";
import { applyAcquireLines } from "./apply.js";
import { initialPcBuild } from "../pcSheet.js";

export const entity: DnD5eEntityDetails = {
  templateId: 7, name: "Aster", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 13,
  abilityScores: { str: 10, dex: 14, con: 12, int: 10, wis: 16, cha: 10 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};

export const option = (id: number, kind: PcCatalogOptionDetail["kind"], name: string, patch: Partial<PcCatalogOptionDetail> = {}): PcCatalogOptionDetail => ({
  id, kind, name, source: "IRONVALE", origin: "homebrew", revision: 1, sections: [{ text: `${name} rules.` }], metadata: {}, choices: [], references: [], ...patch,
});
export const gains = (level: number, target: PcCatalogOptionDetail): PcCatalogReference => ({ relation: "progression", option: target, level });

export const runes = option(11, "classFeature", "Rune Charge", { level: 1 });
export const ward = option(12, "classFeature", "Stone Ward", { level: 3 });
export const strike = option(13, "classFeature", "Rune Strike", { level: 4 });
export const rules: PcCatalogMetadata = {
  hitDie: { count: 1, faces: 12 },
  savingThrows: ["con", "wis"],
  startingProficiencies: [{ kind: "armor", value: "heavy", label: "Heavy" }],
  multiclassProficiencies: [{ kind: "armor", value: "light", label: "Light" }],
  spellcasting: { ability: "wis", progression: "half", preparation: "prepared", countByLevel: [2, 3, 4, 5] },
  resources: [{ key: "runes", label: "Rune Charges", capacity: { kind: "formula", by: "classLevel", factor: 2 }, recovery: [{ on: "long", kind: "all" }] }],
};
export const runeguard = option(10, "class", "Runeguard", {
  metadata: rules, references: [gains(1, runes), gains(3, ward), gains(4, strike)],
  choices: [{ key: "starting-skill-1", label: "Choose skill proficiencies", kind: "skill", context: "starting", count: 2,
    values: [{ value: "arcana", label: "Arcana" }, { value: "history", label: "History" }, { value: "insight", label: "Insight" }] }],
});

export const ID = "rune" as PcClassId;
export const classOf = (patch: Partial<PcClass> = {}): PcClass => ({ id: ID, origin: { name: "Runeguard", catalogId: 10, choices: [] }, level: 3, hitDie: 8, ...patch });
export const withClass = (entry = classOf(), patch: Partial<PcBuild> = {}): PcBuild => ({ ...initialPcBuild(entity), classes: [entry], levels: classRecords(entry), ...patch });

export function acquire(detail: PcCatalogOptionDetail, build: PcBuild, context: Partial<PcAcquireContext> = {}, include: (key: string) => boolean = () => true) {
  const input = { build, entity, characterLevel: build.classes.reduce((sum, entry) => sum + entry.level, 0), ...context };
  const { lines } = resolveAcquirePlan(detail, input);
  let next = build.spellSources.reduce((count, source) => count + 1 + source.spells.length, 0);
  return applyAcquireLines(detail, { ...input, entity: input.entity ?? entity }, lines.filter(line => include(line.key)), {
    options: new Map([...context.options?.values() ?? [], detail, runes, ward, strike].map(entry => [entry.id, entry])),
    spells: new Map(lines.filter(line => line.kind === "spell").map(line => [line.key, { name: line.label, level: 1, ...(line.apply?.kind === "spell" && line.apply.spell.spellId ? { spellId: line.apply.spell.spellId } : {}) }])),
    newId: prefix => `${prefix}-${build.features.length}-${next += 1}`,
  });
}
export const fresh = (detail: PcCatalogOptionDetail, build: PcBuild, context: Partial<PcAcquireContext> = {}) =>
  resolveAcquirePlan(detail, { build, entity, characterLevel: 3, ...context }).lines.filter(line => !line.alreadyPresent);
