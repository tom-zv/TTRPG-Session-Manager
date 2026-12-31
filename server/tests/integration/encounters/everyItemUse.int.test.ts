import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { PcInventoryRowId, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { UseResult } from "shared/domain/dnd5e/useRules.js";
import type { EffectApplication } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { sameJson } from "shared/domain/sameJson.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { inThisTurn, spendChoice, spendSeen } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { bindLaterStep, bindUse, type BoundUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { carriedUses, type CarriedUse } from "shared/domain/encounters/dnd5e/useAction/itemUses.js";
import { gets, laterMoments, resolveUse, stepsOf, variantsOf } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { UseActionRequest, UseIntent, UseRow, UseRowResult } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { import5eToolsItems } from "src/imports/5etools/5eToolsItemImportService.js";
import { buildItemImportPlan, type ItemImportRecord } from "src/imports/5etools/convert/item-converter.js";
import { ITEM_USE_KEYS, itemUsesOf } from "src/imports/5etools/convert/itemUses/index.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import encounterRateLimiter from "src/socket/namespaces/encounters/encounterRateLimiter.js";
import { CAPTAIN, LIN, ORIN, useTable } from "../../fixtures/useTable.js";
import { asToken } from "../../support/http.js";
import { rebuild } from "../../support/markedHunt.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";

// Every use the import gives an item: whoever carries it, attuned where it asks for that, is offered it, sends it with every later
// step and takes it all back. It follows the list of the uses, so a new one is covered as it is written. Needs the importer's cache.

const cached = existsSync(join(pinnedData, "items.json"));
const read = (file: string): unknown => JSON.parse(readFileSync(join(pinnedData, file), "utf8"));

/** The record that is carried for each key: itself, or for a family the first thing it makes. */
function carried(): [key: string, record: ItemImportRecord][] {
  const { records } = buildItemImportPlan({ items: read("items.json"), base: read("items-base.json"), variants: read("magicvariants.json") } as Parameters<typeof buildItemImportPlan>[0]);
  const byKey = new Map(records.map(record => [record.importKey, record]));
  return ITEM_USE_KEYS.map(key => {
    const made = key.startsWith("family:") ? records.find(record => record.importKey.startsWith(`specific:${key.slice("family:".length)}>`)) : byKey.get(key);
    if (!made) throw new Error(`${key}: no record can be carried.`);
    return [key, made];
  });
}

const PARTS = 5;
type Table = Awaited<ReturnType<typeof useTable>>;

async function carry(t: Table, keys: [string, ItemImportRecord][]) {
  const plan = buildItemImportPlan({ items: read("items.json"), base: read("items-base.json"), variants: read("magicvariants.json") } as Parameters<typeof buildItemImportPlan>[0]);
  const families = new Set(keys.filter(([key]) => key.startsWith("family:")).map(([key]) => key)), wanted = new Set(keys.map(([, { importKey }]) => importKey));
  const bases = new Set([...wanted].filter(key => key.startsWith("specific:")).map(key => `base:${key.split(">")[1]}`));
  const { results } = await import5eToolsItems({ ...plan, records: plan.records.filter(({ importKey }) => wanted.has(importKey) || families.has(importKey) || bases.has(importKey)) }, { revision: "pinned", continueOnError: true });
  expect(results.filter(row => row.status !== "inserted")).toEqual([]);
  const ids = new Map(results.map(row => [row.importKey, row.itemId!]));
  await rebuild(t.lin, build => { build.attunementLimit = 100; });
  await asToken(t.http.put(`/api/dnd5e/entities/${t.lin}/inventory`), t.gm.token)
    .send({ items: [...wanted].map(key => ({ name: key.slice(0, 200), itemId: ids.get(key), quantity: 1, equipped: true })) }).expect(200);
  let sheet = await t.sheet();
  for (const row of sheet.inventory.items) if (row.rules?.requiresAttunement) {
    const answer = await asToken(t.http.post(t.path("/commands")), t.gm.token)
      .send({ kind: "attune", rowId: row.rowId, completedRest: true, ...(row.attunement?.prerequisite && { prerequisiteMet: true }), expected: { build: sheet.revisions.build, play: sheet.revisions.play, inventory: sheet.revisions.inventory } });
    if (answer.status !== 200) throw new Error(`${row.name} is not attuned: ${answer.text}`);
    sheet = answer.body as PcSheet;
  }
  // What the table rolls for each copy, it rolls once. Enough for every use of it.
  for (const row of sheet.inventory.items) if (row.chargeRoll) {
    const answer = await asToken(t.http.post(t.path("/commands")), t.gm.token)
      .send({ kind: "setCharges", rowId: row.rowId, current: 3, rolled: true, expected: { inventory: sheet.revisions.inventory } });
    if (answer.status !== 200) throw new Error(`${row.name} got no charges: ${answer.text}`);
    sheet = answer.body as PcSheet;
  }
  return { ids, sheet };
}

/** Everything a use can change, but for the revisions that every write moves. */
async function seen(t: Table) {
  const { entityStates, effects, spends } = await t.stored(), { inventory, calculated } = await t.sheet();
  return JSON.parse(JSON.stringify({ entityStates, spends: spends ?? {}, effects: effects?.applications ?? [], notices: effects?.followUps ?? [],
    left: calculated.pools.map(({ id, current }) => [id, current]),
    ac: calculated.ac.total, bag: inventory.items.map(({ rowId, quantity, equipped, copy, chargeCapacity }) => [rowId, quantity, equipped, copy?.attuned, copy?.charges?.current ?? chargeCapacity, copy?.charges?.max ?? chargeCapacity]) }, (key, value: unknown) =>
    key === "revision" || key === "controllerRevision" ? undefined : value)) as object;
}

/** Answers a use as a table would: the right people, every other one resisting, and the first of every choice. */
async function filled(t: Table, { rules, dc, spends, limit }: BoundUse, intent: Pick<UseIntent, "source" | "payment">, affected: number[]): Promise<UseActionRequest> {
  const board = await t.stored(), roster = rosterState(board), { applications } = normalizeEffects(roster), others = [CAPTAIN, ORIN];
  const rows = stepsOf(rules, intent.source).flatMap((step): UseRow[] => {
    const { targets, test: asked, results } = rules.steps[step];
    const who = targets.who === "self" ? [LIN] : targets.who === "affected" ? affected : others.slice(0, targets.count?.base ?? others.length);
    return who.map((id, index) => {
      const outcome = !asked ? undefined : index % 2 ? "resisted" as const : "landed" as const;
      const own = results.flatMap((result: UseResult, place): UseRowResult[] => {
        if (!gets(result, outcome)) return [];
        if (result.kind === "damage") return [{ result: place, amount: 4, damageType: result.damageTypes[0] }];
        if (result.kind === "heal" || result.kind === "tempHp") return result.amount === "full" ? [] : [{ result: place, amount: 2 }];
        if (result.kind !== "end") return [];
        const app = applications.filter(({ recipients }) => recipients.some(row => row.instanceId === id)).at(-1)!;
        return [{ result: place, ends: [{ applicationId: app.id, recipientId: app.recipients.find(row => row.instanceId === id)!.id, revision: app.revision, ...(result.conditions && { conditions: [result.conditions[0]] }) }] }];
      });
      return { step, target: t.copy(id), ...(outcome && { outcome }), ...(own.length && { results: own }) };
    });
  });
  const choice = variantsOf(rules), actor = t.copy(LIN), at = board.entityStates.find(row => row.instanceId === LIN)!;
  const answers = { ...intent, rows, effect: rules.effect ? { kind: "own" as const, ...(choice?.asked && { variant: choice.variants[0].key }) } : null,
    ...(spends && { spends: spendChoice(board, at, spends) }), ...(limit !== undefined && { limit: spendSeen(board, inThisTurn(roster, actor), limit) }) };
  const resolved = resolveUse(rules, { runId: "", actor, totals: [], added: [], ...answers });
  if (!resolved.ok) throw new Error(`not opened: ${resolved.message}`);
  const hurt = resolved.steps.flatMap(({ step, rows: reached }) => reached.filter(row => row.damage.length).map(({ target }): [number, number] => [step, target.instanceId]));
  const [{ controllerRevision }] = await getCombatProfiles([t.lin]);
  return { ...t.request(answers, { ...(resolved.steps.some(({ test: asked }) => asked?.kind === "save") && { saveDc: dc }), ...(hurt.length && { defenses: t.plain(...hurt) }) }), controllerRevision };
}

const NOBODY = { runId: "", rows: [], totals: [], added: [], effect: null };

async function undo(t: Table, operationId: string, before: object) {
  const undone = await t.undo(operationId, true);
  if (undone !== true) throw new Error(`no Undo: ${JSON.stringify(undone)}`);
  expect(await seen(t), "Undo left something").toEqual(before);
}

async function send(t: Table, request: UseActionRequest) {
  const sent = await t.apply(request, t.table);
  if (!sent.success) throw new Error(`not sent: ${sent.error}`);
  return (await t.entries(t.gm))[0].operationId;
}

/** What the use does later, from the effect it left or the notice that it ended, each sent and taken back. */
async function laterSteps(t: Table, { use, item }: CarriedUse) {
  for (const moment of laterMoments(use)) {
    const before = await seen(t);
    const ofUse = ({ active }: Pick<EffectApplication, "active">) => active?.owner.kind === "item" && active.owner.id === (item?.family ?? item)?.id && active.owner.key === use.key;
    const left = (await t.stored()).effects!.applications.find(ofUse);
    if (!left) throw new Error(`not opened later (${moment}): no effect of it is there`);
    if (moment === "ends") await t.table.send({ type: "effect", values: { type: "remove", applicationId: left.id, revision: left.revision } });
    const [{ operationId: ending }] = await t.entries(t.gm);
    const app = moment === "ends" ? (await t.stored()).effects!.followUps?.find(ofUse) : left;
    if (!app) throw new Error(`not opened later (${moment}): no notice of its end is there`);
    const intent = { source: { kind: "laterStep", applicationId: app.id, moment }, payment: { kind: "none" } } as const;
    const bound = bindLaterStep(app, { ...NOBODY, actor: t.copy(LIN), ...intent });
    if (!bound.ok) throw new Error(`not opened later (${moment}): ${bound.message}`);
    const between = await seen(t);
    await undo(t, await send(t, await filled(t, bound.use, intent, left.recipients.map(row => row.instanceId))), between);
    if (moment === "ends") await undo(t, ending, before);
  }
}

async function useAndUndo(t: Table, sheet: PcSheet, held: CarriedUse) {
  const { row, use, item } = held;
  // Something for it to end.
  const ended = use.steps.flatMap(({ results }) => results).find(result => result.kind === "end");
  if (ended) await t.table.send({ type: "effect", values: { type: "apply", source: LIN, targets: [CAPTAIN, LIN, ORIN].map(instanceId => ({ instanceId })), preset: { name: "Before", conditions: [{ name: ended.conditions?.[0] ?? "poisoned" }] } } });
  const before = await seen(t);
  const intent = { source: { kind: "item", rowId: row.rowId as PcInventoryRowId, use: use.key, item }, payment: { kind: use.cost ? "item" : "none" } } as const;
  const bound = bindUse(sheet, { ...NOBODY, actor: t.copy(LIN), ...intent }, {});
  if (!bound.ok) throw new Error(`not opened: ${bound.message}`);
  const affected = bound.use.rules.steps.some(({ targets }) => targets.who === "self") ? [LIN] : [CAPTAIN];
  const operation = await send(t, await filled(t, bound.use, intent, affected));
  const after = await seen(t);
  // One that only says what to do has nothing for the board but its row in the history.
  if ((use.cost || use.effect || use.timing || use.steps.some(({ results }) => results.length)) && sameJson(after, before)) throw new Error("it changed nothing");
  await laterSteps(t, held);
  await undo(t, operation, before);
}

describe.skipIf(!cached)("every use of the imported items is offered, sent and undone", () => {
  const all = cached ? carried() : [];
  // What makes its bearer immune to a condition is carried alone, or it would stop what other items do to them.
  const immune = all.filter(([, record]) => /"mode":"conditionImmune"/.test(JSON.stringify(record))), rest = all.filter(row => !immune.includes(row));
  const parts = [...Array.from({ length: PARTS }, (_, part) => rest.filter((_row, index) => index % PARTS === part)), ...immune.map(row => [row])];
  test.each(parts.map((keys, part) => ({ part, keys })))("part $part", async ({ keys }) => {
    // The test sends more in a second than a table may.
    vi.spyOn(encounterRateLimiter, "isRateLimited").mockReturnValue(false);
    const t = await useTable(), { ids, sheet } = await carry(t, keys);
    await t.table.send([CAPTAIN, LIN, ORIN].map(targetId => ({ type: "setCurrentHp", values: { targetId, hp: 10 } })));
    const offered = carriedUses(sheet), failed: { [use: string]: string } = {};
    for (const [key, record] of keys) for (const { key: own } of itemUsesOf(key)!) {
      try {
        const held = offered.find(({ row, use }) => row.itemId === ids.get(record.importKey) && use.key === own);
        if (!held) throw new Error("not offered");
        await useAndUndo(t, await t.sheet(), held);
      } catch (error) {
        failed[`${key} / ${own}`] = error instanceof Error ? error.message.slice(0, 600) : String(error);
      }
    }
    expect(failed).toEqual({});
  }, 120_000);
});
