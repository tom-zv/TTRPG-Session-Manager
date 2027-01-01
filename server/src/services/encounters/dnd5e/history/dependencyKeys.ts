import { countsEveryTurn } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { isExtraTurn } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { recipientEffect } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectApplication, EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { SlotId } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { isDefenseChange, type DefenseChange } from "shared/domain/dnd5e/statChange.js";
import type { EffectDuration, EffectTiming } from "shared/DTO/effects/types.js";
import type { ActionRecord } from "./actionRecord.js";

type Boundary = EffectTiming["boundary"];

/** What a timed effect waits for. A duration in rounds passes only at main turns. `timing` stands for
 * every turn, as in older rows, which did not tell them apart. */
export function timingKey(instanceId: number | string, boundary: Boundary, duration?: EffectDuration) {
  return `linkEdit:${duration && !countsEveryTurn(duration) ? "round" : "timing"}:${instanceId}:${boundary}`;
}

/** What a turn boundary counts for one member. */
export function boundaryKeys(slotId: SlotId, instanceId: number, boundary: Boundary) {
  const keys = [`linkEdit:timing:${instanceId}:${boundary}`];
  if (!isExtraTurn(slotId)) keys.push(`linkEdit:round:${instanceId}:${boundary}`);
  return keys;
}

/** Which passing turns of a dead anchor an effect counts. Every row that writes `anchor` for a member
 * also writes `known`, so an older row, which could not say, is told apart. */
export const anchorKeys = {
  main: (id: number) => `linkEdit:anchor:${id}`,
  known: (id: number) => `linkEdit:anchorKnown:${id}`,
  /** Counts at the second position too. */
  extra: (id: number) => `linkEdit:anchorExtra:${id}`,
  /** Holds a record from before blank turns were marked, which compares stored numbers. */
  numeric: (id: number) => `linkEdit:anchorNumeric:${id}`,
};

/** A Death Ward. What comes from a spell says so itself, whatever it is called. An item's and a one-off go by name. */
export const isDeathWard = ({ cast, preset, snapshot: { name } }: EffectApplication) => cast?.name === "deathWard" ||
  preset?.kind !== "spell" && /(?:^|—\s*)death ward$/i.test(name.trim());

/** What a paid Reaction was refused under, whatever its sender let it take. A mark by hand asks for none but the first, with its mark. */
export const printedReactionKeys = (id: number) => [`linkEdit:armsOfHadar:${id}`, `conditions:${id}`, `linkEdit:canAct:${id}`];

/** Whether a creature is dead. Written only by what changes that, so nothing else about its state stands in a heal's way. */
export const deadKey = (target: number) => `dead:${target}`;

/** What takes part in a creature's maximum under one name, of which the strongest counts. */
export const maximumKey = (target: number, name: string) => `linkEdit:maximum:${target}:${name}`;

/** Whether a creature has temporary HP. Written only by what gives the first or takes the last, so no other hit or heal waits for who reads it. */
export const hasTempHpKey = (target: number) => `hasTempHp:${target}`;

/** What an effect gives one creature against damage and conditions. Written when it starts to, read by whatever it lessened or kept
 * off. Its end writes nothing here, so an older hit stays free after that. */
export const defendsKey = (recipientId: number) => `linkEdit:defends:${recipientId}`;

/** The keys of the running effects that answered one of these rows for a creature. */
export const restingOn = (effects: Pick<EffectsState, "applications"> | undefined, instanceId: number, answers: (row: DefenseChange) => boolean) =>
  (effects?.applications ?? []).flatMap(app => app.recipients.filter(row => row.instanceId === instanceId && !row.dormant &&
    recipientEffect(app, row).changes?.filter(isDefenseChange).some(answers)).map(row => defendsKey(row.id)));

/** Whether a Death Ward is on a creature. */
export const deathWardKey = (target: number) => `linkEdit:deathWard:${target}`;

const wards = (applications: readonly EffectApplication[]) => new Set(applications.filter(isDeathWard)
  .flatMap(app => app.recipients.filter(r => !r.dormant).map(r => deathWardKey(r.instanceId))));

/** The stored keys and what older rows left out. An older anchor may have counted either way, so it stands for all of
 * them. Death Wards are read from the change itself, which every row has: one that only ran down is still the same one. */
export function writesOf({ writeKeys, changes }: Pick<ActionRecord, "writeKeys" | "changes">): Set<string> {
  const writes = new Set(writeKeys);
  for (const key of writeKeys) {
    const id = Number(/^linkEdit:anchor:(\d+)$/.exec(key)?.[1] ?? NaN);
    if (Number.isNaN(id) || writes.has(anchorKeys.known(id))) continue;
    writes.add(anchorKeys.extra(id)).add(anchorKeys.numeric(id));
  }
  for (const change of changes) {
    if (change.scope !== "effects") continue;
    const before = wards(change.before.applications);
    const after = wards(change.after.applications);
    for (const key of before) if (!after.has(key)) writes.add(key);
    for (const key of after) if (!before.has(key)) writes.add(key);
  }
  return writes;
}
