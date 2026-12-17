import type { PcSpellTerms } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcClass, PcFeature, PcManualPoolId, PcSheet, PcSpell, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { initialPcBuild, projectPcSheet } from "./pcSheet.js";
import { pcSpellMark, pcSpellPool, pcWithSpellPool } from "./pcSpellGrants.js";

interface Example {
  caster: string;
  level: number;
  owner: string;
  ability: PcAbility;
  spells: [string, number, boolean?][];
  terms: PcSpellTerms;
  withSlot?: boolean;
}

const examples = {
  archfey: {
    caster: "Warlock", level: 3, owner: "Steps of the Fey", ability: "cha", spells: [["Misty Step", 2]], withSlot: true,
    terms: { kind: "limited", capacity: { kind: "ability", ability: "cha" }, recovery: "long", per: "spell" },
  },
  gnome: {
    caster: "Wizard", level: 4, owner: "Forest Gnome", ability: "wis", spells: [["Speak with Animals", 1, true]], withSlot: true,
    terms: { kind: "limited", capacity: { kind: "proficiency" }, recovery: "long", per: "spell" },
  },
  guardian: {
    caster: "Barbarian", level: 10, owner: "Consult the Spirits", ability: "wis", spells: [["Augury", 2, true], ["Clairvoyance", 3]],
    terms: { kind: "limited", capacity: { kind: "fixed", uses: 1 }, recovery: "short", per: "group", bucketId: "spirits" },
  },
  shadow: {
    caster: "Sorcerer", level: 6, owner: "Beasts of Ill Omen", ability: "cha", spells: [["Summon Beast", 2]],
    terms: { kind: "resource", resourceKey: "sorcery-points", amount: 3 },
  },
  monk: {
    caster: "Monk", level: 3, owner: "Shadow Arts", ability: "wis", spells: [["Darkness", 2]],
    terms: { kind: "resource", resourceKey: "focus-points", amount: 1 },
  },
  wild: {
    caster: "Barbarian", level: 3, owner: "Animal Speaker", ability: "wis", spells: [["Beast Sense", 2, true]],
    terms: { kind: "ritual" },
  },
  chain: {
    caster: "Warlock", level: 3, owner: "Pact of the Chain", ability: "cha", spells: [["Find Familiar", 1, true]],
    terms: { kind: "chain" },
  },
} satisfies Record<string, Example>;

/** Synthetic accepted grants for shared commands and the two casting surfaces. */
export function pcCastingFixture(key: keyof typeof examples): PcSheet {
  const { caster, level, owner, ability, spells, terms, withSlot = false }: Example = examples[key];
  const entity: DnD5eEntityDetails = {
    templateId: 7, name: "Sorrel", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 12,
    abilityScores: { str: 8, dex: 14, con: 12, int: 18, wis: 12, cha: 16 },
    speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
  };
  const entry: PcClass = {
    id: "caster" as PcClass["id"], origin: { name: caster, catalogId: 10, choices: [] }, level, hitDie: 8,
    spellcasting: caster === "Warlock" ? "pact" : caster === "Wizard" || caster === "Sorcerer" ? "full" : "none",
  };
  const origin = { name: owner, catalogId: 20 };
  const feature: PcFeature = {
    id: "grant" as PcFeature["id"], name: owner, source: { ...origin, applied: [] }, choices: [], paragraphs: [],
    ...(key === "gnome" ? { category: "species" } : { category: "subclass", classId: entry.id }),
  };
  let build = initialPcBuild(entity);
  build.classes.push(entry);
  build.features.push(feature);
  if (terms.kind === "resource") {
    const focus = terms.resourceKey === "focus-points";
    build.pools.push({
      id: "points" as PcManualPoolId, label: focus ? "Focus Points" : "Sorcery Points", resourceKey: terms.resourceKey,
      source: { name: caster, catalogId: 10 }, capacity: 0, scaling: { kind: "formula", by: "classLevel", classId: entry.id, factor: 1 },
      recovery: focus ? [{ on: "short", kind: "all" }, { on: "long", kind: "all" }] : [{ on: "long", kind: "all" }],
    });
  }
  const rows = spells.map(([name, rank, ritual], index): PcSpell => {
    const id = `spell-${index}` as PcSpellId;
    const line = `line-${index}`;
    feature.source.applied!.push(pcSpellMark(id, line, key === "gnome" ? 1 : level, key === "gnome" ? "characterLevel" : "classLevel"));
    const row: PcSpell = { id, name, level: rank, availability: "alwaysPrepared", ability, ritual, withSlot };
    if (terms.kind !== "limited") return { ...row, binding: terms.kind === "resource" ? { ...terms, classId: entry.id } : { ...terms } };
    const pool = pcSpellPool(`feature:${feature.id}`, origin, row, line, { spellGrant: { groupId: key, terms, withSlot } })!;
    build = pcWithSpellPool(build, pool);
    return { ...row, freeUsePoolId: pool.id, binding: { ...terms, withSlot, poolId: pool.id } };
  });
  build.spellSources.push({
    id: "source" as PcSpellSourceId, origin, ability, spells: rows,
    ...(feature.classId ? { classId: feature.classId } : { featureId: feature.id }),
  });
  return projectPcSheet({ entity, build, context: {
    campaignId: 3, authority: { kind: "persistent" }, capabilities: { editBuild: true, commands: ["cast", "rest", "correctPool"], liveActions: false },
  } });
}
