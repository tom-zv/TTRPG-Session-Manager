import { expect } from "vitest";
import type { EncounterHistory, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PrimalBeastAction } from "shared/DTO/pcSheets/ranger.js";
import type { PcPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { turnToken } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { SPELL_DEFINITIONS } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { sheetIntent, sheetSpell } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { reviewed } from "../fixtures/lifecycle.js";
import { asToken } from "./http.js";
import { hunt, type BeastRoute } from "./markedHunt.js";

export const slot = "slot:1" as PcPoolId;
export const secondSlot = "slot:2" as PcPoolId;
export const thirdSlot = "slot:3" as PcPoolId;
export const ok = { success: true };
type Pet = Omit<Extract<PrimalBeastAction, { type: "summon" }>, "type">;

/** A bound Beast Master with a summoned beast beside a goblin and an ogre. It is the Ranger's turn. */
export async function beastTable(route: BeastRoute, level = 11, pet: Pet | ((sheet: PcSheet) => Pet) = { damage: "piercing", ...(route !== "ranger" && { family: "wolf" }) }, second = false) {
  const app = await hunt({ level, master: route, second });
  const before = await app.read();
  expect(before.ranger?.beasts).toMatchObject([{ ...(route === "ranger" && { form: "land" }), ...(level >= 7 && { training: true }),
    ...(level >= 11 && { fury: true }), ...(level >= 15 && { share: true }) }]);
  await app.command({ kind: "primalBeast", expected: before.revisions, action: { type: "summon", ...(typeof pet === "function" ? pet(before) : pet) } }).expect(200);
  const t = await app.table();
  const beast = async () => (await app.read()).play.primalBeast;
  const stamp = (await beast())!.stamp;
  const event = async (action: PrimalBeastAction) => ({ type: "useBeast", values: {
    targetId: 0, command: { kind: "primalBeast", action, expected: (await app.read()).revisions },
  } } as const);
  const act = async (action: PrimalBeastAction, gm = false) => t.send([await event(action)], undefined, gm);
  const hp = async (amount: number) => app.command({ kind: "primalBeast", expected: (await app.read()).revisions,
    action: { type: "damage", amount, stamp } }).expect(200);
  const order = { type: "order", cost: "bonus", stamp, order: "strike", maneuver: "help" } as const;
  const revive = { type: "revive", poolId: slot, stamp, withinHour: true } as const;
  const finish = (ending: "endCombat" | "resetEncounter") => reviewed(t.encounterId, ending).then(event => t.board.send(event as DnD5eEncounterEvent));
  const group = async (anchor: string, kind: "rewind" | "redo") => {
    const { body } = await asToken(app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${anchor}/rewind-preview`), app.gm.token).query({ kind }).expect(200);
    const review = body as RewindPreview;
    if (!review.ok) throw new Error(JSON.stringify(review));
    expect(await t.send([{ type: "history", values: review.preview }], review.preview.version, true)).toEqual(ok);
    return review.preview.kept;
  };
  return { app, ...t, act, event, hp, order, beast, stamp, revive, group, finish };
}

/** The caster's own healing spells, sent as the reviewed request of the board. */
export async function healer(app: Pick<Awaited<ReturnType<typeof hunt>>, "http" | "gm" | "id" | "read">, t: { encounterId: number; stored: () => Promise<Parameters<typeof rosterState>[0]> }) {
  const { runId } = (await asToken(app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history`), app.gm.token)
    .query({ mine: 0 }).expect(200)).body as EncounterHistory;
  const [{ controllerRevision }] = await getCombatProfiles([app.id]);
  const actor = { instanceId: 0, templateId: app.id };
  const reviewedHeal = async (id: "word" | "cure", poolId = slot): Promise<Extract<DnD5eEncounterEvent, { type: "useAction" }>> => {
    const sheet = await app.read();
    const spell = sheet.calculated.spells.find(row => row.id === id)!;
    const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id },
      { kind: "slot", poolId, marked: false }, { kind: "heal", total: poolId === thirdSlot ? 10 : 7 });
    return { type: "useAction", values: { useId: crypto.randomUUID(), controllerRevision, intent: {
      ...intent, actor, targets: [actor], turn: turnToken(rosterState(await t.stored()), runId!)!,
    } } };
  };
  return { reviewedHeal, runId, controllerRevision, actor };
}

/** A paid action, bonus spell and named reaction on the same Ranger. */
export async function beastCaster(route: BeastRoute) {
  const t = await beastTable(route, 15);
  const { app, stamp } = t;
  await app.hold(sheetSpell("cure", "cure", { spellId: app.printing("Cure Wounds", "XPHB") }),
    sheetSpell("word", "word", { spellId: app.printing("Healing Word", "XPHB") }),
    { id: "bolt", name: "Fire Bolt", level: 0, source: "XPHB", spellId: app.printing("Fire Bolt", "XPHB") },
    { id: "shield", name: "Shield", source: "XPHB", spellId: app.printing("Shield", "XPHB") });
  await t.board.send({ type: "setCurrentHp", values: { targetId: 0, hp: 5 } });
  const { reviewedHeal, runId, controllerRevision, actor } = await healer(app, t);
  const exchange = { type: "order", stamp, order: "strike", cost: "attack" } as const;
  const correction = async (anchor: string, gm = false) => (await t.history(gm)).find(row => row.operationId === anchor)!.correction;
  const reverse = async (anchor: string, gm = false) => {
    const answer = await correction(anchor, gm);
    if (!answer?.ok) throw new Error(JSON.stringify(answer));
    expect(await t.send([{ type: "history", values: answer.preview }], answer.preview.version, gm)).toEqual(ok);
  };
  const shield = async (poolId: PcPoolId) => {
    const { revisions, calculated } = await app.read();
    const spell = calculated.spells.find(row => row.id === "shield")!;
    return t.send([{ type: "useReaction", values: { targetId: 0, key: `spell:${spell.sourceId}:shield`,
      payment: { kind: "slot", poolId }, override: false,
      expected: { build: revisions.build, play: revisions.play, reactionUsed: false } } }]);
  };
  const offer = async () => ({ id: (await t.history(true))[0].operationId, spell: (await t.beast())!.turn!.spell! });
  const word = async (poolId = slot) => {
    expect(await t.send([await reviewedHeal("word", poolId)])).toEqual(ok);
    return offer();
  };
  const bolt = async () => {
    const sheet = await app.read();
    const spell = sheet.calculated.spells.find(row => row.id === "bolt")!;
    const def = SPELL_DEFINITIONS.find(row => row.name === "Fire Bolt")!;
    const { instanceId, templateId } = (await t.stored()).entityStates.find(row => row.instanceId === t.goblin)!;
    expect(await t.send([{ type: "useAction", values: { useId: crypto.randomUUID(), controllerRevision, intent: {
      version: 1, definition: { key: def.key, revision: def.revision }, fingerprint: def.text,
      source: { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id },
      payment: { kind: "none" }, rolls: { kind: "attack", grade: "miss" },
      actor, targets: [{ instanceId, templateId }], turn: turnToken(rosterState(await t.stored()), runId!)!,
    } } }], undefined, true)).toEqual(ok);
    return offer();
  };
  const stale = async (...casts: Awaited<ReturnType<typeof offer>>[]) => {
    for (const { spell } of casts) await t.refused(() => t.act({ type: "share", stamp, castAt: spell.at, selfWithin30: true }));
  };
  return { ...t, reviewedHeal, exchange, correction, reverse, shield, word, bolt, offer, stale };
}
