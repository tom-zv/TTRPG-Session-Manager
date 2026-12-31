import type { PcClass, PcPlayState, PcSheet, PcSheetCommand, PcSpell, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { WizardCasting } from "shared/DTO/pcSheets/wizard.js";
import type { PcCastOutcome, PcCommandOptions } from "../pcResources.js";
import { itemCastSpell, pcCastTiming, type PcCastRules } from "../pcCastingTime.js";
import { markCopy } from "../pcRangerMark.js";
import { activeWizardForm, canCastTransmuted } from "./shape.js";
import { summonsSpirit } from "./summons.js";
import { isWizard, wizardClass, wizardFeature, type WizardFeature } from "./features.js";
import { wardPool, wizardPool, wizardSlots, wizardSpend, type WizardCounter } from "./pools.js";
import { insufficient, unavailable, wizardSource, wizardState, withWizard, type WizardPlan } from "./state.js";
import { pcIncapacitated } from "../pcConditions.js";

type Cast = Extract<PcSheetCommand, { kind: "cast" }>;
export const slotRank = (sheet: PcSheet, payment: Cast["payment"]) =>
  payment.kind === "slot" ? sheet.calculated.pools.find(row => row.id === payment.poolId)?.slotLevel : undefined;

export function divinationSlots(sheet: PcSheet, rank = 6) {
  return wizardSlots(sheet).filter(row => row.spent > 0 && row.slotLevel! < Math.min(rank, 6));
}

/** The labels come from the server's imported printing. A bonus target and a spirit with its own block
 * are narrower than all Enchantments and Conjurations respectively. */
const additionalTarget = (spell: PcSpell) => spell.details?.higherLevels?.some(line =>
  /(?:target|affect) (?:one|an) additional (?:willing )?(?:creature|humanoid|beast)/i.test(line));

export function wizardCastChoices(sheet: PcSheet, entry: PcClass, spell: PcSpellView, payment: Cast["payment"]) {
  const own = spell.sourceId === wizardSource(sheet.build, entry)?.id;
  const rank = slotRank(sheet, payment);
  const school = spell.magic?.school;
  const held = (feature: WizardFeature) => !!wizardFeature(sheet.build, entry, feature);
  const abjuration = !!rank && school === "abjuration";
  const damage = !!spell.magic?.damage.length;
  const restore = rank && rank >= 2 && school === "divination" && held("expertDivination") ? divinationSlots(sheet, rank) : [];
  const options = {
    createWard: abjuration && held("ward") && !wardPool(sheet, entry),
    restore: restore.length > 0,
    overchannel: !!rank && rank <= 5 && own && damage && held("overchannel"),
    split: !!rank && school === "enchantment" && !!additionalTarget(spell) && held("split"),
    empower: !!rank && school === "transmutation" && !spell.magic?.attack && !spell.magic?.save && held("empoweredTransmutation"),
    splinter: !!rank && summonsSpirit(spell) && held("splinter"),
    thralls: !!spell.magic && /^animate dead$/i.test(spell.name) && held("thralls"),
    shape: !sheet.play.druid?.shape && !!spell.magic && /^polymorph$/i.test(spell.name) && held("shapeShifter"),
    bead: !!rank && rank <= 4 && held("abeyance"),
    fastRitual: own && payment.kind === "ritual" && held("awakened"),
    fromMind: own && held("mind"),
  } satisfies Record<Exclude<keyof WizardCasting, "classId">, boolean>;
  return { options, rank, restore };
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

/** Only a slot that was actually spent restores Instinctive Charm. */
export function wizardSlotPayment(sheet: PcSheet, play: PcPlayState, cast: PcCastOutcome) {
  const spell = sheet.calculated.spells.find(row => row.id === cast.spellId && row.sourceId === cast.sourceId);
  if (spell?.magic?.school !== "enchantment") return play;
  for (const entry of sheet.build.classes.filter(isWizard)) {
    const charm = wizardFeature(sheet.build, entry, "charm") && wizardPool(sheet, entry, "charm");
    if (charm && charm.spent) play = wizardSpend(play, charm, -1);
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

/** Called only for verified spell casts without an ordinary spell receipt. */
export function dedicatedWizardCastIssue(sheet: PcSheet, command: PcSheetCommand) {
  if (command.kind !== "castItem") return;
  const spell = itemCastSpell(sheet, command);
  if (spell && lostWizardSpell(sheet, spell)) return "One with the Word temporarily prevents casting this spell from any source.";
}

/** Rest choices close when casting resumes, even from a scroll, item or another class's dedicated action. */
export function closeWizardChoices(play: PcPlayState) {
  for (const state of play.wizards ?? []) {
    if (state.prepare || state.cantrip || state.mastery || state.scrivener || state.awaken || state.stoneReady) {
      play = withWizard(play, {
        ...state, prepare: undefined, cantrip: undefined, mastery: undefined, scrivener: undefined, awaken: undefined, stoneReady: undefined,
      });
    }
  }
  return play;
}

export function wizardCast(sheet: PcSheet, wizard: WizardCasting | undefined, plan: WizardPlan, services: PcCommandOptions): WizardPlan {
  if ("ok" in plan || !plan.cast) return plan;
  const { spellId, sourceId, payment } = plan.cast;
  const spell = sheet.calculated.spells.find(row => row.id === spellId && row.sourceId === sourceId);
  if (!spell) return unavailable("This spell is unavailable.");
  const wizards = sheet.build.classes.filter(isWizard);
  if (wizard && !wizards.some(entry => entry.id === wizard.classId)) return unavailable("This Wizard is unavailable.");
  if (!wizards.length) return plan;
  if (lostWizardSpell(sheet, spell)) return insufficient("One with the Word temporarily prevents casting this spell from any source.");
  let play = plan.change.play ?? sheet.play;
  let castLevel = plan.cast.castLevel;
  let replacedTempHp = plan.change.replacedTempHp;
  if (activeWizardForm(sheet.build, play) && !canCastTransmuted(spell)) {
    return insufficient("While shape-shifted, cast only Transmutations without costly or consumed components.");
  }
  for (const entry of wizards) {
    const choices = wizard?.classId === entry.id ? wizard : undefined;
    const state = { ...wizardState(play, entry) };
    const { options, rank, restore } = wizardCastChoices(sheet, entry, spell, payment);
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
      if (choices.split || choices.empower || choices.thralls) castLevel++;
      if (choices.overchannel) state.overchannel = (state.overchannel ?? 0) + 1;
      if (choices.shape) {
        const found = services.wizardBeast;
        if (!found || found.id !== choices.shape.beastId || found.beast.cr > sheet.calculated.level || pcIncapacitated(sheet.vitals)) {
          return unavailable("Choose a visible Beast with a Challenge Rating no higher than your level.");
        }
        if (sheet.context.authority.kind !== "persistent" && !services.wizardLive) return unavailable("Use the live encounter to apply Shape-Shifter.");
        if (!choices.shape.keepTemp || !play.tempHp) {
          if (play.tempHp) replacedTempHp = true;
          play = { ...play, tempHp: found.beast.hp };
        }
        state.form = { beast: found.beast, at: sheet.revisions.play + 1 };
      }
    }
    const ward = wardPool(sheet, entry);
    if (rank && spell.magic?.school === "abjuration" && ward?.spent) play = wizardSpend(play, ward, -Math.min(ward.spent, rank * 2));
    play = withWizard(play, state);
  }
  return {
    ...plan, cast: { ...plan.cast, castLevel },
    change: { ...plan.change, ...(replacedTempHp && { replacedTempHp }), ...(play !== sheet.play && { play }) },
  };
}
