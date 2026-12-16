import { isDeepStrictEqual } from "node:util";
import type { PcSpellTerms } from "shared/DTO/pcCatalog/types.js";
import { isRecord } from "./primitives.js";

export interface SpellPayment {
  terms: PcSpellTerms;
  withSlot: boolean;
  prepared?: true;
}

export interface SpellPaymentRule extends SpellPayment {
  level: string;
  ability?: string | { choose: string[] };
  resourceName?: string;
  bucket: "daily" | "resource" | "ritual" | "rest";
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
const ritual = { bucket: "ritual", terms: { kind: "ritual" }, withSlot: false } as const;
const rules = new Map<string, SpellPaymentRule[]>([
  ["subclass:spiritual guardian|barbarian|xphb|wow", [guardian]],
  ["subclass:spiritual guardian|shaman|wow|wow", [guardian]],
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

/** Match a complete payment bucket in a single unbranched package. Leave siblings to the ordinary walker. */
export function reviewedPayments(key: string, group: Record<string, unknown>): SpellPaymentRule[] {
  if (group.name !== undefined) return [];
  return rules.get(key)?.filter(rule => {
    const levels = group[rule.mode ?? "innate"];
    const entry = isRecord(levels) && levels[rule.level];
    if (!isRecord(entry) || group.resourceName !== rule.resourceName || !isDeepStrictEqual(group.ability, rule.ability)) return false;
    const expected = rule.quantity ? { [rule.quantity]: rule.spells } : rule.spells;
    if (!isDeepStrictEqual(entry[rule.bucket], expected)) return false;
    if (!rule.mergePrepared) return true;
    const prepared = isRecord(group.prepared) && group.prepared[3];
    return Array.isArray(prepared) && prepared.filter(spell => spell === rule.mergePrepared).length === 1;
  }) ?? [];
}
