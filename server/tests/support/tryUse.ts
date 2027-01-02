import { expect } from "vitest";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { UseResult, UseRules } from "shared/domain/dnd5e/useRules.js";
import { activeConditions, recipientEffect } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectApplication, UseOwner } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { inThisTurn, spendChoice, spendSeen } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { bindLaterStep, type BoundUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { gets, laterMoments, ownSteps, resolveUse, stepsOf, variantsOf } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { UseIntent, UseMember, UseRow, UseRowResult } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { asToken, type createHttpAgent } from "./http.js";
import { useEvent } from "./useIntent.js";
import type { wizardEncounter } from "./wizardEncounter.js";

// A use filled in as a table would, sent and taken back, for the tests that try every use there is.

export type Filled = Parameters<typeof useEvent>[2];
/** A fight whose first member acts on the others. `seen` is everything a use can change, but for the revisions that every write moves. */
export interface UseFight {
  http: ReturnType<typeof createHttpAgent>; gm: { token: string }; board: Awaited<ReturnType<typeof wizardEncounter>>;
  actor: UseMember; others: UseMember[]; state: () => Promise<DnD5eEncounterState>; seen: () => Promise<object>;
}

type Request = { intent: Filled; rest: Parameters<typeof useEvent>[3] };
/** Those the use landed on, or those under its effect. */
export type Affected = (rows: UseRow[]) => UseMember[];

/** Answers a use as a table would: the right people, every other one resisting, every condition met, and the first of every choice. */
export function filled({ actor, others: all }: UseFight, board: DnD5eEncounterState, { rules, dc, spends, limit }: BoundUse, intent: Filled, affected: Affected, counts: (result: UseResult) => boolean = () => true): Request {
  const roster = rosterState(board), { applications } = normalizeEffects(roster);
  const rows: UseRow[] = [];
  for (const step of stepsOf(rules, intent.source)) {
    const { targets, test, results } = rules.steps[step];
    // Nobody strikes the one creature that the same use protects.
    const guarded = new Set([...applications.flatMap(({ recipients }) => recipients).map(row => row.instanceId),
      ...rows.filter(row => rules.steps[row.step].results.some(({ kind }) => kind === "effect")).map(row => row.target.instanceId)]);
    const spares = rules.effect?.changes && results.some(({ kind }) => kind === "damage");
    const others = spares ? all.filter(({ instanceId }) => !guarded.has(instanceId)) : all;
    const who = targets.who === "self" ? [actor] : targets.who === "affected" ? affected(rows) : others.slice(0, targets.count?.base ?? others.length);
    who.forEach((target, index) => {
      const outcome = !test ? undefined : index % 2 ? "resisted" as const : "landed" as const;
      const own = results.flatMap((result, place): UseRowResult[] => {
        const met = result.if !== undefined;
        if (!gets(result, outcome, met || undefined) || !counts(result)) return [];
        const answer = { result: place, ...(met && { applies: true }) };
        if (result.kind === "damage") return [{ ...answer, amount: 4, damageType: result.damageTypes[0] }];
        if (result.kind === "heal" || result.kind === "tempHp") return result.amount === "full" ? met ? [answer] : [] : [{ ...answer, amount: 2 }];
        if (result.kind !== "end" || result.own) return met ? [answer] : [];
        const [condition] = result.conditions ?? [];
        const [app, recipient] = applications.flatMap(entry => entry.recipients.filter(row => row.instanceId === target.instanceId).map(row => [entry, row] as const))
          .filter(([entry, row]) => !condition || activeConditions(recipientEffect(entry, row), false).has(condition)).at(-1) ?? [];
        if (!app || !recipient) throw new Error("not opened: nothing is there for it to end");
        return [{ ...answer, ends: [{ applicationId: app.id, recipientId: recipient.id, revision: app.revision, ...(condition && { conditions: [condition] }) }] }];
      });
      rows.push({ step, target, ...(outcome && { outcome }), ...(own.length && { results: own }) });
    });
  }
  const choice = variantsOf({ steps: rules.steps.slice(0, ownSteps(rules)), effect: rules.effect });
  const answers: Filled = { ...intent, rows, effect: rules.effect ? { kind: "own", ...(choice?.asked && { variant: choice.variants[0].key }) } : null,
    ...(spends && { spends: spendChoice(board, board.entityStates.find(row => row.instanceId === actor.instanceId)!, spends) }), ...(limit !== undefined && { limit: spendSeen(board, inThisTurn(roster, actor), limit) }) };
  const resolved = resolveUse(rules, { runId: "", actor, totals: [], added: [], ...answers } as UseIntent);
  if (!resolved.ok) throw new Error(`not opened: ${resolved.message}`);
  const defenses = resolved.steps.flatMap(({ step, rows: reached }) => reached.filter(row => row.damage.length)
    .map(({ target }) => ({ step, facts: { targetId: target.instanceId, status: "known" as const, defenses: [] } })));
  return { intent: answers, rest: { ...(resolved.steps.some(({ test }) => test?.kind === "save") && { saveDc: dc }), ...(defenses.length && { defenses }) } };
}

export const historyOf = async (t: UseFight) => ((await asToken(t.http.get(`/api/dnd5e/encounters/${t.board.encounterId}/history`), t.gm.token)
  .query({ mine: 0, undone: "show" }).expect(200)).body as EncounterHistory).entries;

/** Sends it as the GM and gives its place in the history, or throws what the table is told. */
export async function send(t: UseFight, { intent, rest }: Request) {
  const sent = await t.board.send([await useEvent(t.board.encounterId, t.actor, intent, rest)], undefined, true) as { success: boolean; error?: string };
  if (!sent.success) throw new Error(`not sent: ${sent.error}`);
  return (await historyOf(t))[0].operationId;
}

/** Takes one thing back and compares the table with what it was. */
export async function undo(t: UseFight, operationId: string, before: object) {
  const correction = (await historyOf(t)).find(row => row.operationId === operationId)?.correction;
  if (!correction?.ok) throw new Error(`no Undo: ${JSON.stringify(correction)}`);
  const undone = await t.board.send([{ type: "history", values: correction.preview }], correction.preview.version, true) as { success: boolean; error?: string };
  if (!undone.success) throw new Error(`not undone: ${undone.error}`);
  expect(await t.seen(), "Undo left something").toEqual(before);
}

/** What the use does later, from the effect it left or the notice that it ended, each sent and taken back. */
export async function laterSteps(t: UseFight, rules: UseRules, isOwner: (owner: UseOwner) => boolean) {
  for (const moment of laterMoments(rules)) {
    const before = await t.seen();
    const ofUse = ({ active }: Pick<EffectApplication, "active">) => !!active && isOwner(active.owner);
    const left = (await t.state()).effects!.applications.find(app => ofUse(app) && laterMoments(app.active!.rules).includes(moment));
    if (!left) throw new Error(`not opened later (${moment}): no effect of it is there`);
    if (moment === "ends") await t.board.board.send({ type: "effect", values: { type: "remove", applicationId: left.id, revision: left.revision } });
    const [{ operationId: ending }] = await historyOf(t);
    const board = await t.state(), app = moment === "ends" ? board.effects!.followUps?.find(ofUse) : left;
    if (!app) throw new Error(`not opened later (${moment}): no notice of its end is there`);
    const intent: Filled = { source: { kind: "laterStep", applicationId: app.id, moment }, payment: { kind: "none" } };
    const bound = bindLaterStep(app, { runId: "", actor: t.actor, rows: [], totals: [], added: [], effect: null, ...intent });
    if (!bound.ok) throw new Error(`not opened later (${moment}): ${bound.message}`);
    const between = await t.seen();
    const later = await send(t, filled(t, board, bound.use, intent, () => [t.actor, ...t.others].filter(({ instanceId }) => left.recipients.some(row => row.instanceId === instanceId))));
    if (moment === "ends" && (await t.state()).effects!.followUps?.some(ofUse)) throw new Error("the notice of its end is still there after the later step");
    await undo(t, later, between);
    if (moment === "ends") await undo(t, ending, before);
  }
}
