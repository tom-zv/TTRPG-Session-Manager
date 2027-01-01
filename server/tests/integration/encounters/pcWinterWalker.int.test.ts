import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import type { EncounterHistory, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { WinterCasting } from "shared/DTO/pcSheets/winterWalker.js";
import { defensesNow } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";
import { offeredUses } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { castOf, printedSpell, useEvent } from "../../support/useIntent.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import campaignService from "src/api/campaigns/campaignService.js";
import { encounterRequest } from "../../fixtures/encounters.js";
import { emitWithAck } from "../../support/socket.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import { createPlayer } from "../../support/factories.js";
import { asToken } from "../../support/http.js";
import { applied, hunt, mark, pool, rebuild, slot, spent, type Cast } from "../../support/markedHunt.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";

const HAUNT = "Frozen Haunt";
type Hunt = Awaited<ReturnType<typeof hunt>>;

const winterHunt = (level = 17, second = false) => hunt({ winter: true, level, second });
const withRoll = (command: Cast, roll = 6, more: Partial<WinterCasting> = {}): Cast => ({ ...command, winter: { roll, ...more } });
const answer = (choice: "keep" | "replace", over: number) => ({ choice, over });
const haunt = async (app: Hunt) => pool(await app.read(), HAUNT).id;

/** What a cast can change, on the board and on the sheet. */
async function table(app: Hunt) {
  const t = await app.table();
  const tempHp = async () => (await t.stored()).entityStates[0].tempHp ?? 0;
  const gm = (event: object) => t.board.send(event as DnD5eEncounterEvent);
  const names = async () => (await t.marks()).map(row => row.snapshot.name);
  const now = async () => ({ tempHp: await tempHp(), marks: await t.marks(), spent: spent(await app.read()) });
  const copy = async (id: string, rank = 1): Promise<Cast> => {
    const { calculated, revisions } = await app.read();
    const spell = calculated.spells.find(row => row.id === id)!;
    return { kind: "cast", sourceId: spell.sourceId, spellId: spell.id, payment: slot(rank), expected: revisions };
  };
  return { ...t, tempHp, gm, names, now, copy };
}

describe.skipIf(!existsSync(pinnedData))("a Winter Walker casts Hunter's Mark", () => {
  test("on the sheet, each cast grants d10 + Ranger level once and asks before it replaces temporary HP", async () => {
    const app = await winterHunt(5);
    // Another class raises the character's level, and not this benefit.
    await rebuild(app.id, build => { build.classes.push({ id: "fighter" as never, origin: { name: "Fighter", choices: [] }, level: 3, hitDie: 10 } as never); });
    const t = await app.read();
    const { sourceId, id: spellId } = t.calculated.spells.find(row => row.name === mark)!;
    const free = async (change: object = {}) => ({ kind: "cast", sourceId, spellId, expected: (await app.read()).revisions,
      payment: { kind: "freeUse", poolId: pool(t, "Favored Enemy").id }, ...change });
    const refused = async (change: object, status = 400) => {
      const before = await app.read();
      await app.command(await free(change)).expect(status);
      expect(await app.read()).toEqual(before);
    };
    for (const winter of [undefined, { roll: 0 }, { roll: 11 }, { roll: 2.5 }, { roll: 4, tempHp: "replace" }, { roll: 4, tempHp: answer("keep", 0) }]) await refused({ winter });
    await refused({ winter: { roll: 4, tempHp: answer("replace", 3) } }, 409);
    await refused({ winter: { roll: 4, haunt: "slot:1" } }, 409);
    await app.command(await free({ winter: { roll: 4 } })).expect(200);
    const held = await app.read();
    expect([held.vitals.tempHp, spent(held)]).toEqual([9, [["Favored Enemy", 1]]]);
    await refused({ winter: { roll: 10 } }, 409);
    await refused({ winter: { roll: 10, tempHp: answer("keep", 8) } }, 409);
    await refused({ winter: { roll: 10, tempHp: answer("keep", 9) }, expected: t.revisions }, 409);
    await app.command(await free({ winter: { roll: 10, tempHp: answer("keep", 9) } })).expect(200);
    expect((await app.read()).vitals.tempHp).toBe(9);
    // A new grant may be lower. The player decides.
    await app.command(await free({ winter: { roll: 1, tempHp: answer("replace", 9) }, payment: slot(1) })).expect(200);
    const sheet = await app.read();
    expect([sheet.vitals.tempHp, spent(sheet)]).toEqual([6, [["Favored Enemy", 2], ["Level 1 spell slots", 1]]]);
  });

  test("on the board, the mark, the temporary HP and the payment are one operation that a repeat cannot run again", async () => {
    const app = await winterHunt();
    const t = await table(app);
    const free = await t.free();
    await t.refused(() => t.cast(free), "Invalid command");
    await t.refused(() => t.cast(withRoll(free, 6, { tempHp: answer("keep", 5) })), "Your temporary HP changed");
    const { version } = await t.stored();
    expect(await t.cast(withRoll(free), t.goblin, {}, version)).toEqual({ success: true });
    expect((await t.stored()).version).toBe(version + 1);
    expect(await t.now()).toMatchObject({ tempHp: 23, marks: [applied(t.goblin)], spent: [["Favored Enemy", 1]] });
    expect((await t.marks())[0].snapshot.reminders).toMatchObject([{ text: expect.stringContaining("can't take the Disengage action") as string }]);
    await t.refused(() => t.cast(withRoll(free, 6, { tempHp: answer("replace", 23) })));
    const next = await t.paying(3);
    await t.refused(() => t.cast(withRoll(next)), "Your temporary HP changed");
    expect(await t.cast(withRoll(next, 10, { tempHp: answer("keep", 23) }), t.ogre)).toEqual({ success: true });
    expect(await t.now()).toMatchObject({ tempHp: 23, marks: [applied(t.ogre, 480)] });
    expect(await t.cast(withRoll(await t.paying(3), 1, { tempHp: answer("replace", 23) }))).toEqual({ success: true });
    expect(await t.now()).toMatchObject({ tempHp: 18, marks: [applied(t.goblin, 480)], spent: [["Favored Enemy", 1], ["Level 3 spell slots", 2]] });
  });

  test("a player can adopt an awarded but hidden Frozen Haunt without gaining catalog access", async () => {
    const app = await winterHunt();
    const t = await table(app);
    const id = (await app.read()).build.features.find(row => row.name === HAUNT)!.source.catalogId!;
    await app.hide(id);
    const sheet = await app.read();
    expect(sheet.featureCatalog?.[id]).toBeUndefined();
    expect(sheet.winterWalker?.haunt).toBe(await haunt(app));
    expect(await t.cast(withRoll(await t.free(), 6, { haunt: sheet.winterWalker!.haunt }))).toEqual({ success: true });
    expect(await t.names()).toEqual([mark, HAUNT]);
    expect((await app.read()).featureCatalog?.[id]).toBeUndefined();
  });

  test("the cast alone starts Frozen Haunt and its two damage moments spend nothing more", async () => {
    const app = await winterHunt();
    const t = await table(app);
    const sheet = await app.read();
    expect(offeredUses(sheet).map(row => row.use.key)).not.toContain("frozen-haunt");
    const command = withRoll(await t.free(), 6, { haunt: await haunt(app) });
    const { version } = await t.stored();
    const request = encounterRequest([{ type: "useCast", values: { targetId: 0, command, quarryId: t.goblin, spends: await t.takes() } }],
      { encounterId: t.encounterId, baseVersion: version });
    const send = () => emitWithAck(t.owner.socket, "encounter:request", request);
    expect(await send()).toEqual({ success: true });
    const applied = await t.now();
    expect(await send()).toEqual({ success: true }); // Lost reply, identical operation.
    expect(await t.now()).toEqual(applied);
    expect((await t.stored()).version).toBe(version + 1);
    await t.refused(() => t.cast(command, t.goblin, {}, version));
    const [quarry, form] = await t.marks();
    expect(form).toMatchObject({ boundTo: quarry.id, active: { owner: { kind: "feature", key: "frozen-haunt" } } });
    const defenses = defensesNow(sheet.calculated.defenses, await t.effects(), 0);
    expect(defenses.immune.map(row => row.value)).toContain("cold");
    expect(defenses.conditionImmune.map(row => row.value)).toEqual(expect.arrayContaining(["grappled", "prone", "restrained"]));
    const ogre = async () => (await t.stored()).entityStates.find(row => row.instanceId === t.ogre)!;
    const target = { instanceId: t.ogre, templateId: (await ogre()).templateId };
    for (const moment of ["trigger", "casterTurnStart"] as const) {
      const event = await useEvent(t.encounterId, { instanceId: 0, templateId: app.id }, {
        source: { kind: "laterStep", applicationId: form.id, moment }, payment: { kind: "none" },
        rows: [{ step: 1, target }], totals: [{ step: 1, result: 0, amount: 3 }],
      }, { defenses: [{ step: 1, facts: { targetId: target.instanceId, status: "known", defenses: [] } }] });
      const hp = (await ogre()).currentHp!;
      expect(await t.send([event], undefined, true)).toEqual({ success: true });
      expect((await ogre()).currentHp).toBe(hp - 3);
      expect(await t.now()).toEqual({ tempHp: 23, marks: [quarry, form], spent: [["Favored Enemy", 1], [HAUNT, 1]] });
    }
  });

  test("a reviewed hit takes the temporary HP first, and each Undo and Redo returns exactly its own part", async () => {
    const app = await winterHunt();
    const t = await table(app);
    const before = await t.now();
    expect(await t.cast(withRoll(await t.free(), 6, { haunt: await haunt(app) }))).toEqual({ success: true });
    const cast = await t.now();
    const operation = (await t.history(true))[0].operationId;
    expect(cast).toMatchObject({ tempHp: 23, spent: [["Favored Enemy", 1], [HAUNT, 1]] });
    await t.correct();
    expect(await t.now()).toEqual(before);
    await t.correct();
    expect(await t.now()).toEqual(cast);
    const draft = (await asToken(app.http.get(`/api/dnd5e/encounters/${t.encounterId}/damage-preview`), app.gm.token)
      .query({ campaignId: app.campaign.id, sourceId: t.goblin, targetIds: "0" }).expect(200)).body as DamagePreview;
    const [{ recipient, facts }] = draft.recipients;
    if (!draft.source || facts.status !== "known") throw new Error("Expected known defenses");
    expect(facts.defenses).toContainEqual(expect.objectContaining({ kind: "immunity", damageType: "cold" }));
    const values: DamageRequest = { encounterId: t.encounterId, runId: draft.runId, source: draft.source, mode: "resolved", amount: 25, expression: "25",
      actionSource: { kind: "combatant", instanceId: t.goblin }, recipients: [{ recipient, facts, share: "full" }] };
    const { currentHp } = (await t.stored()).entityStates[0];
    expect(await t.send([{ type: "reviewDamage", values }], draft.version, true)).toEqual({ success: true });
    expect((await t.stored()).entityStates[0]).toMatchObject({ currentHp: currentHp! - 2, tempHp: 0 });
    // Taking the cast back would now take back temporary HP that has been spent.
    expect((await t.history(true)).find(row => row.operationId === operation)?.correction).toMatchObject({ ok: false });
    await t.correct(true);
    expect((await t.stored()).entityStates[0]).toMatchObject({ currentHp, tempHp: 23 });
  });

  test("a quarry off the board brings the temporary HP there with the payment, and keeping the old ones leaves them", async () => {
    const app = await winterHunt();
    const t = await table(app);
    const off = async (more: Partial<WinterCasting> = {}, roll = 6): Promise<Cast> => ({ ...withRoll(await t.paying(1), roll, more), noQuarry: true });
    const direct = await off();
    await app.command(direct).expect(409); // The board alone can write its temporary HP.
    // A concentration that is no mark stays for the table to end, as with any other cast.
    await t.gm({ type: "effect", values: { type: "apply", source: 0, preset: { name: "Bane", concentration: true }, targets: [{ instanceId: t.ogre }] } });
    expect(await t.cast(direct, null, { replaces: undefined })).toEqual({ success: true });
    expect([await t.tempHp(), await t.names(), spent(await app.read())]).toEqual([23, ["Bane"], [["Level 1 spell slots", 1]]]);
    await t.correct();
    expect([await t.tempHp(), spent(await app.read())]).toEqual([0, []]);
    await t.correct();
    expect(await t.cast(await off({ tempHp: answer("keep", 23) }), null, { replaces: undefined })).toEqual({ success: true });
    expect([await t.tempHp(), spent(await app.read())]).toEqual([23, [["Level 1 spell slots", 2]]]);
    // With a mark of their own on the board, that one ends in the same operation.
    expect(await t.cast(withRoll(await t.free(), 6, { tempHp: answer("keep", 23) }))).toEqual({ success: true });
    await t.refused(async () => t.cast(await off({ tempHp: answer("replace", 23) }), null, { replaces: undefined }), "Concentration changed");
    expect(await t.cast(await off({ tempHp: answer("replace", 23) }, 1), null)).toEqual({ success: true });
    expect(await t.now()).toMatchObject({ tempHp: 18, marks: [] });
    // The form is paid for, and nothing on the board could end it.
    expect(await t.cast(await off({ tempHp: answer("replace", 18), haunt: await haunt(app) }, 2), null)).toEqual({ success: true });
    expect(await t.now()).toMatchObject({ tempHp: 19, marks: [] });
    expect(pool(await app.read(), HAUNT).spent).toBe(1);
  });

  test("any official copy counts from any source, also when hidden. A namesake, another spell and a lost subclass do not", async () => {
    const app = await winterHunt();
    const homebrew = await app.createSpell(mark, false, 1, false, "IRONVALE", ["Ranger"]);
    await app.hold({ id: "older", name: "My quarry", spellId: app.printing(mark, "PHB") }, { id: "namesake", name: mark, spellId: homebrew },
      { id: "bless", name: "Bless", source: "XPHB", spellId: app.printing("Bless", "XPHB") });
    // A copy that no class gives.
    await rebuild(app.id, build => { build.spellSources.push({ id: "gift" as never, origin: { name: "Gift", choices: [] }, ability: "cha", spells: [
      { id: "gift" as never, name: mark, spellId: app.printing(mark, "XPHB"), level: 1, availability: "alwaysPrepared", withSlot: true }] } as never); });
    await asToken(app.http.put(`/api/dnd5e/spells/${app.printing(mark, "PHB")}/visibility?campaignId=${app.campaign.id}`), app.gm.token)
      .send({ scope: "campaign", hidden: true }).expect(200);
    const t = await table(app);
    for (const id of ["older", "gift"]) {
      expect(await t.cast(withRoll(await t.copy(id), 6, await t.tempHp() ? { tempHp: answer("replace", await t.tempHp()) } : {}))).toEqual({ success: true });
      expect(await t.tempHp()).toBe(23);
      await t.gm({ type: "setTempHp", values: { targetId: 0, tempHp: 0, correction: true } });
    }
    await t.gm({ type: "effect", values: { type: "endConcentration", instanceId: 0 } });
    for (const id of ["namesake", "bless"]) {
      const command = await t.copy(id, 2);
      const before = await app.read();
      expect((await app.command(withRoll(command)).expect(409)).body).toMatchObject({ reason: "eligibility" });
      expect(await app.read()).toEqual(before);
      await app.command(command).expect(200);
    }
    expect(await t.tempHp()).toBe(0);
    await rebuild(app.id, build => { delete build.classes[0].subclass; });
    expect((await app.read()).winterWalker).toBeUndefined();
    await t.refused(async () => t.cast(withRoll(await t.free())));
    expect(await t.cast(await t.free())).toEqual({ success: true });
    expect(await t.now()).toMatchObject({ tempHp: 0, marks: [applied(t.goblin)] });
  });

  test("an answer about other temporary HP than the character now has is refused with both payments unspent", async () => {
    const app = await winterHunt();
    const t = await table(app);
    await t.gm({ type: "setTempHp", values: { targetId: 0, tempHp: 23, correction: true } });
    const own = await haunt(app);
    const { goblin } = t;
    for (const choice of ["keep", "replace"] as const) {
      const command = withRoll(await t.paying(4), 1, { tempHp: answer(choice, 23), haunt: own });
      const off: Cast = { ...command, noQuarry: true };
      // A hit leaves some of it, and changes no revision of the sheet.
      await t.gm({ type: "damage", values: { targetId: 0, amount: 20 } });
      const before = await t.now();
      expect(before.tempHp).toBe(3);
      const { revisions } = await app.read();
      expect(command.expected).toMatchObject({ play: revisions.play, build: revisions.build });
      const { body } = await app.command(off).expect(409);
      expect(body).toMatchObject({ message: expect.stringMatching(/temporary HP/i) as string });
      await t.refused(() => t.cast(command, goblin), /temporary HP/i);
      await t.refused(() => t.cast(off, null), /temporary HP|changed/i);
      expect(await t.now()).toEqual(before);
      await t.gm({ type: "setTempHp", values: { targetId: 0, tempHp: 23, correction: true } });
    }
    expect(spent(await app.read())).toEqual([]);
    expect(await t.cast(withRoll(await t.paying(4), 1, { tempHp: answer("keep", 23), haunt: own }), goblin)).toEqual({ success: true });
    expect(spent(await app.read())).toEqual([["Frozen Haunt", 1], ["Level 4 spell slots", 1]]);
  });

  test("only a Ranger's own award sets the level: not a linked copy on a higher class, before or after it, nor one left behind", async () => {
    const app = await winterHunt(3);
    const { build } = await app.read();
    const [ranger] = build.classes;
    const rime = build.features.find(row => row.name === "Hunter's Rime")!;
    const { catalogId, name, book } = rime.source;
    const copy = (classId: string) => ({ ...rime, id: `copy-${classId}` as never, classId: classId as never, source: { catalogId, name, book } });
    const fighter = { ...ranger, id: "fighter" as never, level: 15, origin: { name: "Fighter", choices: [] }, spellcasting: undefined } as never;
    for (const first of [true, false]) {
      await rebuild(app.id, saved => {
        saved.classes = first ? [fighter, ranger] : [ranger, fighter];
        saved.features = first ? [copy("fighter"), ...build.features] : [...build.features, copy("fighter")];
      });
      expect((await app.read()).winterWalker?.level).toBe(3);
    }
    await rebuild(app.id, saved => { Object.assign(saved, structuredClone(build)); });
    // Added by hand on the right class, it does nothing while the award is there, and nothing once that is gone.
    const save = async (change: (saved: typeof build) => void) => {
      const sheet = await app.read();
      const next = structuredClone(sheet.build);
      change(next);
      await app.save({ build: next, expectedRevision: sheet.revisions.build }).expect(200);
      return app.read();
    };
    expect((await save(next => { next.features.unshift(copy(ranger.id)); })).winterWalker?.level).toBe(3);
    const left = await save(next => { next.features = next.features.filter(row => row.id !== rime.id); });
    expect(left.build.features.filter(row => row.name === "Hunter's Rime")).toHaveLength(1);
    expect(left.winterWalker).toBeUndefined();
  });

  test("a copy of Frozen Haunt before the real one hides no use, and a save from before awards were marked keeps working", async () => {
    const app = await winterHunt();
    const own = await haunt(app);
    const change = async (edit: (saved: Awaited<ReturnType<typeof app.read>>["build"]) => void) => {
      const sheet = await app.read();
      const next = structuredClone(sheet.build);
      edit(next);
      await app.save({ build: next, expectedRevision: sheet.revisions.build }).expect(200);
      return (await app.read()).winterWalker;
    };
    expect(await change(next => {
      const real = next.features.find(row => row.name === HAUNT)!;
      const { catalogId, name, book } = real.source;
      next.features.unshift({ ...real, id: "copy" as never, poolIds: [], source: { catalogId, name, book } });
    })).toMatchObject({ level: 17, haunt: own });
    await rebuild(app.id, saved => {
      saved.features = saved.features.filter(row => row.id !== "copy" as never);
      for (const { source } of saved.features) source.applied = source.applied?.filter(line => !line.startsWith("award."));
    });
    expect((await app.read()).winterWalker).toMatchObject({ level: 17, haunt: own });
    expect(await change(next => { next.story = { ...next.story, notes: "Later." }; })).toMatchObject({ level: 17, haunt: own });
  });

  test("a Warcraft Hunter's loan counts, and so does one that a Demon Hunter already held", async () => {
    const app = await hunt({ klass: "Hunter", level: 5, winter: true });
    expect((await app.read()).winterWalker?.level).toBe(5);
    const demon = await app.option("class", "Demon Hunter");
    await rebuild(app.id, saved => { Object.assign(saved.classes[0].origin, { catalogId: demon.id, name: demon.name }); });
    expect((await app.read()).winterWalker?.level).toBe(5);
    const t = await table(app);
    expect(await t.cast(withRoll(await t.paying(1)))).toEqual({ success: true });
    expect(await t.tempHp()).toBe(11);
  });

  test("a reviewed Use of another spell gives neither temporary HP nor a form", async () => {
    const app = await winterHunt();
    await app.hold(printedSpell("bless", "Bless", 1, app.printing("Bless", "XPHB")));
    const t = await table(app);
    const me = { instanceId: 0, templateId: app.id };
    expect(await t.send([await useEvent(t.encounterId, me, { ...await castOf(await app.read(), "bless", "slot:1"),
      rows: [{ step: 0, target: me }], effect: { kind: "own" } })])).toEqual({ success: true });
    expect([await t.tempHp(), await t.names(), spent(await app.read())]).toEqual([0, ["Bless"], [["Level 1 spell slots", 1]]]);
  });

  test("the first form is free. Later ones take a level 4+ slot of their own, and declining costs nothing", async () => {
    const app = await winterHunt();
    const t = await table(app);
    const own = await haunt(app);
    const cast = async (command: Cast, haunted?: string) =>
      t.cast(withRoll(command, 6, { ...await t.tempHp() ? { tempHp: answer("keep", await t.tempHp()) } : {}, ...(haunted && { haunt: haunted as never }) }));
    expect(await cast(await t.free())).toEqual({ success: true });
    expect([await t.names(), spent(await app.read())]).toEqual([[mark], [["Favored Enemy", 1]]]);
    await t.refused(async () => cast(await t.free(), "slot:4")); // The free use goes first.
    expect(await cast(await t.free(), own)).toEqual({ success: true });
    const [quarry, form] = await t.marks();
    expect([quarry, form]).toMatchObject([applied(t.goblin), { source: 0, recipients: [{ instanceId: 0 }], boundTo: quarry.id,
      snapshot: { name: HAUNT, concentration: false } }]);
    for (const poolId of [own, "slot:3", "slot:1", "slot:6"]) await t.refused(async () => cast(await t.free(), poolId));
    // The form's slot is apart from the slot of the cast, also at one rank.
    expect(await cast(await t.paying(4), "slot:4")).toEqual({ success: true });
    expect(spent(await app.read())).toEqual(expect.arrayContaining([["Favored Enemy", 2], [HAUNT, 1], ["Level 4 spell slots", 2]]));
    expect(await t.names()).toEqual([mark, HAUNT]);
    // One slot of level 5 cannot pay twice.
    await t.refused(async () => cast(await t.paying(5), "slot:5"));
    expect(await cast(await t.free(), "slot:5")).toEqual({ success: true });
    await t.refused(async () => cast(await t.free(), "slot:5"));
    expect(await cast(await t.free())).toEqual({ success: true });
    expect(await t.names()).toEqual([mark]); // The old form ended with the old casting.
  });

  test("a move grants nothing and keeps the form. It ends with that very spell", async () => {
    const app = await winterHunt();
    const t = await table(app);
    const start = async (more: Partial<WinterCasting>) => {
      expect(await t.cast(withRoll(await t.free(), 6, { ...await t.tempHp() ? { tempHp: answer("keep", await t.tempHp()) } : {}, ...more }))).toEqual({ success: true });
      return t.marks();
    };
    const [quarry, form] = await start({ haunt: await haunt(app) });
    await t.gm({ type: "setTempHp", values: { targetId: 0, tempHp: 3, correction: true } });
    await t.gm({ type: "damage", values: { targetId: t.goblin, amount: 50 } });
    const sheet = await app.read();
    expect(await t.send([{ type: "moveMark", values: { targetId: 0, applicationId: quarry.id, quarryId: t.ogre, spends: await t.takes() } }])).toEqual({ success: true });
    expect(await t.marks()).toMatchObject([{ id: quarry.id, clock: quarry.clock, recipients: [{ instanceId: t.ogre }] }, form]);
    expect(await t.tempHp()).toBe(3);
    expect((await app.read()).play).toEqual(sheet.play);
    await t.gm({ type: "effect", values: { type: "apply", source: t.ogre, preset: { name: "Chilled" }, targets: [{ instanceId: 0 }] } });
    // Losing concentration ends the form and nobody else's effect.
    await t.gm({ type: "effect", values: { type: "endConcentration", instanceId: 0 } });
    expect(await t.names()).toEqual(["Chilled"]);
    await start({ haunt: "slot:4" as never });
    await t.gm({ type: "damage", values: { targetId: 0, amount: 500 } });
    expect(await t.names()).not.toContain(HAUNT);
    expect(await t.names()).not.toContain(mark);
  });

  test("a Rewind and its Redo carry every part of the cast", async () => {
    const app = await winterHunt();
    const t = await table(app);
    const before = await t.now();
    expect(await t.cast(withRoll(await t.free(), 6, { haunt: await haunt(app) }))).toEqual({ success: true });
    const after = await t.now();
    const anchor = (await t.history(true))[0].operationId;
    await t.gm({ type: "damage", values: { targetId: t.ogre, amount: 1 } });
    for (const kind of ["rewind", "redo"] as const) {
      const review = (await asToken(app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${anchor}/rewind-preview`), app.gm.token)
        .query({ kind }).expect(200)).body as RewindPreview;
      if (!review.ok) throw new Error(JSON.stringify(review));
      expect(await t.send([{ type: "history", values: review.preview }], review.preview.version, true)).toEqual({ success: true });
      expect(await t.now()).toEqual(kind === "redo" ? after : before);
    }
  });

  test.each(["endCombat", "resetEncounter"] as const)("%s keeps the payments, and rests return the three uses only when long", async ending => {
    const app = await winterHunt();
    const t = await table(app);
    expect(await t.cast(withRoll(await t.free(), 6, { haunt: await haunt(app) }))).toEqual({ success: true });
    await t.board.send(await reviewed(t.encounterId, ending) as DnD5eEncounterEvent);
    const sheet = await app.read();
    expect(sheet.context.authority.kind).toBe("persistent");
    expect(spent(sheet)).toEqual([["Favored Enemy", 1], [HAUNT, 1]]);
    const uses = (now: typeof sheet) => ["Fortifying Soul", "Chilling Retribution", HAUNT].map(name => {
      const { capacity, current } = pool(now, name);
      return [capacity, current];
    });
    expect(uses(sheet)).toEqual([[1, 1], [3, 3], [1, 0]]);
    for (const [name, amount] of [["Fortifying Soul", 1], ["Chilling Retribution", 2]] as const) {
      await app.command({ kind: "spendPool", poolId: pool(sheet, name).id, amount, expected: (await app.read()).revisions }).expect(200);
    }
    for (const [rest, left] of [["short", [[1, 0], [3, 1], [1, 0]]], ["long", [[1, 1], [3, 3], [1, 1]]]] as const) {
      await app.command({ kind: "rest", rest: { kind: rest, completed: true }, expected: (await app.read()).revisions }).expect(200);
      expect(uses(await app.read())).toEqual(left);
    }
  });

  test("Chilling Retribution keeps one use with a low Wisdom, and neither feature exists before its level", async () => {
    const app = await winterHunt(11);
    const { abilityScores } = (await app.read()).entity;
    const sheet = await app.saved([], { entity: { abilityScores: { ...abilityScores, wis: 8 } } });
    const sizes = sheet.calculated.pools.filter(row => /Soul|Retribution|Haunt/.test(row.label)).map(row => [row.label, row.capacity]);
    expect(sizes).toEqual([["Fortifying Soul", 1], ["Chilling Retribution", 1]]);
    expect(sheet.winterWalker).toEqual({ level: 11, marks: [expect.anything()] });
  });

  test("a second copy, lost control and another player get no benefit, payment or private detail", async () => {
    const app = await winterHunt(17, true);
    const t = await table(app);
    const other = await createPlayer();
    await campaignService.addMember(app.campaign.id, other.user.id);
    const viewer = await scriptedEncounterClient(await t.connect("/encounter", other.token), t.encounterId, "other");
    const seen: EncounterOperation[] = [];
    viewer.socket.on("encounter:operation", (operation: EncounterOperation) => seen.push(operation));
    const command = withRoll(await t.free(), 6, { haunt: await haunt(app) });
    await t.refused(() => t.cast(command, t.goblin, { targetId: 1 }));
    expect(await t.cast(command)).toEqual({ success: true });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0].appliedEvents.map(event => event.type)).toEqual(["setSpend", "effectChange", "setTempHp", "effectChange"]);
    expect(JSON.stringify(seen)).not.toMatch(/useCast|"command"|poolId|payment|spellId|sourceId|Favored|Ranger|slot:|"roll"|winter/i);
    // Everybody reads what the mark took, and only the caster that the form took more.
    const read = (await asToken(app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history`), other.token).query({ mine: 0 }).expect(200)).body as EncounterHistory;
    expect(read.entries[0]).toMatchObject({ use: { name: mark, costs: [{ amount: 1 }] } });
    expect(JSON.stringify(read)).not.toMatch(/haunt/i);
    const entry = (await t.history())[0].correction;
    if (!entry?.ok) throw new Error(JSON.stringify(entry));
    const next = withRoll(await t.free(), 6, { tempHp: answer("replace", 23) });
    await asToken(app.http.put(`/api/dnd5e/entities/${app.id}/controllers`), app.gm.token).send({ userIds: [] }).expect(200);
    const now = await t.stored();
    expect(await t.cast(next)).toMatchObject({ success: false });
    expect(await t.send([{ type: "history", values: entry.preview }], entry.preview.version)).toMatchObject({ success: false });
    expect(await t.stored()).toEqual(now);
  });
});
