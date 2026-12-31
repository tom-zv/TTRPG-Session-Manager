import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import type { RecipientDefenses } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";
import { preventsZero } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { EffectContext, EffectPreset } from "shared/DTO/effects/types.js";
import { activeConditions, heldConcentration, projectEffects, spellRiders, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { SpellRider } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { effectOf, type BoundUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import type { ResolvedRow, ResolvedStep } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { TypedAmount, UseActionRequest, UseEffect } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { spellKey } from "shared/domain/dnd5e/spell.js";
import { ConflictError } from "src/api/HttpErrors.js";
import { prepareDamageRequest, type PreparedDamage } from "./damageRequest.js";
import type { NewAction } from "./history/actionRecord.js";
import { isDeathWard } from "./history/dependencyKeys.js";
import type { SurvivalPayment } from "./monkMastery.js";
import type { readConditionImmunities } from "./damageDefenses.js";

/** The executor's own steps. Each runs with all its consequences before the next one starts. */
export interface UseBoard {
  state: DnD5eEncounterState;
  step: (event: DnD5eEncounterEvent) => DnD5eEncounterEvent[];
  effect: (change: EffectChange, context?: EffectContext) => DnD5eEncounterEvent[];
  damage: (hit: PreparedDamage) => DnD5eEncounterEvent[];
}

/** Everything read and checked under the locks. Applying it asks the board alone. */
export interface UsePlan {
  request: UseActionRequest;
  use: BoundUse;
  steps: ResolvedStep[];
  record: NonNullable<NewAction["actionUse"]>;
  makesDeathSaves: (templateId: number) => boolean;
  immunities: Awaited<ReturnType<typeof readConditionImmunities>>;
  /** As they are when a step reaches the target. */
  defensesOf: (targetId: number) => RecipientDefenses;
  survival: ReadonlyMap<number, SurvivalPayment>;
  /** For a refusal, as every player may read it. */
  nameOf: (targetId: number) => string;
}

/** What the effect engine itself works out for a spell, while nobody has edited that spell. */
const RIDERS: ReadonlyMap<string, SpellRider> = new Map([
  ["Blade Ward", "bladeWard"], ["Chill Touch", "chillTouch"], ["Vicious Mockery", "viciousMockery"], ["Guiding Bolt", "guidingBolt"],
  ["Shocking Grasp", "shockingGrasp"], ["Arms of Hadar", "armsOfHadar"], ["Hex", "hex"], ["Death Ward", "deathWard"],
].map(([name, rider]) => [spellKey(name, "XPHB"), rider as SpellRider]));

const riderOf = ({ spell }: BoundUse) => spell?.origin === "imported" ? RIDERS.get(spellKey(spell.name, spell.source)) : undefined;

/** One amount for each damage type, in the order they were entered. */
function portionsOf(rows: readonly ResolvedRow[]): TypedAmount[] {
  const sums = new Map<string | null, number>();
  for (const { damageType, amount } of rows.flatMap(row => row.damage)) sums.set(damageType, (sums.get(damageType) ?? 0) + amount);
  return [...sums].map(([damageType, amount]) => ({ damageType, amount }));
}

function grouped<T>(rows: readonly T[], keyOf: (row: T) => unknown): T[][] {
  const groups = new Map<unknown, T[]>();
  for (const row of rows) groups.set(keyOf(row), [...groups.get(keyOf(row)) ?? [], row]);
  return [...groups.values()];
}

interface Hit { target: ResolvedRow["target"]; portions: TypedAmount[]; finalDamage?: number }

/** What each target takes from a step. Several darts on one creature are one hit, unless one has a ruling of its own. */
function hitsOf(rows: readonly ResolvedRow[]): Hit[] {
  const dealt = rows.filter(row => row.damage.length);
  const ruled = dealt.filter(row => row.finalDamage !== undefined);
  const others = grouped(dealt.filter(row => row.finalDamage === undefined), row => row.target.instanceId);
  return [...others.map(group => ({ target: group[0].target, portions: portionsOf(group) })),
    ...ruled.map(row => ({ target: row.target, portions: portionsOf([row]), finalDamage: row.finalDamage }))];
}

/** One request for everybody who takes the same roll. */
function batchesOf(hits: readonly Hit[]): Hit[][] {
  const batches: Hit[][] = [];
  for (const hit of hits) {
    const batch = batches.find(rows => JSON.stringify(rows[0].portions) === JSON.stringify(hit.portions) &&
      !rows.some(row => row.target.instanceId === hit.target.instanceId));
    if (batch) batch.push(hit);
    else batches.push([hit]);
  }
  return batches;
}

const isDead = (state: DnD5eEncounterState, target: DnD5eEntityState) => (target.currentHp === 0 && target.deathSaveFailures >= 3) ||
  (target.exhaustion ?? 0) >= 6 || projectEffects(normalizeEffects(rosterState(state)), target.instanceId).badges.has("dead");

/** Runs a use on the locked board and fills in what the record keeps of each step. Any refusal takes the whole use back. */
export function applyActionUse(plan: UsePlan, board: UseBoard): DnD5eEncounterEvent[] {
  const { request, use, record } = plan;
  const { intent } = request;
  const caster = intent.actor.instanceId;
  const source = { kind: "combatant", instanceId: caster } as const;
  const applied: DnD5eEncounterEvent[] = [];
  const find = (id: number) => board.state.entityStates.find(row => row.instanceId === id)!;
  const run = (events: DnD5eEncounterEvent[]) => { applied.push(...events); };
  const effectsNow = () => normalizeEffects(rosterState(board.state));
  /** The application that this use concentrates on. */
  let started: number | undefined;
  const died = new Set<number>();

  function prepareHits(step: number, rows: readonly ResolvedRow[]): PreparedDamage[] {
    return batchesOf(hitsOf(rows)).map(batch => {
      const hit: DamageRequest = {
        encounterId: board.state.id, runId: intent.runId, source: intent.actor, actionSource: source, mode: "rolled",
        portions: batch[0].portions, expression: String(batch[0].portions.reduce((sum, part) => sum + part.amount, 0)),
        recipients: batch.map(({ target, finalDamage }) => {
          const facts = request.defenses?.find(row => row.step === step && row.facts.targetId === target.instanceId)?.facts;
          if (!facts) throw new ConflictError("Review the target's defenses.");
          return { recipient: target, facts, share: "full", ...(finalDamage !== undefined && { finalAmount: finalDamage }) };
        }),
      };
      const prepared = prepareDamageRequest(hit, { encounterId: board.state.id, runId: intent.runId, source: intent.actor,
        recipients: batch.map(({ target }) => ({ recipient: target, facts: plan.defensesOf(target.instanceId) })) });
      if (!prepared) throw new ConflictError("A defense changed or needs a ruling. Review the damage again.");
      return prepared;
    });
  }

  /** Staying up at 0 HP is that player's choice, which a use cannot carry. Asked right before the hit, after those before it. */
  function checkSurvival({ hits }: PreparedDamage) {
    for (const { targetId, amount } of hits) {
      const offer = plan.survival.get(targetId)?.offer;
      const { currentHp, tempHp } = find(targetId);
      if (offer && preventsZero({ ...offer, threshold: currentHp + tempHp }, amount)) {
        throw new ConflictError(`${plan.nameOf(targetId)} can choose to stay above 0 HP. Leave their damage out here, then deal it with Damage.`);
      }
    }
  }

  function die(id: number) {
    const target = find(id);
    if (board.state.effects?.applications.some(app => isDeathWard(app) && app.recipients.some(row => row.instanceId === id && !row.dormant))) {
      throw new ConflictError(`Death Ward stops the death of ${plan.nameOf(id)}. Leave it out for them and end the ward.`);
    }
    if (target.currentHp > 0) run(board.step({ type: "setCurrentHp", values: { source, targetId: id, hp: 0 } }));
    if (plan.makesDeathSaves(target.templateId)) run(board.step({ type: "setDeathSaves", values: { targetId: id, successes: 0, failures: 3 } }));
    died.add(id);
  }

  function recover({ target: { instanceId: targetId }, heal, tempHp, life }: ResolvedRow) {
    const target = find(targetId);
    if (life === "alive") {
      died.delete(targetId);
      const hp = heal === "full" ? target.maxHp : Math.min(heal ?? 1, target.maxHp);
      return run(board.step(target.inGrave ? { type: "restoreFromGrave", values: { targetId, hp } } : { type: "setCurrentHp", values: { source, targetId, hp } }));
    }
    if (target.inGrave) return;
    if (life === "dead") return die(targetId);
    if (life === "stable" && target.currentHp === 0 && plan.makesDeathSaves(target.templateId) && !isDead(board.state, target)) {
      run(board.step({ type: "stabilize", values: { targetId } }));
    }
    if (heal !== undefined) {
      if (isDead(board.state, target)) throw new ConflictError(`Healing does not reach the dead. Leave ${plan.nameOf(targetId)} out.`);
      if (spellRiders(board.state.effects, targetId, "chillTouch").length) {
        throw new ConflictError(`${plan.nameOf(targetId)} cannot regain HP right now. Leave them out, or end the effect that stops it first.`);
      }
      run(board.step({ type: "heal", values: { source, targetId, amount: heal === "full" ? Math.max(0, target.maxHp - target.currentHp) : heal } }));
    }
    // Fewer or as many are kept, and the record still says that they were offered.
    if (tempHp && (tempHp.replace || tempHp.amount > target.tempHp)) {
      run(board.step({ type: "setTempHp", values: { source, targetId, tempHp: tempHp.amount } }));
    }
  }

  function leave(effect: UseEffect, rows: readonly ResolvedRow[]) {
    const preset: EffectPreset | undefined = effect.kind === "spell" ? effectOf(use, effect.variant)
      : { name: use.name, category: "Spell", conditions: effect.conditions.map(name => ({ name })), concentration: use.concentration };
    if (!preset) throw new ConflictError("This spell leaves no such effect.");
    const { conditions = [] } = preset;
    const targets = [...new Map(rows.map(row => [row.target.instanceId, row])).values()].flatMap(({ target: { instanceId }, effects }) => {
      // One that depends on a circumstance is the table's to judge, and its word also goes over an immunity.
      const immunities = effects.some(row => row.forced) ? [] : (plan.immunities.get(instanceId) ?? []).filter(rule => !rule.note?.trim());
      const suppress = conditions.map(row => row.name).filter(name => immunities.some(rule => rule.value.toLowerCase() === name));
      const immune = suppress.length > 0 && !activeConditions({ conditions, suppress, implications: [] }, false).size;
      return immune || died.has(instanceId) || find(instanceId).inGrave ? [] : [{ instanceId, ...(suppress.length && { overrides: { suppress } }) }];
    });
    if (!targets.length) return;
    const now = effectsNow();
    if (started !== undefined && !now.applications.some(app => app.id === started)) {
      // What rests on a concentration that this use has already cost its caster never takes hold.
      const lost = find(caster).currentHp <= 0 || projectEffects(now, caster).badges.has("incapacitated");
      if (lost && (preset.concentration || preset.endsWhen?.includes("sourceConcentrationEnds"))) return;
      started = undefined;
    }
    const rider = effect.kind === "spell" ? riderOf(use) : undefined;
    // One use holds one concentration. What it leaves beyond the first, or on a later step, follows that one.
    const follows = !!preset.concentration && (!use.concentration || started !== undefined);
    const held = heldConcentration(now, caster);
    const named = intent.payment.kind === "continues" ? intent.payment.applicationId : started;
    const holds = named === undefined ? held.manual || held.applications.length > 0 : held.applications.some(({ id }) => id === named);
    run(board.effect({ type: "apply", source: caster, preset, targets, ...(rider && { cast: { name: rider, printing: "revised" } }),
      ...(follows && { overrides: { concentration: false,
        ...(holds && { endsWhen: [...new Set([...preset.endsWhen ?? [], "sourceConcentrationEnds" as const])] }) } }),
    }, use.dc === undefined ? {} : { sourceDC: use.dc }));
    if (preset.concentration && !follows) started = heldConcentration(effectsNow(), caster).applications.at(0)?.id ?? -1;
  }

  function settle(step: ResolvedStep, rows: readonly ResolvedRow[], kept: typeof record.steps[number]) {
    // Whoever an earlier step buried is past being hurt.
    const hits = prepareHits(step.step, rows.filter(row => !find(row.target.instanceId).inGrave));
    for (const hit of hits) {
      checkSurvival(hit);
      kept.damage.push({ command: hit.history, outcomes: hit.results });
      run(board.damage(hit));
    }
    for (const row of rows) recover(row);
    for (const { applicationId, recipientId } of rows.flatMap(row => row.ends)) {
      const app = board.state.effects?.applications.find(row => row.id === applicationId && row.recipients.some(entry => entry.id === recipientId));
      // Checked against the opening board. An earlier part of this use may have ended it already.
      if (app) run(board.effect({ type: "remove", applicationId, recipientId, revision: app.revision }));
    }
    const effects = grouped(rows.flatMap(row => row.effects.map(({ forced: _forced, ...effect }) => ({ row, effect }))), ({ effect }) => JSON.stringify(effect));
    for (const group of effects) leave(group[0].effect, group.map(entry => entry.row));
  }

  /** Every attack spends what waited for one, a miss as well, and before a new effect of its own arrives. */
  const spend = (name: SpellRider, id: number) => {
    for (const { id: applicationId, revision, recipients } of spellRiders(board.state.effects, id, name)) {
      const { id: recipientId } = recipients.find(row => row.instanceId === id && !row.dormant)!;
      run(board.effect({ type: "remove", applicationId, recipientId, revision }));
    }
  };

  // The earlier concentration ends as the spell is cast, whatever anyone's save says.
  if (intent.replaces) run(board.effect({ type: "endConcentration", instanceId: caster }));
  for (const step of plan.steps) {
    const { test, rows } = step;
    const kept: typeof record.steps[number] = { step: step.step, test: test?.kind ?? null, damage: [],
      rows: rows.map(({ target, outcome }) => ({ targetId: target.instanceId, ...(outcome && { outcome }) })) };
    record.steps.push(kept);
    if (test?.kind !== "attack") settle(step, rows, kept);
    else for (const row of rows) {
      spend("viciousMockery", caster);
      spend("guidingBolt", row.target.instanceId);
      settle(step, [row], kept);
    }
  }
  return applied;
}
