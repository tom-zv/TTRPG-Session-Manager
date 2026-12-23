import type { PcRollBonus } from "shared/DTO/pcCatalog/types.js";

// Reviewed bonuses to saves, checks, initiative and passive scores (`PcRollBonus`), by catalog key. Each is one the
// record prints as always on. `minimum: 1` only where the text prints "minimum of +1"; a bonus without one, or one the
// character "can" add, never subtracts. Conditions such as "unless Incapacitated" stay in the feature text. The two
// printings of a rule share an `id`, so a character holding both gets it once.

// XPHB p111 (also the WoW Death Knight's) and PHB p82.
const AURA_OF_PROTECTION: PcRollBonus = { id: "aura-of-protection", value: "cha", minimum: 1, to: ["saves"] };
// TCE p58 and XPHB p124.
const OTHERWORLDLY_GLAMOUR: PcRollBonus = { id: "otherworldly-glamour", value: "wis", minimum: 1, to: ["check.cha"] };
// XGE p41 and XPHB p125.
const DREAD_AMBUSHER: PcRollBonus = { id: "dread-ambusher", value: "wis", to: ["initiative"] };
// XGE p48 and WoW p57.
const RAKISH_AUDACITY: PcRollBonus = { id: "rakish-audacity", value: "cha", to: ["initiative"] };

export const ROLL_BONUSES: Readonly<Record<string, readonly PcRollBonus[]>> = {
  "classFeature:aura of protection|paladin|xphb|6|xphb": [AURA_OF_PROTECTION],
  "classFeature:aura of protection|paladin|phb|6|phb": [AURA_OF_PROTECTION],
  // TCE p9. The EFA printing gives no save bonus.
  "classFeature:soul of artifice|artificer|tce|20|tce": [{ id: "soul-of-artifice", value: "attunedItems", amount: 1, to: ["saves"] }],
  // RHW p21.
  "subclassFeature:hungering might|ranger|xphb|hollow warden|rhw|7|rhw": [{ id: "hungering-might", value: "wis", minimum: 1, to: ["save.con"] }],
  "subclassFeature:dread ambusher|ranger|phb|gloom stalker|xge|3|xge": [DREAD_AMBUSHER],
  "subclassFeature:dread ambusher|ranger|xphb|gloom stalker|xphb|3|xphb": [DREAD_AMBUSHER],
  // EGW p184.
  "subclassFeature:temporal awareness|wizard|phb|chronurgy|egw|2|egw": [{ id: "temporal-awareness", value: "int", to: ["initiative"] }],
  // XGE p59.
  "subclassFeature:tactical wit|wizard|phb|war|xge|2|xge": [{ id: "tactical-wit", value: "int", to: ["initiative"] }],
  "subclassFeature:rakish audacity|rogue|phb|swashbuckler|xge|3|xge": [RAKISH_AUDACITY],
  "subclassFeature:rakish audacity|rogue|xphb|swashbuckler|wow|3|wow": [RAKISH_AUDACITY],
  // TCE p54.
  "subclassFeature:aura of the sentinel|paladin|phb|watchers|tce|7|tce": [{ id: "aura-of-the-sentinel", value: "proficiency", to: ["initiative"] }],
  "subclassFeature:otherworldly glamour|ranger|phb|fey wanderer|tce|3|tce": [OTHERWORLDLY_GLAMOUR],
  "subclassFeature:otherworldly glamour|ranger|xphb|fey wanderer|xphb|3|xphb": [OTHERWORLDLY_GLAMOUR],
  // XGE p31.
  "subclassFeature:elegant courtier|fighter|phb|samurai|xge|7|xge": [{ id: "elegant-courtier", value: "wis", to: ["skill.persuasion"] }],
  // AU p16. The skill is the one its own question named.
  "subclassFeature:enchanting conversationalist|wizard|xphb|enchanter|au|3|au": [{ id: "enchanting-conversationalist", value: "int", minimum: 1, to: ["picked.skill-1"] }],
  // XPHB p80 and p70. "Arcana or Nature" names the check being made, so both get it.
  "classFeature:magician|druid|xphb|1|xphb": [{ id: "magician", value: "wis", minimum: 1, to: ["skill.arcana", "skill.nature"] }],
  "classFeature:thaumaturge|cleric|xphb|1|xphb": [{ id: "thaumaturge", value: "wis", minimum: 1, to: ["skill.arcana", "skill.religion"] }],
  // PHB p72.
  "subclassFeature:remarkable athlete|fighter|phb|champion|phb|7|phb": [{ id: "remarkable-athlete", value: "halfUp", to: ["check.str", "check.dex", "check.con"] }],
  // PSA p16.
  "lineage:ibis-headed|aven|psa|psa": [{ id: "kefnets-blessing", value: "halfDown", to: ["check.int"] }],
  // PHB p168. The sheet shows no passive Investigation.
  "feat:observant|phb": [{ id: "observant", value: "flat", amount: 5, to: ["passive.perception"] }],
};
