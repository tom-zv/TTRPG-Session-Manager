import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RowDataPacket } from "mysql2/promise";
import { describe, expect, test, vi } from "vitest";
import type { ActionUse } from "shared/domain/dnd5e/actionUse.js";
import type { UseResult } from "shared/domain/dnd5e/useRules.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { bindCreature, creatureSource } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { landedOn, ownSteps } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { dnd5ePool } from "src/db.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import { prepareBestiary } from "src/imports/5etools/convert/bestiary.js";
import { CREATURE_USES } from "src/imports/5etools/convert/creatureUses/index.js";
import { parse5eToolsMonsters } from "src/imports/5etools/convert/monster-converter.js";
import { createSourceFilter } from "src/imports/5etools/convert/source-filter.js";
import encounterRateLimiter from "src/socket/namespaces/encounters/encounterRateLimiter.js";
import { addEntity } from "../../fixtures/encounters.js";
import { createCompendium } from "../../support/compendium.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { filled, laterSteps, send, undo, type Affected, type Filled, type UseFight } from "../../support/tryUse.js";
import { wizardEncounter } from "../../support/wizardEncounter.js";

// Every kind of thing that an imported action leaves: the creature opens it, sends it with what comes later, and takes it
// back. It follows the reviewed data, so a new kind is covered as it is written. Needs the importer's cache.

const cached = existsSync(join(pinnedData, "bestiary/bestiary-xmm.json"));
const read = (file: string): unknown => JSON.parse(readFileSync(join(pinnedData, "bestiary", file), "utf8"));

/** What makes one use another kind than the next: its steps, how each result is reached, and what its effect is made of. */
const kindOf = (place: string, { steps, effect, concentration }: ActionUse) => JSON.stringify([
  place.startsWith("trait/"), steps.map(({ when, targets, test: asked, results }) => [when, targets.who, asked?.kind, results.map(result => [result.kind, result.on, "variant" in result, "amount" in result && typeof result.amount])]),
  concentration, effect && Object.keys(effect).sort(), effect?.variants?.some(({ rules }) => rules.endsWhen) ?? false,
]);
const kinds = [...new Map(Object.entries(CREATURE_USES).flatMap(([key, uses]) => Object.entries(uses).map(([place, use]) => [kindOf(place, use), { key, place }] as const))).values()];
const PARTS = 4;
const groups = Array.from({ length: PARTS }, (_, part) => [part + 1, kinds.filter((_use, index) => index % PARTS === part)] as const);

async function fight(keys: readonly string[]) {
  const app = await createCompendium();
  const { monsters } = prepareBestiary(["xmm", "xphb", "xdmg"].flatMap(book => parse5eToolsMonsters(read(`bestiary-${book}.json`))),
    createSourceFilter({ exclude: [], includeReprinted: true }), read("template.json"), read("legendarygroups.json"));
  await import5eToolsEntities(monsters.filter(({ name, source }) => keys.includes(`${name}|${source}`.toLowerCase())), { revision: "01b77a4f43acd1de2822250d1046f1a4d83334ec" });
  const [rows] = await dnd5ePool.query<RowDataPacket[]>("SELECT id, import_key FROM entities WHERE import_key IS NOT NULL");
  const ids = new Map(rows.map(row => [row.import_key as string, row.id as number]));
  const { templateId } = await app.createEntity("Bystander", { hp: 300, creatureType: "humanoid" });
  const board = await wizardEncounter({ ...app, http: createHttpAgent(), owner: app.player, id: templateId } as never);
  await board.board.send([addEntity(templateId), ...keys.map(key => addEntity(ids.get(key)!))]);
  const members = (await board.stored()).entityStates.map(({ instanceId, templateId: id }) => ({ instanceId, templateId: id }));
  const seen = async () => {
    const { entityStates, effects, spends } = await board.stored();
    return JSON.parse(JSON.stringify({ entityStates, spends: spends ?? {}, effects: effects?.applications ?? [], notices: effects?.followUps ?? [] },
      (key, value: unknown) => key === "revision" || key === "controllerRevision" ? undefined : value)) as object;
  };
  const table = { http: createHttpAgent(), gm: app.gm, board, state: board.stored, seen, others: members.slice(0, 2) };
  return (key: string): UseFight => ({ ...table, actor: members.find(row => row.templateId === ids.get(key))! });
}

async function useAndUndo(t: UseFight, place: string) {
  const [section, ...name] = place.split("/");
  const { entity } = (await asToken(t.http.get(`/api/dnd5e/entities/${t.actor.templateId}`), t.gm.token).expect(200)).body as { entity: DnD5eEntityDetails };
  const source = creatureSource(entity, { section, name: name.join("/") });
  const bound = bindCreature(entity, source);
  if (!bound.ok) throw new Error(`not opened: ${bound.message}`);
  const { use } = bound, { rules } = use;
  // Something for it to end.
  const ended = rules.steps.filter(({ when = ["cast"] }) => when.includes("cast")).flatMap(({ results }) => results).find((result): result is Extract<UseResult, { kind: "end" }> => result.kind === "end" && !result.own);
  if (ended) await t.board.board.send({ type: "effect", values: { type: "apply", source: t.actor.instanceId, targets: t.others.map(({ instanceId }) => ({ instanceId })),
    preset: { name: "Before", conditions: [{ name: ended.conditions?.[0] ?? "poisoned" }] } } });
  const before = await t.seen(), board = await t.state();
  const held = heldConcentration(normalizeEffects(rosterState(board)), t.actor.instanceId);
  const intent: Filled = { source, payment: { kind: "none" }, ...(use.concentration && (held.manual || held.applications.length) && { replaces: held }) };
  const landed: Affected = rows => rows.filter(row => row.step < ownSteps(rules) && landedOn(rules, row)).map(row => row.target);
  const operation = await send(t, filled(t, board, use, intent, landed));
  expect(await t.seen(), "it changed nothing").not.toEqual(before);
  await laterSteps(t, rules, owner => owner.kind === "creature" && owner.id === t.actor.templateId && owner.key === place);
  await undo(t, operation, before);
}

describe.skipIf(!cached)("every kind of thing an action leaves is offered, sent and undone", () => {
  test.each(groups)("part %i", async (_, uses) => {
    // The test sends more in a second than a table may.
    vi.spyOn(encounterRateLimiter, "isRateLimited").mockReturnValue(false);
    const as = await fight([...new Set(uses.map(({ key }) => key))]);
    const failed: { [use: string]: string } = {};
    for (const { key, place } of uses) {
      try {
        await useAndUndo(as(key), place);
      } catch (error) {
        failed[`${key} ${place}`] = error instanceof Error ? error.message : String(error);
      }
    }
    expect(failed).toEqual({});
  }, 120_000);
});
