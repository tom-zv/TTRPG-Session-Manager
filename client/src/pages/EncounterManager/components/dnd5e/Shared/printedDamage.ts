/**
 * The damage a creature action prints, as the Damage editor is opened with it. One field per typed part is
 * what the GM reads and changes; the amount, the portions and their types are all derived from the fields.
 */
import type { ActionDamagePart, ActionSave } from "shared/domain/encounters/dnd5e/actionFacts.js";
import { parseAmount } from "./amount.js";
import type { DamageEdits } from "./damageDraft.js";
import { rollDice, rollDie, type Die } from "./dice.js";

export interface PrintedHit {
  /** The action, without its recharge or daily use. */
  name: string;
  /** The whole action as the board printed it. */
  text: string;
  parts: ActionDamagePart[];
  /** Of an alternative that replaces the hit. */
  condition?: string;
  save?: Pick<ActionSave, "ability" | "dc" | "onSuccess">;
}

export type PrintedMode = "roll" | "average" | "critical";

export interface PrintedField {
  /** What the field shows: the total of the part, or what the GM typed. */
  value: string;
  /** The dice as a sum, while the value is the rolled one. */
  expression?: string;
  /** Where the value came from, beside the dice. */
  how: string;
}

/** `fields` is empty once the GM typed one amount in their place. */
export type PrintedDraft = PrintedHit & { mode: PrintedMode; fields: PrintedField[] };

const signed = (modifier: number) => !modifier ? "" : `${modifier > 0 ? "+" : "-"}${Math.abs(modifier)}`;

function fill({ dice, average }: ActionDamagePart, mode: PrintedMode, die: Die): PrintedField {
  if (!dice) return { value: String(average), how: "" };
  if (mode === "average" && average !== undefined) return { value: String(average), how: "printed average" };
  const { total, rolls, modifier } = rollDice(dice, mode === "critical", die);
  // A part that a negative modifier takes below nothing is nothing.
  const expression = total ? `${rolls.join("+")}${signed(modifier)}` : "0";
  const how = `${rolls.join(" + ")}${modifier ? ` ${modifier > 0 ? "+" : "−"} ${Math.abs(modifier)}` : ""}`;
  return { value: String(total), expression, how };
}

/** Every field anew from the printed parts. A flat amount is the same in every mode. */
export function rollPrinted(hit: PrintedHit, mode: PrintedMode = "roll", die: Die = rollDie): PrintedDraft {
  return { ...hit, mode, fields: hit.parts.map(part => fill(part, mode, die)) };
}

export function typePrinted(printed: PrintedDraft, index: number, value: string): PrintedDraft {
  return { ...printed, fields: printed.fields.map((field, at) => at === index ? { value, how: "typed" } : field) };
}

export const hasDice = ({ parts }: Pick<PrintedHit, "parts">) => parts.some(part => part.dice);
/** The printed average stands for the dice only when each of them prints one. */
export const hasAverage = (hit: Pick<PrintedHit, "parts">) => hasDice(hit) && hit.parts.every(part => !part.dice || part.average !== undefined);

/**
 * The amount and its split, from the fields: every part but the last as a portion of its type, the last as
 * the remainder. Parts of nothing are left out. A field that is no amount leaves no amount at all.
 */
export function printedEdits({ parts, fields }: PrintedDraft): { input: string } & Pick<DamageEdits, "parts" | "remainder"> {
  const amounts = fields.map(field => parseAmount(field.value, true));
  if (amounts.some(amount => amount === null)) return { input: "", parts: [], remainder: parts.at(-1)!.type };
  const dealt = fields.flatMap((field, index) => amounts[index]
    ? [{ amount: amounts[index], type: parts[index]!.type, written: field.expression ?? field.value.trim() }] : []);
  const total = dealt.reduce((sum, part) => sum + part.amount, 0);
  const written = dealt.map(part => part.written).join("+");
  // A division is rounded down once in the whole amount, which the fields round one by one.
  const input = !written || written.includes("/") || parseAmount(written, true) !== total ? String(total) : written;
  return {
    input,
    parts: dealt.slice(0, -1).map(part => ({ input: String(part.amount), damageType: part.type })),
    remainder: (dealt.at(-1) ?? parts.at(-1)!).type,
  };
}
