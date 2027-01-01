import { MASTERY_IDENTITIES } from "shared/domain/dnd5e/weaponMastery.js";
import type { HitReason } from "shared/domain/dnd5e/hitNumbers.js";
import { isSpeedChange, isArmorChange, isHitChange, isHitPointChange, isRollChange, type StatChange } from "shared/domain/dnd5e/statChange.js";
import { activeConditions, recipientEffect } from "./applications.js";
import type { EffectApplication, EffectsState } from "./effectsState.js";

/** What an effect on the board changes about a creature's numbers. `id`: the same effect twice counts once. */
export interface BoardChange<Row extends StatChange = StatChange> extends Pick<HitReason, "source" | "attack" | "item" | "on"> {
  id: string;
  rows: Row[];
}

interface Reading {
  /** The effect as its reader may know it (`reasonReader`). Which rows count is settled on the stored ones, and only then are they put in words. */
  readerOf?: (app: EffectApplication) => { name: string; text: (stored: string) => string };
  /** Whom an effect is on, as the reader knows them. Undefined: not at all. */
  nameOf?: (instanceId: number) => string | undefined;
}

const asStored: NonNullable<Reading["readerOf"]> = app => ({ name: app.snapshot.name, text: stored => stored });

const shown = (row: StatChange, text: (stored: string) => string): StatChange => row.kind !== "add" ? isSpeedChange(row) && row.when ? { ...row, when: text(row.when) } : row : {
  ...row, ...("when" in row && row.when && { when: text(row.when) }), ...(typeof row.amount === "object" && "ask" in row.amount && { amount: { ...row.amount, ask: text(row.amount.ask) } }),
};

/** Two creatures can give the same thing, and two printings or another part of it are still the same. The name follows that of its giver, and the part follows the name. */
function sameAs({ snapshot: { name, variant }, preset }: EffectApplication) {
  const mastery = preset?.kind === "item" && MASTERY_IDENTITIES.get(preset.key);
  if (mastery) return mastery;
  const part = variant && `: ${variant.name}`, whole = part && name.endsWith(part) ? name.slice(0, -part.length) : name;
  return effectName(whole);
}

/** What a feature changes all the time and the effect that carries its name are the same thing too. */
export const effectName = (name: string) => `effect:${name.split(" — ").at(-1)!.trim().toLowerCase()}`;

const isForCaster = (row: StatChange) => isHitChange(row) && row.of === "caster";
const countsInNumber = (row: StatChange) => isSpeedChange(row) || isArmorChange(row) || isHitChange(row) || isRollChange(row) || isHitPointChange(row);

/** What is on the creature, and what it put on others for itself. */
export function changesNow(
  effects: Pick<EffectsState, "applications"> | undefined, instanceId: number, { readerOf = asStored, nameOf = () => "somebody" }: Reading = {},
): BoardChange[] {
  return (effects?.applications ?? []).flatMap(app => app.recipients.flatMap((recipient): BoardChange[] => {
    const caster = app.source === instanceId;
    if (recipient.dormant || !caster && recipient.instanceId !== instanceId) return [];
    const snapshot = recipientEffect(app, recipient);
    const rows = snapshot.changes?.filter(row => countsInNumber(row)
      && !((row.kind === "atMost" || row.kind === "times") && row.while && !activeConditions(snapshot).has(row.while))) ?? [];
    const own = recipient.instanceId === instanceId ? rows.filter(row => !isForCaster(row)) : [], given = caster ? rows.filter(isForCaster) : [];
    const on = given.length ? nameOf(recipient.instanceId) : undefined;
    if (!own.length && on === undefined) return [];
    const { name, text } = readerOf(app);
    const change = (all: StatChange[]) => ({ source: name, id: sameAs(app), rows: all.map(row => shown(row, text)) });
    return [
      ...(own.length ? [{ ...change(own), ...(recipient.attack !== undefined && { attack: recipient.attack }), ...(recipient.item !== undefined && { item: recipient.item }) }] : []),
      ...(on === undefined ? [] : [{ ...change(given), on: { id: recipient.instanceId, name: on } }]),
    ];
  }));
}

/** Those of them that change attacks. */
export const boardHits = (changes: readonly (Pick<BoardChange, "source" | "rows"> & Partial<BoardChange>)[]): HitReason[] => changes.flatMap(change => {
  const rows = change.rows.filter(isHitChange);
  return rows.length ? [{ ...change, rows, running: true as const }] : [];
});
