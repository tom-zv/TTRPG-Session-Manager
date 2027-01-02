import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import type { RecipientDefenses } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";
import type { EffectContext } from "shared/DTO/effects/types.js";
import { endsWhole, heldConcentration, keptOff, projectEffects, spellRiders, type EffectChange, type HeldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { metKind } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { earlierSingle, useOf, type EffectsState, type SpellRider } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { noticeOf } from "shared/domain/encounters/dnd5e/combat/followUps.js";
import { fullHpNow, hitPointCandidates } from "shared/domain/encounters/dnd5e/combat/hitPointsNow.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { EXTRA_ACTION, LEVELLED_CAST, slotMark } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { activeUse, dcAt, effectSource, OWNER_CATEGORY, type BoundUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { isDerived, type LeftEffect, type ResolvedRow, type ResolvedStep } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { TypedAmount, UseActionRequest } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { originOf, ownApplication, type Application } from "src/api/compendium/effects/spellApplication.js";
import { ConflictError } from "src/api/HttpErrors.js";
import { prepareDamageRequest, type PreparedDamage } from "./damageRequest.js";
import { isDead } from "./death.js";
import type { NewAction } from "./history/actionRecord.js";
import { isDeathWard, restingOn } from "./history/dependencyKeys.js";
import { earlierBrief } from "./oneAtATime.js";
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
  /** For a refusal, as every player may read it. */
  nameOf: (targetId: number) => string;
}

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

const isHeld = ({ manual, applications }: HeldConcentration) => manual || applications.length > 0;
const raisesMaximum = (effects: EffectsState | undefined, { applications }: HeldConcentration) =>
  !!effects?.applications.some(app => applications.some(({ id }) => id === app.id) && app.recipients.some(row => hitPointCandidates(row.instanceId, { applications: [app] }).length));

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
  /** As the immunities and defenses were read. */
  const opening = board.state.effects;
  /** The application that this use concentrates on. */
  let started: number | undefined;
  let carried = false;
  /** The concentration that this use replaces raises a maximum. It goes in the same step as what takes its place, so that Hit Points move once. */
  let replacing = false;
  /** Whether this use gave its one more action. */
  let gave = false;
  /** The effects that the use itself has left so far. */
  const left: number[] = [];
  /** What all of them belong to: a later step goes on with the use that it is a step of. */
  const later = intent.source.kind === "laterStep" ? intent.source : undefined;
  const behind = later && later.moment !== "ends" ? opening?.applications.find(app => app.id === later.applicationId) : undefined;
  const useId = () => behind ? useOf(behind) : left.at(0);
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
      const fullHp = fullHpNow(target, board.state.effects), hp = heal === "full" ? fullHp : Math.min(heal ?? 1, fullHp);
      return run(board.step(target.inGrave ? { type: "restoreFromGrave", values: { targetId, hp } } : { type: "setCurrentHp", values: { source, targetId, hp } }));
    }
    if (target.inGrave) return;
    if (life === "dead") return die(targetId);
    if (life === "stable" && target.currentHp === 0 && plan.makesDeathSaves(target.templateId) && !isDead(rosterState(board.state), target)) {
      run(board.step({ type: "stabilize", values: { targetId } }));
    }
    if (heal !== undefined) {
      if (isDead(rosterState(board.state), target)) throw new ConflictError(`Healing does not reach the dead. Leave ${plan.nameOf(targetId)} out.`);
      if (spellRiders(board.state.effects, targetId, "chillTouch").length) {
        throw new ConflictError(`${plan.nameOf(targetId)} cannot regain HP right now. Leave them out, or end the effect that stops it first.`);
      }
      run(board.step({ type: "heal", values: { source, targetId, amount: heal === "full" ? Math.max(0, fullHpNow(target, board.state.effects) - target.currentHp) : heal } }));
    }
    // Fewer or as many are kept, and the record still says that they were offered.
    if (tempHp && (tempHp.replace || tempHp.amount > target.tempHp)) {
      run(board.step({ type: "setTempHp", values: { source, targetId, tempHp: tempHp.amount } }));
    }
  }

  function leave(step: number, effect: LeftEffect, rows: readonly ResolvedRow[]) {
    const extra = effect.kind === "own" ? effect.extra : undefined, own = effectSource(use, extra);
    const applied: Application | undefined = effect.kind === "own" ? own.owner && ownApplication({ owner: own.owner, effect: own.effect }, effect.variant)
      : { ...(use.owner && { origin: originOf(use.owner) }),
        preset: { name: use.name, category: OWNER_CATEGORY[use.owner?.kind ?? "spell"], conditions: effect.conditions.map(name => ({ name })), concentration: use.concentration } };
    if (!applied) throw new ConflictError("This leaves no such effect.");
    const { preset } = applied;
    const { conditions = [] } = preset;
    const targets = [...new Map(rows.map(row => [row.target.instanceId, row])).values()].flatMap(({ target: { instanceId }, attack, item, effects }) => {
      // The table's word goes over an immunity.
      const { suppress, immune } = keptOff(conditions, effects.some(row => row.forced) ? []
        : (plan.immunities.get(instanceId) ?? []).map(({ value: name, note }) => ({ name, note })), preset);
      record.observed.read.push(...restingOn(opening, instanceId, row => row.mode === "conditionImmune" && suppress.some(name => name === row.value)));
      return immune || died.has(instanceId) || find(instanceId).inGrave ? [] : [{ instanceId, ...(suppress.length && { overrides: { suppress } }), ...(attack !== undefined && { attack }), ...(item !== undefined && { item }) }];
    });
    if (!targets.length) return;
    const now = effectsNow();
    if (started !== undefined && !now.applications.some(app => app.id === started)) {
      // What rests on a concentration that this use has already cost its caster never takes hold.
      const lost = find(caster).currentHp <= 0 || projectEffects(now, caster).badges.has("incapacitated");
      if (lost && (preset.concentration || preset.endsWhen?.includes("sourceConcentrationEnds"))) return;
      started = undefined;
    }
    // One use holds one concentration. What it leaves beyond the first, or on a later step, follows that one.
    const follows = !!preset.concentration && (!use.concentration || started !== undefined);
    const held = heldConcentration(now, caster);
    const named = intent.source.kind === "laterStep" ? intent.source.applicationId : started;
    const holds = named === undefined ? held.manual || held.applications.length > 0 : held.applications.some(({ id }) => id === named);
    // Each part keeps its own later steps. Those of the whole use go with one effect: the one that is concentrated on, or else the first.
    const common = !carried && (!use.concentration || !!preset.concentration);
    const active = intent.source.kind === "laterStep" || extra !== undefined || effect.kind !== "own" ? undefined : activeUse(use, effect.variant, common);
    carried ||= common && !!active;
    const dc = dcAt(use, step);
    const next = now.nextId;
    const useOfThis = extra === undefined ? useId() : undefined;
    const single = effect.kind === "own" && extra === undefined ? use.single : undefined;
    // Only now that the next one takes hold. What this use left itself stays.
    if (single !== undefined) for (const { id: applicationId } of earlierSingle(now, caster, single).filter(app => !left.includes(app.id))) {
      // One may have gone with another that it followed.
      const current = effectsNow().applications.find(app => app.id === applicationId);
      if (current) run(board.effect({ type: "remove", applicationId, revision: current.revision }));
    }
    const swaps = replacing && !!preset.concentration && !follows;
    const apply = (reached: typeof targets, endsWith?: number) => run(board.effect({ type: "apply", source: caster, ...applied, ...(active && { active }), ...(single !== undefined && { single }),
      ...(use.heightened && { heightened: use.heightened }), targets: reached, ...(swaps && { concentration: "replace" as const }), ...(endsWith !== undefined && { endsWith }), ...(useOfThis !== undefined && { useId: useOfThis }),
      ...(follows && { overrides: { concentration: false,
        ...(holds && { endsWhen: [...new Set([...preset.endsWhen ?? [], "sourceConcentrationEnds" as const])] }) } }),
    }, dc === undefined ? {} : { sourceDC: dc }));
    // An extra goes with the effect that the use itself left on each of them, or for whoever is chosen apart with the first.
    if (extra !== undefined && use.rules.effect) {
      const held = now.applications.filter(app => left.includes(app.id));
      const mainOf = (id: number) => held.find(app => app.recipients.some(row => row.instanceId === id)) ?? (isDerived(use.rules, step) ? undefined : held.at(0));
      for (const group of grouped(targets, target => mainOf(target.instanceId)?.id)) {
        const main = mainOf(group[0].instanceId);
        if (main) apply(group, main.id);
      }
    } else apply(targets);
    if (swaps) replacing = false;
    if (extra === undefined) left.push(...effectsNow().applications.filter(app => app.id >= next).map(app => app.id));
    if (preset.concentration && !follows) started = heldConcentration(effectsNow(), caster).applications.at(0)?.id ?? -1;
  }

  function settle(step: ResolvedStep, rows: readonly ResolvedRow[], kept: typeof record.steps[number], attack?: typeof kept.rows[number]) {
    // Whoever an earlier step buried is past being hurt.
    const hits = prepareHits(step.step, rows.filter(row => !find(row.target.instanceId).inGrave));
    for (const hit of hits) {
      if (attack) attack.hit = kept.damage.length;
      kept.damage.push({ command: hit.history, outcomes: hit.results });
      run(board.damage(hit));
    }
    for (const row of rows) recover(row);
    // Once for the whole use, however often a request names its user.
    if (!gave && rows.some(row => row.extraAction)) {
      gave = true;
      run(board.step({ type: "setSpend", values: { targetId: caster, kind: EXTRA_ACTION, used: true } }));
    }
    for (const { applicationId, recipientId, conditions } of rows.flatMap(row => row.ends)) {
      // Checked against the opening board. An earlier part of this use may have ended it already.
      const found = () => {
        const app = board.state.effects?.applications.find(row => row.id === applicationId), recipient = app?.recipients.find(row => row.id === recipientId);
        return app && recipient && { app, recipient };
      };
      const now = found();
      if (!now) {
        if (conditions && board.state.effects?.legacy.some(fact => fact.id === applicationId)) run(board.effect({ type: "removeLegacy", id: applicationId, cured: true }));
        continue;
      }
      if (!conditions || endsWhole(now.app, now.recipient, conditions)) run(board.effect({ type: "remove", applicationId, recipientId, revision: now.app.revision }));
      else for (const condition of conditions) {
        const here = found();
        if (here) run(board.effect({ type: "suppress", applicationId, recipientId, condition, revision: here.app.revision }));
      }
    }
    // It makes way for what this step leaves in its place, its repeated save included.
    if (intent.source.kind === "laterStep") for (const { target: { instanceId } } of rows.filter(row => row.endsOwn)) {
      const { applicationId } = intent.source;
      const app = board.state.effects?.applications.find(row => row.id === applicationId), recipient = app?.recipients.find(row => row.instanceId === instanceId);
      if (app && recipient) run(board.effect({ type: "remove", applicationId, recipientId: recipient.id, revision: app.revision }));
    }
    const effects = grouped(rows.flatMap(row => row.effects.map(({ forced: _forced, ...effect }) => ({ row, effect }))), ({ effect }) => JSON.stringify(effect));
    for (const group of effects) leave(step.step, group[0].effect, group.map(entry => entry.row));
  }

  /** Every attack spends what waited for one, a miss as well, and before a new effect of its own arrives. */
  const spend = (name: SpellRider, id: number) => {
    for (const { id: applicationId, revision, recipients } of spellRiders(board.state.effects, id, name)) {
      const { id: recipientId } = recipients.find(row => row.instanceId === id && !row.dormant)!;
      run(board.effect({ type: "remove", applicationId, recipientId, revision }));
    }
  };

  const levelled = use.command && use.level > 0 && !use.turnSlot;
  if (intent.spends) {
    run(board.step({ type: "setSpend", values: { targetId: caster, kind: intent.spends.kind, used: true, ...(levelled && { levelled: true }), ...(!find(caster).hidden && { on: use.name }) } }));
  }
  if (levelled && !intent.spends) run(board.step({ type: "setSpend", values: { targetId: caster, kind: LEVELLED_CAST, used: true, thisTurn: true } }));
  if (use.counter) run(board.step({ type: "setSpend", values: { targetId: caster, kind: use.counter.kind, used: true } }));
  if (use.turnSlot) run(board.step(slotMark(find(caster), use.name)));
  if (use.limit !== undefined) run(board.step({ type: "setSpend", values: { targetId: caster, kind: use.limit, used: true, thisTurn: true } }));
  // The earlier concentration ends with the use itself, whatever anyone's save says.
  const endEarlier = () => run(board.effect({ type: "endConcentration", instanceId: caster }));
  if (intent.replaces) {
    replacing = raisesMaximum(opening, heldConcentration(effectsNow(), caster));
    if (!replacing) endEarlier();
  }
  // One cast this way makes way for the next.
  const briefId = use.briefSpellId ?? use.owner?.id;
  if (use.brief && briefId !== undefined) for (const { id: applicationId, revision } of earlierBrief(effectsNow(), caster, briefId)) {
    run(board.effect({ type: "remove", applicationId, revision }));
  }
  for (const step of plan.steps) {
    const { test, rows } = step;
    const kept: typeof record.steps[number] = { step: step.step, test: test?.kind ?? null, damage: [],
      rows: rows.map(({ target, outcome }) => ({ targetId: target.instanceId, ...(outcome && { outcome }) })) };
    record.steps.push(kept);
    if (test?.kind !== "attack") settle(step, rows, kept);
    else for (const [at, row] of rows.entries()) {
      spend("viciousMockery", caster);
      spend("guidingBolt", row.target.instanceId);
      settle(step, [row], kept, kept.rows[at]);
    }
  }
  // Nothing took its place, or it ended on the way.
  if (replacing && isHeld(heldConcentration(effectsNow(), caster))) endEarlier();
  // So that the same creature is noticed if it meets this part of the effect again in this turn.
  if (intent.source.kind === "laterStep" && intent.source.moment !== "ends") {
    const { applicationId } = intent.source;
    for (const kind of new Set(plan.steps.flatMap(({ step, rows }) => step < use.rules.steps.length ? rows.map(row => metKind(applicationId, step, row.target.instanceId)) : []))) {
      run(board.step({ type: "setSpend", values: { targetId: caster, kind, used: true, thisTurn: true } }));
    }
  }
  // What the notice asked for is done: for these, or for everybody where it struck an area.
  const notice = later && noticeOf(later);
  if (notice !== undefined) {
    const waiting = board.state.effects?.followUps?.find(row => row.id === notice)?.instanceIds ?? [];
    const own = plan.steps.filter(({ step }) => use.rules.steps[step]?.targets.who === "affected");
    const done = plan.steps.some(({ step }) => !own.some(row => row.step === step) && step < use.rules.steps.length) ? waiting
      : waiting.filter(id => own.some(({ rows }) => rows.some(row => row.target.instanceId === id)));
    if (done.length) run(board.effect({ type: "followed", followUpId: notice, instanceIds: done }));
  }
  return applied;
}
