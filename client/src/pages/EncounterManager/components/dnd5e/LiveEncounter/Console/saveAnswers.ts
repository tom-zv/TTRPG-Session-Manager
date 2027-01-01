import type { SaveResolution } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import type { RollMode } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { SaveRow } from "./saveRows.js";

/** `later` leaves the check in Pending, as no answer does. */
export type SaveOutcome = "success" | "failure" | "dismiss" | "later";

/** What was chosen for one check, before it is sent. */
export interface SaveAnswer {
  /** The row's signature when it was chosen. Another one means another question. */
  signature: string;
  outcome?: SaveOutcome;
  /** The d20, or a final total where extra dice or choices are involved. */
  final?: boolean;
  detail?: string;
  roll?: string;
  mode?: RollMode;
  rolledWith?: RollMode;
  /** Set by "Fail remaining", not by hand. */
  filled?: true;
  /** It was answered, and the check has changed since. The answer is gone. */
  changed?: true;
  /** The signature that lost answer was given to. */
  was?: string;
}
/** By `SaveRow.key`. */
export type SaveAnswers = Readonly<Record<string, SaveAnswer>>;

export const OUTCOMES = { success: "Pass", failure: "Fail", later: "Later", dismiss: "Dismiss" } as const satisfies Record<SaveOutcome, string>;

const validRoll = (roll: string | undefined, final?: boolean) => !!roll && (final
  ? /^[+-]?\d+$/.test(roll) && Number.isSafeInteger(Number(roll)) : /^([1-9]|1\d|20)$/.test(roll));
/** Whether a d20 can decide this check. Without a known modifier or DC only the table can. */
export const rollable = ({ bonus, prompt }: SaveRow) => bonus !== undefined && prompt.save.dc !== null;
export const rollTotal = ({ bonus, final }: SaveRow, roll: string | undefined) => validRoll(roll, final) && bonus !== undefined ? Number(roll) + (final ? 0 : bonus) : undefined;

/** The answer to a check as it stands. One given to an earlier form of it counts for nothing. */
export const answerFor = (answers: SaveAnswers, { key, signature }: SaveRow): SaveAnswer | undefined =>
  answers[key]?.signature === signature ? answers[key] : undefined;
export const isInvalid = (answer: SaveAnswer | undefined) => !!answer?.roll && !validRoll(answer.roll, answer.final);

const isGiven = ({ outcome, roll }: SaveAnswer) => !!outcome || !!roll;
export const isAnswered = (answer: SaveAnswer | undefined) => !!answer && isGiven(answer);

/** Carries the answers to the checks of another board. The same object comes back when nothing is lost. `lost` names
 * the answers whose check is gone. Nothing is said of those in `unsure`, which may be the reason themselves. */
export function matchAnswers(answers: SaveAnswers, rows: SaveRow[], unsure?: ReadonlySet<string>): { answers: SaveAnswers; lost: string[] } {
  const byKey = new Map(rows.map(row => [row.key, row]));
  const lost: string[] = [];
  let same = true;
  const next: Record<string, SaveAnswer> = {};
  for (const [key, answer] of Object.entries(answers)) {
    const row = byKey.get(key);
    if (row?.signature === answer.signature) next[key] = answer;
    else {
      same = false;
      if (unsure?.has(key)) continue;
      if (row) next[key] = { signature: row.signature, changed: true, was: answer.was ?? answer.signature };
      else if (isGiven(answer)) lost.push(key);
    }
  }
  return same ? { answers, lost } : { answers: next, lost };
}

/** Answers these checks alike, or takes their answers back. */
export function answer(answers: SaveAnswers, rows: SaveRow[], outcome?: SaveOutcome): SaveAnswers {
  const next = { ...answers };
  for (const { key, signature } of rows) {
    const mode = next[key]?.mode;
    if (outcome || mode) next[key] = { signature, outcome, mode };
    else delete next[key];
  }
  return next;
}

export function rollFor(answers: SaveAnswers, row: SaveRow, text: string, detail?: string): SaveAnswers {
  const roll = text.trim().replace("−", "-"), { dc } = row.prompt.save;
  if (!roll) return answer(answers, [row]);
  const total = rollTotal(row, roll);
  const mode = answerFor(answers, row)?.mode;
  return { ...answers, [row.key]: { signature: row.signature, roll, final: row.final, detail, mode, rolledWith: mode,
    ...(total !== undefined && dc !== null && { outcome: total >= dc ? "success" as const : "failure" as const }) } };
}

/** The later hits on a concentration that a failure ends. They go with it, so nothing is asked or sent for them. */
export function canceledBy(answers: SaveAnswers, rows: SaveRow[]): Set<string> {
  const lost = new Map<number, number>();
  for (const row of rows) {
    const { id, instanceId } = row.prompt;
    if (row.ends && answerFor(answers, row)?.outcome === "failure") lost.set(instanceId, Math.min(id, lost.get(instanceId) ?? id));
  }
  return new Set(rows.filter(({ ends, prompt }) => ends && prompt.id > (lost.get(prompt.instanceId) ?? Infinity)).map(({ key }) => key));
}

export const blanksOf = (answers: SaveAnswers, rows: SaveRow[]) => {
  const canceled = canceledBy(answers, rows);
  return rows.filter(row => !canceled.has(row.key) && !isAnswered(answerFor(answers, row)));
};

/** Fails the checks nobody answered, and remembers which. */
export const failBlanks = (answers: SaveAnswers, rows: SaveRow[]): SaveAnswers =>
  ({ ...answers, ...Object.fromEntries(blanksOf(answers, rows).map(({ key, signature }) => [key, { signature, mode: answers[key]?.mode, outcome: "failure", filled: true }])) });
export const filledIn = (answers: SaveAnswers, rows: SaveRow[]) => rows.filter(row => answerFor(answers, row)?.filled);

/** What these answers would send, in the order shown, and what they leave. */
export function settle(answers: SaveAnswers, rows: SaveRow[]) {
  const canceled = canceledBy(answers, rows);
  const asked = rows.filter(row => !canceled.has(row.key));
  const resolutions: SaveResolution[] = [], later: SaveRow[] = [], open: SaveRow[] = [];
  let invalid = false;
  for (const row of asked) {
    const given = answerFor(answers, row), { id: pendingId, revision } = row.prompt;
    invalid ||= isInvalid(given);
    if (given?.outcome === "later") later.push(row);
    else if (given?.outcome) resolutions.push({ pendingId, revision, outcome: given.outcome });
    else open.push(row);
  }
  return { canceled, resolutions, later, open, invalid };
}
