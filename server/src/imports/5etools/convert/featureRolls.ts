import type { RollChange } from "shared/domain/dnd5e/statChange.js";

const trained: RollChange = { kind: "add", to: "initiative", amount: { of: "proficiency" }, rank: "full" };

export const FEATURE_ROLLS: Readonly<Record<string, RollChange[]>> = {
  "feat:alert|xphb": [trained],
  "feat:alert|phb": [{ kind: "add", to: "initiative", amount: 5, rule: "alert" }],
  "species:harengon|mpmm": [trained],
  "species:harengon|wbtw": [trained],
  "classFeature:aura of protection|paladin|xphb|6|xphb": [{ kind: "add", to: "save", amount: { of: "cha", atLeast: 1 }, rule: "aura-of-protection", reach: 10 }],
  "classFeature:aura of protection|paladin|phb|6|phb": [{ kind: "add", to: "save", amount: { of: "cha", atLeast: 1 }, rule: "aura-of-protection", reach: 10 }],
  "classFeature:soul of artifice|artificer|tce|20|tce": [{ kind: "add", to: "save", amount: 1, rule: "soul-of-artifice", perAttuned: true }],
  "subclassFeature:hungering might|ranger|xphb|hollow warden|rhw|7|rhw": [{ kind: "add", to: "save", amount: { of: "wis", atLeast: 1 }, rule: "hungering-might", only: { abilities: ["con"] } }],
  "subclassFeature:dread ambusher|ranger|phb|gloom stalker|xge|3|xge": [{ kind: "add", to: "initiative", amount: { of: "wis" }, rule: "dread-ambusher", positive: true }],
  "subclassFeature:dread ambusher|ranger|xphb|gloom stalker|xphb|3|xphb": [{ kind: "add", to: "initiative", amount: { of: "wis" }, rule: "dread-ambusher", positive: true }],
  "subclassFeature:temporal awareness|wizard|phb|chronurgy|egw|2|egw": [{ kind: "add", to: "initiative", amount: { of: "int" }, rule: "temporal-awareness", positive: true }],
  "subclassFeature:tactical wit|wizard|phb|war|xge|2|xge": [{ kind: "add", to: "initiative", amount: { of: "int" }, rule: "tactical-wit", positive: true }],
  "subclassFeature:rakish audacity|rogue|phb|swashbuckler|xge|3|xge": [{ kind: "add", to: "initiative", amount: { of: "cha" }, rule: "rakish-audacity", positive: true }],
  "subclassFeature:rakish audacity|rogue|xphb|swashbuckler|wow|3|wow": [{ kind: "add", to: "initiative", amount: { of: "cha" }, rule: "rakish-audacity", positive: true }],
  "subclassFeature:aura of the sentinel|paladin|phb|watchers|tce|7|tce": [{ kind: "add", to: "initiative", amount: { of: "proficiency" }, rule: "aura-of-the-sentinel", reach: 10 }],
  "subclassFeature:otherworldly glamour|ranger|phb|fey wanderer|tce|3|tce": [{ kind: "add", to: "check", amount: { of: "wis", atLeast: 1 }, rule: "otherworldly-glamour", only: { abilities: ["cha"] } }],
  "subclassFeature:otherworldly glamour|ranger|xphb|fey wanderer|xphb|3|xphb": [{ kind: "add", to: "check", amount: { of: "wis", atLeast: 1 }, rule: "otherworldly-glamour", only: { abilities: ["cha"] } }],
  "subclassFeature:elegant courtier|fighter|phb|samurai|xge|7|xge": [{ kind: "add", to: "check", amount: { of: "wis" }, rule: "elegant-courtier", positive: true, only: { skills: ["persuasion"] } }],
  "subclassFeature:enchanting conversationalist|wizard|xphb|enchanter|au|3|au": [{ kind: "add", to: "check", amount: { of: "int", atLeast: 1 }, rule: "enchanting-conversationalist", only: { picked: "skill-1" } }],
  "classFeature:magician|druid|xphb|1|xphb": [{ kind: "add", to: "check", amount: { of: "wis", atLeast: 1 }, rule: "magician", only: { skills: ["arcana", "nature"] } }],
  "classFeature:thaumaturge|cleric|xphb|1|xphb": [{ kind: "add", to: "check", amount: { of: "wis", atLeast: 1 }, rule: "thaumaturge", only: { skills: ["arcana", "religion"] } }],
  "subclassFeature:remarkable athlete|fighter|phb|champion|phb|7|phb": [{ kind: "add", to: "check", amount: { of: "proficiency" }, rule: "remarkable-athlete", rank: "halfUp", only: { abilities: ["str", "dex", "con"] } }],
  "lineage:ibis-headed|aven|psa|psa": [{ kind: "add", to: "check", amount: { of: "proficiency" }, rule: "kefnets-blessing", rank: "halfDown", only: { abilities: ["int"] } }],
  "feat:observant|phb": [{ kind: "add", to: "check", amount: 5, rule: "observant", only: { purpose: "passive", skills: ["perception"] } }],
};
