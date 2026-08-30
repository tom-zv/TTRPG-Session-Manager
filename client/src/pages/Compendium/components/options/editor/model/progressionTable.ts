import type { PcPactSlots } from "shared/DTO/pcCatalog/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";

// Tables indexed by level (entry 0 is level 1), edited a cell at a time or pasted whole. A table
// shorter than 20 keeps its last entry for the levels after it (`atLevel` in pcClassRules.ts).

export const TABLE_LEVELS = PC_LIMITS.level;

/** How one kind of cell reads and what its text means. A cell's text never holds a space. */
export type CellCodec<T> = {
  format: (value: T) => string;
  parse: (text: string) => T | undefined;
  /** What to type, for a refused cell. */
  expected: string;
  /** The value of the levels before the first typed one. */
  empty: T;
};

const whole = (text: string, max: number): number | undefined => {
  const value = /^\d+$/.test(text) ? Number(text) : undefined;
  return value !== undefined && value <= max ? value : undefined;
};

export const NUMBER_CELL: CellCodec<number> = {
  format: String,
  parse: text => /^[-–—]$/.test(text) ? 0 : whole(text, PC_LIMITS.amount),
  expected: "a whole number",
  empty: 0,
};

/** Spell slots by spell level: "4/3/2". */
export const SLOTS_CELL: CellCodec<number[]> = {
  format: slots => slots.length ? slots.join("/") : "0",
  parse: text => {
    if (/^[-–—0]$/.test(text)) return [];
    const slots = text.split("/").map(part => whole(part, PC_LIMITS.combatBonus));
    return slots.length <= 9 && slots.every(slot => slot !== undefined) ? slots : undefined;
  },
  expected: "slots by spell level, such as 4/3/2",
  empty: [],
};

/** Pact slots and their level: "2@3" is two level 3 slots. */
export const PACT_CELL: CellCodec<PcPactSlots> = {
  format: ({ slots, slotLevel }) => `${slots}@${slotLevel}`,
  parse: text => {
    const [slots, slotLevel, ...rest] = text.split("@").map(part => whole(part, PC_LIMITS.combatBonus));
    return rest.length === 0 && slots !== undefined && slotLevel !== undefined && slotLevel >= 1 && slotLevel <= 9 ? { slots, slotLevel } : undefined;
  },
  expected: "slots@slot level, such as 2@3",
  empty: { slots: 0, slotLevel: 1 },
};

export type TableEdit<T> = { ok: true; table: T[] | undefined } | { ok: false; message: string };

/**
 * One cell's new text. Typing past the end repeats the last entry up to it, which is what those
 * levels had. Clearing the last entry shortens the table; an entry before others needs a value.
 */
export function setCell<T>(table: readonly T[] | undefined, index: number, text: string, codec: CellCodec<T>): TableEdit<T> {
  const current = table ?? [];
  const typed = text.trim();
  if (typed === "") {
    if (index >= current.length) return { ok: true, table: table && [...table] };
    if (index < current.length - 1) return { ok: false, message: `Level ${index + 1} needs a value while later levels have one.` };
    return { ok: true, table: index === 0 ? undefined : current.slice(0, -1) };
  }
  const value = codec.parse(typed);
  if (value === undefined) return { ok: false, message: `Level ${index + 1}: enter ${codec.expected}.` };
  return putValue(current, index, value, codec);
}

function putValue<T>(current: readonly T[], index: number, value: T, codec: CellCodec<T>): TableEdit<T> {
  const gap = Array.from({ length: Math.max(0, index - current.length) }, () => current.at(-1) ?? codec.empty);
  const next = [...current, ...gap];
  next[index] = value;
  return { ok: true, table: next };
}

/** The values in pasted text: a spreadsheet row or column, or a list with commas or spaces. */
export function pastedCells(text: string): string[] {
  const body = text.replace(/[\r\n]+$/, "");
  // A spreadsheet's tabs and rows keep their empty cells, so a later value stays at its level.
  if (!/[\t\r\n]/.test(body)) return body.trim().split(/[\s,;]+/).filter(Boolean);
  return body.split(/\t|\r\n|\r|\n/).flatMap(cell => cell.trim() === "" ? [""] : cell.trim().split(/[\s,;]+/).filter(Boolean));
}

/** Pasted values from one level on. Nothing changes when one does not fit. */
export function pasteCells<T>(table: readonly T[] | undefined, start: number, cells: readonly string[], codec: CellCodec<T>): TableEdit<T> {
  if (start + cells.length > TABLE_LEVELS) {
    return {
      ok: false,
      message: `A table has ${TABLE_LEVELS} levels. ${cells.length} values from level ${start + 1} do not fit.`,
    };
  }
  let next = table && [...table];
  for (const [offset, cell] of cells.entries()) {
    // A blank cell is the codec's empty value, not a clearing of the level.
    const result = cell.trim() === "" ? putValue(next ?? [], start + offset, codec.empty, codec) : setCell(next, start + offset, cell, codec);
    if (!result.ok) return result;
    next = result.table;
  }
  return { ok: true, table: next };
}

/** floor(level × factor) + plus, at least `minimum`, for levels 1 to 20. */
export const formulaTable = (factor: number, plus: number, minimum: number): number[] =>
  Array.from({ length: TABLE_LEVELS }, (_, index) => Math.max(minimum, 0, Math.floor((index + 1) * factor + 1e-6) + plus));
