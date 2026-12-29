import type { PcClass, PcPlayState, PcPoolId, PcSheet, PcSheetCommand, PcSpell, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { WizardCasting, WizardState } from "shared/DTO/pcSheets/wizard.js";
import type { PcCastOutcome, PcCommandOptions } from "../pcResources.js";
import { applyDamage } from "../entity.js";
import { itemCastSpell, itemSpellLevel, pcCastTiming, replacesConcentration, type PcCastRules, type PcCastTiming } from "../pcCastingTime.js";
import { markCopy } from "../pcRangerMark.js";
import { canCastTransmuted } from "./shape.js";
import { conjuredCreature } from "./summons.js";
import { expireVolumeTriggers, volumeTrigger } from "./volumePowers.js";
import { isWizard, wizardClass, wizardFeature, type WizardFeature } from "./features.js";
import { wardPool, wizardPool, wizardSlots, wizardSpend, type WizardCounter } from "./pools.js";
import { inBook, insufficient, unavailable, wizardSource, wizardSpells, wizardState, withWizard, type WizardPlan } from "./state.js";
import { pcIncapacitated } from "../pcConditions.js";

type Cast = Extract<PcSheetCommand, { kind: "cast" }>;
export const isCounter = (spell: PcSpell) => !!spell.magic && /^(counterspell|dispel magic)$/i.test(spell.name);
export function memoryLimit(spell: PcSpell | undefined, intelligence: number) {
  const minutes = Math.max(1, intelligence + 1) * 60;
  const duration = spell?.details?.duration?.match(/(\d+)\s+(minutes?|hours?|rounds?)/i);
  return duration ? Math.min(minutes, Number(duration[1]) * (/hour/i.test(duration[2]) ? 60 : /round/i.test(duration[2]) ? 0.1 : 1)) : minutes;
}

export const phantasm = (spell: PcSpell) => !!spell.magic && /^summon (beast|fey)$/i.test(spell.name);
export const grantIllusion = (spell: PcSpellView, payment: Cast["payment"]) => payment.kind === "freeUse" && phantasm(spell);
export const slotRank = (sheet: PcSheet, payment: Cast["payment"]) =>
  payment.kind === "slot" ? sheet.calculated.pools.find(row => row.id === payment.poolId)?.slotLevel : undefined;

export function divinationSlots(sheet: PcSheet, rank: number) {
  return wizardSlots(sheet).filter(row => row.spent > 0 && row.slotLevel! < rank && row.slotLevel! <= 5);
}

/** The labels come from the server's imported printing. A bonus target and a spirit with its own block
 * are narrower than all Enchantments and Conjurations respectively. */
const additionalTarget = (spell: PcSpell) => spell.details?.higherLevels?.some(line =>
  /(?:target|affect) (?:one|an) additional (?:willing )?(?:creature|humanoid|beast)/i.test(line));

export function wizardCastChoices(sheet: PcSheet, entry: PcClass, spell: PcSpellView, payment: Cast["payment"]) {
  const state = wizardState(sheet.play, entry);
  const own = spell.sourceId === wizardSource(sheet.build, entry)?.id;
  const rank = slotRank(sheet, payment);
  const school = spell.magic?.school;
  const held = (feature: WizardFeature) => !!wizardFeature(sheet.build, entry, feature);
  const abjuration = !!rank && school === "abjuration";
  const damage = !!spell.magic?.damage.length;
  const restore = rank && rank >= 2 && school === "divination" && held("expertDivination") ? divinationSlots(sheet, rank) : [];
  const types = rank && own && damage && held("awakened") ? wizardSpells(sheet, entry).flatMap(row => {
    if (row.level !== rank || row.id === spell.id || (row.spellId && row.spellId === spell.spellId) || !inBook(state, row)) return [];
    // A type mentioned in the donor spell counts even if it describes resistance rather than damage dealt.
    if (!row.magic) return [];
    const text = [...row.details?.paragraphs ?? [], ...row.details?.higherLevels ?? []].join(" ");
    const mentions = text.toLowerCase().match(/\b(?:acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)\b/g);
    return [...new Set([...row.magic.damage, ...mentions ?? []])].map(type => ({ spell: row.id, name: row.name, type }));
  }) : [];
  const options = {
    createWard: abjuration && held("ward") && !wardPool(sheet, entry),
    restore: restore.length > 0,
    overchannel: !!rank && rank <= 5 && own && damage && held("overchannel"),
    obscure: !!rank && school === "enchantment" && !!spell.magic?.charm && held("memories"),
    split: !!rank && school === "enchantment" && !!additionalTarget(spell) && held("split"),
    empower: !!rank && school === "transmutation" && !spell.magic?.attack && !spell.magic?.save && held("empoweredTransmutation"),
    phantasmal: !!rank && phantasm(spell) && held("phantasmal"),
    splinter: !!rank && conjuredCreature(spell) === "spirit" && held("splinter"),
    thralls: !!spell.magic && /^animate dead$/i.test(spell.name) && held("thralls"),
    shape: !sheet.play.druid?.shape && !!spell.magic && /^polymorph$/i.test(spell.name) && held("shapeShifter"),
    bead: !!rank && rank <= 4 && held("abeyance") && !state.bead,
    fastRitual: own && payment.kind === "ritual" && held("awakened"),
    fromMind: own && !!state.mind && held("mind"),
    replaceDamage: types.length > 0,
  } satisfies Record<Exclude<keyof WizardCasting, "classId">, boolean>;
  return { own, options, rank, restore, types };
}

export const castCounter = {
  createWard: "ward", split: "split", empower: "empoweredTransmutation", shape: "shapeShifter", bead: "abeyance",
  splinter: "splinter", fastRitual: "awakened", fromMind: "castFromMind",
} as const satisfies Partial<Record<keyof WizardCasting, WizardCounter>>;

export function lostWizardSpell(sheet: PcSheet, spell: Pick<PcSpell, "name" | "spellId"> & Partial<Pick<PcSpell, "id">>) {
  return sheet.build.classes.some(entry => {
    const lost = wizardState(sheet.play, entry).lost;
    if (!lost?.length || !wizardFeature(sheet.build, entry, "word")) return false;
    const ids = new Set(lost.flatMap(row => row.spells));
    return wizardSource(sheet.build, entry)?.spells.some(row => ids.has(row.id)
      && (row.id === spell.id || (row.spellId && row.spellId === spell.spellId) || row.name.toLowerCase() === spell.name.toLowerCase()));
  });
}

export function paidCast(sheet: PcSheet, state: WizardState) {
  const slot = state.cast?.slot;
  return slot && !slot.retained && (sheet.play.spent[slot.poolId] ?? 0) === slot.spent ? slot : undefined;
}

export function slottedCast(sheet: PcSheet, state: WizardState) {
  return state.cast?.slot?.retained ? state.cast.slot : paidCast(sheet, state);
}

/** A slotted cast still happened on a match. Only an actual expenditure can restore
 * Instinctive Charm or produce a refundable receipt for Spell Breaker. */
export function wizardSlotPayment(sheet: PcSheet, paid: PcPlayState, cast: PcCastOutcome, retained: boolean) {
  let play = paid;
  const spell = sheet.calculated.spells.find(row => row.id === cast.spellId && row.sourceId === cast.sourceId);
  for (const entry of sheet.build.classes.filter(isWizard)) {
    const state = wizardState(play, entry);
    if (retained && state.cast?.slot && state.cast.spell === cast.spellId) {
      play = withWizard(play, { ...state, cast: { ...state.cast, slot: { ...state.cast.slot, retained: true } } });
    }
    if (!retained && spell?.magic?.school === "enchantment" && wizardFeature(sheet.build, entry, "charm")) {
      const charm = wizardPool(sheet, entry, "charm");
      if (charm?.spent) play = wizardSpend(play, charm, -1);
    }
  }
  return play;
}

/** Resolve the printing and payment before deciding which active effect this cast interrupts.
 * A forged or spent Scribes choice cannot take the shorter route around the board. */
export function wizardCastingTime(
  sheet: PcSheet, spell: PcSpellView, payment: Cast["payment"], wizard?: WizardCasting, rules?: PcCastRules,
) {
  const entry = wizard?.fastRitual && wizardClass(sheet.build, wizard.classId);
  const fastRitual = !!entry && payment.kind === "ritual" && spell.sourceId === wizardSource(sheet.build, entry)?.id
    && !!wizardFeature(sheet.build, entry, "awakened") && !!wizardPool(sheet, entry, "awakened")?.current;
  const castLevel = slotRank(sheet, payment) ?? spell.level;
  // An official Hunter's Mark is known by its import, also when this viewer cannot read the printing.
  const mark = markCopy(sheet.huntersMarks, { sourceId: spell.sourceId, spellId: spell.id });
  return pcCastTiming(spell, { payment, castLevel }, { ...rules, fastRitual,
    ...(mark && { printed: { castingTime: "1 bonus action", concentration: true } }) });
}

/** XGE p60. An item or another class can still supply a cantrip during Arcane Deflection. */
export function deflectionIssue(sheet: PcSheet, level: number | undefined) {
  if (level !== 0 && sheet.play.wizards?.some(row => {
    const entry = row.deflection && wizardClass(sheet.build, row.classId);
    return entry && wizardFeature(sheet.build, entry, "deflection");
  })) return "Only cantrips until the end of your next turn. End Arcane Deflection first.";
}

/** Called only for verified spell casts without an ordinary spell receipt. */
export function dedicatedWizardCastIssue(sheet: PcSheet, command: PcSheetCommand, rules?: PcCastRules) {
  if (command.kind === "rest" || !sheet.play.wizards?.length) return;
  if (command.kind === "artificer" && (command.action.type === "mendCannon" || command.action.type === "joltToLife")) return;
  if (command.kind === "castItem") {
    const spell = itemCastSpell(sheet, command);
    if (spell && lostWizardSpell(sheet, spell)) return "One with the Word temporarily prevents casting this spell from any source.";
    return deflectionIssue(sheet, spell && itemSpellLevel(spell, rules?.catalog));
  }
  if (command.kind === "wizard" && command.action.kind === "useScroll") {
    const state = sheet.play.wizards.find(row => row.classId === command.classId);
    return deflectionIssue(sheet, state?.scrolls?.[command.action.index]?.level);
  }
  return deflectionIssue(sheet, undefined);
}

export function heldWizardConcentration(sheet: PcSheet) {
  for (const state of sheet.play.wizards ?? []) {
    if (state.form) return "Shape-Shifter";
    if (state.alteration) return "Alter Self";
    if (state.horizon) return "Event Horizon";
    if (state.density) return "Adjust Density";
    if (sheet.context.authority.kind === "persistent" && state.concentrating) return "your previous Concentration";
  }
}

/** Rest choices and the last spell's immediate benefits close when casting
 * resumes, even from a scroll, item or another class's dedicated action. */
export function closeWizardChoices(play: PcPlayState) {
  play = expireVolumeTriggers(play);
  for (const state of play.wizards ?? []) {
    if (state.cast || state.prepare || state.cantrip || state.mastery || state.scrivener || state.awaken || state.stoneReady) {
      play = withWizard(play, {
        ...state, cast: undefined, prepare: undefined, cantrip: undefined, mastery: undefined,
        scrivener: undefined, awaken: undefined, stoneReady: undefined,
      });
    }
  }
  return play;
}

export function wizardCast(
  sheet: PcSheet, wizard: WizardCasting | undefined, plan: WizardPlan, services: PcCommandOptions, timing: PcCastTiming | boolean = false,
): WizardPlan {
  if ("ok" in plan || !plan.cast) return plan;
  const { spellId, sourceId, payment } = plan.cast;
  const spell = sheet.calculated.spells.find(row => row.id === spellId && row.sourceId === sourceId);
  if (!spell) return unavailable("This spell is unavailable.");
  const wizards = sheet.build.classes.filter(isWizard);
  if (wizard && !wizards.some(entry => entry.id === wizard.classId)) return unavailable("This Wizard is unavailable.");
  if (!wizards.length) return plan;
  const actual = typeof timing === "boolean"
    ? wizardCastingTime(sheet, spell, payment, wizard, { ...services.monkCasting, longCast: timing }) : timing;
  const restricted = deflectionIssue(sheet, spell.level);
  if (restricted) return insufficient(restricted);
  if (lostWizardSpell(sheet, spell)) return insufficient("One with the Word temporarily prevents casting this spell from any source.");
  let play = plan.change.play ?? sheet.play;
  let castLevel = plan.cast.castLevel;
  let currentHp = plan.change.currentHp;
  let damageTaken = plan.change.damageTaken;
  let replacedTempHp = plan.change.replacedTempHp;
  for (const entry of wizards) {
    const choices = wizard?.classId === entry.id ? wizard : undefined;
    const state = { ...wizardState(play, entry) };
    const held = (key: WizardFeature) => wizardFeature(sheet.build, entry, key);
    if (state.form && held("shapeShifter") && !canCastTransmuted(spell)) {
      return insufficient("While shape-shifted, cast only Transmutations without costly or consumed components.");
    }
    if (state.form && replacesConcentration(actual)) {
      if (sheet.context.authority.kind !== "persistent" && !services.wizardLive) return unavailable("End Shape-Shifter on the live board before this cast.");
      if (state.form.temporary) play = { ...play, tempHp: 0 };
      delete state.form;
    }
    const { options, rank, restore, types, own } = wizardCastChoices(sheet, entry, spell, payment);
    if (choices) {
      for (const key of Object.keys(options) as (keyof typeof options)[]) {
        if (choices[key] && !options[key]) return unavailable("This spell or payment cannot use that Wizard benefit.");
      }
      for (const [key, resource] of Object.entries(castCounter)) {
        if (!choices[key as keyof typeof castCounter]) continue;
        const pool = wizardPool(sheet, entry, resource);
        if (!pool?.current) return insufficient("No use of this Wizard benefit remains.");
        play = wizardSpend(play, pool);
      }
      if (choices.restore) {
        const slot = restore.find(row => row.id === choices.restore);
        if (!slot) return insufficient("Recover an expended lower-level slot of level 5 or less.");
        play = wizardSpend(play, slot, -1);
      }
      const other = choices.replaceDamage;
      if (other && !types.some(row => row.spell === other.spell && row.type === other.type)) {
        return unavailable("Use a different spell in your book of the level of the slot expended.");
      }
      if (choices.split || choices.empower || choices.thralls) castLevel++;
      if (choices.obscure) state.memory = { spell: spell.id, target: choices.obscure };
      if (choices.shape) {
        if (sheet.play.druid?.shape) return unavailable("Leave your current Beast form before using Shape-Shifter.");
        const found = services.wizardBeast;
        if (!found || found.id !== choices.shape.beastId || found.beast.cr > sheet.calculated.level || pcIncapacitated(sheet.vitals)) {
          return unavailable("Choose a visible Beast with a Challenge Rating no higher than your level.");
        }
        if (sheet.context.authority.kind !== "persistent" && !services.wizardLive) return unavailable("Use the live encounter to apply Shape-Shifter.");
        const keep = choices.shape.keepTemp && play.tempHp > 0;
        if (!keep) {
          if (play.tempHp) replacedTempHp = true;
          play = { ...play, tempHp: found.beast.hp };
        }
        state.form = { beast: found.beast, at: sheet.revisions.play + 1, ...(!keep && { temporary: true }) };
        if (services.wizardLive) state.form.board = { application: services.wizardLive.effectId };
        delete state.alteration;
      }
      if (choices.bead) state.bead = { spell: spell.id, rank: castLevel, attack: spell.attack, dc: spell.dc };
    }
    const illusion = choices?.phantasmal || (own && held("phantasmal") && grantIllusion(spell, payment));
    const school = illusion ? "illusion" : spell.magic?.school;
    if (rank && school === "illusion" && held("reality")) {
      state.illusions = [{ spell: spell.id }, ...state.illusions ?? []].slice(0, 32);
    }
    const ward = wardPool(sheet, entry);
    if (rank && school === "abjuration" && ward?.spent) play = wizardSpend(play, ward, -Math.min(ward.spent, rank * 2));
    let backlash: number | undefined;
    if (choices?.overchannel && rank) {
      state.overchannel = (state.overchannel ?? 0) + 1;
      if (state.overchannel > 1 && services.rollDie) {
        backlash = 0;
        for (let i = 0; i < rank * state.overchannel; i++) backlash += services.rollDie(12);
        if (sheet.context.authority.kind === "persistent") {
          const damage = applyDamage(sheet.vitals, backlash);
          damageTaken = backlash;
          currentHp = damage.currentHp;
          play = { ...play, tempHp: damage.tempHp };
        }
      }
    }
    // Keep just the decisions supported by this cast, not a log of the character's spell history.
    const receipt = payment.kind === "slot" && rank && play.spent[payment.poolId]
      ? { poolId: payment.poolId, spent: play.spent[payment.poolId]! } : undefined;
    const resolve = !!(receipt && (options.createWard || options.restore || (isCounter(spell) && held("spellBreaker"))))
      || !!(isCounter(spell) && held("surge"));
    const effects = illusion ? { ...choices, classId: entry.id, phantasmal: true as const } : choices;
    const volumes = state.form || wizardState(sheet.play, entry).form ? [] : sheet.inventory.items
      .filter(row => volumeTrigger(row, spell, own, { rank: castLevel, options: effects })).map(row => row.rowId);
    if (spell.magic?.save && state.volumes?.some(row => row.semblance)) {
      state.volumes = state.volumes.map(row => ({ ...row, semblance: undefined }));
    }
    const situational = (own && !!held("surge") && !!spell.magic?.damage.length)
      || (!!rank && ((!!held("undeadBook") && school === "necromancy") || (!!held("durable") && !!conjuredCreature(spell, castLevel))))
      || (!!held("alteration") && /^alter self$/i.test(spell.name)) || (!!held("undeadBook") && /^find familiar$/i.test(spell.name))
      || (!!held("reality") && !!rank && school === "illusion")
      || (!!held("victory") && spell.magic?.castingUnit === "action") || (!!held("stone") && !!rank && school === "transmutation");
    if (choices || resolve || situational || volumes.length) {
      const options = effects?.shape ? { ...effects, shape: undefined } : effects;
      state.cast = { spell: spell.id, rank: castLevel, slot: receipt, options, backlash, ...(volumes.length ? { volumes } : {}) };
    }
    play = withWizard(play, state);
  }
  return {
    ...plan, cast: { ...plan.cast, castLevel },
    change: {
      ...plan.change, ...(replacedTempHp && { replacedTempHp }), ...(play !== sheet.play && { play }),
      ...(currentHp !== undefined && { currentHp }), ...(damageTaken !== undefined && { damageTaken }),
    },
  };
}

export function spentSlot(sheet: PcSheet, id: PcPoolId) {
  return wizardSlots(sheet).find(row => row.id === id && row.spent > 0);
}
