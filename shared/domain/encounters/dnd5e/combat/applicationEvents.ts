import type { EffectRef } from "shared/DTO/effects/library.js";
import type { EffectPreset, EffectRules } from "shared/DTO/effects/types.js";
import type { DnD5eEncounterState } from "../encounter.js";
import { projectEffects, type EffectChange } from "./applications.js";
import type { EffectsState, PendingEffect } from "./effectsState.js";

type Apply = Omit<Extract<EffectChange, { type: "apply" }>, "preset" | "origin" | "cast" | "active" | "heightened" | "part" | "variantKey">;
export type ManualEffect = Exclude<EffectChange, { type: "apply" }>
  | (Apply & { preset: Omit<EffectPreset, "sources" | "variants"> });

export interface SaveResolution {
  pendingId: number;
  revision: number;
  outcome: "success" | "failure" | "defer" | "dismiss";
}

/** Correct one existing check without rewriting the recurring rule or other hits. */
export type SaveChoice = SaveResolution | (Omit<SaveResolution, "outcome"> &
  { outcome: "override"; ability: PendingEffect["save"]["ability"]; dc: number | null });
export type SaveResult = SaveChoice & { prompt: PendingEffect };

/** Preset requests name a revision of a library effect or a spell. Only the server supplies its rules. `castLevel` is for a spell. `typed` answers
 * the numbers its changes ask for, by the words they ask with. One left out stays for the table to judge. */
export type ApplicationIntent = ManualEffect
  | { type: "exhaustion"; instanceId: number; level: number; confirmed?: true }
  | (Omit<Apply, "type"> & { type: "preset"; effect: EffectRef; castLevel?: number; variantKey?: string; typed?: Record<string, number> })
  | ({ type: "resolve" } & SaveChoice)
  | { type: "resolve"; resolutions: SaveResolution[] };

export type EffectSlice = Omit<EffectsState, "version" | "nextId">;
/** The lists of linked damage are named only by records that changed them. */
export type EffectKeys = { [K in keyof EffectSlice]: number[] };

export type GraphReplay = {
  keys: EffectKeys;
  resolved: EffectSlice;
  nextId: number;
  affectedIds: number[];
  references: number[];
} & ({ kind: "manual" | "placement" | "preset" | "hit" | "settlement" }
  // The mark goes to another creature. Only that one is affected. The former quarry is a reference, as the caster is.
  | { kind: "moveMark" }
  | { kind: "resolution"; results: SaveResult[] }
  // Older journals lack the separate visibility scope of explicit turn choices.
  | { kind: "turn"; results: SaveResult[]; explicitIds?: number[] });

export type ApplicationReplay = GraphReplay | { kind: "exhaustion"; affectedIds: [number]; references: []; level: number };

export function effectAnchors(rules: Pick<EffectRules<unknown>, "duration" | "saves">) {
  const { duration, saves = [] } = rules;
  return [...saves, ...(duration && duration.kind !== "manual" ? [duration] : [])]
    .flatMap(rule => typeof rule.anchor === "object" ? [rule.anchor.instanceId] : []);
}

type Entry = number | { id: number };
const identity = (entry: Entry) => typeof entry === "number" ? entry : entry.id;

export function effectSlice(state: EffectsState, keys: EffectKeys): EffectSlice {
  function select<T extends Entry>(rows: T[], ids: number[]) {
    const selected = new Set(ids);
    return rows.filter(row => selected.has(identity(row)));
  }
  return {
    applications: select(state.applications, keys.applications),
    legacy: select(state.legacy, keys.legacy),
    pending: select(state.pending, keys.pending),
    manualConcentration: select(state.manualConcentration, keys.manualConcentration),
    fallenProne: select(state.fallenProne, keys.fallenProne),
    ...(keys.dueDamage && { dueDamage: select(state.dueDamage ?? [], keys.dueDamage) }),
    ...(keys.settlements && { settlements: select(state.settlements ?? [], keys.settlements) }),
    ...(keys.markDrops && { markDrops: select(state.markDrops ?? [], keys.markDrops) }),
    ...(keys.followUps && { followUps: select(state.followUps ?? [], keys.followUps) }),
  };
}

/** Replay only the resolved facts. Reinstated entries keep their original allocation order. */
export function replaceEffects(state: EffectsState, keys: EffectKeys, resolved: EffectSlice, nextId: number): EffectsState {
  function replace<T extends Entry>(rows: T[], ids: number[], values: T[]) {
    if (!ids.length) return rows;
    const replaced = new Set(ids);
    return [...rows.filter(row => !replaced.has(identity(row))), ...structuredClone(values)]
      .sort((a, b) => identity(a) - identity(b));
  }
  const dueDamage = replace(state.dueDamage ?? [], keys.dueDamage ?? [], resolved.dueDamage ?? []);
  const settlements = replace(state.settlements ?? [], keys.settlements ?? [], resolved.settlements ?? []);
  const markDrops = replace(state.markDrops ?? [], keys.markDrops ?? [], resolved.markDrops ?? []);
  const followUps = replace(state.followUps ?? [], keys.followUps ?? [], resolved.followUps ?? []);
  return {
    version: 1, nextId: Math.max(state.nextId, nextId),
    applications: replace(state.applications, keys.applications, resolved.applications),
    legacy: replace(state.legacy, keys.legacy, resolved.legacy),
    pending: replace(state.pending, keys.pending, resolved.pending),
    manualConcentration: replace(state.manualConcentration, keys.manualConcentration, resolved.manualConcentration),
    fallenProne: replace(state.fallenProne, keys.fallenProne, resolved.fallenProne),
    ...(dueDamage.length && { dueDamage }),
    ...(settlements.length && { settlements }),
    ...(markDrops.length && { markDrops }),
    ...(followUps.length && { followUps }),
  };
}

export function projectBoard(state: DnD5eEncounterState, effects: EffectsState) {
  state.effects = effects;
  for (const member of state.entityStates) {
    const { conditions, isConcentrating } = projectEffects(effects, member.instanceId);
    member.conditions = conditions;
    member.isConcentrating = isConcentrating;
  }
}
