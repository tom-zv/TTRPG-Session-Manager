import { isDeepStrictEqual } from "node:util";
import type { PcSpellTerms } from "shared/DTO/pcCatalog/types.js";
import { isRecord } from "./primitives.js";

export interface SpellPayment {
  terms: PcSpellTerms;
  withSlot: boolean;
  prepared?: true;
}

export interface SpellPaymentRule extends SpellPayment {
  /** The name of the package it belongs to. Absent for a record's only, unnamed one. */
  package?: string;
  level: string;
  ability?: string | { choose: string[] };
  resourceName?: string;
  /** Absent when the level is a bare list of spells. */
  bucket?: "daily" | "resource" | "ritual" | "rest";
  quantity?: string;
  spells: (string | { choose: string })[];
  mode?: "prepared";
  mergePrepared?: string;
}

const once = { kind: "limited", capacity: { kind: "fixed", uses: 1 }, recovery: "short", per: "spell" } as const;
const guardian: SpellPaymentRule = {
  level: "10", ability: "wis", bucket: "rest", quantity: "1", spells: ["augury|xphb", "clairvoyance|xphb"],
  terms: { ...once, per: "group", bucketId: "consult-the-spirits" }, withSlot: false,
};
const elements: SpellPaymentRule = {
  level: "6", ability: "wis", bucket: "resource", quantity: "1", resourceName: "Rage",
  spells: ["daylight|xphb", "water walk|xphb", "wind wall|xphb"],
  terms: { kind: "resource", resourceKey: "rages", amount: 1 }, withSlot: false,
};
const onceLong = { ...once, recovery: "long" } as const;
const anyMental = { choose: ["int", "wis", "cha"] };
/** EFA pp. 39-42: each prepared spell of a Mark once per Long Rest, or with slots. */
const markSpells = (level: string, ...spells: string[]): SpellPaymentRule => ({
  level, mode: "prepared", ability: anyMental, bucket: "daily", quantity: "1", spells, terms: onceLong, withSlot: true,
});
// XGE p. 9: a bare list with one shared use, as the reprint's `rest` bucket has.
const consult: SpellPaymentRule = { level: "10", spells: ["augury", "clairvoyance"], terms: guardian.terms, withSlot: false };
// XGE p. 14 and XPHB p. 65. The slot the 2024 text names restores the use and is not a cast; its prepared Command is a sibling.
const mantle = (spell: string): SpellPaymentRule => ({ level: "6", spells: [spell], terms: onceLong, withSlot: false });
const ritual = { bucket: "ritual", terms: { kind: "ritual" }, withSlot: false } as const;
/** AU p. 33: the school's chosen spell of level 7 or lower, once per Long Rest or with slots. */
const signatureArcanum = Object.entries({
  Abjuration: "A", Conjuration: "C", Divination: "D", Enchantment: "E", Evocation: "V", Illusion: "I", Necromancy: "N", Transmutation: "T",
}).map(([name, code]): SpellPaymentRule => ({
  package: name, level: "_", mode: "prepared", bucket: "daily", quantity: "1", spells: [{ choose: `level=1;2;3;4;5;6;7|school=${code}` }],
  terms: onceLong, withSlot: true,
}));
/** EFA p. 45: the one spell, whichever package names it, once per Short or Long Rest or with slots. Upstream has it as daily. */
const aberrantMagic = Object.entries({
  "Mark of Handling": "animal shapes|xphb", "Mark of Storm": "control weather|xphb", "Mark of Making": "demiplane|xphb",
  "Mark of Hospitality": "heroes' feast|xphb", "Mark of Warding": "maze|xphb", "Mark of Sentinel": "mind blank|xphb",
  "Mark of Passage": "plane shift|xphb", "Mark of Shadow": "project image|xphb", "Mark of Healing": "regenerate|xphb",
  "Mark of Scribing": "symbol|xphb", "Mark of Finding": "teleport|xphb", "Mark of Detection": "true seeing|xphb",
  "Sorcerer Spell": { choose: "level=1;2;3;4;5;6;7;8|class=Sorcerer" },
}).map(([name, spell]): SpellPaymentRule => ({
  package: name, level: "_", mode: "prepared", ability: anyMental, bucket: "daily", quantity: "1", spells: [spell], terms: once, withSlot: true,
}));
const rules = new Map<string, SpellPaymentRule[]>([
  ["feat:boon of magic school mastery|au", signatureArcanum],
  ["feat:boon of siberys|efa", aberrantMagic],
  ["subclass:spiritual guardian|barbarian|xphb|wow", [guardian]],
  ["subclass:spiritual guardian|shaman|wow|wow", [guardian]],
  ["subclass:ancestral guardian|barbarian|phb|xge", [consult]],
  ["subclass:ancestral guardian|barbarian|xphb|xge", [consult]],
  ["subclass:glamour|bard|phb|xge", [mantle("command")]],
  ["subclass:glamour|bard|xphb|xge", [mantle("command")]],
  ["subclass:glamour|bard|xphb|xphb", [mantle("command|xphb")]],
  ["feat:fey teleportation|xge", [{
    level: "_", ability: "int", bucket: "daily", quantity: "1", spells: ["misty step"], terms: once, withSlot: false,
  }]],
  ["feat:mark of handling|efa", [markSpells("_", "animal friendship|xphb", "speak with animals|xphb")]],
  ["feat:mark of hospitality|efa", [
    markSpells("_", "purify food and drink|xphb", "unseen servant|xphb"), markSpells("3", "calm emotions|xphb"),
  ]],
  ["feat:mark of warding|efa", [markSpells("_", "alarm|xphb", "mage armor|xphb"), markSpells("3", "arcane lock|xphb")]],
  ["lineage:earth|genasi|mpmm|mpmm", [{
    level: "5", ability: anyMental, spells: ["pass without trace"], terms: onceLong, withSlot: true,
  }]],
  ["subclass:elements|barbarian|xphb|wow", [elements]],
  ["subclass:elements|shaman|wow|wow", [elements]],
  ["subclass:shadow|monk|xphb|xphb", [{
    level: "3", ability: "wis", bucket: "resource", quantity: "1", resourceName: "Focus Point", spells: ["darkness|xphb"],
    terms: { kind: "resource", resourceKey: "focus-points", amount: 1 }, withSlot: false,
  }]],
  ["subclass:shadow|sorcerer|xphb|rhw", [{
    level: "6", bucket: "resource", quantity: "3", resourceName: "Sorcery Point", spells: ["summon beast|xphb"],
    terms: { kind: "resource", resourceKey: "sorcery-points", amount: 3 }, withSlot: false,
  }]],
  ["subclass:phantom|rogue|xphb|rhw", [{
    level: "9", ability: "dex", bucket: "rest", quantity: "1", spells: ["speak with dead|xphb"], terms: once, withSlot: false,
  }]],
  ["feat:aberrant dragonmark|efa", [{
    level: "_", mode: "prepared", ability: "con", bucket: "rest", quantity: "1",
    spells: [{ choose: "level=1|class=Sorcerer" }], terms: once, withSlot: true,
  }]],
  ["subclass:alchemist|artificer|efa|efa", [{
    level: "9", bucket: "daily", quantity: "int", spells: ["lesser restoration|xphb"], withSlot: false,
    terms: { ...once, recovery: "long", capacity: { kind: "ability", ability: "int" } },
  }]],
  ["subclass:archfey|warlock|xphb|xphb", [{
    level: "_", bucket: "daily", quantity: "cha", spells: ["misty step|xphb"], mergePrepared: "misty step|xphb", withSlot: true,
    terms: { ...once, recovery: "long", capacity: { kind: "ability", ability: "cha" } },
  }]],
  ["lineage:gnome; forest gnome lineage|gnome|xphb|xphb", [{
    level: "1", ability: { choose: ["int", "wis", "cha"] }, bucket: "daily", quantity: "pb",
    spells: ["speak with animals|xphb"], prepared: true, withSlot: true,
    terms: { ...once, recovery: "long", capacity: { kind: "proficiency" } },
  }]],
  ["subclass:wild heart|barbarian|xphb|xphb", [
    { ...ritual, level: "3", spells: ["beast sense|xphb", "speak with animals|xphb"] },
    { ...ritual, level: "10", spells: ["commune with nature|xphb"] },
  ]],
  ["subclass:banneret|fighter|xphb|frhof", [{ ...ritual, level: "3", ability: "cha", spells: ["comprehend languages|xphb"] }]],
  ["feat:strixhaven mascot|scc", [{ ...ritual, level: "_", spells: ["find familiar"] }]],
  ["optionalFeature:pact of the chain|xphb", [{
    ...ritual, level: "_", ability: "cha", spells: ["find familiar|xphb"], terms: { kind: "chain" },
  }]],
]);

/** Match a complete payment bucket of a single unbranched package, or of the named one. Leave siblings to the ordinary walker. */
export function reviewedPayments(key: string, group: Record<string, unknown>): SpellPaymentRule[] {
  return rules.get(key)?.filter(rule => {
    if (group.name !== rule.package) return false;
    const levels = group[rule.mode ?? "innate"];
    const entry = isRecord(levels) ? levels[rule.level] : undefined;
    if (group.resourceName !== rule.resourceName || !isDeepStrictEqual(group.ability, rule.ability)) return false;
    const listed = !rule.bucket ? entry : isRecord(entry) ? entry[rule.bucket] : undefined;
    const expected = rule.quantity ? { [rule.quantity]: rule.spells } : rule.spells;
    if (!isDeepStrictEqual(listed, expected)) return false;
    if (!rule.mergePrepared) return true;
    const prepared = isRecord(group.prepared) && group.prepared[3];
    return Array.isArray(prepared) && prepared.filter(spell => spell === rule.mergePrepared).length === 1;
  }) ?? [];
}
