import type { EbonRune, PaladinAction } from "shared/DTO/pcSheets/paladin.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { HEALING_SPELLS } from "./healingSpells.js";
import { EBON_SPELLS } from "./ebonCasting.js";
import { WARCRAFT_SPELLS } from "./warcraft.js";
import { pcMasteryMark } from "../pcMastery.js";
import type { PcClass, PcConditionId, PcFeature, PcManualPoolId, PcSheet, PcSpell, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { initialPcBuild, initialPcPlayState, projectPcSheet } from "../pcSheet.js";
import { pcSpellMark, pcSpellPool, pcWithSpellPool } from "../pcSpellGrants.js";
import { PALADIN_MARK, PALADIN_OATHS, PALADIN_TRAITS, ebonFeature, paladinStyle, type PaladinOath, type PaladinTrait } from "./traits.js";

export const HANDS = "hands" as PcManualPoolId;
export const CHANNEL = "channel" as PcManualPoolId;
export const PALADIN_ID = "paladin" as PcClass["id"];

/** Synthetic grants for the command and Play tests. The SQL tests acquire the real pinned catalog. */
export function knight(level = 14, oath: PaladinOath = "devotion", conditions: string[] = [], styles: PaladinTrait[] = []): PcSheet {
  const entity: DnD5eEntityDetails = {
    templateId: 7, name: "Carys", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 60, ac: 16,
    abilityScores: { str: 16, dex: 10, con: 14, int: 8, wis: 12, cha: 16 },
    speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
  };
  let build = initialPcBuild(entity);
  const hero = oath === "ebon";
  const entry: PcClass = {
    id: PALADIN_ID, origin: { name: hero ? "Death Knight" : "Paladin", catalogId: 1, applied: [PALADIN_MARK + (hero ? "deathKnight" : "paladin")], choices: [] },
    subclass: level >= 3 || hero ? { name: PALADIN_OATHS[oath], catalogId: 2, applied: [PALADIN_MARK + oath], choices: [] } : undefined,
    level, hitDie: 10, rules: { spellcasting: { ability: "cha", progression: "half", roundUp: true, preparation: "prepared" } },
  };
  build.classes.push(entry);
  if (!hero) build.pools.push({
    id: HANDS, label: "Lay on Hands", resourceKey: "lay-on-hands", source: entry.origin, capacity: 0,
    scaling: { kind: "formula", by: "classLevel", factor: 5, classId: entry.id }, recovery: [{ on: "long", kind: "all" }],
  });
  if (level >= 3) build.pools.push({
    id: CHANNEL, label: "Channel Divinity", resourceKey: "channel-divinity", source: entry.origin, capacity: 0,
    scaling: { kind: "fixed", amount: level >= 11 ? 3 : 2, classId: entry.id },
    recovery: [{ on: "short", kind: "fixed", amount: 1 }, { on: "long", kind: "all" }],
  });
  for (const key of Object.keys(PALADIN_TRAITS) as PaladinTrait[]) {
    const rule = PALADIN_TRAITS[key];
    if (paladinStyle(key) && !styles.includes(key)) continue;
    if (hero ? ["hands", "restoring", "smite", "radiant"].includes(key) : ebonFeature(key)) continue;
    if (rule.level > level || rule.oath && rule.oath !== oath) continue;
    const applied = [PALADIN_MARK + key];
    if (key === "protection") applied.push("effect.bonus=aura-of-protection:cha.1:saves");
    if (key === "sentinelAura") applied.push("effect.bonus=aura-of-the-sentinel:proficiency:initiative");
    const feature: PcFeature = {
      id: key as PcFeature["id"], name: rule.name, level: rule.level, category: rule.oath ? "subclass" : "class",
      classId: entry.id, source: { name: rule.name, catalogId: 10 + build.features.length, applied }, choices: [], paragraphs: [],
    };
    if (paladinStyle(key)) {
      feature.category = "feat";
      feature.from = { ref: `class:${entry.id}`, choice: "featProgression-1-2" };
    }
    if (key === "hands") feature.poolIds = [HANDS];
    if (["channel", "sense", "abjure", "sacredWeapon", "beacon", "inspiring", "athlete", "wrath", "vow", "dao", "djinni", "efreeti",
      "marid", "challenge", "tide", "presence", "guided", "peace", "violent", "will", "extraplanar", "control", "dreadful", "runicPower"].includes(key)) feature.poolIds = [CHANNEL];
    if ((rule.level === 20 && key !== "emissary") || ["gloriousDefense", "rebuke", "sentinel", "coil", "runicMastery"].includes(key)) {
      const id = key as PcManualPoolId;
      feature.poolIds = [id];
      build.pools.push({
        id, label: rule.name, resourceKey: rule.name.toLowerCase().replaceAll(" ", "-"), source: feature.source, capacity: 0,
        scaling: { kind: "fixed", amount: key === "coil" ? 4 : key === "gloriousDefense" || key === "rebuke" ? 3 : 1, classId: entry.id }, recovery: [{ on: "long", kind: "all" }],
      });
    }
    build.features.push(feature);
  }
  const spells: PcSpell[] = [];
  for (const [name, rank, minimum] of [[hero ? "Rune Strike" : "Divine Smite", 1, 2], ["Find Steed", 2, 5]] as const) {
    if (level < minimum) continue;
    const id = (rank === 1 ? "smite" : "steed") as PcSpellId;
    const terms = { kind: "limited", capacity: { kind: "fixed", uses: 1 }, recovery: "long", per: "spell" } as const;
    const row: PcSpell = { id, name, source: hero && rank === 1 ? "WoW" : "XPHB", spellId: rank, level: rank, availability: "alwaysPrepared", ability: "cha", withSlot: true };
    entry.origin.applied!.push(pcSpellMark(id, id, minimum, "classLevel"));
    const pool = pcSpellPool(`class:${entry.id}`, entry.origin, row, id, { spellGrant: { groupId: id, terms, withSlot: true } })!;
    build = pcWithSpellPool(build, pool);
    spells.push({ ...row, freeUsePoolId: pool.id, binding: { ...terms, poolId: pool.id, withSlot: true } });
  }
  build.spellSources.push({ id: "charisma" as PcSpellSourceId, origin: entry.origin, ability: "cha", spells, classId: entry.id });
  const play = initialPcPlayState();
  play.conditions = conditions.map((name, index) => ({ id: `c-${index}` as PcConditionId, name }));
  return projectPcSheet({ entity, build, play, currentHp: 24, context: {
    campaignId: 1, authority: { kind: "persistent" },
    capabilities: { editBuild: true, liveActions: false, commands: ["paladin", "cast", "rest", "setConditions", "damage", "spendPool", "correctPool"] },
  } });
}

export function warcraft(oath: PaladinOath = "holy") {
  const pc = knight(20, oath);
  const source = pc.build.spellSources[0];
  for (const [name, level] of Object.entries(WARCRAFT_SPELLS)) {
    source.spells.push({ name, id: name as PcSpellId, availability: "alwaysPrepared", level, source: "WoW", spellId: 20 + level,
      details: { castingTime: level === 2 ? "1 Action" : "1 Reaction", components: "V", range: "Self", duration: "1 round", paragraphs: [] } });
  }
  return projectPcSheet({ ...pc, inventory: [], currentHp: 24 });
}

export const auraSpellLevels = { "Crusader's Mantle": 3, "Aura of Life": 4, "Aura of Purity": 4, "Circle of Power": 5 } as const;

export function auraKnight(level = 20, oath: PaladinOath = "devotion") {
  const sheet = knight(level, oath);
  const spells = sheet.build.spellSources[0].spells;
  for (const [name, rank] of Object.entries(auraSpellLevels)) {
    spells.push({
      id: name as PcSpellId, name, availability: "alwaysPrepared", source: "XPHB", level: rank, spellId: 900 + spells.length,
      details: { castingTime: "1 Action", components: "V", range: "Self", duration: "10 minutes", concentration: true, paragraphs: [] },
    });
  }
  return projectPcSheet({ ...sheet, inventory: [], currentHp: 20 });
}

export function restorer(conditions = ["Poisoned", "Poisoned", "Charmed"]) {
  const sheet = knight(20, "ancients", conditions);
  sheet.context.capabilities.commands.push("consumeItem", "endAttunement");
  sheet.play.exhaustion = 2;
  for (const [name, level] of [["Lesser Restoration", 2], ["Greater Restoration", 5]] as const) {
    sheet.build.spellSources[0].spells.push({
      id: name as PcSpellId, name, availability: "alwaysPrepared", source: "XPHB", level, spellId: 900 + level,
      details: { castingTime: level === 2 ? "Bonus Action" : "1 Action", components: "V, S", range: "Touch", duration: "Instantaneous", paragraphs: [] },
    });
  }
  return projectPcSheet({ ...sheet, inventory: [
    { rowId: "dust", name: "Diamond dust (25 GP)", quantity: 5 },
    { rowId: "ring", name: "Omen Ring", quantity: 1, requiresAttunement: true, copy: { attuned: true, charges: { max: 3, current: 1 } } },
  ], currentHp: 20 });
}

export function growth(source: "PHB" | "XPHB" = "XPHB") {
  const pc = knight(20, "ancients");
  const castingTime = source === "PHB" ? "1 action or 8 hours" : "1 action (Overgrowth) or 8 hours (Enrichment)";
  pc.build.spellSources[0].spells.push({
    name: "Plant Growth", source, id: "growth" as PcSpellId, level: 3, availability: "alwaysPrepared", spellId: 700,
    details: { castingTime, components: "V, S", range: "150 feet", duration: "Instantaneous", paragraphs: [] },
  });
  return projectPcSheet({ ...pc, inventory: [], currentHp: 24 });
}

export function healer(holy = false) {
  const pc = knight(20, holy ? "holy" : "devotion");
  const source = pc.build.spellSources[0];
  for (const [name, { level }] of Object.entries(HEALING_SPELLS)) {
    source.spells.push({ name, id: name as PcSpellId, availability: "alwaysPrepared", level, source: "XPHB", spellId: 10 + source.spells.length });
  }
  return projectPcSheet({ ...pc, inventory: [], currentHp: 24 });
}

export function inscribed(rune: EbonRune, level = 20, weapon = "maul") {
  const sheet = armed(knight(level, "ebon"), "Maul", "Scimitar", "Dagger");
  const source = sheet.build.spellSources[0];
  for (const [name, rank] of [["Scourge Strike", 1], ["Leeching Strike", 3], ["Summon Undead", 3]] as const) {
    const id = name as PcSpellId;
    source.spells.push({ id, name, level: rank, spellId: source.spells.length + 1, availability: "alwaysPrepared",
      source: name === "Summon Undead" ? "XPHB" : "WoW", ability: "cha" });
  }
  for (const [name, { level }] of Object.entries(EBON_SPELLS)) {
    source.spells.push({ name, id: name as PcSpellId, level, spellId: source.spells.length + 100, availability: "alwaysPrepared",
      source: "WoW", ability: "cha", details: { castingTime: name === "Death Grip" ? "1 Bonus Action" : "1 Action",
        components: "V, S", range: "Self", concentration: name === "Vampiric Blood", duration: "1 minute", paragraphs: [] } });
  }
  const play = { ...sheet.play, paladin: { owner: PALADIN_ID, forging: { inscribed: { rune, weapon: "weapon:" + weapon, wielded: true } } } };
  return projectPcSheet({ ...sheet, play, currentHp: 24, inventory: [] });
}

export function plan(sheet: PcSheet, action: PaladinAction) {
  return applyPcSheetCommand(sheet, { kind: "paladin", action, expected: sheet.revisions });
}

export function armed(sheet: PcSheet, ...names: string[]) {
  const origin = sheet.build.classes[0].origin;
  origin.applied!.push(pcMasteryMark("weapon-mastery-1"));
  origin.choices!.push({ key: "weapon-mastery-1", selections: names.map(label => ({
    key: `weapon:${label.toLowerCase().replaceAll(" ", "-")}`, label,
  })) });
  const extra = sheet.build.features.find(row => row.name === "Extra Attack");
  extra?.source.applied!.push("effect.attacks=1,1,1,1,2");
  return projectPcSheet({ ...sheet, inventory: sheet.inventory.items, currentHp: sheet.vitals.currentHp });
}

export function wearingAmulet(sheet: PcSheet) {
  return projectPcSheet({ ...sheet, inventory: [
    { rowId: "worn", name: "+2 Amulet of the Devout", itemId: 15, quantity: 1, equipped: true, copy: { attuned: true }, rules: { devout: true } },
  ] });
}

export function step(sheet: PcSheet, action: PaladinAction): PcSheet {
  const result = plan(sheet, action);
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  return projectPcSheet({
    entity: sheet.entity, build: sheet.build, context: sheet.context, play: result.change.play ?? sheet.play, revisions: result.revisions,
    currentHp: result.change.currentHp ?? sheet.vitals.currentHp, inventory: sheet.inventory.items,
  });
}
