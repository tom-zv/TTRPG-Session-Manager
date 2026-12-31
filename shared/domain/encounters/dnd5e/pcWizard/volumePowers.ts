import type { PcClass, PcInventoryRow, PcPlayState, PcSheet, PcSheetCommand, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { WizardState, WizardVolume } from "shared/DTO/pcSheets/wizard.js";
import { PC_LIMITS } from "../pcSheet.js";
import { wizardClass, wizardFeature } from "./features.js";
import { inBook, insufficient, unavailable, wizardSource, wizardSpells, wizardState, withWizard, type WizardPlan } from "./state.js";
import { exchangeOnly, volumePage, volumePrintings, volumeRule, wizardVolumeBuild, wizardVolumePlay } from "./volumes.js";
import { payForWriting, writingCost } from "./writing.js";

export const volumeCharges = (row: PcInventoryRow) => row.copy?.charges?.current ?? row.chargeCapacity ?? 0;

/** Any inventory write can sever an attunement. Keep the command's costs and any
 * page available from another book, including another official printing. */
export function reconcileWizardInventory(sheet: PcSheet, play: PcPlayState, items: readonly PcInventoryRow[]) {
  const lost = sheet.inventory.items.some(row => {
    if (!volumeRule(row)) return false;
    const held = items.find(next => next.rowId === row.rowId && next.itemId === row.itemId);
    return !held || volumeRule(held) !== volumeRule(row);
  });
  if (!lost) return play;
  return wizardVolumePlay(wizardVolumeBuild(sheet.build, items), play, items);
}

export function inscribedPages(state: WizardState, row: PcInventoryRow): WizardVolume {
  return state.volumes?.find(record => record.rowId === row.rowId) ?? { rowId: row.rowId, spells: [] };
}

export function availablePages(sheet: PcSheet, entry: PcClass, row: PcInventoryRow) {
  const state = wizardState(sheet.play, entry);
  const spells = wizardSpells(sheet, entry);
  const rule = volumeRule(row);
  const book = wizardSource(sheet.build, entry);
  const own = book?.spells.filter(page => inBook(state, page)) ?? [];
  const pages = (spell: PcSpellView) => volumePrintings(row, spell, state);
  const written = spells.filter(spell => spell.inSpellbook && pages(spell).length);
  const writable = spells.filter(spell => spell.magic && own.some(page => page.id === spell.id)
    && !pages(spell).some(page => page.spellId === spell.spellId));
  const ready = spells.filter(spell => spell.prepared && spell.canPrepare);
  const studyPage = (spell: PcSpellView) => pages(spell).find(page => rule?.school === "any" || page.magic?.school === rule?.school);
  const options = written.filter(spell => spell.eligible && !spell.prepared && (spell.canPrepare || exchangeOnly(spell))
    && !spells.some(other => other.prepared && other.magic && other.name.toLowerCase() === spell.name.toLowerCase())
    && studyPage(spell));
  return { written, writable, ready, options, studyPage, pages };
}

/** A volume action either pays for the complete result or leaves both gear and play as they were. */
export function wizardVolume(
  sheet: PcSheet, command: Extract<PcSheetCommand, { kind: "wizardVolume" }>, spend: (charges: number) => WizardPlan,
): WizardPlan {
  const { rowId, action } = command;
  const entry = wizardClass(sheet.build, command.classId);
  const row = sheet.inventory.items.find(item => item.rowId === rowId);
  const rule = row && volumeRule(row);
  const book = row?.rules?.wizardBook;
  if (!entry || !row || !rule || !book) return unavailable("Use an attuned Wizard spellbook.");
  const state = wizardState(sheet.play, entry);
  const volume = inscribedPages(state, row);
  const { written, writable, ready, options } = availablePages(sheet, entry, row);
  const refused = () => unavailable("This spellbook cannot be used that way.");
  const save = (record: WizardVolume, play = sheet.play): WizardPlan => {
    const others = state.volumes?.filter(held => held.rowId !== rowId) ?? [];
    if (others.length >= PC_LIMITS.entries) return insufficient("There is no room for another spellbook.");
    return { change: { play: withWizard(play, { ...state, volumes: [...others, record] }) } };
  };
  if (action.kind === "write") {
    const selected = writable.filter(spell => action.spells.includes(spell.id));
    if (!selected.length || selected.length !== action.spells.length || selected.some(spell => volumePage(spell.id))) return refused();
    if (action.quill && !wizardFeature(sheet.build, entry, "quill")) return unavailable("Wizardly Quill is unavailable.");
    const cost = writingCost("backup", selected.reduce((total, spell) => total + spell.level, 0), !!action.quill);
    const paid = payForWriting(sheet.play, cost.gp, action.payment);
    if (!paid) return insufficient("You need " + cost.gp + " GP for these pages.");
    return save({ ...volume, spells: [...volume.spells, ...action.spells] }, paid);
  }
  if (action.kind === "seal" || action.kind === "unseal") {
    if (book !== "verses" || !!volume.sealed === (action.kind === "seal")) return refused();
    return save({ ...volume, sealed: action.kind === "seal" || undefined });
  }
  if (action.kind === "erase") {
    if (book !== "tongue" || !action.confirmed || !volume.spells.length) return refused();
    return save({ ...volume, spells: [] });
  }
  if (!row.equipped) return unavailable("Hold this spellbook first.");
  if (action.kind === "tome") {
    const spell = written.find(page => page.id === action.spell && page.eligible && volume.spells.includes(page.id));
    if (book !== "tongue" || !spell || volume.usedTongue) return unavailable("Choose a spell written in the Tome. It can be used once before dawn.");
    const plan = save({ ...volume, usedTongue: true });
    if ("ok" in plan) return plan;
    return { ...plan, cast: { sourceId: spell.sourceId, spellId: spell.id, castLevel: spell.level, payment: { kind: "atWill" }, attack: spell.attack, dc: spell.dc } };
  }
  if (action.kind !== "study" || !rule.school) return refused();
  const from = ready.find(spell => spell.id === action.replace);
  const to = options.find(spell => spell.id === action.spell);
  if (!action.studied || !from || !to) return unavailable("After a minute of study, replace one prepared Wizard spell with a different eligible page in this book.");
  const paid = spend(1);
  if ("ok" in paid) return paid;
  const grant = state.grimoire;
  const play = grant?.spells.includes(from.id)
    ? withWizard(sheet.play, { ...state, grimoire: { ...grant, spells: grant.spells.map(id => id === from.id ? to.id : id) } })
    : { ...sheet.play, preparedSpellIds: [...sheet.play.preparedSpellIds.filter(id => id !== from.id), to.id] };
  return { change: { ...paid.change, play } };
}
