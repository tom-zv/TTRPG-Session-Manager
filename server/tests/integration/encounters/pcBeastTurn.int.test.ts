import { existsSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { EncounterHistory, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PrimalBeastAction } from "shared/DTO/pcSheets/ranger.js";
import type { PcPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { turnToken } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { SPELL_DEFINITIONS } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { sheetIntent, sheetSpell } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import campaignService from "src/api/campaigns/campaignService.js";
import { addEntity, removeEntity } from "../../fixtures/encounters.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import { createPlayer } from "../../support/factories.js";
import { asToken } from "../../support/http.js";
import { savedDeath } from "../../support/wizardEncounter.js";
import { hunt, spent } from "../../support/markedHunt.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";

const slot = "slot:1" as PcPoolId;
const secondSlot = "slot:2" as PcPoolId;
const thirdSlot = "slot:3" as PcPoolId;
const ok = { success: true };
async function master(level = 11) {
  const app = await hunt({ level, master: true });
  const before = await app.read();
  expect(before.ranger?.beasts).toMatchObject([{ form: "land", ...(level >= 7 && { training: true }),
    ...(level >= 11 && { fury: true }), ...(level >= 15 && { share: true }) }]);
  await app.command({ kind: "primalBeast", expected: before.revisions, action: { type: "summon", damage: "piercing" } }).expect(200);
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

async function secondRanger(t: Awaited<ReturnType<typeof master>>) {
  const { app } = t;
  const created = await asToken(app.http.post(`/api/dnd5e/entities/mine?campaignId=${app.campaign.id}`), app.owner.token).send({
    name: "Ally", size: "medium", ac: 12, hp: 20, speed: 30, imageUrl: null, abilityScores: { str: 8, dex: 14, con: 12, int: 10, wis: 16, cha: 10 },
  }).expect(201);
  const { templateId } = (created.body as { entity: { templateId: number } }).entity;
  const { build } = await app.read();
  build.spellSources[0].spells.push(sheetSpell("cure", "cure", { spellId: app.printing("Cure Wounds", "XPHB") }));
  await withTransaction(dnd5ePool, connection => storePcBuild(connection, templateId, build, 1));
  const instanceId = (await t.stored()).nextInstanceId;
  await t.board.send(addEntity(templateId));
  for (let i = 0; i < 3; i++) await t.advance();
  const read = async () => (await asToken(app.http.get(`/api/dnd5e/entities/${templateId}/pc-sheet?campaignId=${app.campaign.id}`), app.owner.token).expect(200)).body as PcSheet;
  return { instanceId, templateId, read };
}

/** A paid action, bonus spell and named reaction on the same Ranger. */
async function caster() {
  const t = await master(15);
  const { app, stamp } = t;
  await app.hold(sheetSpell("cure", "cure", { spellId: app.printing("Cure Wounds", "XPHB") }),
    sheetSpell("word", "word", { spellId: app.printing("Healing Word", "XPHB") }),
    { id: "bolt", name: "Fire Bolt", level: 0, source: "XPHB", spellId: app.printing("Fire Bolt", "XPHB") },
    { id: "shield", name: "Shield", source: "XPHB", spellId: app.printing("Shield", "XPHB") });
  await t.board.send({ type: "setCurrentHp", values: { targetId: 0, hp: 5 } });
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

describe.skipIf(!existsSync(pinnedData))("Ranger spell timing and independent payments", () => {
  test.each(["cure", "word"] as const)("reviewed %s reserves its own cost once and leaves the other available", async id => {
    const t = await caster();
    const request = await t.reviewedHeal(id);
    expect(await t.send([request])).toEqual(ok);
    expect(await t.send([request])).toMatchObject({ success: true, recovered: true });
    const sheet = await t.app.read();
    expect(sheet.vitals.currentHp).toBe(12);
    expect(sheet.play.spent[slot]).toBe(1);
    await t.refused(() => t.act(id === "cure" ? t.exchange : t.order));
    if (id === "cure") await t.refused(() => t.act({ type: "attack", stamp: t.stamp }));
    expect(await t.act(id === "cure" ? t.order : t.exchange)).toEqual(ok);
  });

  test.each(["cure", "word"] as const)("an earlier order blocks an already reviewed %s with the same cost", async id => {
    const t = await caster();
    const request = await t.reviewedHeal(id);
    expect(await t.act(id === "cure" ? t.exchange : t.order)).toEqual(ok);
    await t.refused(() => t.send([request]));
  });

  test("Shield on another turn uses only the Ranger’s reaction and its slot", async () => {
    const t = await caster();
    await t.advance();
    const { revisions } = await t.app.read();
    expect(await t.shield(slot)).toEqual(ok);
    expect((await t.stored()).entityStates[0].reactionUsed).toBe(true);
    expect((await t.app.read()).play.spent[slot]).toBe(1);
    expect((await t.beast())?.turn).toEqual({ spell: { name: "Shield", at: revisions.play + 1 } });
    expect(await t.act({ type: "reaction", stamp: t.stamp })).toEqual(ok);
  });

  test.each(["undo", "rewind"] as const)("%s and redo of a mark leave a separate Cure Wounds intact", async kind => {
    const t = await caster();
    expect(await t.cast(await t.free())).toEqual(ok);
    const anchor = (await t.history())[0].operationId;
    await t.app.command(await t.paying(1, "Cure Wounds")).expect(200);
    const spell = (await t.beast())!.turn!.spell;
    expect(spell?.name).toBe("Cure Wounds");
    const mark = await t.marks();
    if (kind === "rewind") await t.board.send({ type: "damage", values: { targetId: t.goblin, amount: 1 } });
    for (const redo of [false, true]) {
      if (kind === "undo") await t.correct();
      else await t.group(anchor, redo ? "redo" : "rewind");
      const sheet = await t.app.read();
      expect(await t.marks()).toEqual(redo ? mark : []);
      expect(spent(sheet).filter(([name]) => name === "Favored Enemy")).toEqual(redo ? [["Favored Enemy", 1]] : []);
      expect(sheet.play.spent[slot]).toBe(1);
      expect(sheet.play.primalBeast?.turn).toEqual({ action: "spell", spell, ...(redo && { bonus: true }) });
    }
  });

  test.each([
    ["undo", "word"], ["rewind", "word"], ["undo", "cure"], ["rewind", "cure"],
  ] as const)("%s and redo of %s keep a replacement share candidate and its separate cost", async (kind, id) => {
    const t = await caster();
    const bonus = id === "word";
    expect(await t.send([await t.reviewedHeal(id)])).toEqual(ok);
    const anchor = (await t.history())[0].operationId;
    const name = bonus ? "Fire Bolt" : "Healing Word";
    await t.app.command(bonus ? { ...await t.free(name), payment: { kind: "atWill" } } : await t.paying(2, name)).expect(200);
    const spell = (await t.beast())!.turn!.spell;
    expect(spell?.name).toBe(name);
    if (kind === "rewind") await t.board.send({ type: "damage", values: { targetId: t.goblin, amount: 1 } });
    for (const redo of [false, true]) {
      if (kind === "undo") await t.reverse(anchor);
      else await t.group(anchor, redo ? "redo" : "rewind");
      const sheet = await t.app.read();
      expect(sheet.vitals.currentHp).toBe(redo ? 12 : 5);
      expect(sheet.play.spent[slot] ?? 0).toBe(redo ? 1 : 0);
      expect(sheet.play.spent[secondSlot] ?? 0).toBe(bonus ? 0 : 1);
      expect(sheet.play.primalBeast?.turn).toEqual({ spell, ...((redo || bonus) && { action: "spell" }), ...((redo || !bonus) && { bonus: true }) });
    }
  });

  test("an interrupted chain of refunds cannot restore an older offer when undoing the turn", async () => {
    const t = await caster();
    const first = await t.word();
    expect(await t.shield(secondSlot)).toEqual(ok);
    const second = await t.offer();
    await t.reverse(first.id);
    await t.advance();
    const turn = (await t.history(true))[0].operationId;
    await t.reverse(second.id);
    await t.reverse(turn, true);
    expect(spent(await t.app.read())).toEqual([]);
    await t.stale(first, second);
    expect((await t.beast())?.turn).toBeUndefined();
  });

  test("an interrupted chain of refunds through a cantrip and reaction cannot restore a refunded offer", async () => {
    const t = await caster();
    const first = await t.word();
    const bolt = await t.bolt();
    await t.reverse(first.id);
    expect(await t.shield(secondSlot)).toEqual(ok);
    const last = await t.offer();
    await t.reverse(bolt.id, true);
    await t.reverse(last.id);
    expect(spent(await t.app.read())).toEqual([]);
    await t.stale(first, bolt, last);
    expect((await t.beast())?.turn).toBeUndefined();
  });

  test("an interrupted chain with a redone middle cast rewinds all three offers", async () => {
    const t = await caster();
    const first = await t.word();
    const bolt = await t.bolt();
    await t.reverse(bolt.id, true);
    expect(await t.shield(secondSlot)).toEqual(ok);
    const last = await t.offer();
    await t.reverse(bolt.id, true);
    expect((await t.beast())?.turn?.spell).toEqual(last.spell);
    await t.group(first.id, "rewind");
    expect(spent(await t.app.read())).toEqual([]);
    await t.stale(first, bolt, last);
    expect((await t.beast())?.turn).toBeUndefined();
    await t.group(first.id, "redo");
    expect((await t.beast())?.turn?.spell).toEqual(last.spell);
  });

  test.each(["sheet", "board"])("two turn expiries around a %s cast agree under successive undo and rewind", async source => {
    const t = await caster();
    const first = await t.word();
    const advance = async () => {
      await t.advance();
      return (await t.history(true))[0].operationId;
    };
    const goblin = await advance();
    const independent = source === "sheet";
    if (independent) await t.app.command(await t.paying(2, "Shield")).expect(200);
    else await t.shield(secondSlot);
    const middle = await t.offer();
    expect(middle.spell.name).toBe("Shield");
    const ogre = await advance();
    const ranger = await advance();
    const last = await t.word(thirdSlot);
    const undo = [last.id, ranger, ogre, ...independent ? [] : [middle.id], goblin, first.id];
    for (const id of undo) await t.reverse(id, true);
    const check = async () => {
      const sheet = await t.app.read();
      expect(sheet.play.spent[slot] ?? 0).toBe(0);
      expect(sheet.play.spent[secondSlot] ?? 0).toBe(independent ? 1 : 0);
      expect(sheet.play.spent[thirdSlot] ?? 0).toBe(0);
      await t.stale(first, last, ...independent ? [] : [middle]);
      expect(sheet.play.primalBeast?.turn?.spell).toEqual(independent ? middle.spell : undefined);
    };
    await check();
    for (const id of undo.reverse()) await t.reverse(id, true);
    expect((await t.beast())?.turn?.spell).toEqual(last.spell);
    await t.group(first.id, "rewind");
    await check();
    await t.group(first.id, "redo");
    expect((await t.beast())?.turn?.spell).toEqual(last.spell);
  }, 60_000);

  test.each(["chronological", "reverse"])("replacement offers follow the effective cast through %s redo", async order => {
    const t = await caster();
    expect(await t.send([await t.reviewedHeal("word")])).toEqual(ok);
    const first = (await t.history())[0].operationId;
    expect(await t.shield(secondSlot)).toEqual(ok);
    const second = (await t.history())[0].operationId;
    const spell = (await t.beast())!.turn!.spell!;
    expect(spell.name).toBe("Shield");
    await t.reverse(first);
    expect((await t.beast())?.turn).toEqual({ spell });
    expect((await t.app.read()).play.spent[secondSlot]).toBe(1);
    await t.reverse(second);
    expect((await t.beast())?.turn).toBeUndefined();
    await t.reverse(order === "chronological" ? first : second);
    expect((await t.beast())?.turn?.spell?.name).toBe(order === "chronological" ? "Healing Word" : "Shield");
    await t.reverse(order === "chronological" ? second : first);
    expect((await t.beast())?.turn).toEqual({ bonus: true, spell });
    await t.group(first, "rewind");
    expect((await t.beast())?.turn).toBeUndefined();
    await t.group(first, "redo");
    expect((await t.beast())?.turn).toEqual({ bonus: true, spell });
  });

  test.each(["cast", "turn", "reaction"])("unused offer expiry follows its cast through %s correction and redo", async order => {
    const t = await caster();
    const reaction = order === "reaction";
    if (reaction) await t.advance();
    expect(reaction ? await t.shield(slot) : await t.send([await t.reviewedHeal("word")])).toEqual(ok);
    const cast = (await t.history())[0].operationId;
    const paid = (await t.beast())!.turn!;
    expect(paid.spell?.name).toBe(reaction ? "Shield" : "Healing Word");
    await t.advance();
    const turn = (await t.history(true))[0].operationId;
    const expired = reaction ? undefined : { bonus: true };
    expect((await t.beast())?.turn).toEqual(expired);
    const turnFirst = order === "turn";
    await t.reverse(turnFirst ? turn : cast, turnFirst);
    expect((await t.beast())?.turn).toEqual(turnFirst ? paid : undefined);
    await t.reverse(turnFirst ? cast : turn, !turnFirst);
    const refunded = await t.app.read();
    expect(refunded.play.primalBeast?.turn).toBeUndefined();
    expect(refunded.play.spent[slot] ?? 0).toBe(0);
    expect(refunded.vitals.currentHp).toBe(5);
    await t.refused(() => t.act({ type: "share", stamp: t.stamp, castAt: paid.spell!.at, selfWithin30: true }));
    await t.reverse(cast);
    expect((await t.beast())?.turn).toEqual(paid);
    await t.reverse(turn, true);
    const redone = await t.app.read();
    expect(redone.play.primalBeast?.turn).toEqual(expired);
    expect(redone.play.spent[slot]).toBe(1);
    expect(redone.vitals.currentHp).toBe(reaction ? 5 : 12);
    expect((await t.stored()).entityStates[0].reactionUsed).toBe(reaction);
    await t.group(cast, "rewind");
    expect((await t.beast())?.turn).toBeUndefined();
    await t.group(cast, "redo");
    expect((await t.beast())?.turn).toEqual(expired);
  });

  test("unused offer expiry preserves a private replacement through undo, rewind and redo", async () => {
    const t = await caster();
    expect(await t.send([await t.reviewedHeal("word")])).toEqual(ok);
    const cast = (await t.history())[0].operationId;
    await t.app.command({ ...await t.free("Fire Bolt"), payment: { kind: "atWill" } }).expect(200);
    const spell = (await t.beast())!.turn!.spell;
    expect(spell?.name).toBe("Fire Bolt");
    await t.advance();
    const turn = (await t.history(true))[0].operationId;
    await t.reverse(cast);
    await t.reverse(turn, true);
    expect((await t.beast())?.turn).toEqual({ action: "spell", spell });
    await t.reverse(cast);
    expect((await t.beast())?.turn).toEqual({ bonus: true, action: "spell", spell });
    await t.reverse(turn, true);
    expect((await t.beast())?.turn).toEqual({ bonus: true, action: "spell" });
    await t.group(cast, "rewind");
    expect((await t.beast())?.turn).toEqual({ action: "spell", spell });
    await t.group(cast, "redo");
    expect((await t.beast())?.turn).toEqual({ bonus: true, action: "spell" });
  });

  test("a private cast after expiry stays in place through rewind and redo", async () => {
    const t = await caster();
    expect(await t.send([await t.reviewedHeal("word")])).toEqual(ok);
    const cast = (await t.history())[0].operationId;
    await t.advance();
    await t.app.command(await t.paying(2, "Shield")).expect(200);
    const spell = (await t.beast())!.turn!.spell;
    expect(spell?.name).toBe("Shield");
    for (const kind of ["rewind", "redo"] as const) {
      await t.group(cast, kind);
      const sheet = await t.app.read();
      expect(sheet.play.primalBeast?.turn).toEqual({ spell, ...(kind === "redo" && { bonus: true }) });
      expect(sheet.play.spent[slot] ?? 0).toBe(kind === "redo" ? 1 : 0);
      expect(sheet.play.spent[secondSlot]).toBe(1);
    }
  });

  test("unused offer expiry and the next Ranger turn differ when the Bonus Action refreshes", async () => {
    const t = await caster();
    expect(await t.send([await t.reviewedHeal("word")])).toEqual(ok);
    const cast = (await t.history())[0].operationId;
    for (let turn = 0; turn < 3; turn++) await t.advance();
    expect((await t.beast())?.turn).toBeUndefined();
    expect(await t.correction(cast)).toMatchObject({ ok: false, reason: "dependency" });
  });

  test("an independent wound differs from the zero HP needed to act without an order", async () => {
    const t = await caster();
    await t.board.send({ type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
    const anchor = (await t.history(true))[0].operationId;
    expect(await t.act({ type: "order", order: "help", cost: "free", stamp: t.stamp })).toEqual(ok);
    expect(await t.correction(anchor, true)).toMatchObject({ ok: false, reason: "dependency" });
  });

  test("sharing depends on the exact reviewed cast through a grouped correction", async () => {
    const t = await caster();
    expect(await t.send([await t.reviewedHeal("word")])).toEqual(ok);
    const anchor = (await t.history())[0].operationId;
    const spell = (await t.beast())!.turn!.spell!;
    expect(await t.act({ type: "share", stamp: t.stamp, castAt: spell.at, selfWithin30: true })).toEqual(ok);
    await t.advance();
    const turn = (await t.history(true))[0].operationId;
    expect(await t.correction(anchor)).toMatchObject({ ok: false, reason: "dependency" });
    await t.group(anchor, "rewind");
    expect((await t.beast())?.turn).toBeUndefined();
    await t.group(anchor, "redo");
    expect((await t.beast())?.turn).toEqual({ bonus: true });
    await t.reverse(turn, true);
    expect((await t.beast())?.turn).toEqual({ bonus: true, spell: { ...spell, shared: true } });
  });

  test("a nonfatal wound can be undone through a mark but a heal depends on the wound", async () => {
    const t = await caster();
    const wound = { type: "damage", values: { targetId: 0, source: { kind: "combatant", instanceId: t.goblin }, amount: 2 } } as const;
    await t.board.send(wound);
    const anchor = (await t.history(true))[0].operationId;
    expect(await t.cast(await t.free())).toEqual(ok);
    await t.reverse(anchor, true);
    expect((await t.app.read()).vitals.currentHp).toBe(5);
    expect(await t.marks()).toHaveLength(1);
    expect((await t.beast())?.turn).toEqual({ bonus: true });
    await t.correct();
    await t.reverse(anchor, true);
    expect(await t.send([await t.reviewedHeal("cure")])).toEqual(ok);
    expect(await t.correction(anchor, true)).toMatchObject({ ok: false, reason: "dependency" });
  });

  test("redo of a mark preserves an independent change in temporary HP", async () => {
    const t = await caster();
    expect(await t.cast(await t.free())).toEqual(ok);
    const anchor = (await t.history())[0].operationId;
    await t.correct();
    await t.board.send({ type: "setTempHp", values: { targetId: 0, tempHp: 3 } });
    await t.reverse(anchor);
    expect((await t.app.read()).vitals.tempHp).toBe(3);
    expect(await t.marks()).toHaveLength(1);
  });

  test("redo of a reaction preserves a later wound that did not depend on it", async () => {
    const t = await caster();
    expect(await t.shield(slot)).toEqual(ok);
    const anchor = (await t.history())[0].operationId;
    await t.correct();
    await t.board.send({ type: "damage", values: { targetId: 0, amount: 2 } });
    await t.reverse(anchor);
    const sheet = await t.app.read();
    expect(sheet.vitals.currentHp).toBe(3);
    expect(sheet.play.spent[slot]).toBe(1);
    expect(sheet.play.primalBeast?.turn?.spell?.name).toBe("Shield");
  });

  test("a later exchanged attack on the board survives undoing and redoing the mark", async () => {
    const t = await caster();
    expect(await t.cast(await t.free())).toEqual(ok);
    const anchor = (await t.history())[0].operationId;
    expect(await t.act(t.exchange)).toEqual(ok);
    const order = { attacks: 1, order: "strike", cost: "attack" };
    for (const redo of [false, true]) {
      await t.reverse(anchor);
      expect((await t.beast())?.turn).toEqual({ ...order, ...(redo && { bonus: true }) });
      expect(await t.marks()).toHaveLength(redo ? 1 : 0);
      expect(spent(await t.app.read())).toEqual(redo ? [["Favored Enemy", 1]] : []);
    }
  });

  test("redo cannot restore an exchanged attack over a new Magic action", async () => {
    const t = await caster();
    expect(await t.act(t.exchange)).toEqual(ok);
    await t.correct();
    const redo = (await t.history()).find(row => row.reversal === null)!.correction;
    if (!redo?.ok) throw new Error(JSON.stringify(redo));
    await t.app.command(await t.paying(1, "Cure Wounds")).expect(200);
    await t.refused(() => t.send([{ type: "history", values: redo.preview }], redo.preview.version));
    expect((await t.history()).find(row => row.reversal === null)?.correction).toMatchObject({ ok: false });
  });

  test.each(["bonus", "attack"] as const)("an order paid by %s reverses independently of a later spell", async cost => {
    const t = await caster();
    expect(await t.act(cost === "bonus" ? t.order : t.exchange)).toEqual(ok);
    await t.app.command(await t.paying(1, cost === "bonus" ? "Cure Wounds" : "Healing Word")).expect(200);
    const turn = (await t.beast())!.turn!;
    await t.correct();
    expect((await t.beast())?.turn).toEqual({ spell: turn.spell, ...(cost === "bonus" ? { action: "spell" } : { bonus: true }) });
    await t.correct();
    expect((await t.beast())?.turn).toEqual(turn);
    expect((await t.app.read()).play.spent[slot]).toBe(1);
  });
});

describe.skipIf(!existsSync(pinnedData))("a bound revised Beast Master", () => {
  test.each([3, 7])("at %i a bonus maneuver requires Training and a bonus order", async level => {
    const t = await master(level);
    const { stamp } = t;
    await t.refused(() => t.act({ ...t.order, cost: "attack" }));
    await t.refused(() => t.act({ type: "order", order: "help", stamp, cost: "attack" }));
    await t.refused(() => t.act({ type: "order", order: "strike", stamp, cost: "free" }));
    await t.refused(() => t.act({ ...t.order, stamp: stamp + 1 }));
    if (level === 3) await t.refused(() => t.act(t.order));
    expect(await t.act(level === 3 ? { type: "order", order: "strike", cost: "attack", stamp } : t.order)).toEqual(ok);
    expect((await t.beast())?.turn).toEqual(level === 3 ? { order: "strike", cost: "attack", attacks: 1 }
      : { order: "strike", cost: "bonus", maneuver: "help", bonus: true });
    if (level === 3) await t.refused(() => t.act({ type: "attack", stamp }));
  });

  test.each([[11, "1d6"], [20, "1d10"]] as const)("at %i the first hit on this caster’s quarry adds %s once per turn", async (level, die) => {
    const t = await master(level);
    const { stamp } = t;
    expect(await t.cast(await t.free())).toEqual(ok);
    await t.refused(() => t.act(t.order));
    const [mark] = await t.marks();
    const hit = { type: "markedHit", applicationId: mark.id, quarryId: t.goblin, stamp } as const;
    await t.refused(() => t.act({ ...hit, quarryId: t.ogre }));
    expect(await t.act({ type: "order", order: "strike", cost: "attack", stamp })).toEqual(ok);
    expect(await t.act({ type: "attack", stamp })).toEqual(ok);
    await t.refused(() => t.act({ type: "attack", stamp }));
    expect(await t.act(hit)).toEqual(ok);
    expect((await t.beast())?.turn).toMatchObject({ markedHit: die, attacks: 2, bonus: true });
    await t.refused(() => t.act(hit));
    await t.advance();
    await t.refused(() => t.act(t.order));
    expect(await t.act({ type: "reaction", stamp })).toEqual(ok);
    expect(await t.act(hit)).toEqual(ok);
    expect((await t.stored()).entityStates[0].reactionUsed).toBe(false);
    await t.refused(() => t.act({ type: "reaction", stamp }));
    await t.advance();
    await t.advance();
    expect((await t.beast())?.turn).toBeUndefined();
    await t.board.send({ type: "damage", values: { targetId: t.goblin, amount: 15 } });
    expect(await t.act(hit)).toEqual(ok);
    expect(await t.send([{ type: "moveMark", values: { targetId: 0, applicationId: mark.id, quarryId: t.ogre } }])).toEqual(ok);
    await t.refused(() => t.act({ ...hit, quarryId: t.ogre }));
    expect(spent(await t.app.read())).toEqual([["Favored Enemy", 1]]);
    await t.advance();
    await t.refused(() => t.act(hit));
    expect(await t.act({ ...hit, quarryId: t.ogre })).toEqual(ok);
  }, 60_000);

  test("a second Ranger on the same quarry cannot supply the rider", async () => {
    const t = await master();
    expect(await t.cast(await t.free())).toEqual(ok);
    const ally = await secondRanger(t);
    const command = { ...await t.free(), expected: (await ally.read()).revisions };
    expect(await t.send([{ type: "useMark", values: { targetId: ally.instanceId, command, quarryId: t.goblin } }])).toEqual(ok);
    const [own, other] = await t.marks();
    const hit = { type: "markedHit", stamp: t.stamp, applicationId: other.id, quarryId: t.goblin } as const;
    await t.refused(() => t.act(hit));
    expect(await t.act({ ...hit, applicationId: own.id })).toEqual(ok);
    expect(spent(await ally.read())).toEqual([["Favored Enemy", 1]]);
  }, 60_000);

  test("applying a reviewed heal at zero and undoing it leaves the companion’s own wounds alone", async () => {
    const t = await master();
    const { instanceId, templateId, read } = await secondRanger(t);
    await t.board.send({ type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
    await t.hp(4);
    const healer = await read();
    const spell = healer.calculated.spells.find(row => row.id === "cure")!;
    const intent = sheetIntent(healer, { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id },
      { kind: "slot", poolId: "slot:1", marked: false }, { kind: "heal", total: 7 });
    const { runId } = (await asToken(t.app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history`), t.app.gm.token).query({ mine: 0 }).expect(200)).body as EncounterHistory;
    const [{ controllerRevision }] = await getCombatProfiles([templateId]);
    expect(await t.send([{ type: "useAction", values: { useId: crypto.randomUUID(), controllerRevision,
      intent: { ...intent, actor: { instanceId, templateId }, turn: turnToken(rosterState(await t.stored()), runId!)!,
        targets: [{ instanceId: 0, templateId: t.app.id }] } } }], undefined, true)).toEqual(ok);
    expect((await t.app.read()).vitals.currentHp).toBe(7);
    expect((await t.beast())?.hp).toBe(56);
    await t.hp(2);
    await t.correct(true);
    expect((await t.app.read()).vitals.currentHp).toBe(0);
    expect((await t.beast())?.hp).toBe(54);
  }, 60_000);

  test("moving before the first hit changes the quarry and spends the bonus until undone", async () => {
    const t = await master();
    expect(await t.cast(await t.free())).toEqual(ok);
    await t.board.send({ type: "damage", values: { targetId: t.goblin, amount: 15 } });
    for (let i = 0; i < 3; i++) await t.advance();
    const [{ id: applicationId }] = await t.marks();
    const move = () => t.send([{ type: "moveMark", values: { targetId: 0, applicationId, quarryId: t.ogre } }]);
    expect(await move()).toEqual(ok);
    await t.refused(() => t.act(t.order));
    await t.correct();
    expect((await t.beast())?.turn).toBeUndefined();
    expect((await t.marks())[0].recipients[0].instanceId).toBe(t.goblin);
    await t.correct();
    expect(await t.act({ type: "markedHit", stamp: t.stamp, applicationId, quarryId: t.ogre })).toEqual(ok);
    expect((await t.beast())?.turn).toMatchObject({ bonus: true, markedHit: "1d6" });
    expect(spent(await t.app.read())).toEqual([["Favored Enemy", 1]]);
  }, 60_000);

  test("a recast changes which hit qualifies but never earns a second hit on the same turn", async () => {
    const t = await master();
    const recast = async (target: number) => {
      expect(await t.cast(await t.free(), target)).toEqual(ok);
      return { type: "markedHit", stamp: t.stamp, applicationId: (await t.marks())[0].id, quarryId: target } as const;
    };
    const first = await recast(t.goblin);
    for (let i = 0; i < 3; i++) await t.advance();
    expect(await t.act(first)).toEqual(ok);
    const next = await recast(t.ogre);
    await t.refused(() => t.act(next));
    for (let i = 0; i < 3; i++) await t.advance();
    const latest = await recast(t.goblin);
    await t.refused(() => t.act(first));
    await t.refused(() => t.act(next));
    expect(await t.act(latest)).toEqual(ok);
    expect(spent(await t.app.read())).toEqual([["Favored Enemy", 3]]);
  }, 60_000);

  test("a missed order defaults to Dodge and extra and grouped turns each get one fresh action", async () => {
    const t = await master();
    const roster = async (command: object) =>
      t.board.send({ type: "roster", values: { expectedVersion: (await t.stored()).version, command } } as DnD5eEncounterEvent);
    await roster({ type: "addTurn", instanceId: 0, initiative: null });
    await t.advance();
    await t.refused(() => t.act(t.order));
    await t.advance();
    await t.advance();
    expect((await t.stored()).currentRound).toBe(1);
    expect(await t.act({ type: "order", order: "dodge", cost: "free", stamp: t.stamp })).toEqual(ok);
    expect((await t.beast())?.turn).toEqual({ order: "dodge", cost: "free" });
    await t.refused(() => t.act(t.order));
    for (let turn = 0; turn < 3; turn++) await t.advance();
    await roster({ type: "removeTurn", instanceId: 0 });
    await roster({ type: "group", memberIds: [0, t.goblin], name: "Hunters", rollerId: 0 });
    await t.advance();
    expect(await t.act(t.order)).toEqual(ok);
    await t.refused(() => t.act(t.order));
  }, 60_000);

  test("Share Spells needs this cast, costs no second slot and leaves no attacks after Magic", async () => {
    const t = await master(15);
    await t.app.hold({ id: "bless", name: "Bless", spellId: t.app.printing("Bless", "XPHB") });
    const cast = await t.paying(1, "Bless");
    await t.app.command(cast).expect(200);
    const spell = (await t.beast())?.turn?.spell;
    expect(spell?.name).toBe("Bless");
    const share = { type: "share", stamp: t.stamp, castAt: spell!.at, selfWithin30: true } as const;
    await t.refused(() => t.act({ ...share, castAt: spell!.at + 1 }));
    expect(await t.act(share)).toEqual(ok);
    await t.refused(() => t.act(share));
    await t.refused(() => t.act({ type: "attack", stamp: t.stamp }));
    expect((await t.app.read()).play.spent[slot]).toBe(1);
    await t.correct();
    expect((await t.beast())?.turn?.spell?.shared).toBeUndefined();
    expect((await t.app.read()).play.spent[slot]).toBe(1);
  }, 60_000);

  test("the controller’s order is private, survives a later wound and cannot be replayed by the former controller", async () => {
    const t = await master();
    const other = await createPlayer();
    await campaignService.addMember(t.app.campaign.id, other.user.id);
    const viewer = await scriptedEncounterClient(await t.connect("/encounter", other.token), t.encounterId, "other");
    const seen: EncounterOperation[] = [];
    viewer.socket.on("encounter:operation", (operation: EncounterOperation) => seen.push(operation));
    const opening = (await t.stored()).version;
    expect(await t.act(t.order)).toEqual(ok);
    await viewer.waitForVersion(opening + 1);
    expect(seen.map(row => row.appliedEvents)).toEqual([[]]);
    expect(JSON.stringify(seen)).not.toMatch(/primalBeast|order|stamp|maneuver|useBeast/);
    await t.refused(() => t.act({ ...t.order, cost: "free", order: "dodge", maneuver: undefined }));
    await t.refused(async () => t.cast(await t.free()));
    const history = () => asToken(t.app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history`), other.token).query({ mine: 0, undone: "show" }).expect(200);
    const anchor = (await t.history())[0].operationId;
    expect((await history()).text).not.toContain(anchor);
    await t.hp(4);
    await t.correct();
    expect(await t.beast()).toMatchObject({ hp: 56 });
    expect((await t.beast())?.turn).toBeUndefined();
    await t.correct();
    expect(await t.beast()).toMatchObject({ hp: 56, turn: { order: "strike", maneuver: "help" } });
    expect((await history()).text).not.toContain(anchor);
    const stale = await t.event({ type: "reaction", stamp: t.stamp });
    const undo = (await t.history()).find(row => row.operationId === anchor)!.correction;
    if (!undo?.ok) throw new Error(JSON.stringify(undo));
    await asToken(t.app.http.put(`/api/dnd5e/entities/${t.app.id}/controllers`), t.app.gm.token).send({ userIds: [other.user.id] }).expect(200);
    expect(await t.send([stale])).toMatchObject({ success: false });
    expect(await t.send([{ type: "history", values: undo.preview }])).toMatchObject({ success: false });
    expect(await t.send([stale], undefined, true)).toEqual(ok);
  }, 60_000);

  test("revival buys one return, waits ten rounds and survives a lost reply, Undo and Redo", async () => {
    const t = await master();
    await t.hp(99);
    await t.board.send(removeEntity(t.ogre));
    await t.board.send(removeEntity(t.goblin));
    const command = await t.event(t.revive);
    const { version, currentRound } = await t.stored();
    await t.app.command(command.values.command).expect(409);
    expect(await t.send([command], version)).toEqual(ok);
    const back = { type: "return", stamp: t.stamp, minutePassed: true } as const;
    await t.refused(() => t.send([command], version));
    await t.refused(() => t.send([command]));
    await t.refused(() => t.act(t.revive));
    await t.refused(() => t.act(back));
    expect(await t.beast()).toMatchObject({ hp: 0, returning: true, returnRound: currentRound + 10, turn: { action: "magic" } });
    await t.correct();
    expect((await t.beast())?.returning).toBeUndefined();
    expect(spent(await t.app.read())).toEqual([]);
    await t.correct();
    const paid = spent(await t.app.read());
    expect(paid).toHaveLength(1);
    for (let turn = 0; turn < 9; turn++) await t.advance();
    await t.refused(() => t.act(back));
    await t.advance();
    expect(await t.act(back)).toEqual(ok);
    expect(await t.beast()).toMatchObject({ stamp: t.stamp, hp: 60 });
    await t.refused(() => t.act(back));
    await t.correct();
    expect((await t.beast())?.returning).toBe(true);
    await t.correct();
    expect((await t.beast())?.hp).toBe(60);
    expect(spent(await t.app.read())).toEqual(paid);
    await t.hp(1);
    expect((await t.history()).find(row => row.reversal === null)?.correction).toMatchObject({ ok: false, reason: "resource" });
  }, 60_000);

  test.each([false, true])("Rewind and Redo keep a revival paired to its own slot, later independent spend %s", async later => {
    const t = await master();
    await t.hp(99);
    expect(await t.act(t.revive)).toEqual(ok);
    const anchor = (await t.history(true))[0].operationId;
    if (later) {
      await t.app.command({ kind: "spendPool", amount: 1, poolId: slot, expected: (await t.app.read()).revisions }).expect(200);
    }
    expect((await t.history())[0].correction).toMatchObject({ ok: !later });
    await t.board.send({ type: "damage", values: { targetId: t.ogre, amount: 1 } });
    for (const kind of ["rewind", "redo"] as const) {
      expect((await t.group(anchor, kind))?.map(row => row.poolId) ?? []).toEqual(later ? [slot] : []);
      const sheet = await t.app.read();
      expect(!!sheet.play.primalBeast?.returning).toBe(later || kind === "redo");
      expect(sheet.play.primalBeast?.turn?.action).toBe(later || kind === "redo" ? "magic" : undefined);
      expect(sheet.play.spent[slot] ?? 0).toBe(later ? 2 : kind === "redo" ? 1 : 0);
    }
  }, 60_000);

  test.each([true, false])("only unexpired Dead removes the companion at End · expired %s", async expired => {
    const t = await master();
    await savedDeath(t, expired);
    await t.finish("endCombat");
    expect((await t.beast())?.stamp).toBe(expired ? t.stamp : undefined);
  });

  test.each(["endCombat", "resetEncounter"] as const)("%s keeps the private wound and paid slot, and clears live timing", async ending => {
    const t = await master();
    await t.hp(99);
    expect(await t.act(t.revive)).toEqual(ok);
    const old = await t.event(t.revive);
    const original = (await t.app.read()).vitals.currentHp;
    await t.board.send({ type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
    await t.finish(ending);
    const sheet = await t.app.read();
    expect(sheet.play.primalBeast).toMatchObject({ stamp: t.stamp, hp: 0, returning: true });
    expect(sheet.play.primalBeast?.turn).toBeUndefined();
    expect(sheet.play.primalBeast?.returnRound).toBeUndefined();
    expect(sheet.play.spent[slot]).toBe(1);
    expect(sheet.vitals.currentHp).toBe(ending === "endCombat" ? 0 : original);
    expect(await t.send([old])).toMatchObject({ success: false });
  }, 60_000);

  test.each(["endCombat", "resetEncounter"] as const)("a Ranger can recover from zero but death ends the beast until Undo or Reset · %s", async ending => {
    const t = await master();
    await t.hp(4);
    await t.board.send({ type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
    await t.refused(() => t.act(t.order));
    expect(await t.act({ type: "order", order: "help", cost: "free", stamp: t.stamp })).toEqual(ok);
    await t.board.send({ type: "setDeathSaves", values: { targetId: 0, failures: 3, successes: 0 } });
    expect(await t.beast()).toBeUndefined();
    await t.correct(true);
    expect(await t.beast()).toMatchObject({ hp: 56, turn: { order: "help" } });
    await t.correct(true);
    expect(await t.beast()).toBeUndefined();
    await t.board.send({ type: "setDeathSaves", values: { targetId: 0, failures: 0, successes: 0 } });
    await t.board.send({ type: "setCurrentHp", values: { targetId: 0, hp: 5 } });
    expect(await t.beast()).toBeUndefined();
    await t.finish(ending);
    const sheet = await t.app.read();
    expect(sheet.play.primalBeast?.stamp).toBe(ending === "resetEncounter" ? t.stamp : undefined);
    expect(sheet.play.primalBeast?.hp).toBe(ending === "resetEncounter" ? 56 : undefined);
    expect(sheet.play.beastOnReset).toBeUndefined();
  }, 60_000);
});
