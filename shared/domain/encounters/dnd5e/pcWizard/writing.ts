import type { PcClass, PcCoin, PcInventoryRowId, PcPlayState, PcSheet, PcSpellId, PcSpellSource, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { WizardWriting, WizardPayment, WizardScroll } from "shared/DTO/pcSheets/wizard.js";
import { PC_COIN_VALUES, PC_LIMITS } from "../pcSheet.js";
import { pcCastTiming } from "../pcCastingTime.js";
import { extraPrepared, grimoirePlaces } from "./volumes.js";
import { wizardClass, wizardFeature } from "./features.js";
import { inBook, insufficient, unavailable, wizardSource, wizardSpells, wizardState, withWizard, type WizardPlan } from "./state.js";

const scrollCosts = [15, 25, 100, 150, 1_000, 1_500, 10_000, 12_500, 15_000, 50_000];
const scrollDays = [1, 1, 3, 5, 10, 25, 40, 50, 60, 120];

export function writingCost(kind: "book" | "library" | "scroll" | "volume" | "backup" | "rebuild" | "scribe", rank: number, quill: boolean) {
  if (kind === "scribe") {
    const factor = quill ? 0.5 : 1;
    return { gp: scrollCosts[rank] * factor, minutes: scrollDays[rank] * 480 * factor };
  }
  const known = kind === "volume" || kind === "backup" || kind === "rebuild";
  return { gp: (known ? 10 : kind === "library" ? 25 : 50) * rank, minutes: (quill ? 2 : known ? 60 : 120) * rank };
}

/** Prefer the exact denomination. Exchange only as much as needed, and return any change. */
export function payForWriting(play: PcPlayState, gp: number, payment: WizardPayment["payment"]): PcPlayState | undefined {
  if (payment === "paid") return play;
  const coins = { ...play.coins };
  let due = Math.round(gp * 100);
  const order: PcCoin[] = ["gp", "pp", "ep", "sp", "cp"];
  for (const coin of order) {
    const take = Math.min(coins[coin], Math.floor(due / PC_COIN_VALUES[coin]));
    coins[coin] -= take;
    due -= take * PC_COIN_VALUES[coin];
  }
  if (due > 0) {
    const coin = order.find(key => coins[key] > 0 && PC_COIN_VALUES[key] >= due);
    if (!coin) return;
    coins[coin]--;
    let change = PC_COIN_VALUES[coin] - due;
    for (const key of order) {
      coins[key] += Math.floor(change / PC_COIN_VALUES[key]);
      change %= PC_COIN_VALUES[key];
    }
  }
  return Object.values(coins).every(value => value >= 0 && value <= PC_LIMITS.amount) ? { ...play, coins } : undefined;
}

export function canScribe(sheet: PcSheet) {
  return ["proficient", "expertise"].includes(sheet.calculated.skills.arcana.rank)
    || sheet.build.training.tools.some(name => /^calligrapher['’]s (supplies|tools)$/i.test(name));
}

function useScroll(scrolls: WizardScroll[], at: number) {
  return scrolls.flatMap((scroll, index) => index !== at ? [scroll] : scroll.count <= 1 ? [] : [{ ...scroll, count: scroll.count - 1 }]);
}

/** Level-up and unfinished picks may fill empty places. A replacement must be one checked rest command,
 * never a pair of unprepare / prepare commands that bypasses its timing or leaves the PC one spell short. */
export function wizardPreparationIssue(sheet: PcSheet, source: PcSpellSource, spell: PcSpellView, preparing: boolean) {
  const entry = !source.featureId && wizardClass(sheet.build, source.classId);
  if (!entry) return;
  if (wizardSource(sheet.build, entry)?.id !== source.id || !preparing || !inBook(wizardState(sheet.play, entry), spell)) {
    return unavailable("Fill an empty place from the spellbook. Exchange prepared spells together after a rest.");
  }
}

/** Memorize Spell changes exactly one prepared spell. A Long Rest replaces the class's whole selection. */
export function prepareWizard(sheet: PcSheet, entry: PcClass, selected: PcSpellId[], grimoire?: PcInventoryRowId): WizardPlan {
  const state = wizardState(sheet.play, entry);
  const source = wizardSource(sheet.build, entry);
  const allowance = sheet.calculated.spellPreparation.find(row => row.sourceId === source?.id);
  if (!state.prepare || !source || allowance?.limit === undefined || new Set(selected).size !== selected.length) {
    return unavailable("Choose a unique list within the preparation limit after a rest.");
  }
  const spells = wizardSpells(sheet, entry).filter(spell => spell.canPrepare);
  const ordinary = allowance.limit - extraPrepared(entry, sheet.play, spells);
  const extra = grimoirePlaces(sheet.inventory.items.find(row => row.rowId === grimoire));
  if (grimoire && (!extra || state.prepare !== "long")) return unavailable("Use an attuned Grimoire Infinitus when preparing after a Long Rest.");
  const limit = state.prepare === "long" ? ordinary + extra : allowance.limit;
  if (selected.length > limit) return unavailable("The list exceeds the Wizard preparation limit.");
  const before = spells.filter(spell => spell.prepared).map(spell => spell.id);
  if (selected.some(id => !spells.some(spell => spell.id === id && (inBook(state, spell) || before.includes(id))))) {
    return unavailable("Choose spells you can prepare from this spellbook.");
  }
  if (selected.length < Math.min(before.length, limit)) return unavailable("Replace a prepared Wizard spell with another from the spellbook.");
  if (state.prepare === "short" && (!wizardFeature(sheet.build, entry, "memorize") || selected.length !== before.length
    || selected.filter(id => !before.includes(id)).length !== 1)) {
    return unavailable("Memorize Spell replaces one prepared Wizard spell with one from your book.");
  }
  const held = state.prepare === "short" ? state.grimoire?.rowId : grimoire;
  const regular = selected.filter(id => sheet.play.preparedSpellIds.includes(id));
  const added = selected.filter(id => !regular.includes(id));
  // Memorize Spell changes only the vacated place. Do not transfer an unchanged bonus
  // preparation into the ordinary list just because the picker sorted the names.
  const stayed = added.filter(id => state.grimoire?.spells.includes(id));
  const newIds = added.filter(id => !stayed.includes(id));
  const bonus = held ? [...newIds, ...stayed].slice(Math.max(0, ordinary - regular.length)) : [];
  const keep = sheet.play.preparedSpellIds.filter(id => !before.includes(id) || selected.includes(id));
  const preparedSpellIds = [...keep, ...added.filter(id => !bonus.includes(id))];
  return { change: { play: withWizard({ ...sheet.play, preparedSpellIds }, {
    ...state, prepare: undefined, grimoire: held && bonus.length ? { rowId: held, spells: bonus } : undefined,
  }) } };
}

export function wizardWriting(sheet: PcSheet, entry: PcClass, action: WizardWriting): WizardPlan {
  const { play, build } = sheet;
  const state = wizardState(play, entry);
  const spells = wizardSpells(sheet, entry);
  const book = wizardSource(build, entry)?.spells.filter(spell => spell.inSpellbook && spell.level > 0) ?? [];
  const save = (next: typeof state, paid = play) => ({ change: {
    play: withWizard(paid, next), ...(action.kind === "useScroll" || action.kind === "useScrivener" ? { castsSpell: true as const } : {}),
  } });
  if ("quill" in action && action.quill && !wizardFeature(build, entry, action.kind === "scribe" ? "scrivener" : "quill")) {
    return unavailable("The required quill benefit is unavailable.");
  }
  switch (action.kind) {
    case "prepare":
      return prepareWizard(sheet, entry, action.spells, action.grimoire);
    case "backup":
    case "rebuild": {
      const ids = new Set(action.spells);
      const chosen = book.filter(spell => ids.has(spell.id));
      if (!chosen.length || ids.size !== action.spells.length || chosen.length !== ids.size || chosen.some(spell => action.kind === "backup"
        ? !inBook(state, spell) || state.backup?.includes(spell.id)
        : !state.missing?.includes(spell.id) || !spells.some(row => row.prepared && (row.id === spell.id || (row.spellId && row.spellId === spell.spellId))))) {
        return unavailable("Back up available pages or reconstruct missing prepared spells.");
      }
      const rank = chosen.reduce((sum, spell) => sum + spell.level, 0);
      const cost = writingCost(action.kind, rank, !!action.quill);
      const paid = payForWriting(play, cost.gp, action.payment);
      if (!paid) return insufficient("You need " + cost.gp + " GP for those pages.");
      return save(action.kind === "backup" ? { ...state, backup: [...state.backup ?? [], ...ids] }
        : { ...state, missing: state.missing?.filter(id => !ids.has(id)) }, paid);
    }
    case "loseBook": {
      if (!book.some(spell => inBook(state, spell))) return unavailable("No book is available to lose.");
      const missing = book.filter(spell => !state.backup?.includes(spell.id)).map(spell => spell.id);
      return save({ ...state, missing, backup: undefined });
    }
    case "awakenBook":
      if (!state.awaken || !wizardFeature(build, entry, "awakened") || !wizardFeature(build, entry, "quill")) {
        return unavailable("Finish a Short Rest with your quill and a replacement book.");
      }
      return save({ ...state, missing: undefined, awaken: undefined });
    case "findBook":
      if (!state.missing?.length) return unavailable("No pages are missing.");
      return save({ ...state, missing: undefined });
    case "scribe": {
      const spell = spells.find(row => row.id === action.spell);
      if (!spell?.prepared || !spell.magic || !canScribe(sheet)) return unavailable("Scribing requires proficiency and a prepared spell.");
      const cost = writingCost("scribe", spell.level, !!action.quill);
      const paid = payForWriting(play, cost.gp, action.payment);
      if (!paid) return insufficient("You need " + cost.gp + " GP for this scroll.");
      const scrolls = [...state.scrolls ?? []];
      const casterLevel = sheet.calculated.level;
      const timing = spell.details ? pcCastTiming(spell, { payment: { kind: "item" }, castLevel: spell.level }) : undefined;
      const magic = { damage: spell.magic.damage, attack: spell.magic.attack };
      const at = scrolls.findIndex(row => row.name === spell.name && row.source === spell.source && row.level === spell.level
        && row.dc === spell.dc && row.attack === spell.attack && row.casterLevel === casterLevel
        && row.timing?.longCast === timing?.longCast && row.timing?.sustained === timing?.sustained
        && row.magic?.attack === magic.attack && row.magic?.damage.join() === magic.damage.join());
      if (at >= 0 && scrolls[at].count < PC_LIMITS.amount) scrolls[at] = { ...scrolls[at], count: scrolls[at].count + 1 };
      else if (scrolls.length < PC_LIMITS.entries) scrolls.push({
        name: spell.name, source: spell.source, level: spell.level, timing, magic, casterLevel, dc: spell.dc, attack: spell.attack, count: 1,
      });
      else return insufficient("There is no space for another scroll.");
      return save({ ...state, scrolls }, paid);
    }
    case "useScroll": {
      const held = state.scrolls?.[action.index];
      if (!held || spells.some(spell => spell.name === held.name && !spell.eligible && state.lost?.some(group => group.spells.includes(spell.id)))) return unavailable("This scroll is unavailable.");
      return save({ ...state, scrolls: useScroll(state.scrolls ?? [], action.index) });
    }
    case "scrivener": {
      const chosen = spells.find(spell => spell.id === action.spell && spell.eligible && inBook(state, spell));
      if (!state.scrivener || !wizardFeature(build, entry, "scrivener") || chosen?.magic?.castingUnit !== "action" || chosen.level > 2) {
        return unavailable("Choose a level 1 or 2 action spell from your book after a Long Rest.");
      }
      return save({ ...state, scroll: chosen.id, scrivener: undefined });
    }
    case "useScrivener":
      if (!state.scroll || !wizardFeature(build, entry, "scrivener") || !spells.some(row => row.id === state.scroll && row.eligible)) {
        return unavailable("Your enhanced scroll is unavailable.");
      }
      return save({ ...state, scroll: undefined });
  }
}
