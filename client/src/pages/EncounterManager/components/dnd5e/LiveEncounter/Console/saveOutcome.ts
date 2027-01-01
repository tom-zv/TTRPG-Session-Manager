import { projectEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { SaveResolution } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { finishBoundary, pendingForTurn, resolveSaves, triggerBoundary } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { causeGroups, describe, endedBy, isActive, remainingCauses, shownRecipients } from "../../Shared/Effects/causes.js";
import { shownEffectName, type Board } from "../../Shared/Effects/useEffectPicker.js";
import { answerFor, isInvalid, settle, type SaveAnswers } from "./saveAnswers.js";
import type { SaveRow } from "./saveRows.js";

const listed = (names: string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The effects these results would leave, by the server's own rules on the board shown. Nothing is sent. */
function preview(board: Board, rows: SaveRow[], results: SaveResolution[], concentrationLoss: boolean) {
  const { effects } = board;
  if (!effects || !results.length) return undefined;
  const stored = new Set(effects.pending.map(({ id }) => id));
  const asked = rows.flatMap(({ prompt }) => stored.has(prompt.id) ? [] : [prompt]);
  return resolveSaves({ ...effects, pending: [...effects.pending, ...asked] }, results, concentrationLoss)?.state;
}

/** The same for an advance, which also ends what runs out with the turn. */
function afterTurn(turn: RosterState, results: SaveResolution[]) {
  const [end, start] = scheduledBoundaries(turn, { type: "advance" }), due = pendingForTurn(turn);
  const finished = turn.effects && end && finishBoundary(turn.effects, end, due.map(({ id }) => String(id)), results, results.length < due.length);
  if (!finished) return undefined;
  return start ? triggerBoundary(finished.state, start, start.board) : finished.state;
}

export type SavesOutcome = ReturnType<typeof outcomeOf>;

/** What all these answers send and leave, taken together: one of them can end what another one is about.
 * `turn` is the board whose advance sends them. */
export function outcomeOf(board: Board | null, rows: SaveRow[], answers: SaveAnswers, concentrationLoss: boolean, turn?: RosterState) {
  const settled = settle(answers, rows), { resolutions } = settled;
  const after = (turn && afterTurn(turn, resolutions)) ?? (board ? preview(board, rows, resolutions, concentrationLoss) : undefined);
  // The checks without a result that go because what they are about ends. They wait nowhere afterwards.
  const ids = new Set(resolutions.map(({ pendingId }) => pendingId)), left = new Set(after?.pending.map(({ id }) => id));
  const gone = new Set(after ? rows.filter(({ prompt: { id } }) => !ids.has(id) && !left.has(id)).map(({ key }) => key) : []);
  return { ...settled, after, gone, concentrationLoss };
}

/** Why these recipients keep a condition that ends for them from another effect. */
function keptConditions(board: Board, next: EffectsState, app: number, ids: number[]) {
  const after = { ...board, effects: next };
  return ids.flatMap(id => causeGroups(board, id).flatMap(group => {
    if (!group.condition || !group.causes.some(cause => cause.kind === "effect" && !cause.stopped && cause.app.id === app)) return [];
    // The combatant still lists what the effect put there until the board is read again. That is no cause of its own.
    const left = causeGroups(after, id).find(({ key }) => key === group.key)?.causes.some(cause => isActive(cause) && cause.kind !== "sheet");
    return left ? [{ id, condition: group.name, causes: listed(remainingCauses(after, id, group.key)) }] : [];
  }));
}

/** What the answer to one save leads to, in one line. */
export function lineFor(board: Board | null, row: SaveRow, answers: SaveAnswers, { canceled, gone, after, concentrationLoss }: SavesOutcome): string {
  const given = answerFor(answers, row), { prompt } = row;
  if (canceled.has(row.key)) return "Canceled if the earlier save fails";
  if (isInvalid(given)) return row.final ? "Enter the final total" : "Enter 1–20";
  if (gone.has(row.key)) return "Goes when its effect ends";
  if (given?.outcome === "later") return "Waits in Pending";
  if (given?.outcome === "dismiss") return "Cleared without a result";
  if (prompt.reason === "concentration") {
    // Another save can end what this one held.
    if (given?.outcome === "success" && after && !projectEffects(after, prompt.instanceId).isConcentrating) return row.rule;
    return given?.outcome === "success" || (given?.outcome && !concentrationLoss) ? "Concentration holds" : given?.outcome === "failure" ? "Concentration ends" : row.rule;
  }
  const app = board?.effects?.applications.find(({ id }) => id === prompt.applicationId);
  if (!given?.outcome || !board || !app || prompt.save.onSuccess === "manual") return row.rule;
  const name = shownEffectName(board.viewer, board.members, app);
  if (given.outcome === "failure") {
    const lasts = !after || after.applications.some(({ id, recipients }) => id === app.id && recipients.some(r => r.id === prompt.recipientId));
    return `${name} ${lasts ? "continues" : "ends anyway"}`;
  }
  const [kept] = after ? keptConditions(board, after, app.id, [prompt.instanceId]) : [];
  return kept ? `${kept.causes} still causes ${kept.condition}` : `${name} ends here`;
}

/** What the marked results of one group take with them beyond the saves themselves: a concentration, and the effect on
 * everybody else. What stays is said of all marked results. */
export function cascadeOf(board: Board | null, rows: SaveRow[], answers: SaveAnswers, { after: final, concentrationLoss }: SavesOutcome): string | undefined {
  const { resolutions: results } = settle(answers, rows);
  const next = board && preview(board, rows, results, concentrationLoss);
  if (!board || !next) return undefined;
  const { effects, released } = endedBy(board, next);
  const passed = new Set(rows.flatMap(({ prompt }) => prompt.save.onSuccess === "endRecipient"
    && results.some(({ pendingId, outcome }) => pendingId === prompt.id && outcome === "success") ? prompt.recipientId : []));
  const wider = effects.flatMap(({ id, name }) => {
    const before = board.effects!.applications.find(app => app.id === id)!, after = next.applications.find(app => app.id === id);
    const gone = shownRecipients(board, before).filter(r => !passed.has(r.id) && !after?.recipients.some(other => other.id === r.id));
    return gone.length ? [{ id, name, ids: gone.map(r => r.instanceId) }] : [];
  });
  if (!wider.length && !released.length) return undefined;
  return [...released.map(name => `${name} loses concentration.`),
    ...wider.map(({ name, ids }) => `${name} ends for ${listed(ids.map(id => describe(board, id)))}.`),
    ...wider.flatMap(({ id, ids }) => keptConditions(board, final ?? next, id, ids)
      .map(kept => `${describe(board, kept.id)} stays ${kept.condition} from ${kept.causes}.`))].join(" ");
}
