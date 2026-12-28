import type { PcBuild, PcPlayState, PcSheet, PcSheetCommand, PcSpell } from "shared/DTO/pcSheets/types.js";
import type { MageCast, MageSpell } from "shared/DTO/pcSheets/warcraft.js";
import { incapacitatedInShape } from "../pcWizard/shape.js";
import { insufficient, unavailable, type WizardSuccess } from "../pcWizard/state.js";
import { mageFeats } from "./identity.js";

type Feats = ReturnType<typeof mageFeats>;

// The import omits the caster's melee spell attack in revised Conjure Fey (XPHB PDF 257).
const attackRoll = (spell: MageSpell) => !!spell.magic && (spell.magic.attack === true ||
  (spell.source === "XPHB" && spell.name === "Conjure Fey"));

export function mageDamageTypes(spell: MageSpell, replaced?: string) {
  return (replaced ? [replaced] : spell.magic?.damage ?? []).map(type => type.toLowerCase());
}

function relevant(feats: Feats, spell: MageSpell, replaced?: string) {
  if (!spell.magic) return false;
  const types = mageDamageTypes(spell, replaced);
  return feats.clearcasting && (attackRoll(spell) || types.includes("force"))
    || feats.frost && types.includes("cold") || feats.streak && types.includes("fire");
}

const sameSpell = (cast: MageCast, spell: PcSpell) => spell.id === cast.spellId && spell.spellId === cast.printing;
export function lastMageSpell(sheet: PcSheet) {
  const cast = sheet.play.mageCast;
  if (cast?.external) return cast.external;
  return cast && sheet.calculated.spells.find(row => row.sourceId === cast.sourceId && sameSpell(cast, row));
}

export function clearcastingTrigger(sheet: PcSheet) {
  const spell = lastMageSpell(sheet);
  return spell && attackRoll(spell) && mageFeats(sheet.build).clearcasting ? spell : undefined;
}

export const clearcastingCantrip = (spell: PcSpell) => !spell.level && spell.magic?.castingUnit === "action";

/** A confirmation attaches to a paid spell, never to arbitrary damage or a named weapon attack.
 * Validate the new spell and its exact payment with the ordinary caster as well. */
export function checkClearcasting(sheet: PcSheet, command: Extract<PcSheetCommand, { kind: "cast" }>, live: boolean) {
  const trigger = command.clearcasting;
  if (!trigger) return;
  if (!trigger.critical || !clearcastingTrigger(sheet) || trigger.at !== sheet.play.mageCast?.at) {
    return unavailable("Clearcasting requires a Critical Hit on the current spell’s attack roll.");
  }
  const spell = sheet.calculated.spells.find(row => row.sourceId === command.sourceId && row.id === command.spellId);
  if (!spell || !clearcastingCantrip(spell) || command.payment.kind === "ritual" || command.payment.kind === "slot") {
    return unavailable("Choose a cantrip with a casting time of one action.");
  }
  const authority = sheet.context.authority;
  if (authority.kind !== "persistent" && !live) return unavailable("Use Clearcasting on your bound encounter sheet.");
  if (incapacitatedInShape(sheet.vitals) || (authority.kind === "live" && authority.combat.reactionUsed)) {
    return insufficient("Clearcasting needs an available Reaction.");
  }
}

function setCast(play: PcPlayState, mageCast?: MageCast) {
  if (mageCast) return { ...play, mageCast };
  if (!play.mageCast) return play;
  const next = { ...play };
  delete next.mageCast;
  return next;
}

export function reconcileMageCast(build: PcBuild, play: PcPlayState) {
  const cast = play.mageCast;
  if (!cast) return play;
  const row = cast.external ?? build.spellSources.find(source => source.id === cast.sourceId)?.spells.find(spell => sameSpell(cast, spell));
  return row && relevant(mageFeats(build), row, cast.replaced) ? play : setCast(play);
}

function mageScroll(sheet: PcSheet, command: PcSheetCommand) {
  if (command.kind !== "wizard") return;
  const { action, classId } = command;
  const state = sheet.play.wizards?.find(row => row.classId === classId);
  if (action.kind === "useScroll") return state?.scrolls?.[action.index];
  if (action.kind === "useScrivener" && state?.scroll) {
    const spell = sheet.calculated.spells.find(row => row.id === state.scroll);
    if (spell) return { ...spell, level: spell.level + 1 };
  }
}

/** Called only on a checked cast, including a class-specific cast, or to retire its immediate window. */
export function rememberMageCast(
  sheet: PcSheet, command: PcSheetCommand, { cast, change }: WizardSuccess, itemSpell?: MageSpell & { level: number },
) {
  if (!cast && !change.castsSpell && !change.castSlot && command.kind !== "rest") return;
  const before = change.play ?? sheet.play;
  let next: MageCast | undefined;
  const feats = mageFeats(sheet.build);
  if (feats.clearcasting || feats.frost || feats.streak) {
    const at = sheet.revisions.play + 1;
    if (cast) {
      const { sourceId, spellId, castLevel } = cast;
      const spell = sheet.calculated.spells.find(row => row.id === spellId && row.sourceId === sourceId);
      const replaced = command.kind === "cast" ? command.wizard?.replaceDamage?.type : undefined;
      if (spell && relevant(feats, spell, replaced)) {
        next = { sourceId, spellId, rank: castLevel, at, printing: spell.spellId, replaced };
      }
    } else if (change.castsSpell) {
      const spell = command.kind === "castItem" ? itemSpell : mageScroll(sheet, command);
      if (spell?.magic && relevant(feats, spell)) {
        const { name, source, magic: { damage, attack } } = spell;
        next = { at, rank: spell.level, external: { name, source, magic: { damage, attack } } };
      }
    }
  }
  const play = setCast(before, next);
  if (play !== before) change.play = play;
}
