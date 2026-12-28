import { SPELL_CASTING_UNITS } from "../../../dnd5e/spell.js";
import { STONE_BENEFITS } from "shared/DTO/pcSheets/wizard.js";
import type { PcSpellFacts, WizardAction, WizardBookAction, WizardCasting, WizardVolumeAction } from "shared/DTO/pcSheets/wizard.js";
import type { PcValidationChecks } from "../pcSheetValidation.js";

export function wizardChecks(checks: PcValidationChecks) {
  const { choices, confirmed, integer, label, list, object, optional, taggedVariant, featureId, catalogId } = checks;
  const slot = checks.slotPoolId;
  const spell = featureId;
  const simply = (kind: WizardAction["kind"]) => object({ kind: choices(kind) });
  const yes = optional(confirmed);
  const cast = object<WizardCasting>({
    classId: checks.id, createWard: yes, restore: optional(slot), overchannel: yes, split: yes, empower: yes, phantasmal: yes,
    obscure: optional(label), splinter: yes, thralls: yes, shape: optional(object({ beastId: catalogId, keepTemp: yes })), bead: yes, fastRitual: yes, fromMind: yes, replaceDamage: optional(object({ spell, type: label })),
  });
  const spells = list(spell);
  const costs = { payment: choices("purse", "paid"), quill: optional(confirmed) };
  const book = taggedVariant<WizardBookAction["kind"]>("kind", {
    copy: object({ kind: choices("copy"), ...costs, spellId: catalogId, from: choices("book", "library", "scroll", "volume"), arcana: optional(integer(-100, 200)) }),
    cantrip: object({ kind: choices("cantrip"), replace: spell, spellId: catalogId }),
    mastery: object({ kind: choices("mastery"), replace: spell, spellId: catalogId }),
  });
  const volume = taggedVariant<WizardVolumeAction["kind"]>("kind", {
    write: object({ kind: choices("write"), spells, ...costs }),
    study: object({ kind: choices("study"), replace: spell, spell, studied: confirmed }),
    seal: object({ kind: choices("seal") }), unseal: object({ kind: choices("unseal") }),
    semblance: object({ kind: choices("semblance") }), endSemblance: object({ kind: choices("endSemblance") }),
    acceptHp: object({ kind: choices("acceptHp"), replace: choices(true, false) }),
    erase: object({ kind: choices("erase"), confirmed }),
    tome: object({ kind: choices("tome"), spell }),
    transform: object({ kind: choices("transform"), charges: integer(1, 3), object: label, confirmed }),
    adjust: object({ kind: choices("adjust"), bonus: choices(true, false), confirmed }),
    escape: object({ kind: choices("escape"), confirmed }),
    enhance: object({ kind: choices("enhance"), spell, self: yes, oneCreature: yes, confirmed }),
  });
  const action = taggedVariant<WizardAction["kind"]>("kind", {
    stone: object({ kind: choices("stone"), benefits: list(choices(...STONE_BENEFITS), 2) }),
    lendStone: simply("lendStone"), takeStone: simply("takeStone"),
    masterStone: object({ kind: choices("masterStone"), effect: choices("transformation", "panacea", "life", "youth"), self: yes, slot: optional(slot) }),
    resolveWard: simply("resolveWard"),
    fuelWard: object({ kind: choices("fuelWard"), slot }),
    defense: object({ kind: choices("defense"), slot }),
    projectWard: object({ kind: choices("projectWard"), amount: integer(1) }),
    absorb: object({ kind: choices("absorb"), amount: integer(1) }),
    resolveSpell: object({ kind: choices("resolveSpell"), stopped: choices(true, false) }),
    restore: object({ kind: choices("restore"), slot }),
    nextTurn: simply("nextTurn"), seeInvisible: simply("seeInvisible"), endSight: simply("endSight"), endMemory: simply("endMemory"),
    solid: object({ kind: choices("solid"), index: integer(), object: label }),
    endIllusion: object({ kind: choices("endIllusion"), index: integer() }),
    memory: object({ kind: choices("memory"), minutes: integer(0, 660) }),
    recordPortent: object({ kind: choices("recordPortent"), rolls: list(integer(1, 20), 3, 2) }),
    portent: object({ kind: choices("portent"), index: integer(0, 2) }),
    eye: object({ kind: choices("eye"), sight: choices("darkvision", "comprehension", "invisibility") }),
    sing: simply("sing"), quiet: simply("quiet"), endDeflection: simply("endDeflection"), surge: simply("surge"),
    endMind: simply("endMind"), releaseBead: simply("releaseBead"), endGravity: simply("endGravity"),
    endShape: simply("endShape"), endAlteration: simply("endAlteration"),
    deflect: object({ kind: choices("deflect"), against: choices("armor", "save") }),
    maintainShape: simply("maintainShape"),
    concentrate: object({ kind: choices("concentrate"), active: choices(true, false) }),
    recharge: object({ kind: choices("recharge"), feature: choices("teleport", "splinter", "illusorySelf"), slot }),
    mind: object({ kind: choices("mind"), slot: optional(slot) }),
    horizon: object({ kind: choices("horizon"), slot: optional(slot) }),
    word: object({ kind: choices("word"), spells, total: integer(3, 18), rests: integer(1, 6) }),
    density: object({ kind: choices("density"), effect: choices("light", "heavy", "other") }),
    future: object({ kind: choices("future"), outcome: choices("success", "failure") }),
    familiar: object({ kind: choices("familiar"), form: choices("skeleton", "zombie", "undead", "normal") }),
    alter: object({ kind: choices("alter"), form: choices("aquatic", "appearance", "weapons") }),
    harvest: simply("harvest"), extinguish: object({ kind: choices("extinguish"), slot }),
    use: object({ kind: choices("use"), feature: choices("teleport", "hypnotic", "charm", "illusorySelf", "deathsMaster", "chronalShift", "stasis", "attraction") }),
    backup: object({ kind: choices("backup"), ...costs, spells }),
    rebuild: object({ kind: choices("rebuild"), ...costs, spells }),
    loseBook: object({ kind: choices("loseBook") }),
    findBook: object({ kind: choices("findBook") }),
    awakenBook: object({ kind: choices("awakenBook") }),
    prepare: object({ kind: choices("prepare"), spells, grimoire: optional(checks.rowId) }),
    scribe: object({ kind: choices("scribe"), ...costs, spell }),
    useScroll: object({ kind: choices("useScroll"), index: integer() }),
    scrivener: object({ kind: choices("scrivener"), spell }),
    useScrivener: object({ kind: choices("useScrivener") }),
  });
  const facts = object<PcSpellFacts>({
    school: label, castingUnit: choices(...SPELL_CASTING_UNITS), rangeFeet: optional(integer()),
    damage: list(label), attack: optional(confirmed), save: optional(confirmed), charm: optional(confirmed),
  });
  return { action, book, facts, cast, volume };
}
