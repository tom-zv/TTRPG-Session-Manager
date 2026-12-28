import type { PcMonkPlay } from "shared/DTO/pcSheets/monk.js";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import { readPcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import type { PoolFact } from "src/api/pcSheets/pcReactionUse.js";
import type { SqlExecutor } from "src/db.js";
import type { ActionRecord } from "./actionRecord.js";

type Part = Pick<PcMonkPlay, "effects" | "last">;

/** Private journal data. A reaction touches the result and only the effects that it added or consumed. */
export interface MonkReactionChange {
  buildRevision: number;
  classId: PcMonkPlay["classId"];
  before?: Part;
  after: Part;
}

export interface MonkStand {
  buildRevision: number;
  state?: PcMonkPlay;
}

export interface MonkBoardChange {
  entityId: number;
  instanceId: number;
  monk: MonkReactionChange;
  pools?: PoolFact[];
}

/** A single hit can have several independently paid replacements. Use the same ordered
 * pool stamps as named reactions, including a rewind across both kinds of expenditure. */
export function masteryPayments(action: ActionRecord) {
  return action.monk?.flatMap(({ entityId, instanceId, pools }) => pools?.length ? [{ entityId, instanceId, pools }] : []) ?? [];
}

/** A hit or a turn can retire an effect on someone else's character. Only the private planner
 * sees that character's recorded effects. Reaction payments still require access to the sheet. */
export async function monkBoardStands(db: SqlExecutor, actions: readonly ActionRecord[], lock = false) {
  const stands = new Map<number, MonkStand>();
  const affected = new Set(actions.flatMap(action => action.monk?.map(change => change.entityId) ?? []));
  for (const entityId of affected) {
    const row = await readPcSheetRow(db, entityId, lock);
    stands.set(entityId, { buildRevision: row.buildRevision, state: row.play?.monk });
  }
  return stands;
}

export function monkReactionChange(buildRevision: number, before: PcMonkPlay | undefined, after: PcMonkPlay): MonkReactionChange {
  const changed = (state: PcMonkPlay, other?: PcMonkPlay): Part => ({
    effects: state.effects.filter(effect => !other?.effects.some(row => row.key === effect.key && sameJson(row, effect))),
    ...(state.last && !sameJson(state.last, other?.last) && { last: state.last }),
  });
  return { buildRevision, classId: after.classId, ...(before && { before: changed(before, after) }), after: changed(after, before) };
}

/** Refuse to replay a spent redirect or replace a new grant. Later, independent actions keep their effects and result. */
export function reverseMonkChanges(
  context: { monkOf?: (entityId: number) => MonkStand | undefined; boardMonks?: ReadonlyMap<number, MonkStand> },
  targets: readonly ActionRecord[], redo: boolean,
) {
  const states = new Map<number, PcMonkPlay | null>();
  const changes = targets.flatMap(({ sheetUse, monk }) => [
    ...(sheetUse?.monk ? [{ entityId: sheetUse.entityId, monk: sheetUse.monk, stand: context.monkOf?.(sheetUse.entityId) }] : []),
    ...monk?.map(change => ({ ...change, stand: context.boardMonks?.get(change.entityId) })) ?? [],
  ]);
  for (const { entityId, monk: { before, after, buildRevision, classId }, stand } of redo ? changes : changes.reverse()) {
    if (!stand) return "forbidden";
    const current = states.has(entityId) ? states.get(entityId) : stand.state;
    if (stand.buildRevision !== buildRevision || (current && current.classId !== classId)) return "resource";
    const [from, to] = redo ? [before, after] : [after, before];
    const keys = new Set([...before?.effects ?? [], ...after.effects].map(row => row.key));
    const state: PcMonkPlay = { ...current, classId, effects: [...current?.effects ?? []] };
    for (const key of keys) {
      const original = from?.effects.find(row => row.key === key);
      if (!sameJson(state.effects.find(row => row.key === key), original)) return "resource";
      state.effects = state.effects.filter(row => row.key !== key);
      const restored = to?.effects.find(row => row.key === key);
      if (restored) state.effects.push(restored);
    }
    if (sameJson(state.last, from?.last)) {
      if (to?.last) state.last = to.last;
      else delete state.last;
    }
    states.set(entityId, !to && !state.effects.length && !state.last && !state.bottle && !state.untilDawn ? null : state);
  }
  return states;
}

export function restoreMonkReaction(play: PcPlayState, state?: PcMonkPlay | null): PcPlayState {
  if (state === undefined) return play;
  const result = { ...play };
  if (state === null) delete result.monk;
  else result.monk = state;
  return result;
}
