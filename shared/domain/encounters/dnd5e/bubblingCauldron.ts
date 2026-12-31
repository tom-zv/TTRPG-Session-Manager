import type { CauldronPotion, PcCauldronAction } from "shared/DTO/pcSheets/bubblingCauldron.js";
import type { PcInventoryRow, PcSheet, PcSheetCommand, PcSpell } from "shared/DTO/pcSheets/types.js";
import type { PcCommandOptions, PcCommandResult } from "./pcResources.js";
import { INVENTORY_LIMITS } from "./inventory.js";

type Plan = Omit<Extract<PcCommandResult, { ok: true }>, "ok" | "revisions"> | Extract<PcCommandResult, { ok: false }>;
const unavailable = (message: string): Plan => ({ ok: false, issue: { kind: "conflict", reason: "eligibility", message } });

export const CAULDRON_SPELL = "Tasha's Bubbling Cauldron";

/** The client can spot a candidate. The server checks its actual linked printing before accepting a potion. */
export function isBubblingCauldron(spell: PcSpell | undefined) {
  return !!spell?.spellId && spell.level === 6 && (!spell.source || spell.source === "XPHB")
    && spell.name.replaceAll("’", "'").toLowerCase() === CAULDRON_SPELL.toLowerCase();
}

export function potionFits(potion: CauldronPotion) {
  return potion.category === "potion" && (potion.rarity === "common" || potion.rarity === "uncommon");
}

export const cauldronVials = (sheet: PcSheet) => sheet.inventory.items.filter(row => row.copy?.cauldron);
export const cauldronStock = (sheet: PcSheet) => cauldronVials(sheet).length + (sheet.play.cauldron?.allies.length ?? 0);

/** XPHB PDF 332–333. The same caster may use different sources. Only their previous vials vanish, in the cast's write. */
export function withCauldron(
  sheet: PcSheet, command: Extract<PcSheetCommand, { kind: "cast" }>, options: PcCommandOptions, result: Plan,
): Plan {
  if ("ok" in result || !result.cast) return result;
  const { cauldronSpell, potion } = options;
  if (!cauldronSpell) return command.potionId === undefined ? result : unavailable("This spell cannot create a cauldron.");
  const spell = sheet.calculated.spells.find(row => row.sourceId === command.sourceId && row.id === command.spellId);
  if (!spell || !potion || potion.id !== command.potionId || !potionFits(potion)) {
    return unavailable("Choose a visible Common or Uncommon potion from the catalog.");
  }
  const items = sheet.inventory.items.filter(row => !row.copy?.cauldron);
  const remove = items.length !== sheet.inventory.items.length;
  if (remove && (!("inventory" in command.expected) || command.expected.inventory !== sheet.revisions.inventory)) {
    return { ok: false, issue: { kind: "conflict", reason: "stale", message: "Check which vials will vanish before casting again.", domain: "inventory" } };
  }
  const cauldron = { remaining: Math.max(1, spell.abilityModifier ?? 0), potionId: potion.id, allies: [] };
  return { ...result, change: { ...result.change, play: { ...result.change.play ?? sheet.play, cauldron },
    ...remove && { items },
  } };
}

export function canConsumeVial(row: PcInventoryRow) {
  const copy = row.copy;
  return !!copy?.cauldron && !copy.attuned && !copy.charges && !copy.customAttunement && !copy.artificer;
}

/** One is taken from a row without a state of its own. A vial from the cauldron and an elixir keep only where they came from. */
export function canConsume(row: PcInventoryRow) {
  const { artificer, ...state } = row.copy ?? {};
  return row.copy === undefined || canConsumeVial(row) || artificer?.kind === "elixir" && !Object.keys(state).length;
}

/** The active pot and the vials already handed out have different lifetimes. Never mutate another PC. */
export function planCauldron(sheet: PcSheet, action: PcCauldronAction, options: PcCommandOptions): Plan {
  if (!sheet.play.cauldron) return unavailable("Cast Tasha’s Bubbling Cauldron first.");
  const cauldron = { ...sheet.play.cauldron };
  const play = { ...sheet.play, cauldron };
  const items = sheet.inventory.items;
  switch (action.type) {
    case "expire":
      if (!cauldron.remaining) return unavailable("The cauldron is already gone.");
      cauldron.remaining = 0;
      return { change: { play } };
    case "consumed":
      if (!cauldron.allies[action.index]) return unavailable("Choose an outstanding vial.");
      cauldron.allies = cauldron.allies.filter((_, index) => index !== action.index);
      return { change: { play } };
    case "give": {
      const vial = items.find(row => row.rowId === action.rowId);
      if (!vial || !canConsumeVial(vial) || !action.ally.trim()) return unavailable("Choose a withdrawn vial and its recipient.");
      cauldron.allies = [...cauldron.allies, action.ally.trim()];
      return { change: { play, items: items.filter(row => row !== vial) } };
    }
    case "withdraw": {
      const { potion } = options;
      if (!cauldron.remaining) return unavailable("The cauldron is gone.");
      if (!potion || !potionFits(potion) || potion.id !== cauldron.potionId) return unavailable("The chosen potion is unavailable.");
      cauldron.remaining--;
      if (action.ally !== undefined) {
        if (!action.ally.trim()) return unavailable("Name the ally taking this potion.");
        cauldron.allies = [...cauldron.allies, action.ally.trim()];
        return { change: { play } };
      }
      const rowId = options.newRowId?.();
      if (!rowId || items.some(row => row.rowId === rowId) || items.length >= INVENTORY_LIMITS.items || potion.name.length > INVENTORY_LIMITS.name) {
        return unavailable("Make room in Gear for the new vial.");
      }
      const vial: PcInventoryRow = {
        rowId, itemId: potion.id, name: potion.name, quantity: 1, copy: { cauldron: true },
        notes: "Cauldron vial · vanishes when you cast Tasha’s Bubbling Cauldron again.",
      };
      return { change: { play, items: [...items, vial] } };
    }
  }
}
