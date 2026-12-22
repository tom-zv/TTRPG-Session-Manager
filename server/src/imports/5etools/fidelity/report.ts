/** One way the pinned inputs or the converters differ from the reviewed data. */
export interface Finding {
  kind: string;
  book: string;
  record: string;
  /** Field path, tag or check inside the record. */
  at: string;
  expected: string;
  actual: string;
  /** What to do about it, when that is more than "explain it". */
  advice?: string;
}

/** Items by state: settled, known loss, limit, disputed, manual. */
export const STATES = ["settled", "known loss", "limit", "disputed", "manual"] as const;
export type State = typeof STATES[number];
export const STATE_CODES: Record<string, State> = { S: "settled", L: "known loss", B: "limit", D: "disputed", M: "manual" };

export type Tally = Record<State, number>;
export const emptyTally = (): Tally => ({ settled: 0, "known loss": 0, limit: 0, disputed: 0, manual: 0 });

const clip = (value: string) => value.length > 240 ? `${value.slice(0, 240)}…` : value;

export function formatFinding({ kind, book, record, at, expected, actual, advice }: Finding): string {
  return `FAIL ${kind} ${book || "-"} "${record}" ${at}: expected ${clip(expected)}, actual ${clip(actual)}${advice ? `\n     -> ${advice}` : ""}`;
}

export function formatTallies(tallies: Record<string, Tally>): string {
  const rows = Object.entries(tallies).map(([name, tally]) => {
    const total = STATES.reduce((sum, state) => sum + tally[state], 0);
    return [name, ...STATES.map(state => String(tally[state])), String(total)];
  });
  const table = [["", ...STATES, "total"], ...rows];
  const widths = table[0].map((_, i) => Math.max(...table.map(row => row[i].length)));
  return table.map(row => row.map((cell, i) => i ? cell.padStart(widths[i]) : cell.padEnd(widths[i])).join("  ")).join("\n");
}
