import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import type { EncounterHistory, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PaladinAction } from "shared/DTO/pcSheets/paladin.js";
import type { BeastTurn, BondedBeast, DrakeTurn, PrimalBeastAction } from "shared/DTO/pcSheets/ranger.js";
import type { PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { HANDS, knight } from "shared/domain/encounters/dnd5e/pcPaladin/fixtures.testSupport.js";
import { companionTurn } from "shared/domain/encounters/dnd5e/pcOwnerTurn.js";
import { sheetSpell } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { healer } from "./beastTable.js";
import { asToken } from "./http.js";
import { reviewed } from "../fixtures/lifecycle.js";
import { hunt, rebuild, type OlderCompanion } from "./markedHunt.js";
import { pinnedData } from "./pinnedPcCatalog.js";

export const ok = { success: true };
interface Options { parent?: "Ranger" | "Hunter"; level?: number; beast?: "Wolf" | "Giant Badger"; paladin?: number; track?: boolean; second?: boolean; before?: object[] }

/** A bound Ranger or Hunter whose older companion was taken and brought through the sheet, beside a goblin and an ogre. It is their turn.
 * `paladin`: with that many Paladin levels, whose turn is tracked on Play. `before`: what the full sheet did ahead of the encounter. */
export async function olderTable(kind: OlderCompanion, { parent = "Ranger", level = 7, beast = "Wolf", paladin: levels, track = true, second = false, before = [] }: Options = {}) {
  const app = await hunt({ older: kind, klass: parent, level, second });
  const bring = async () => {
    if (kind === "tce") return { type: "summon" };
    if (kind === "drake") return { type: "summonDrake", essence: "fire" };
    const manual = JSON.parse(readFileSync(join(pinnedData, "bestiary/bestiary-mm.json"), "utf8")) as { monster: { name: string }[] };
    const { results } = await import5eToolsEntities(manual.monster.filter(row => row.name === beast), {});
    return { type: "bond", beastId: results[0].entityId! };
  };
  await app.command({ kind: "primalBeast", expected: (await app.read()).revisions, action: await bring() }).expect(200);
  await app.hold(sheetSpell("cure", "cure", { spellId: app.printing("Cure Wounds", "XPHB") }), sheetSpell("word", "word", { spellId: app.printing("Healing Word", "XPHB") }),
    { id: "shield", name: "Shield", source: "XPHB", spellId: app.printing("Shield", "XPHB") });
  if (levels) await rebuild(app.id, held => {
    const { build } = knight(levels);
    for (const entry of build.classes) held.classes.push({ ...entry, origin: { ...entry.origin, catalogId: undefined } });
    held.features.push(...build.features.map(row => ({ ...row, source: { ...row.source, catalogId: undefined } })));
    held.pools.push(...build.pools.filter(row => row.id === HANDS));
  });
  const body = async (): Promise<Pick<BondedBeast, "hp" | "stamp" | "tempHp"> | undefined> => {
    const { primalBeast, bondedBeast, drake } = (await app.read()).play;
    return primalBeast ?? bondedBeast ?? drake;
  };
  const stamp = (await body())!.stamp;
  for (const action of before) await app.command({ kind: "primalBeast", expected: (await app.read()).revisions, action: { stamp, ...action } as PrimalBeastAction }).expect(200);
  const t = await app.table();
  const event = async (action: object) => ({ type: "useBeast", values: {
    targetId: 0, command: { kind: "primalBeast", action: { stamp, ...action } as PrimalBeastAction, expected: (await app.read()).revisions },
  } } as const);
  const act = async (action: object, gm = false) => t.send([await event(action)], undefined, gm);
  const does = async (...actions: object[]) => { for (const action of actions) expect(await act(action)).toEqual(ok); };
  const denied = async (...actions: object[]) => { for (const action of actions) await t.refused(() => act(action)); };
  const sheet = async (command: object, status = 200) => app.command({ ...command, expected: (await app.read()).revisions } as PcSheetCommand).expect(status);
  const wound = async (amount: number, type: "damage" | "heal" = "damage") => sheet({ kind: "primalBeast", action: { type, amount, stamp } });
  const paladin = async (action: PaladinAction, status = 200) => sheet({ kind: "paladin", action }, status);
  const hands = async (status = 200) => paladin({ kind: "hands", hp: 1, remove: [], target: { kind: "other", name: "Echo", feet: 5, bloodied: false } }, status);
  const attack = async (status = 200) => paladin({ kind: "attack", weapon: "unarmed", grip: "one", mode: "normal", target: { name: "Goblin", feet: 5 },
    result: "miss", dice: [], revision: (await app.read()).revisions.inventory }, status);
  const spell = async (id: "cure" | "word", rank = 1, status = 200) => {
    const row = (await app.read()).calculated.spells.find(held => held.id === id)!;
    return sheet({ kind: "cast", sourceId: row.sourceId, spellId: row.id, payment: { kind: "slot", poolId: `slot:${rank}` } }, status);
  };
  /** Everything that a payment of either record can move. */
  const costs = async () => {
    const { play } = await app.read();
    // A drake's turn also names its owner.
    const pet = Object.fromEntries(Object.entries(companionTurn(play) ?? {}).filter(([key]) => key !== "classId" && key !== "featureId")) as BeastTurn & Pick<DrakeTurn, "due">;
    const { action, "bonus action": bonus } = play.paladin?.turn ?? {};
    return { pet, action, bonus, attacks: play.paladin?.attacks?.count ?? 0, spent: Object.fromEntries(Object.entries(play.spent).filter(([, count]) => count)) };
  };
  const last = async () => (await t.history(true))[0].operationId;
  const redo = async () => (await t.history()).find(row => row.reversal === null)!.correction;
  const group = async (anchor: string, way: "rewind" | "redo") => {
    const { body: found } = await asToken(app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${anchor}/rewind-preview`), app.gm.token).query({ kind: way }).expect(200);
    const review = found as RewindPreview;
    if (!review.ok) throw new Error(JSON.stringify(review));
    expect(await t.send([{ type: "history", values: review.preview }], review.preview.version, true)).toEqual(ok);
  };
  /** Undo or Redo of one operation, whatever came after it. */
  const reverse = async (anchor: string, gm = false) => {
    const row = (await t.history(gm)).find(held => held.operationId === anchor);
    if (!row?.correction?.ok) throw new Error(JSON.stringify(row?.correction));
    expect(await t.send([{ type: "history", values: row.correction.preview }], row.correction.preview.version, gm)).toEqual(ok);
  };
  const reload = () => encounterEngineManager.discardEngine(t.encounterId);
  const round = async () => { for (let i = 0; i < 3; i++) await t.advance(); };
  const journal = async () => (await asToken(app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history`), app.gm.token).query({ mine: 0 }).expect(200)).body as EncounterHistory;
  const finish = async (ending: "endCombat" | "resetEncounter") => board(await reviewed(t.encounterId, ending) as DnD5eEncounterEvent);
  const board = (change: DnD5eEncounterEvent) => t.board.send(change);
  /** A healing spell cast through the board on its caster, which its history can take back. */
  const heal = async (id: "cure" | "word") => {
    expect(await t.send([await (await healer(app, t)).reviewedHeal(id)])).toEqual(ok);
    return last();
  };
  if (levels && track) await paladin({ kind: "turn", step: "start" });
  return { app, ...t, send: t.send, board, kind, stamp, body, event, act, does, denied, sheet, wound, paladin, hands, attack, spell, heal, costs, last, redo, group, reverse, reload, round, journal, finish };
}
export type OlderTable = Awaited<ReturnType<typeof olderTable>>;
