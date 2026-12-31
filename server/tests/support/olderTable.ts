import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import type { RewindPreview } from "shared/DTO/encounterHistory.js";
import type { BondedBeast } from "shared/DTO/pcSheets/ranger.js";
import type { PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { asToken } from "./http.js";
import { reviewed } from "../fixtures/lifecycle.js";
import { hunt, type OlderCompanion } from "./markedHunt.js";
import { pinnedData } from "./pinnedPcCatalog.js";

export const ok = { success: true };
interface Options { parent?: "Ranger" | "Hunter"; level?: number }

/** A bound Ranger or Hunter whose older companion was taken and brought through the sheet, beside a goblin and an ogre. It is their turn. */
export async function olderTable(kind: OlderCompanion, { parent = "Ranger", level = 7 }: Options = {}) {
  const app = await hunt({ older: kind, klass: parent, level });
  const bring = async () => {
    if (kind === "tce") return { type: "summon" };
    if (kind === "drake") return { type: "summonDrake", essence: "fire" };
    const manual = JSON.parse(readFileSync(join(pinnedData, "bestiary/bestiary-mm.json"), "utf8")) as { monster: { name: string }[] };
    const { results } = await import5eToolsEntities(manual.monster.filter(row => row.name === "Wolf"), {});
    return { type: "bond", beastId: results[0].entityId! };
  };
  await app.command({ kind: "primalBeast", expected: (await app.read()).revisions, action: await bring() }).expect(200);
  await app.hold({ id: "shield", name: "Shield", source: "XPHB", spellId: app.printing("Shield", "XPHB") });
  const body = async (): Promise<Pick<BondedBeast, "hp" | "stamp" | "tempHp"> | undefined> => {
    const { primalBeast, bondedBeast, drake } = (await app.read()).play;
    return primalBeast ?? bondedBeast ?? drake;
  };
  const stamp = (await body())!.stamp;
  const t = await app.table();
  const sheet = async (command: object, status = 200) => app.command({ ...command, expected: (await app.read()).revisions } as PcSheetCommand).expect(status);
  const wound = async (amount: number, type: "damage" | "heal" = "damage") => sheet({ kind: "primalBeast", action: { type, amount, stamp } });
  const last = async () => (await t.history(true))[0].operationId;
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
  const finish = async (ending: "endCombat" | "resetEncounter") => board(await reviewed(t.encounterId, ending) as DnD5eEncounterEvent);
  const board = (change: DnD5eEncounterEvent) => t.board.send(change);
  return { app, ...t, board, stamp, body, sheet, wound, last, group, reverse, reload, finish };
}
export type OlderTable = Awaited<ReturnType<typeof olderTable>>;
