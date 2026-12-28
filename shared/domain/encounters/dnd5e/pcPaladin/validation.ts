import type { WriteIssue } from "../../../writeValidation.js";
import {
  EBON_RUNES, UNDEAD_FORMS, LESSER_RESTORATION, GREATER_RESTORATION,
  GROUP_CHANNELS, PALADIN_CAPSTONES, PALADIN_CONDITIONS, PALADIN_ELEMENTS, STEED_TYPES, type PaladinAction, type PaladinReaction,
} from "shared/DTO/pcSheets/paladin.js";
import { PALADIN_TRAITS } from "./traits.js";

type Check = (value: unknown, path: string) => WriteIssue | undefined;
interface Checks {
  object: (shape: Record<string, Check>) => Check;
  taggedVariant: (key: string, variants: Record<string, Check>) => Check;
  choices: (...allowed: (string | number | boolean | null)[]) => Check;
  integer: (min?: number, max?: number) => Check;
  optional: (check: Check) => Check;
  list: (check: Check, max?: number, min?: number) => Check;
  label: Check;
  flag: Check;
  id: Check;
  rowId: Check;
  revision: Check;
  poolId: Check;
  payment: Check;
  artificer: Check;
  prayer: Check;
}

/** Use the sheet's strict tagged objects, bounded integers and labels at the existing command boundary. */
export function paladinActionCheck({ object, taggedVariant, choices, integer, optional, list, label, flag, id, rowId, revision, poolId, payment, artificer, prayer }: Checks): Check {
  const action = (kind: PaladinAction["kind"], fields: Record<string, Check> = {}) => object({ kind: choices(kind), devout: optional(poolId), ...fields });
  const feet = integer(0, 10000);
  const target = { name: label, feet };
  const casting = { sourceId: id, spellId: id, payment, artificer };
  const cast = object(casting);
  const visible = { ...target, visible: flag };
  const absorb = { target: object(target), damage: integer(1), apply: flag };
  const reaction = taggedVariant("rule", {
    runicMastery: object({ rule: choices("runicMastery"), target: object(target), visible: flag, damage: integer(0) }),
    intercept: object({ rule: choices("intercept"), target: object(target), visible: flag, held: flag, damage: integer(1), roll: integer(1, 10) }),
    protect: object({ rule: choices("protect"), target: object(target), visible: flag, held: flag }),
    gloriousDefense: object({ rule: choices("gloriousDefense"), other: optional(object({ ...visible, ac: integer(0, 100) })), attack: integer(-100, 200), critical: flag, inRange: flag }),
    legend: object({ rule: choices("legend"), roll: integer(1, 20), modifier: integer(-100, 100) }),
    scion: object({ rule: choices("scion"), ally: optional(object(target)), covered: flag }),
    relentless: object({ rule: choices("relentless"), move: feet }),
    soul: object({ rule: choices("soul"), target: object(target), reach: feet }),
    rebuke: object({ rule: choices("rebuke"), damage: integer(), element: choices(...PALADIN_ELEMENTS), roll: integer(2, 20), saved: flag, apply: flag }),
    allegiance: object({ rule: choices("allegiance"), ...absorb }),
    guardian: object({ rule: choices("guardian"), ...absorb }),
    violent: object({ rule: choices("violent"), attacker: object(target), damage: integer(1), saved: flag }),
    vigilant: object({ rule: choices("vigilant"), other: optional(object(visible)), ability: choices("int", "wis", "cha"), roll: integer(2, 16) }),
  } satisfies Record<PaladinReaction["rule"], Check>);
  const rider = taggedVariant("kind", {
    inspiring: object({ kind: choices("inspiring"), rolled: integer(2, 16),
      shares: list(object({ ...target, self: flag, hp: integer(1, 36), temporary: optional(choices("keep", "replace")) }), 36, 1) }),
    dao: object({ kind: choices("dao") }),
    djinni: object({ kind: choices("djinni"), feet, visible: flag, unoccupied: flag }),
    efreeti: object({ kind: choices("efreeti"), second: object(target), visible: flag }),
    marid: object({ kind: choices("marid"), others: list(object(target)) }),
  });
  const recipients = {
    self: object({ kind: choices("self") }),
    board: object({ kind: choices("board"), encounterId: integer(), instanceId: integer(), hp: integer(), max: integer(1) }),
    other: object({ kind: choices("other"), ...target, bloodied: flag, missing: optional(integer()) }),
  };
  const healing = taggedVariant("kind", recipients);
  const withSteed = taggedVariant("kind", { ...recipients, steed: object({ kind: choices("steed"), feet }) });
  const recipient = object({
    target: withSteed,
    rolled: integer(1, 144), light: optional(integer(1, 6)),
  });
  return taggedVariant("kind", {
    spellHeal: action("spellHeal", { cast, targets: list(recipient, 6), center: optional(feet), confirmed: optional(flag),
      near: optional(flag), swift: optional(flag), prayer: optional(prayer) }),
    vitality: action("vitality", { recipient, near: optional(flag) }),
    restore: action("restore", {
      cast, target: healing, effect: choices(...LESSER_RESTORATION, ...GREATER_RESTORATION),
      conditionId: optional(id), source: optional(label), swift: optional(flag),
      attunement: optional(object({ rowId, revision, cursed: choices(true) })),
      dust: optional(taggedVariant("kind", {
        table: object({ kind: choices("table"), valueGp: integer(100), consumed: choices(true) }),
        carried: object({ kind: choices("carried"), rowId, revision }),
      })),
    }),
    ebonSpell: action("ebonSpell", { cast, roll: optional(integer(1, 120)), healing: optional(integer(4, 24)), center: optional(feet),
      visible: optional(flag), placed: optional(flag), targets: list(object({ ...target, saved: flag }), 80) }),
    curseSave: action("curseSave", { index: integer(0, 99), total: integer(-100, 200), roll: integer(1, 6) }),
    vampiricHeal: action("vampiricHeal", { healing: integer(1), extra: integer(1, 54) }),
    restoreMastery: action("restoreMastery", { slotId: poolId }),
    frostMastery: action("frostMastery", { cone: flag, roll: integer(8, 48), targets: list(object({ ...target, saved: flag }), 80) }),
    undeadSpirit: action("undeadSpirit", { cast, form: choices(...UNDEAD_FORMS), feet, unoccupied: flag, visible: flag, skull: flag, mastery: flag }),
    spiritAttack: action("spiritAttack", { index: integer(0, 99), target: object(target), result: choices("miss", "hit", "critical"),
      roll: optional(integer(1, 16)), poisoned: optional(flag) }),
    spiritHp: action("spiritHp", { index: integer(0, 99), change: choices("heal", "damage"), amount: integer(1) }),
    spiritDodge: action("spiritDodge", { index: integer(0, 99) }),
    inscribe: action("inscribe", { rune: choices(...EBON_RUNES), weapon: label, held: flag, temporary: optional(choices("keep", "replace")) }),
    restBlood: action("restBlood", { temporary: choices("keep", "replace") }),
    wield: action("wield", { wielded: flag }),
    blood: action("blood", { enemy: label, reducedToZero: flag, temporary: optional(choices("keep", "replace")) }),
    deathCoil: action("deathCoil", { target: withSteed, visible: flag, dice: integer(1, 20), roll: integer(1, 160),
      result: choices("healed", "saved", "failed"), undead: flag }),
    attack: action("attack", {
      weapon: label, grip: choices("one", "two", "throw", "shoot"), mode: choices("normal", "light", "nick", "cleave"),
      target: object(target), result: choices("miss", "hit", "critical"), dice: list(integer(1, 100), 40),
      decayRoll: optional(integer(1, 12)), runicRoll: optional(integer(1, 16)), frostRoll: optional(integer(1, 8)),
      radiantRoll: optional(integer(1, 16)), favorRoll: optional(integer(1, 8)), mantleRoll: optional(integer(1, 8)),
      mounted: optional(flag), otherHeld: optional(flag),
      object: optional(flag), radiant: optional(flag), otherCopy: optional(flag), cleaveFeet: optional(feet), revision: integer(),
      mastery: optional(taggedVariant("kind", {
        Cleave: object({ kind: choices("Cleave") }), Graze: object({ kind: choices("Graze") }), Sap: object({ kind: choices("Sap") }),
        Push: object({ kind: choices("Push"), feet: integer(0, 10), largeOrSmaller: flag }),
        Slow: object({ kind: choices("Slow"), dealtDamage: flag }), Vex: object({ kind: choices("Vex"), dealtDamage: flag }),
        Topple: object({ kind: choices("Topple"), saved: flag }),
      })),
    }),
    grappleDamage: action("grappleDamage", { target: label, rolled: integer(1, 4), start: flag }),
    removeMark: action("removeMark", { target: label, property: choices("Sap", "Slow", "Vex") }),
    prepare: action("prepare", { outgoing: id, spellId: integer(1) }),
    blessed: action("blessed", { outgoing: id, spellId: integer(1) }),
    arcane: action("arcane", { outgoing: id, spellId: integer(1) }),
    mastery: action("mastery", { weapons: list(label, 2, 2) }),
    reaction: action("reaction", { triggered: flag, reaction }),
    sentinel: action("sentinel", { target: healing, notKilled: flag, incoming: optional(integer(1)) }),
    spirit: action("spirit", { target: healing, endInCombat: flag, roll: integer(1, 6) }),
    scornful: action("scornful", { attacker: label, hit: flag }),
    capstone: action("capstone", { rule: choices(...PALADIN_CAPSTONES), mode: choices("activate", "restore"), slotId: optional(poolId) }),
    swift: action("swift", { cast: object({ ...casting, plantGrowth: optional(choices("overgrowth", "enrichment")) }) }),
    legendHit: action("legendHit", { missed: flag }),
    shadow: action("shadow", { target: object(target), result: choices("miss", "hit", "critical") }),
    banish: action("banish", { creature: label, damaged: flag, saved: flag, native: flag }),
    emissary: action("emissary", { creature: label, event: choices("aggression", "hit", "other"), damage: optional(integer()) }),
    group: action("group", {
      rule: choices(...GROUP_CHANNELS), targets: list(object(target)), confirmed: flag,
      cr: optional(choices(0.125, 0.25, 0.5, ...Array.from({ length: 31 }, (_, i) => i))),
    }),
    resolve: action("resolve", { group: integer(), target: label, result: choices("saved", "failed", "end") }),
    sacredWeapon: action("sacredWeapon", { held: flag, weapon: label, weaponId: optional(label) }),
    vow: action("vow", { target: object(target), visible: flag }),
    transfer: action("transfer", { target: object(target), dropped: flag }),
    athlete: action("athlete"),
    peace: action("peace"),
    guided: action("guided", { attack: integer(-100, 200), undecided: flag }),
    tide: action("tide", { confirmed: flag, rolled: integer(1, 6), targets: list(object(target)), self: optional(healing) }),
    strike: action("strike", {
      hit: choices("melee", "thrown", "unarmed", "ranged"), target: label, foe: choices("creature", "celestial", "fiend", "undead", "object"),
      leech: optional(integer(1, 36)), scourgeSaved: optional(flag),
      runic: optional(taggedVariant("rune", {
        Blood: object({ rune: choices("Blood"), dealt: integer(0, 1000) }),
        Frost: object({ rune: choices("Frost"), roll: integer(2, 12) }),
        Unholy: object({ rune: choices("Unholy") }),
      })),
      critical: flag, cast: optional(cast), rider: optional(rider), radiant: optional(integer(1)), fromAttack: optional(choices(true)),
    }),
    favor: action("favor", { cast }),
    spellAura: action("spellAura", { cast, swift: optional(flag) }),
    endSpell: action("endSpell", { index: integer(0, 99) }),
    focusSave: action("focusSave", { total: integer(-100, 200) }),
    consecrate: action("consecrate", { cast, swift: optional(flag) }),
    consecration: action("consecration", { target: object(target), start: flag, covered: flag, rolled: integer(1, 8) }),
    divineShield: action("divineShield", { cast, incoming: integer(1) }),
    guidedPrayer: action("guidedPrayer", { cast, triggered: flag, rolled: integer(8, 32), light: optional(integer(1, 6)), near: optional(flag) }),
    summon: action("summon", { cast, form: label, type: choices(...STEED_TYPES), feet, unoccupied: flag, swift: optional(flag) }),
    mount: action("mount", { riding: flag, feet }),
    steedHp: action("steedHp", { amount: integer(1), change: choices("damage", "heal", "die") }),
    steedFall: action("steedFall", { total: integer(-100, 200) }),
    steedCounter: action("steedCounter", { counter: choices("hitDie", "ability"), change: choices("spend", "restore") }),
    riderDied: action("riderDied"),
    bond: action("bond", { restored: integer(1), rank: integer(1, 9), feet }),
    steedAction: action("steedAction", { action: choices("Slam", "Dash", "Disengage", "Dodge"), feet }),
    touch: action("touch", { target: withSteed, feet, rolled: integer(2, 16) }),
    ghostlyStride: action("ghostlyStride", { inside: optional(object({ mount: integer(1, 10), rider: optional(integer(1, 10)) })) }),
    step: action("step", { feet, unoccupied: flag }),
    glare: action("glare", { target: object(target), visible: flag }),
    hands: action("hands", { target: withSteed, hp: integer(0, 100), remove: list(choices(...PALADIN_CONDITIONS), 7), light: optional(integer(1, 6)) }),
    infusion: action("infusion", { radiant: integer(1) }),
    element: action("element", { element: choices(...PALADIN_ELEMENTS) }),
    protection: action("protection", { from: optional(object({ name: label, bonus: integer(1, 10) })) }),
    turn: action("turn", { step: choices("start", "end", "stop") }),
    end: action("end", { effect: choices(...Object.keys(PALADIN_TRAITS)) }),
    sense: action("sense"),
    beacon: action("beacon", { ally: object(target) }),
  } satisfies Record<PaladinAction["kind"], Check>);
}
