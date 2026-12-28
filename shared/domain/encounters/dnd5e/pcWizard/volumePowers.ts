import type { PcClass, PcInventoryRow, PcPlayState, PcSheet, PcSheetCommand, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { WizardCast, WizardState, WizardVolume } from "shared/DTO/pcSheets/wizard.js";
import { PC_LIMITS } from "../pcSheet.js";
import { codexPower } from "./summons.js";
import { wizardClass, wizardFeature } from "./features.js";
import { inBook, insufficient, unavailable, wizardSource, wizardSpells, wizardState, withWizard, type WizardPlan } from "./state.js";
import { exchangeOnly, volumePage, volumePrintings, volumeRule, wizardVolumeBuild, wizardVolumePlay } from "./volumes.js";
import { payForWriting, writingCost } from "./writing.js";

export const volumeCharges = (row: PcInventoryRow) => row.copy?.charges?.current ?? row.chargeCapacity ?? 0;

/** A cast's book effects are immediate. An unresolved HP roll cannot be banked
 * across a hit, another grant (even the same number), or a change of authority. */
export function expireVolumeTriggers(play: PcPlayState, expires: (id: PcInventoryRow["rowId"]) => boolean = () => true): PcPlayState {
  for (const state of play.wizards ?? []) {
    const pending = state.volumes?.some(row => row.offeredHp && expires(row.rowId));
    const trigger = state.cast?.volumes?.some(expires);
    if (!pending && !trigger) continue;
    const cast = trigger && state.cast
      ? { ...state.cast, volumes: state.cast.volumes?.filter(id => !expires(id)) } : state.cast;
    const volumes = pending ? state.volumes?.map(row => row.offeredHp && expires(row.rowId)
      ? { ...row, offeredHp: undefined } : row) : state.volumes;
    const lastVolume = state.lastVolume && pending && expires(state.lastVolume.rowId) ? undefined : state.lastVolume;
    play = withWizard(play, { ...state, cast, volumes, lastVolume });
  }
  return play;
}

/** Any inventory write can sever an attunement. Keep the command's costs and any
 * page available from another book, including another official printing. */
export function reconcileWizardInventory(sheet: PcSheet, play: PcPlayState, items: readonly PcInventoryRow[]) {
  const lost = new Set<PcInventoryRow["rowId"]>();
  for (const row of sheet.inventory.items) {
    if (!volumeRule(row)) continue;
    const held = items.find(next => next.rowId === row.rowId && next.itemId === row.itemId);
    if (!held || volumeRule(held) !== volumeRule(row)) lost.add(row.rowId);
  }
  if (!lost.size) return play;
  const active = expireVolumeTriggers(play, id => lost.has(id));
  return wizardVolumePlay(wizardVolumeBuild(sheet.build, items), active, items);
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

/** Keep only the opportunities the character actually had while casting. The target
 * of an ongoing spell and its saving throw are decisions made at the table. */
export function volumeTrigger(row: PcInventoryRow, spell: PcSpellView, own: boolean, cast?: Pick<WizardCast, "rank" | "options">) {
  if (!row.equipped || !volumeRule(row)?.school || !spell.magic) return;
  const { damage } = spell.magic;
  const school = cast?.options?.phantasmal ? "illusion" : spell.magic.school;
  switch (row.rules?.wizardBook) {
    case "chronicle":
      if (own) return "Omit verbal and somatic components and materials worth up to 100 GP. Provide any costlier materials.";
      break;
    case "manuscript":
      if (school === "illusion") return "Reaction · impose Disadvantage on a visible creature’s save or Investigation check against your illusion.";
      break;
    case "treatise":
      if (school === "evocation" && damage.length) return "Reaction · a creature you see taking damage from the spell takes 2d6 extra Force and falls Prone if Large or smaller.";
      break;
    case "primer":
      if (school === "enchantment" && spell.magic.save) return "Give one target Disadvantage on its first save against this spell.";
      break;
    case "codex":
      if (school !== "conjuration" || cast?.options?.splinter) return;
      return codexPower(spell, cast?.rank)?.effect;
    case "verses":
      if (school === "abjuration") return "Grant one visible creature within 30 feet 2d10 Temporary HP.";
      break;
  }
}

/** A volume action either pays for the complete result or leaves both gear and play as they were. */
export function wizardVolume(
  sheet: PcSheet, command: Extract<PcSheetCommand, { kind: "wizardVolume" }>, spend: (charges: number) => WizardPlan,
  rollDie?: (sides: number) => number, live = false,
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
  const save = (record: WizardVolume, play = sheet.play, result?: string): WizardPlan => {
    const others = state.volumes?.filter(held => held.rowId !== rowId) ?? [];
    if (others.length >= PC_LIMITS.entries) return insufficient("There is no room for another spellbook.");
    return { change: { play: withWizard(play, { ...state, volumes: [...others, record], lastVolume: result ? { rowId, result } : undefined }) } };
  };
  if (action.kind === "write") {
    const selected = writable.filter(spell => action.spells.includes(spell.id));
    if (!selected.length || selected.length !== action.spells.length || selected.some(spell => volumePage(spell.id))) return refused();
    if (action.quill && !wizardFeature(sheet.build, entry, "quill")) return unavailable("Wizardly Quill is unavailable.");
    const cost = writingCost("backup", selected.reduce((total, spell) => total + spell.level, 0), !!action.quill);
    const paid = payForWriting(sheet.play, cost.gp, action.payment);
    if (!paid) return insufficient("You need " + cost.gp + " GP for these pages.");
    return save({ ...volume, spells: [...volume.spells, ...action.spells] }, paid, "Copied " + selected.length + " · " + cost.gp + " GP · " + cost.minutes + " min");
  }
  if (action.kind === "seal" || action.kind === "unseal") {
    if (book !== "verses" || !!volume.sealed === (action.kind === "seal")) return refused();
    return save({ ...volume, sealed: action.kind === "seal" || undefined });
  }
  if (action.kind === "acceptHp") {
    if (book !== "verses" || !volume.offeredHp
      || (sheet.context.authority.kind === "persistent" ? !sheet.play.tempHp : action.replace && !live)) return refused();
    const plan = save({ ...volume, offeredHp: undefined }, action.replace ? { ...sheet.play, tempHp: volume.offeredHp } : sheet.play);
    if (action.replace && sheet.play.tempHp && !("ok" in plan)) plan.change.replacedTempHp = true;
    return plan;
  }
  if (action.kind === "erase") {
    if (book !== "tongue" || !action.confirmed || !volume.spells.length) return refused();
    return save({ ...volume, spells: [] }, sheet.play, "Removed the tongue. All written pages erased.");
  }
  if (action.kind === "endSemblance") {
    if (book !== "libram" || !volume.semblance) return refused();
    return save({ ...volume, semblance: undefined });
  }
  if (!row.equipped) return unavailable("Hold this spellbook first.");
  if (action.kind === "tome") {
    const spell = written.find(page => page.id === action.spell && page.eligible && volume.spells.includes(page.id));
    if (book !== "tongue" || !spell || volume.usedTongue) return unavailable("Choose a spell written in the Tome. It can be used once before dawn.");
    const plan = save({ ...volume, usedTongue: true }, sheet.play, spell.name + " · Bonus Action · no slot or verbal or somatic components.");
    if ("ok" in plan) return plan;
    return { ...plan, cast: { sourceId: spell.sourceId, spellId: spell.id, castLevel: spell.level, payment: { kind: "atWill" }, attack: spell.attack, dc: spell.dc } };
  }
  if (!rule.school) return refused();
  const paid = spend(action.kind === "transform" ? action.charges : 1);
  if ("ok" in paid) return paid;
  const finish = (next: WizardState, result: string, play = sheet.play): WizardPlan => ({
    change: { ...paid.change, play: withWizard(play, { ...next, lastVolume: { rowId, result } }) },
  });
  if (action.kind === "study") {
    const from = ready.find(spell => spell.id === action.replace);
    const to = options.find(spell => spell.id === action.spell);
    if (!action.studied || !from || !to) return unavailable("After a minute of study, replace one prepared Wizard spell with a different eligible page in this book.");
    const grant = state.grimoire;
    const message = from.name + " replaced with " + to.name + " after 1 minute of study.";
    if (grant?.spells.includes(from.id)) {
      return finish({ ...state, grimoire: { ...grant, spells: grant.spells.map(id => id === from.id ? to.id : id) } }, message);
    }
    const preparedSpellIds = [...sheet.play.preparedSpellIds.filter(id => id !== from.id), to.id];
    return finish(state, message, { ...sheet.play, preparedSpellIds });
  }
  if (action.kind === "semblance") {
    if (book !== "libram" || volume.semblance) return refused();
    const plan = save({ ...volume, semblance: true });
    return "ok" in plan ? plan : { change: { ...paid.change, ...plan.change } };
  }
  if (!("confirmed" in action) || !action.confirmed) return refused();
  switch (action.kind) {
    case "transform":
      if (book !== "compendium" || action.charges > 3) return refused();
      return finish(state, action.object + " · transformed, up to " + (action.charges * 2 - 1) + " ft. on a side.");
    case "adjust":
      if (book !== "archive") return refused();
      return finish(state, "D20 Test " + (action.bonus ? "+" : "−") + (rollDie?.(4) ?? "1d4"));
    case "escape":
      if (book !== "atlas") return refused();
      return finish(state, "Teleport up to 10 ft. The attack misses if it can no longer reach you.");
    case "enhance": {
      const cast = state.cast;
      const spell = sheet.calculated.spells.find(spell => spell.id === action.spell);
      const effect = spell && volumeTrigger(row, spell, wizardSource(sheet.build, entry)?.id === spell.sourceId, cast);
      if (!effect || !cast || cast.spell !== action.spell || !cast.volumes?.includes(rowId) || (action.self && book !== "verses")) return refused();
      const confirmOne = book === "codex" && !!codexPower(spell, cast.rank)?.confirm;
      if (confirmOne !== !!action.oneCreature) return refused();
      const remaining = cast.volumes.filter(id => sheet.inventory.items.find(item => item.rowId === id)?.rules?.wizardBook !== book);
      const next = { ...state, cast: { ...cast, volumes: remaining } };
      const sum = (sides: number) => rollDie && rollDie(sides) + rollDie(sides);
      const prefix = spell.name + " · ";
      if (book === "treatise") return finish(next, prefix + (sum(6) ?? "2d6") + " extra Force · Prone if Large or smaller.");
      if (book === "verses") {
        const amount = sum(10);
        if (action.self && sheet.context.authority.kind !== "persistent" && sheet.context.authority.kind !== "live") return refused();
        if (action.self && (sheet.vitals.tempHp || sheet.context.authority.kind === "live") && amount) {
          const volumes = [...state.volumes?.filter(held => held.rowId !== rowId) ?? [], { ...volume, offeredHp: amount }];
          return finish({ ...next, volumes }, prefix + "choose your Temporary HP.");
        }
        const apply = action.self && amount;
        return finish(next, prefix + (amount ?? "2d10") + " Temporary HP" + (action.self ? " applied." : " for the target."),
          apply ? { ...sheet.play, tempHp: amount } : sheet.play);
      }
      return finish(next, prefix + effect);
    }
  }
  return refused();
}
