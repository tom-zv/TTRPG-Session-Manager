import { TURN_ADVANCED, type HistoryEntry, type HistoryOutcome, type HistoryRefusal, type HistorySummary } from "shared/DTO/encounterHistory.js";
import { reactionUseCost } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { hpResults, isAdvance, outcomeLine, resultText, turnOutcome, reactionTitle } from "./activityText.js";

const listed = (names: string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** Whether several members that this player can see held the turn an action ended. Only a row they can correct tells. */
export function endedSharedTurn({ isEffective, correction }: Pick<HistoryEntry, "isEffective"> & Partial<Pick<HistoryEntry, "correction">>): boolean {
  const turn = correction?.ok ? turnOutcome(correction.outcomes) : undefined;
  return !!turn && String(isEffective ? turn.after : turn.before).includes(", ");
}

/** What a player did, or saw happen, from the words and names they may read. */
export function playerTitle(entry: HistorySummary & Partial<Pick<HistoryEntry, "correction">>): string {
  const { summary, affected } = entry;
  if (entry.use) return reactionTitle(entry) ?? summary;
  const [first] = summary.split(", ");
  const who = affected.length > 2 ? `${affected.length} targets` : listed(affected.map(({ name }) => name));
  if (first.startsWith(TURN_ADVANCED)) return endedSharedTurn(entry) ? "Ended shared turn" : "Ended the turn";
  if (!who) return summary;
  if (first === "No damage") return `No damage to ${who}`;
  if (first.startsWith("Damage")) return `Damaged ${who}`;
  if (first.startsWith("Healing")) return `Healed ${who}`;
  return `${first} · ${who}`;
}

/** Without the round where it stays the same. */
function turnWords(outcome: HistoryOutcome) {
  const [before, after] = [outcome.before, outcome.after].map(value => /^(Round \d+)(?: · (.*))?$/s.exec(String(value)));
  const word = (part: RegExpExecArray | null, value: unknown) => !part ? String(value ?? "None") : before?.[1] === after?.[1] && part[2] ? part[2] : part[0];
  return { before: word(before, outcome.before), after: word(after, outcome.after) };
}

/** What came of it. While it can be corrected the reversal knows the values on both sides. */
export function playerDetail(entry: HistoryEntry): string {
  if (entry.use) return reactionUseCost(entry.use);
  const results = hpResults(entry), rest = entry.summary.split(", ").slice(results.length || isAdvance(entry) ? 1 : entry.summary.length);
  const outcomes = entry.correction?.ok ? entry.correction.outcomes ?? [] : [];
  // An Undo leads back to what was before, so the action itself reads the other way round.
  const across = (from: unknown, to: unknown) => entry.isEffective ? `${String(to)} → ${String(from)}` : `${String(from)} → ${String(to)}`;
  const hp = outcomes.filter(({ kind }) => kind === "hp"), turn = turnOutcome(outcomes);
  const words = turn && turnWords(turn);
  return [
    words && across(words.before, words.after),
    entry.affected.length > 2 && listed(entry.affected.map(({ name }) => name)),
    hp.length === 1 && entry.affected.length === 1 ? `${across(hp[0].before, hp[0].after)} HP` : results.length === 1 && resultText(results[0]),
    ...rest,
  ].filter(Boolean).join(" · ");
}

export const loggedBy = ({ source, actorUserId }: HistorySummary, userId: number) =>
  source === "gm" ? "Logged by GM" : source === "system" ? "Logged automatically" : actorUserId === userId ? "Logged by you" : "Logged by another player";

export const UNAVAILABLE = "Correction unavailable.";

/** Only an action that this player can read is named. Whatever else stands in the way has one answer. */
export const playerRefusal = ({ blocker }: HistoryRefusal, userId: number) =>
  blocker ? `Blocked by “${playerTitle(blocker)}” · ${loggedBy(blocker, userId)}.` : UNAVAILABLE;

const CHECK: Record<string, string> = {
  turnEnd: "save due at turn end again", due: "save pending again", deferred: "save deferred again",
  passed: "save passed again", failed: "save failed again", dismissed: "save dismissed again", null: "no save asked for",
};
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

/** One line of a player's review. A turn has two sides and reads larger. */
export function playerOutcome(row: HistoryOutcome): { label: string; value: string; turn?: { before: string; after: string } } {
  if (row.kind === "turn") return { label: "Active turn", value: "", turn: turnWords(row) };
  if (row.kind === "turnCheck" && row.before !== row.after) {
    const check = CHECK[String(row.after)];
    const label = [row.name, row.subject, row.save?.toUpperCase()].filter(Boolean).join(" · ");
    return { label, value: capital(row.effect === "endedBefore" ? `active again, ${check}` : row.effect === "endedAfter" ? `ends, ${check}` : check) };
  }
  return outcomeLine(row);
}

/** The one thing worth adding to a correction that went through. With several targets one HP would not say whose it is. */
export function doneDetail({ affected, correction }: HistoryEntry): string | undefined {
  const outcomes = correction?.ok ? correction.outcomes ?? [] : [];
  const turn = turnOutcome(outcomes);
  if (turn) return `Now ${turnWords(turn).after}`;
  const hp = outcomes.filter(({ kind }) => kind === "hp");
  return affected.length < 2 && hp.length === 1 && hp[0].after !== null ? `${String(hp[0].after)} HP` : undefined;
}
