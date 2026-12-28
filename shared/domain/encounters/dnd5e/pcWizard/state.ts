import type { PcBuild, PcClass, PcPlayState, PcSheet, PcSpell, PcSpellId, PcSpellSource, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { WizardState } from "shared/DTO/pcSheets/wizard.js";
import type { PcCommandResult } from "../pcResources.js";
import { sameJson } from "../../../sameJson.js";
import { WARD_PREFIX, wardId } from "./pools.js";
import { isWizard, wizardClass, wizardFeature, type WizardFeature } from "./features.js";

export type WizardFailure = Extract<PcCommandResult, { ok: false }>;
export type WizardSuccess = Omit<Extract<PcCommandResult, { ok: true }>, "ok" | "revisions">;
export type WizardPlan = WizardSuccess | WizardFailure;
export const unavailable = (message: string): WizardFailure => ({
  ok: false, issue: { kind: "conflict", reason: "eligibility", message, domain: "build" },
});
export const insufficient = (message: string): WizardFailure => ({
  ok: false, issue: { kind: "conflict", reason: "resource", message, domain: "play" },
});

export function wizardState(play: PcPlayState, entry: PcClass): WizardState {
  return play.wizards?.find(row => row.classId === entry.id) ?? { classId: entry.id };
}

export function withWizard(play: PcPlayState, next: WizardState): PcPlayState {
  const rows = [...play.wizards ?? []];
  const index = rows.findIndex(row => row.classId === next.classId);
  const kept = Object.fromEntries(Object.entries(next).filter(([key, value]) => value !== undefined && (key === "lentStone" || !Array.isArray(value) || value.length)));
  const values = Object.keys(kept).length > 1 ? [kept as WizardState] : [];
  rows.splice(index < 0 ? rows.length : index, index < 0 ? 0 : 1, ...values);
  if (!rows.length) {
    if (!play.wizards) return play;
    const result = { ...play };
    delete result.wizards;
    return result;
  }
  return sameJson(play.wizards, rows) ? play : { ...play, wizards: rows };
}

/** The manual Durable Magic marker never transfers to or from the board. */
export function clearManualWizardConcentration(play: PcPlayState) {
  for (const state of play.wizards ?? []) {
    if (state.concentrating) play = withWizard(play, { ...state, concentrating: undefined });
  }
  return play;
}

/** Only a class's own book. An extra list belonging to a feature does not share it. */
export function wizardSource(build: PcBuild, entry: PcClass): PcSpellSource | undefined {
  const [own, duplicate] = build.spellSources.filter(row => row.classId === entry.id && !row.featureId);
  return duplicate ? undefined : own;
}

export function wizardSpells(sheet: PcSheet, entry: PcClass): PcSpellView[] {
  const source = wizardSource(sheet.build, entry);
  return sheet.calculated.spells.filter(spell => spell.sourceId === source?.id);
}

export function inBook(state: WizardState, spell: PcSpell & { inVolume?: true }): boolean {
  return !!spell.inSpellbook && spell.level > 0 && (spell.inVolume || !state.missing?.includes(spell.id)) && !state.lost?.some(row => row.spells.includes(spell.id));
}

export function wizardSpellViews(build: PcBuild, play: PcPlayState, spells: PcSpellView[]): PcSpellView[] {
  if (!build.classes.some(isWizard)) return spells;
  const missing = new Set(play.wizards?.flatMap(row => row.missing ?? []));
  const lost = new Set(play.wizards?.flatMap(row => row.lost?.flatMap(group => group.spells) ?? []));
  const names = new Set(spells.filter(spell => lost.has(spell.id)).map(spell => spell.name.toLowerCase()));
  return spells.map(spell => {
    if (names.has(spell.name.toLowerCase())) return { ...spell, eligible: false, prepared: false, canPrepare: false, inSpellbook: false };
    if (missing.has(spell.id) && !spell.inVolume) return { ...spell, inSpellbook: false, canPrepare: spell.canPrepare && spell.prepared };
    return spell;
  });
}

/** On Undo/refresh retire choices with their exact owners and local copies. */
export function reconcileWizards(build: PcBuild, stored: PcPlayState): PcPlayState {
  let play = stored;
  for (const saved of stored.wizards ?? []) {
    const entry = wizardClass(build, saved.classId);
    if (saved.form?.temporary && (!entry || !wizardFeature(build, entry, "shapeShifter"))) play = { ...play, tempHp: 0 };
    if (!entry) {
      play = withWizard(play, { classId: saved.classId });
      continue;
    }
    const spells = wizardSource(build, entry)?.spells ?? [];
    const books = new Set(spells.filter(spell => spell.inSpellbook).map(spell => spell.id));
    const state = { ...saved, backup: saved.backup?.filter(id => books.has(id)), missing: saved.missing?.filter(id => books.has(id)) };
    state.volumes = state.volumes?.map(row => ({ ...row, spells: row.spells.filter(id => books.has(id)) }));
    if (!wizardFeature(build, entry, "memorize") && saved.prepare === "short") delete state.prepare;
    if (!wizardFeature(build, entry, "mastery")) delete state.mastery;
    if (!wizardFeature(build, entry, "awakened")) delete state.awaken;
    if (!wizardFeature(build, entry, "scrivener")) {
      delete state.scrivener;
      delete state.scroll;
    }
    if (state.scroll && !books.has(state.scroll)) delete state.scroll;
    const requires: Partial<Record<keyof WizardState, WizardFeature>> = {
      eye: "thirdEye", seeInvisible: "thirdEye", illusions: "reality", memory: "memories", portent: "portent", overchannel: "overchannel", singing: "bladesong",
      surges: "surge", concentrating: "durableMagic", deflection: "deflection", deflectionAt: "deflection", deflectionTurn: "deflection", deflectionBuried: "deflection", mind: "mind", bead: "abeyance",
      lost: "word", horizon: "horizon", density: "density", form: "shapeShifter", previousForm: "shapeShifter", formHistory: "shapeShifter", familiar: "undeadBook", bloodied: "harvest", alteration: "alteration",
      outcome: "future", future: "future", stoneReady: "stone", lentStone: "stone", crumbled: "stone", transmuted: "masterTransmuter",
    };
    for (const [field, feature] of Object.entries(requires)) {
      if (field in state && !wizardFeature(build, entry, feature)) delete state[field as keyof WizardState];
    }
    if (state.portent) state.portent = state.portent.slice(0, wizardFeature(build, entry, "greaterPortent") ? 3 : 2);
    if (state.lost) state.lost = state.lost.map(row => ({ ...row, spells: row.spells.filter(id => books.has(id)) })).filter(row => row.spells.length);
    const held = (id: PcSpellId) => build.spellSources.some(source => source.spells.some(spell => spell.id === id));
    if (state.usedThisTurn && !wizardFeature(build, entry, state.usedThisTurn)) delete state.usedThisTurn;
    if (state.memory && !held(state.memory.spell)) delete state.memory;
    state.illusions = state.illusions?.filter(row => held(row.spell));
    if (state.cast && !held(state.cast.spell)) delete state.cast;
    if (state.bead && !held(state.bead.spell)) delete state.bead;
    play = withWizard(play, state);
  }
  for (const key of Object.keys(play.spent) as (keyof typeof play.spent)[]) {
    if (!key.startsWith(WARD_PREFIX) || build.pools.some(row => row.id === key)
      || build.classes.some(entry => wardId(entry) === key && wizardFeature(build, entry, "ward"))) continue;
    const spent = { ...play.spent };
    delete spent[key];
    play = { ...play, spent };
  }
  return play;
}
