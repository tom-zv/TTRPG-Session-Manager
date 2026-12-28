import type { PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import type { SqlExecutor } from "src/db.js";
import { readPcSheetRow, type PcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import { concentrationId } from "../monkBoard.js";
import type { ActionRecord } from "./actionRecord.js";
import type { FieldReplay, ReplayField } from "./fieldReplay.js";
import type { ReversalContext } from "./planReversal.js";

const claims = ["turn", "turnRevision", "slotCast", "slotRevision", "offTurn", "thisTurn", "attacks", "hit"] as const;
const fields = ["effects", "groups", "marks", "steed", "spells", "protectedFromBanishment", "buried", "last"] as const;
type Slice = Pick<PaladinState, typeof fields[number] | typeof claims[number]>;
type Stand = Pick<PcSheetRow, "buildRevision" | "play">;
type Entry = Pick<ActionRecord, "operationId" | "paladin">;
type Spell = NonNullable<Slice["spells"]>[number];
const slice = (state: Slice, keys: readonly (keyof Slice)[]): Slice =>
  Object.fromEntries(keys.flatMap(key => state[key] === undefined ? [] : [[key, state[key]]]));

export interface PaladinChange {
  entityId: number;
  instanceId: number;
  buildRevision: number;
  owner: PaladinState["owner"];
  use?: "reaction" | "field" | "wizard" | "druid";
  before: Slice;
  after: Slice;
}

/** Only changed fields enter the private journal. A turn and all the claims made on it are one unit. */
export function paladinChange(
  entityId: number, instanceId: number, row: Stand, next: PcPlayState, use?: PaladinChange["use"],
): PaladinChange | undefined {
  const to = next.paladin;
  if (!to) return;
  const from = row.play?.paladin ?? { owner: to.owner };
  if (from.owner !== to.owner) return;
  const keys: (keyof Slice)[] = fields.filter(key => !sameJson(from[key], to[key]));
  if (claims.some(key => !sameJson(from[key], to[key]))) keys.push(...claims);
  if (!keys.length) return;
  return { entityId, instanceId, buildRevision: row.buildRevision, owner: to.owner, use, before: slice(from, keys), after: slice(to, keys) };
}

/** An automatic consequence on somebody else's character does not grant access to its sheet. */
export async function paladinStands(db: SqlExecutor, history: readonly Pick<Entry, "paladin">[], locked = false) {
  const ids = new Set(history.flatMap(action => action.paladin?.map(row => row.entityId) ?? []));
  const stands = new Map<number, Stand>();
  for (const id of ids) {
    const { play, buildRevision } = await readPcSheetRow(db, id, locked);
    stands.set(id, { play, buildRevision });
  }
  return stands;
}

const spellKey = (row: Spell) => row.focus ? "focus" : "spell/" + row.name;
const casting = (row?: Spell) => row && row.name + "/" + (row.revision ?? "legacy");
const clock = (row?: Spell) => row && { ...row, saves: undefined, boardLink: undefined };
const queue = (row?: Spell) => row && { saves: row.saves };
const link = (row?: Spell) => row && { boardLink: row.boardLink };

function replace<T>(rows: T[] | undefined, match: (row: T) => boolean, target: T[] | undefined): T[] | undefined {
  const result = [...rows ?? []];
  const index = result.findIndex(match);
  if (index >= 0) result.splice(index, 1);
  const position = target?.findIndex(match) ?? -1;
  if (target && position >= 0) result.splice(position, 0, target[position]);
  return result.length || target ? result : undefined;
}

/** Register every step before applying any. The entire range shares a field, so a mismatch at an
 * earlier step keeps the value as it stood before the request, even if later steps matched. */
export function planPaladinChanges(stands: ReadonlyMap<number, Stand> | undefined, ordered: readonly Entry[], replay: FieldReplay) {
  const changes = ordered.flatMap(({ operationId, paladin = [] }) =>
    (replay.redo ? paladin : [...paladin].reverse()).map(change => ({ ...change, operationId })));
  const stale = new Set(changes.flatMap(({ entityId, buildRevision, owner }) => {
    const stand = stands?.get(entityId);
    const held = stand?.play?.paladin;
    return stand?.buildRevision !== buildRevision || (held && held.owner !== owner) ? [entityId] : [];
  }));
  const edits: ((states: Map<number, PaladinState | null>) => void)[] = [];
  for (const { entityId, owner, before, after, use, operationId } of changes) {
    const stand = stands?.get(entityId);
    if (!stand) return "forbidden";
    const current = stand.play?.paladin;
    const [from, to] = replay.redo ? [before, after] : [after, before];
    const valid = !stale.has(entityId);
    const payment = use && replay.payment(entityId, operationId);
    const writes: ((state: PaladinState) => void)[] = [];
    const visit = (key: string, held: unknown, a: unknown, b: unknown, depends?: ReplayField) => {
      const field = replay.field(entityId, "paladin/" + key);
      field.check(valid);
      field.walk(held, a, b);
      if (depends) field.dependsOn(depends);
      else if (payment) field.pair(payment);
      return field;
    };
    if (claims.some(key => !sameJson(before[key], after[key]))) {
      const field = visit("turn", slice(current ?? {}, claims), slice(before, claims), slice(after, claims));
      writes.push(state => {
        if (field.kept) return;
        for (const key of claims) delete state[key];
        Object.assign(state, slice(to, claims));
      });
    }
    for (const key of ["steed", "buried"] as const) {
      if (sameJson(before[key], after[key])) continue;
      const field = visit(key, current?.[key], before[key], after[key]);
      writes.push(state => {
        if (field.kept) return;
        if (to[key] === undefined) delete state[key];
        else Object.assign(state, { [key]: to[key] });
      });
    }
    const effects = new Set([...Object.keys(before.effects ?? {}), ...Object.keys(after.effects ?? {})] as (keyof NonNullable<Slice["effects"]>)[]);
    for (const key of effects) {
      const a = before.effects?.[key], b = after.effects?.[key];
      if (sameJson(a, b)) continue;
      const field = visit("effect/" + key, current?.effects?.[key], a, b);
      writes.push(state => {
        if (field.kept) return;
        const next = { ...state.effects };
        if (to.effects?.[key]) next[key] = to.effects[key];
        else delete next[key];
        if (!Object.keys(next).length && !to.effects) delete state.effects;
        else state.effects = next;
      });
    }
    function rows<K extends "marks" | "groups" | "protectedFromBanishment">(key: K, id: (row: NonNullable<Slice[K]>[number]) => string) {
      type Row = NonNullable<Slice[K]>[number];
      const a: Row[] = before[key] ?? [], b: Row[] = after[key] ?? [];
      for (const name of new Set([...a, ...b].map(id))) {
        const matches = (row: Row) => id(row) === name;
        const prior = a.find(matches), next = b.find(matches);
        if (sameJson(prior, next)) continue;
        const field = visit(key + "/" + name, (current?.[key] as Row[] | undefined)?.find(matches), prior, next);
        writes.push(state => {
          if (field.kept) return;
          const result = replace(state[key] as Row[] | undefined, matches, to[key] as Row[] | undefined);
          if (result) Object.assign(state, { [key]: result });
          else delete state[key];
        });
      }
    }
    rows("marks", row => row.kind + "/" + row.target);
    rows("groups", row => row.rule + "/" + (row.revision ?? row.targets.map(target => target.name).join("/")));
    rows("protectedFromBanishment", row => row.name);
    const spells = new Set([...before.spells ?? [], ...after.spells ?? []].map(spellKey));
    for (const key of spells) {
      const matches = (row: Spell) => spellKey(row) === key;
      const a = before.spells?.find(matches), b = after.spells?.find(matches);
      if (sameJson(a, b)) continue;
      const live = current?.spells?.find(matches);
      const transition = casting(a) !== casting(b) ? visit(key, casting(live), casting(a), casting(b)) : undefined;
      if (transition) writes.push(state => {
        if (transition.kept) return;
        const rows = replace(state.spells, matches, to.spells);
        if (!rows) delete state.spells;
        else state.spells = rows.map(row => matches(row) ? { ...row, saves: undefined, boardLink: undefined } : row);
      });
      for (const id of new Set([casting(a), casting(b)])) {
        if (!id) continue;
        const source = replay.track(entityId, "paladin/cast/" + id);
        if (transition) source.dependsOn(transition);
        const same = (row?: Spell) => casting(row) === id ? row : undefined;
        for (const [part, read] of [["clock", clock], ["saves", queue], ["link", link]] as const) {
          const prior = read(same(a)), next = read(same(b));
          if (sameJson(prior, next)) continue;
          const field = visit(part + "/" + id, read(same(live)), prior, next, source);
          const value = replay.redo ? next : prior;
          writes.push(state => {
            if (!value || field.kept || !state.spells) return;
            state.spells = state.spells.map(row => !same(row) ? row : part === "clock"
              ? { ...(replay.redo ? b! : a!), saves: row.saves, boardLink: row.boardLink } : { ...row, ...value });
          });
        }
      }
    }
    edits.push(states => {
      if (!valid || payment?.kept) return;
      const held = states.has(entityId) ? states.get(entityId) : current;
      const state: PaladinState = { ...held, owner };
      for (const write of writes) write(state);
      if (!sameJson(from.last, to.last) && sameJson(held?.last, from.last)) {
        if (to.last) state.last = to.last;
        else delete state.last;
      }
      const next = Object.keys(state).length === 1 ? null : state;
      if (!sameJson(held ?? null, next)) states.set(entityId, next);
    });
  }
  return (restored?: ReversalContext["state"]) => {
    const states = new Map<number, PaladinState | null>();
    for (const edit of edits) edit(states);
    // A kept casting can outlive a board link adopted in the reversed range.
    if (restored) for (const { entityId, instanceId, before, after } of changes) {
      const prior = (replay.redo ? before : after).spells?.find(row => row.focus);
      if (prior?.boardLink === undefined) continue;
      const state = states.has(entityId) ? states.get(entityId) : stands?.get(entityId)?.play?.paladin;
      const spell = state?.spells?.find(row => row.focus);
      if (!state?.spells || spell?.boardLink !== prior.boardLink || casting(spell) !== casting(prior)) continue;
      if (concentrationId(restored, instanceId) !== spell.boardLink) {
        states.set(entityId, { ...state, spells: state.spells.map(row => row === spell ? { ...row, boardLink: undefined } : row) });
      }
    }
    return states;
  };
}

export function restorePaladinState(play: PcPlayState, state?: PaladinState | null) {
  if (state === undefined || sameJson(play.paladin ?? null, state)) return play;
  const next = { ...play };
  if (state === null) delete next.paladin;
  else next.paladin = state;
  return next;
}
