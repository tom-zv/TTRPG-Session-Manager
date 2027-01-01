import { settledHit, weight, type AttackCard, type HitCall, type HitCount, type HitHolder, type HitQuestion, type HitReason } from "./hitNumbers.js";
import { once } from "./reasons.js";
import { hitAmountText, isRollChange, type RollChange, type ChangeDice } from "./statChange.js";

type Limits = NonNullable<RollChange["only"]>;
export interface RollQuestion {
  to: RollChange["to"];
  ability?: NonNullable<Limits["abilities"]>[number];
  skill?: NonNullable<Limits["skills"]>[number];
  classId?: string;
  purpose?: Limits["purpose"];
  rank?: "none" | "half" | "proficient" | "expertise";
  typed?: boolean;
  monk?: boolean;
}

export interface RollReason extends HitReason {
  rows: readonly RollChange[];
}

interface Part { group?: string; copy?: number; cover?: true; order?: number }
export interface RollCard extends AttackCard {
  own: number;
  /** A tick can make a copy that lost before the choice the stronger one. */
  before?: Pick<RollCard, "counts" | "lost">;
  counts: (HitCount & Part)[];
  calls: (HitCall & Part)[];
}

export function applies(row: RollChange, { to, skill, ability, purpose, monk, classId }: RollQuestion): boolean {
  const { abilities, skills, spellClass, purpose: needed } = row.only ?? {};
  return (row.to === to || to === "initiative" && row.to === "check")
    && (!abilities || !!ability && abilities.includes(ability))
    && (!skills || !!skill && skills.includes(skill))
    && (!spellClass || spellClass !== "holder" && spellClass.id === classId)
    && (!needed || needed === "monk" && !!monk || purpose === needed || needed === "spell" && purpose === "druid");
}

/** Choices belong to this roll alone. Compare the amounts after selecting, including the bearer's own aura or cover. */
export function withCalls(card: RollCard, ticked: readonly string[]): RollCard {
  const base = card.before ?? card, lost = [...base.lost];
  const choices = card.calls.flatMap(({ when: _when, amount, ...call }) => amount !== undefined && ticked.includes(call.key) ? [{ ...call, amount }] : []);
  // Ticking a line does not make it the latest cast. Restore the board order before comparing equal amounts.
  const parts = [...base.counts, ...choices];
  if (choices.length) parts.sort((a, b) => (a.order ?? -1) - (b.order ?? -1));
  // Rows of one copy add together. A group such as cover always chooses a single row.
  const copies = new Map<string, RollCard["counts"]>();
  for (const part of parts) {
    const key = part.copy === undefined ? part.key : `${part.copy}:${part.group}`;
    const rows = copies.get(key);
    if (rows) rows.push(part);
    else copies.set(key, [part]);
  }
  const counts = once([...copies.values()], rows => rows[0].group ?? rows,
    rows => rows.reduce((sum, row) => sum + weight(row.amount), 0),
    ([{ source }], why) => lost.push({ source, why }), rows => rows[0].order !== undefined).flat();
  const before = card.calls.length && counts.length < parts.length ? { counts: base.counts, lost: base.lost } : undefined;
  return { ...card, ...(before && { before }), counts, lost, total: counts.reduce((total, { amount }) => total + (typeof amount === "number" ? amount : 0), card.own),
    dice: counts.flatMap(({ amount }) => typeof amount === "number" ? [] : [amount]) };
}

export function withoutCover(card: RollCard) {
  const { counts, lost } = card.before ?? card;
  return withCalls({ ...card, before: undefined, lost, counts: counts.filter(part => !part.cover), calls: card.calls.filter(part => !part.cover) }, []);
}

/** The row with the numbers of whoever has it. What nobody knows stays a question. */
export function heldRoll<Row extends RollChange>(row: Row, number: HitQuestion["number"], holder: HitHolder, attuned = 1): Row {
  const amount = row.rank ? undefined : settledHit(row.amount, number, holder);
  if (amount === undefined) return row;
  const { positive, perAttuned, ...rest } = row;
  return { ...rest, amount: typeof amount !== "number" ? amount : (positive ? Math.max(0, amount) : amount) * (perAttuned ? attuned : 1) } as Row;
}

/** Ranks are settled with training before asking for a number. An override includes the permanent terms. */
export function rollNumber(own: number, question: RollQuestion, reasons: readonly RollReason[], number: HitQuestion["number"] = () => undefined): RollCard {
  const card: RollCard = { own, total: own, dice: [], counts: [], calls: [], lost: [] };
  const groups = new Map<string, string>();
  for (const [i, reason] of reasons.entries()) {
    const { source, rows, id } = reason;
    for (const [j, row] of rows.entries()) {
      if (row.rank || !applies(row, question)) continue;
      if (question.typed && !reason.running) {
        card.lost.push({ source, why: "the typed number stands for it" });
        continue;
      }
      if (row.only?.proficient && question.rank && question.rank !== "proficient") continue;
      let amount = settledHit(row.amount, number, reason);
      if (row.only?.proficient && !question.rank) amount = undefined;
      if (typeof amount === "number") {
        if (row.positive) amount = Math.max(0, amount);
      }
      if (amount === 0 || question.purpose === "passive" && (typeof amount !== "number" || row.when)) continue;
      const key = `${i}.${j}`, same = row.group ?? row.rule ?? id;
      if (same && !groups.has(same)) groups.set(same, String(groups.size));
      const group = same && groups.get(same);
      const part = { key, source, ...(reason.running && { order: i }), ...(group && { group }), ...(group && !row.group && rows.length > 1 && { copy: i }), ...(row.group === "cover" && { cover: true as const }) };
      if (amount === undefined || row.when) {
        const unknown = amount === undefined && (row.only?.proficient ? "+ proficiency if proficient without expertise" : hitAmountText(row.amount));
        card.calls.push({ ...part, ...(amount !== undefined && { amount }), when: [unknown, row.when].filter(Boolean).join(", ") });
      } else card.counts.push({ ...part, amount });
    }
  }
  return withCalls(card, []);
}

export function rollReasons(changes: readonly HitReason[]): RollReason[] {
  return changes.flatMap(reason => {
    const rows = reason.rows.filter(isRollChange);
    return rows.length ? [{ ...reason, rows, running: true as const }] : [];
  });
}

export const exhaustionRolls = (level = 0): RollReason[] => level > 0 ? [{ source: `Exhaustion ${level}`, running: true,
  rows: [{ kind: "add", to: "save", amount: -2 * level }, { kind: "add", to: "check", amount: -2 * level }] }] : [];

export function rollNotes(card: RollCard, calls = true) {
  return [...card.counts.map(({ source, amount }) => `${source} ${hitAmountText(amount)}`),
    ...card.calls.flatMap(({ source, amount, when }) => calls || amount === undefined
      ? [[source, amount !== undefined && hitAmountText(amount), when].filter(Boolean).join(" ")] : []),
    ...card.lost.map(({ source, why }) => `${source} · ${why}`)].join(" · ");
}

export const rollText = ({ total, dice }: AttackCard) => [total < 0 ? `−${-total}` : `+${total}`, ...dice.map(hitAmountText)].join(" ");

/** Dice that count with another roll, or against it. */
export function rollExtra(dice: readonly ChangeDice[], die: (sides: number) => number): { total: number; text: string } {
  const rolls = dice.map(({ count, sides }) => Math.sign(count) * Array.from({ length: Math.abs(count) }, () => die(sides)).reduce((sum, roll) => sum + roll, 0));
  return { total: rolls.reduce((sum, roll) => sum + roll, 0), text: rolls.map(roll => ` ${roll < 0 ? "−" : "+"} ${Math.abs(roll)}`).join("") };
}
