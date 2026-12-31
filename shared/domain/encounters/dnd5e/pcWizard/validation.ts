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
    classId: checks.id, createWard: yes, restore: optional(slot), overchannel: yes, split: yes, empower: yes,
    splinter: yes, thralls: yes, shape: optional(object({ beastId: catalogId, keepTemp: yes })), bead: yes, fastRitual: yes, fromMind: yes,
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
    erase: object({ kind: choices("erase"), confirmed }),
    tome: object({ kind: choices("tome"), spell }),
  });
  const action = taggedVariant<WizardAction["kind"]>("kind", {
    stone: object({ kind: choices("stone"), benefits: list(choices(...STONE_BENEFITS), 2) }),
    lendStone: simply("lendStone"), takeStone: simply("takeStone"),
    masterStone: object({ kind: choices("masterStone"), effect: choices("transformation", "panacea", "life", "youth"), slot: optional(slot) }),
    resolveWard: simply("resolveWard"),
    fuelWard: object({ kind: choices("fuelWard"), slot }),
    restore: object({ kind: choices("restore"), slot }),
    recordPortent: object({ kind: choices("recordPortent"), rolls: list(integer(1, 20), 3, 1) }),
    portent: object({ kind: choices("portent"), index: integer(0, 2) }),
    endShape: simply("endShape"), future: simply("future"),
    surges: object({ kind: choices("surges"), count: integer(0, 10) }),
    recharge: object({ kind: choices("recharge"), feature: choices("teleport", "splinter", "illusorySelf"), slot }),
    word: object({ kind: choices("word"), spells, total: integer(3, 18), rests: integer(1, 6) }),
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
