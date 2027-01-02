import { expect, test } from "vitest";
import type { SpellCast } from "shared/domain/dnd5e/spellCast.js";
import { changeEffects, heldConcentration, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { fullHpNow } from "shared/domain/encounters/dnd5e/combat/hitPointsNow.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import type { BoundUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { resolveUse } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { UseIntent } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { encounterState } from "../../../../tests/fixtures/encounters.js";
import { applyActionUse, type UsePlan } from "./applyActionUse.js";
import { effectReplay } from "./dnd5eRequestExecutor.js";

const actor = { instanceId: 1, templateId: 101 };
const rules = { steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }],
  effect: { duration: { kind: "minutes", count: 10, anchor: "source", boundary: "start" }, changes: [{ kind: "add", to: "hpMax", amount: 10 }] } } as unknown as SpellCast;

/** Somebody with 75 Hit Points who concentrates on what raises their own maximum by 10. */
function caster() {
  const state = normalizeDnD5eEncounterState(encounterState());
  const member = state.entityStates[1];
  Object.assign(member, { maxHp: 75, currentHp: 75 });
  const ran: string[] = [];
  const step = (event: DnD5eEncounterEvent) => { DnD5eEventProcessor.applyEvent(state, event); return [event]; };
  const effect = (change: EffectChange) => {
    const next = changeEffects(state.effects!, rosterState(state), change);
    if (!next) throw new Error(`Refused ${change.type}`);
    ran.push(change.type);
    return step({ type: "effectChange", values: effectReplay(state.effects!, next, change)! });
  };
  /** `single`: it also leaves a second effect, which follows the one concentrated on. */
  function cast(holds = true, single?: string) {
    const name = "Blood Tide";
    const printed = single ? { ...rules, steps: [...rules.steps, ...rules.steps] } : rules;
    const use = { name, rules: printed, ...(single && { single }), concentration: true, command: null, spends: null, level: 2, castLevel: 2, characterLevel: 5, modifier: 3,
      owner: { kind: "spell", name, id: 7, revision: 1, source: "homebrew", origin: "homebrew", school: "necromancy", concentration: true } } as unknown as BoundUse;
    const held = heldConcentration(state.effects!, 1);
    const intent = { runId: "run", actor, source: { kind: "spell", sourceId: "s", entryId: "v", spell: { id: 7, revision: 1 } }, payment: { kind: "none" },
      rows: printed.steps.map((_, index) => ({ target: actor, step: index })), totals: [], effect: { kind: "own" }, added: [], ...(held.applications.length && { replaces: held }) } as unknown as UseIntent;
    const resolved = resolveUse(printed, intent);
    if (!resolved.ok) throw new Error(resolved.message);
    const steps = holds ? resolved.steps : resolved.steps.map(row => ({ ...row, rows: row.rows.map(target => ({ ...target, effects: [] })) }));
    const request = { useId: crypto.randomUUID(), controllerRevision: 1, intent };
    const plan: UsePlan = { request, use, steps, record: { request, label: name, targets: [1], observed: { read: [], write: [] }, steps: [] },
      makesDeathSaves: () => false, immunities: new Map(), defensesOf: () => { throw new Error("No damage"); }, nameOf: () => name };
    applyActionUse(plan, { state, step, effect, damage: () => { throw new Error("No damage"); } });
  }
  return { cast, step, ran, hp: () => [member.currentHp, fullHpNow(member, state.effects)], running: () => state.effects!.applications.length };
}

test("a use that replaces its own effect moves Hit Points once, and so keeps what stood above the own maximum", () => {
  const { cast, step, ran, hp, running } = caster();
  cast();
  step({ type: "heal", values: { targetId: 1, amount: 8 } });
  expect(hp()).toEqual([83, 85]);
  cast();
  expect(hp()).toEqual([83, 85]);
  expect(running()).toBe(1);
  expect(ran).toEqual(["apply", "apply"]);
});

test("the earlier effect still ends when nothing takes its place", () => {
  const { cast, step, ran, hp, running } = caster();
  cast();
  step({ type: "heal", values: { targetId: 1, amount: 8 } });
  cast(false);
  expect(hp()).toEqual([75, 75]);
  expect(running()).toBe(0);
  expect(ran).toEqual(["apply", "endConcentration"]);
});

test("of a use that is one at a time the earlier effects end once, also where one goes with the other", () => {
  const { cast, running } = caster();
  cast(true, "tide");
  expect(running()).toBe(2);
  cast(true, "tide");
  expect(running()).toBe(2);
});
