import type {
  PcAbility, PcBuild, PcCalculatedArmorFormula, PcCalculatedSheet, PcInventoryRow, PcItemModifier,
} from "shared/DTO/pcSheets/types.js";
import { armorClass, heldArmor, UNARMORED, wornMeets, type ArmorAnswer, type ArmorOffer, type ArmorReason, type StatCard } from "shared/domain/dnd5e/armorClass.js";
import type { HitReason } from "shared/domain/dnd5e/hitNumbers.js";
import { isArmorChange, WORN_TEXT, type ArmorChange } from "shared/domain/dnd5e/statChange.js";
import { isArmorBase, isArmorRow, isShieldRow, pcItemWielder, pcWornArmor, projectItemEffects } from "./pcItemEffects.js";
import { pcItemPicks } from "./pcItemPicks.js";
import { pcWornRows } from "./pcTypedArmor.js";
import { numberOf, type PcHitContext } from "./pcHits.js";
import { pcArmorWearer, type PcVitalEffects } from "./pcVitals.js";
import { effectName, type BoardChange } from "./combat/changesNow.js";

// What a character's sheet says about Armor Class: the base it uses, and each thing that adds to it as a reason with rows.
// `armorClass` does the sum. Training, a Tortle's shell and which formula is picked are settled here.

/** What the board knows about the character and the sheet does not. */
export interface PcBoardChanges {
  changes: readonly (Pick<BoardChange, "source" | "rows"> & Partial<BoardChange>)[];
  /** Typed for this fight. */
  typed?: number;
}

/** A body that stands in for the character's own while a form lasts. */
export interface PcArmorBody {
  own: ArmorOffer;
  reasons?: readonly ArmorReason[];
}

interface ArmorInput {
  build: PcBuild;
  alignment?: string;
  items: readonly PcInventoryRow[];
  /** Marked `overruled` where they add nothing. */
  itemModifiers: readonly PcItemModifier[];
  abilities: Record<PcAbility, number>;
  proficiency: number;
  effects: PcVitalEffects;
  board?: PcBoardChanges;
  body?: PcArmorBody;
}

interface Base {
  own: ArmorOffer;
  rows: readonly PcInventoryRow[];
  /** A shield that is part of the picked option and no row in Gear. */
  shield?: ArmorReason;
  /** Worn armor gives nothing and takes nothing away. */
  shell?: true;
  more?: readonly ArmorReason[];
}

const NO_TRAINING = "no training with Shields";
const MEDIUM_DEXTERITY = 2;
/** The rows of an item that belong to Armor Class, by the row in Gear they come from. */
type ItemRows = Map<ArmorReason, PcItemModifier[]>;

function itemReasons({ rows, shell }: Base, { items, itemModifiers, build, effects }: ArmorInput): ItemRows {
  const { untrainedShields, mediumDexterity = 0 } = pcArmorWearer(build, rows, effects);
  const changing = itemModifiers.filter(({ effect }) => isArmorChange(effect));
  return new Map([...new Set(changing.map(({ rowId }) => rowId))].map(rowId => {
    const modifiers = changing.filter(modifier => modifier.rowId === rowId);
    const row = rows.find(entry => entry.rowId === rowId);
    const armor = row !== undefined && isArmorRow(row), shield = row !== undefined && isShieldRow(row);
    const changes = modifiers.map(({ effect }) => {
      if (!isArmorChange(effect)) return undefined;
      return effect.kind === "base" && effect.dexCap === MEDIUM_DEXTERITY && row?.rules?.category === "medium armor" && mediumDexterity > MEDIUM_DEXTERITY
        ? { ...effect, dexCap: mediumDexterity } : effect;
    }).filter(change => change !== undefined);
    // Two copies of one item count once, whatever they are called in Gear.
    const itemId = items.find(entry => entry.rowId === rowId)?.itemId;
    const reason: ArmorReason = {
      source: modifiers[0].item, id: itemId ? `item:#${itemId}` : `item:${modifiers[0].item.trim().toLowerCase()}`, rows: changes,
      ...(armor ? { worn: "armor" as const } : shield && { worn: "shield" as const }),
      ...(shield && untrainedShields?.has(rowId) && { barred: NO_TRAINING }),
      // The shell stands in for armor, which is still worn, so what counts only without armor does not.
      ...(shell && (row !== undefined && pcWornArmor([row]).armor.size > 0 || changes.some(change => "needs" in change && change.needs)) && { barred: "your own armor stands in for it" }),
    };
    return [reason, modifiers];
  }));
}

/**
 * What features add. `ignored`: worn armor does not reach the character, so for a feature it is not worn.
 * `running`: what the board adds. A feature is the same thing as the running effect of its name, and two features of one name stay two.
 */
function featureReasons(effects: PcVitalEffects, rows: readonly PcInventoryRow[], shell?: true, running: readonly { id?: string }[] = []): ArmorReason[] {
  const { armor, shield } = pcWornArmor(rows);
  const worn = { armor: new Set<string>(shell ? [] : armor), shield };
  const ids = new Set(running.map(({ id }) => id));
  return (effects.changes ?? []).flatMap(({ source, id: own, rows }) => {
    const name = effectName(source), id = ids.has(name) ? name : own, held: ArmorChange[] = [], barred: ArmorReason[] = [];
    for (const row of rows.filter(isArmorChange)) {
      const { needs, ...change } = row.kind === "atLeast" ? { ...row, needs: undefined } : row;
      if (wornMeets(needs, worn)) held.push(change);
      else barred.push({ source, id, rows: [change], barred: `counts ${WORN_TEXT[needs!]}` });
    }
    return [...held.length ? [{ source, id, rows: held }] : [], ...barred];
  });
}

/** What features add for those nearby. They get a number of the bearer and never look at their own armor for it. */
export const pcArmorAuras = (effects: PcVitalEffects, rows: readonly PcInventoryRow[], context: PcHitContext): HitReason[] =>
  featureReasons(effects, rows).flatMap(({ source, rows, barred }) => {
    const near = barred ? [] : rows.filter(row => isArmorChange(row) && row.kind === "add" && row.reach !== undefined);
    return near.length ? [{ source, id: effectName(source), rows: near.map(row => heldArmor(row, numberOf(context))) }] : [];
  });

function solve(base: Base, input: ArmorInput, lasting?: number): ArmorAnswer & { items: ItemRows } {
  const { abilities, proficiency, effects, board } = input;
  const { rows, shield, shell } = base;
  const equipment = pcWornArmor(rows);
  const items = itemReasons(base, input);
  return { items, ...armorClass({
    own: base.own,
    reasons: [
      ...shield ? [shield] : [], ...items.keys(), ...base.more ?? [], ...featureReasons(effects, rows, shell, board?.changes),
      ...(board?.changes ?? []).map(({ source, id, rows }): ArmorReason => ({ source, id, rows, running: true })),
    ],
    worn: { armor: equipment.armor, shield: equipment.shield || shield !== undefined },
    number: numberOf({ abilities, proficiency }),
    typed: { lasting, fight: board?.typed },
  }) };
}

const fallback = ({ items, itemModifiers, abilities }: ArmorInput): Base => ({
  // Worn armor gives the base when there is any, even for a character with high Dexterity.
  own: { source: UNARMORED, total: itemModifiers.some(({ effect }) => isArmorBase(effect)) ? -Infinity : 10 + abilities.dex }, rows: items,
});

/** Each formula the character has, with its own total now. One that cannot be used shows the total without it. */
function armorFormulas(input: ArmorInput): (PcCalculatedArmorFormula & { use: Base })[] {
  const { items, abilities, effects } = input;
  const { armor, shield } = pcWornArmor(items);
  return (effects.armor ?? []).map(entry => {
    const reason = armor.size && entry.armor !== "any" ? "Armor is equipped."
      : entry.shield === "forbidden" && shield ? "A shield is equipped." : undefined;
    const bonus = entry.abilities.reduce((sum, ability) => sum + abilities[ability], 0);
    const use: Base = reason ? fallback(input) : {
      own: { source: entry.label, total: entry.base + Math.min(bonus, entry.maximumAbilityBonus ?? Infinity) }, rows: items,
      ...(entry.armor === "any" && armor.size > 0 && { shell: true }),
    };
    return { ...entry, total: solve(use, input).card.total, eligible: !reason, ...(reason && { reason }), use };
  });
}

function pcArmorOptions({ build, items, abilities, effects }: ArmorInput) {
  const { untrainedOwnShield } = pcArmorWearer(build, items, effects);
  return build.armor.options.map(option => ({
    ...option,
    total: option.base + (option.ability ? Math.min(abilities[option.ability], option.maximumAbilityBonus ?? Infinity) : 0)
      + (untrainedOwnShield ? 0 : option.shieldBonus ?? 0) + (option.adjustment ?? 0),
  }));
}

function optionBase({ build, items, effects }: ArmorInput, { label, total, shieldBonus = 0 }: ReturnType<typeof pcArmorOptions>[number]): Base {
  const { untrainedOwnShield } = pcArmorWearer(build, items, effects);
  return {
    own: { source: label, total: total - (untrainedOwnShield ? 0 : shieldBonus) }, rows: pcWornRows(build, items),
    ...(shieldBonus > 0 && { shield: {
      source: `Shield of ${label}`, worn: "shield" as const, rows: [{ kind: "add", to: "ac", amount: shieldBonus }], ...(untrainedOwnShield && { barred: NO_TRAINING }),
    } }),
  };
}

/** The base in use: the form's, the picked option or formula, else worn armor or 10 + Dexterity. */
function chosen(input: ArmorInput, options: ReturnType<typeof pcArmorOptions>, formulas: ReturnType<typeof armorFormulas>) {
  const { build: { armor: { selectedId } }, body } = input;
  const option = options.find(entry => entry.id === selectedId);
  const formula = option ? undefined : formulas.find(entry => entry.id === selectedId);
  const picked = { selectedId: option?.id ?? formula?.id, option };
  if (body) {
    return { ...picked, base: { own: body.own, rows: input.items, more: [...body.reasons ?? [], ...formula?.eligible ? [{ source: formula.label, rows: [formulaRow(formula)] }] : []] } };
  }
  return { ...picked, base: option ? optionBase(input, option) : formula?.use ?? fallback(input) };
}

const formulaRow = ({ base, abilities, maximumAbilityBonus }: PcCalculatedArmorFormula): ArmorChange =>
  ({ kind: "base", to: "ac", base, abilities, ...(maximumAbilityBonus && { dexCap: maximumAbilityBonus }) });

const answerFor = (input: ArmorInput) => solve(chosen(input, pcArmorOptions(input), armorFormulas(input)).base, input);

/** What the total is with a shield from Gear and without it. A tap flips `equipped` of that row and nothing else. */
function shieldPick(input: ArmorInput, now: ArmorAnswer & { items: ItemRows }): StatCard["shield"] {
  const { items, build, alignment, effects } = input;
  const { untrainedShields } = pcArmorWearer(build, items, effects);
  const shields = items.filter(row => isShieldRow(row) && row.quantity > 0 && !untrainedShields?.has(row.rowId));
  const flipped = (rowId: string) => {
    const rows = items.map(row => row.rowId === rowId ? { ...row, equipped: !row.equipped } : row);
    return answerFor({ ...input, items: rows, itemModifiers: projectItemEffects(rows, pcItemPicks(build, rows), pcItemWielder(build, alignment)).modifiers }).card;
  };
  const held = shields.filter(row => row.equipped);
  const counts = (row: PcInventoryRow) => [...now.items].some(([reason, modifiers]) => modifiers[0].rowId === row.rowId && now.used.has(reason));
  const card = (rowId: string, on: StatCard, off: StatCard) => ({
    rowId, with: on.total, without: off.total, ...(on.base.source !== off.base.source && { turnsOff: off.base.source }),
  });
  if (held.length) {
    const { rowId } = held.find(counts) ?? held[0];
    return card(rowId, now.card, flipped(rowId));
  }
  return shields.map(({ rowId }) => card(rowId, flipped(rowId), now.card)).reduce<StatCard["shield"]>((best, next) => best && best.with >= next.with ? best : next, undefined);
}

/** The character's Armor Class with its card. Marks the item effects that add nothing. */
export function pcArmorClass(input: ArmorInput): PcCalculatedSheet["ac"] {
  const { build, items, abilities, effects, board, body } = input;
  const options = pcArmorOptions(input), formulas = armorFormulas(input);
  const { selectedId, option, base } = chosen(input, options, formulas);
  const lasting = body ? undefined : build.armor.manual ?? undefined;
  const answer = solve(base, input, lasting);
  for (const [reason, modifiers] of answer.items) {
    const used = answer.used.get(reason);
    modifiers.forEach((modifier, index) => { if (!used?.has(reason.rows[index])) modifier.overruled = true; });
  }
  const shield = body || lasting !== undefined || board?.typed !== undefined ? undefined : shieldPick(input, answer);
  const wearer = pcArmorWearer(build, items, effects);
  const untrainedShield = (option?.shieldBonus ?? 0) > 0 && wearer.untrainedOwnShield || items.some(row => row.equipped && wearer.untrainedShields?.has(row.rowId));
  return {
    total: answer.card.total, unarmored: 10 + abilities.dex, manual: lasting, options, selectedId,
    formulas: formulas.map(({ use: _, ...formula }) => formula),
    ...(untrainedShield && { untrainedShield: true as const }),
    card: { ...answer.card, ...(shield && { shield }) },
  };
}
